// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ArtwallUpgradeable} from "./ArtwallUpgradeable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ArtworkRegistry} from "./ArtworkRegistry.sol";
import {WallRegistry} from "./WallRegistry.sol";

/**
 * @title RevenueDistributor
 * @notice §19/§79 contract 4 of 5. Splits a sale across platform, artist,
 *         wall owner, curator and the original artist's resale royalty —
 *         atomically. Either every party is paid in this one transaction, or
 *         nothing moves.
 *
 * @dev Atomicity: every leg is a push via low-level `call`, and a failed leg
 *      reverts the whole transaction (PayoutFailed). There is no partial
 *      path and no "pull the rest later" escrow, so an observer can never see
 *      three of five parties paid. The trade-off is that one unpayable
 *      recipient (a contract that rejects ETH, or one whose receive() runs
 *      out of the forwarded gas) blocks the sale — that is the intended
 *      failure mode: better a refused sale than a half-executed one. The
 *      application resolves such a recipient off-chain and retries.
 *      shortcut: a recipient that always reverts blocks its artwork's sales
 *      until the gateway updates the address; add a pull-escrow fallback only
 *      if that is ever observed, since it would weaken the all-or-none
 *      guarantee.
 *
 *      Rule 29/30 — price history is immutable: every distribution appends a
 *      Distribution record keyed by a caller-supplied saleId that can never
 *      be reused or rewritten.
 *
 *      §118 amount cap: `maxSaleValue` bounds a single distribution, so a
 *      compromised operator cannot push an unbounded amount through in one
 *      transaction.
 *
 *      §80 — no buyer identity, no KYC, no order data. Only addresses,
 *      amounts and a saleId that commits to the off-chain order.
 */
contract RevenueDistributor is ArtwallUpgradeable, ReentrancyGuard {
    struct Split {
        address platform;
        address artist;
        address wallOwner;
        address curator;
        address originalArtist;
        uint16 platformBps;
        uint16 artistBps;
        uint16 wallOwnerBps;
        uint16 curatorBps;
        uint16 originalArtistBps;
    }

    struct Distribution {
        uint256 artworkTokenId;
        uint256 totalAmount;
        uint64 at;
        bool exists;
    }

    enum SaleType {
        Primary,
        Secondary
    }

    /// @dev Phase 1 / D-1: a settlement RECORD. The INR settlement happens
    ///      off-chain (Razorpay + ledger); this stores that it happened and
    ///      how it was split, with no funds moving. `amountMinor` is paise.
    struct Settlement {
        uint256 artworkTokenId;
        uint256 amountMinor;
        uint64 at;
        SaleType saleType;
        uint256 wallSlotId; // 0 = not sold off a wall
        bool exists;
    }

    struct SplitBps {
        uint16 platformBps;
        uint16 artistBps;
        uint16 wallOwnerBps;
        uint16 curatorBps;
        uint16 originalArtistBps;
    }

    uint16 private constant BPS_DENOMINATOR = 10_000;

    /// @dev §118 rate/amount cap. Admin-tunable because a sensible ceiling is
    ///      a business number, unlike the upgrade timelock.
    uint256 public maxSaleValue;

    mapping(bytes32 => Distribution) private _distributions;
    /// @notice Immutable per-artwork price history (rule 29).
    mapping(uint256 => uint256[]) private _priceHistory;
    uint256 public totalDistributed;

    // --- Phase 1 additions (appended) ---
    ArtworkRegistry public artworkRegistry;
    WallRegistry public wallRegistry;
    mapping(bytes32 => Settlement) private _settlements;
    uint256 public totalSettledMinor;

    /// @notice Rule 29: immutable per-artwork price history of recorded
    ///         settlements, in PAISE (the settlement unit). Kept separate from
    ///         `_priceHistory`, which holds wei amounts from `distribute`, so
    ///         the two units can never be mixed in one list. Appended storage.
    struct PricePoint {
        uint256 amountMinor;
        uint64 at;
        SaleType saleType;
        bytes32 saleId;
    }

    mapping(uint256 => PricePoint[]) private _settlementPriceHistory;

    event SettlementRecorded(
        bytes32 indexed saleId, uint256 indexed artworkTokenId, uint256 amountMinor, SaleType saleType, uint256 wallSlotId
    );
    event RegistriesUpdated(address indexed artworkRegistry, address indexed wallRegistry);

    event Distributed(bytes32 indexed saleId, uint256 indexed artworkTokenId, uint256 totalAmount);
    event Paid(bytes32 indexed saleId, address indexed to, uint256 amount);
    event MaxSaleValueUpdated(uint256 maxSaleValue);

    error SaleAlreadyDistributed(bytes32 saleId);
    error UnknownSale(bytes32 saleId);
    error BpsMustSumTo10000(uint256 sum);
    error AmountAboveCap(uint256 amount, uint256 cap);
    error ValueMismatch(uint256 sent, uint256 expected);
    error PayoutFailed(address to, uint256 amount);
    error ZeroAmount();
    error RegistriesNotSet();
    error ZeroAddress();
    error UnknownArtwork(uint256 tokenId);
    error RoyaltyBelowMinimum(uint16 originalArtistBps, uint96 requiredBps);
    error WallShareAboveSlot(uint16 wallOwnerBps, uint16 slotBps);
    error WallShareWithoutSlot(uint16 wallOwnerBps);

    /// @dev OZ's non-upgradeable ReentrancyGuard sets `_status = NOT_ENTERED`
    ///      in its constructor, which a proxy's storage never sees — so
    ///      behind the proxy `_status` starts at 0. The guard still works
    ///      (it only compares against ENTERED); the first distribute() just
    ///      pays the cold-slot gas. Not worth vendoring an upgradeable copy.
    function initialize(address admin, address operator, uint256 maxSaleValue_) external initializer {
        __ArtwallUpgradeable_init(admin, operator);
        maxSaleValue = maxSaleValue_;
    }

    function setMaxSaleValue(uint256 maxSaleValue_) external onlyAdmin {
        maxSaleValue = maxSaleValue_;
        emit MaxSaleValueUpdated(maxSaleValue_);
    }

    /**
     * @notice Split `msg.value` across the five parties. All or none.
     * @param saleId Commitment to the off-chain order; single-use.
     * @dev Dust from integer division goes to the platform leg, which is
     *      computed as the remainder rather than from bps, so the sum of the
     *      legs always equals msg.value exactly — no wei can be stranded in
     *      the contract.
     */
    function distribute(bytes32 saleId, uint256 artworkTokenId, Split calldata split)
        external
        payable
        whenNotPaused
        onlyOperator
        nonReentrant
    {
        if (_distributions[saleId].exists || _settlements[saleId].exists) revert SaleAlreadyDistributed(saleId);
        if (msg.value == 0) revert ZeroAmount();
        if (maxSaleValue != 0 && msg.value > maxSaleValue) revert AmountAboveCap(msg.value, maxSaleValue);

        uint256 sum = uint256(split.platformBps) + split.artistBps + split.wallOwnerBps + split.curatorBps
            + split.originalArtistBps;
        if (sum != BPS_DENOMINATOR) revert BpsMustSumTo10000(sum);

        // Record before paying: the external calls below are the only
        // reentrancy surface, and the state they could observe is already
        // final (plus nonReentrant).
        _distributions[saleId] =
            Distribution({artworkTokenId: artworkTokenId, totalAmount: msg.value, at: uint64(block.timestamp), exists: true});
        _priceHistory[artworkTokenId].push(msg.value);
        totalDistributed += msg.value;
        emit Distributed(saleId, artworkTokenId, msg.value);

        uint256 paid = 0;
        paid += _pay(saleId, split.artist, (msg.value * split.artistBps) / BPS_DENOMINATOR);
        paid += _pay(saleId, split.wallOwner, (msg.value * split.wallOwnerBps) / BPS_DENOMINATOR);
        paid += _pay(saleId, split.curator, (msg.value * split.curatorBps) / BPS_DENOMINATOR);
        paid += _pay(saleId, split.originalArtist, (msg.value * split.originalArtistBps) / BPS_DENOMINATOR);

        // Platform takes the remainder, so legs sum to msg.value exactly.
        uint256 platformAmount = msg.value - paid;
        if (platformAmount > 0) {
            if (split.platform == address(0)) revert PayoutFailed(address(0), platformAmount);
            _send(saleId, split.platform, platformAmount);
        }
    }

    function setRegistries(address artworkRegistry_, address wallRegistry_) external onlyAdmin {
        if (artworkRegistry_ == address(0) || wallRegistry_ == address(0)) revert ZeroAddress();
        artworkRegistry = ArtworkRegistry(artworkRegistry_);
        wallRegistry = WallRegistry(wallRegistry_);
        emit RegistriesUpdated(artworkRegistry_, wallRegistry_);
    }

    /**
     * @notice Record an off-chain INR settlement and its split. No funds move.
     * @dev Policy is checked against the registries, not trusted from the
     *      caller: the artwork must exist; a Secondary sale must give the
     *      original artist at least the registry's royalty bps; a wall share
     *      must not exceed the slot's configured share and needs a slot.
     *      `saleId` is single-use across `distribute` and this function.
     */
    function recordSettlement(
        bytes32 saleId,
        uint256 artworkTokenId,
        uint256 amountMinor,
        SaleType saleType,
        uint256 wallSlotId,
        SplitBps calldata bps
    ) external whenNotPaused onlyOperator rateLimited nonReentrant {
        if (_distributions[saleId].exists || _settlements[saleId].exists) revert SaleAlreadyDistributed(saleId);
        if (amountMinor == 0) revert ZeroAmount();
        if (address(artworkRegistry) == address(0)) revert RegistriesNotSet();

        uint256 sum = uint256(bps.platformBps) + bps.artistBps + bps.wallOwnerBps + bps.curatorBps
            + bps.originalArtistBps;
        if (sum != BPS_DENOMINATOR) revert BpsMustSumTo10000(sum);

        if (!artworkRegistry.exists(artworkTokenId)) revert UnknownArtwork(artworkTokenId);
        if (saleType == SaleType.Secondary) {
            ArtworkRegistry.Artwork memory a = artworkRegistry.getArtwork(artworkTokenId);
            if (a.royaltyReceiver != address(0) && bps.originalArtistBps < a.royaltyBps) {
                revert RoyaltyBelowMinimum(bps.originalArtistBps, a.royaltyBps);
            }
        }

        uint16 slotShare;
        if (wallSlotId != 0) {
            slotShare = wallRegistry.getSlot(wallSlotId).revenueShareBps; // view; reverts if unknown
            if (bps.wallOwnerBps > slotShare) revert WallShareAboveSlot(bps.wallOwnerBps, slotShare);
        } else if (bps.wallOwnerBps != 0) {
            revert WallShareWithoutSlot(bps.wallOwnerBps);
        }

        // Effects before the one external call (checks-effects-interactions).
        _settlements[saleId] = Settlement({
            artworkTokenId: artworkTokenId,
            amountMinor: amountMinor,
            at: uint64(block.timestamp),
            saleType: saleType,
            wallSlotId: wallSlotId,
            exists: true
        });
        _settlementPriceHistory[artworkTokenId].push(
            PricePoint({amountMinor: amountMinor, at: uint64(block.timestamp), saleType: saleType, saleId: saleId})
        );
        totalSettledMinor += amountMinor;
        emit SettlementRecorded(saleId, artworkTokenId, amountMinor, saleType, wallSlotId);

        if (wallSlotId != 0) wallRegistry.recordSale(wallSlotId, amountMinor);
    }

    /// @notice Rule 29 price history of recorded settlements, in paise,
    ///         oldest first. Append-only: no function removes or edits an entry.
    function settlementPriceHistory(uint256 artworkTokenId) external view returns (PricePoint[] memory) {
        return _settlementPriceHistory[artworkTokenId];
    }

    function getSettlement(bytes32 saleId) external view returns (Settlement memory) {
        Settlement memory s = _settlements[saleId];
        if (!s.exists) revert UnknownSale(saleId);
        return s;
    }

    function getDistribution(bytes32 saleId) external view returns (Distribution memory) {
        Distribution memory d = _distributions[saleId];
        if (!d.exists) revert UnknownSale(saleId);
        return d;
    }

    function priceHistory(uint256 artworkTokenId) external view returns (uint256[] memory) {
        return _priceHistory[artworkTokenId];
    }

    /// @dev A zero-bps party may legitimately have a zero address (no
    ///      curator on this sale). A nonzero amount to a zero address is a
    ///      misconfiguration and reverts the whole distribution.
    function _pay(bytes32 saleId, address to, uint256 amount) private returns (uint256) {
        if (amount == 0) return 0;
        if (to == address(0)) revert PayoutFailed(to, amount);
        _send(saleId, to, amount);
        return amount;
    }

    function _send(bytes32 saleId, address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert PayoutFailed(to, amount);
        emit Paid(saleId, to, amount);
    }
}
