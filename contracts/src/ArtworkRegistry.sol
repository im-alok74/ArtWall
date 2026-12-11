// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ArtwallUpgradeable} from "./ArtwallUpgradeable.sol";
import {IERC2981} from "@openzeppelin/contracts/interfaces/IERC2981.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {MerkleVerifier} from "./MerkleVerifier.sol";

/**
 * @title ArtworkRegistry
 * @notice §19/§79 contract 1 of 5. On-chain artwork identity: the token id,
 *         its current owner, a metadata commitment, ERC-2981 royalty config
 *         and the hash of the NFC tag bound to the physical piece.
 *
 * @dev §80 — what is deliberately NOT here: raw images, artist KYC, condition
 *      photos, shipping, demand signals, internal notes. Only a
 *      `metadataHash` commitment to the off-chain record, and only the HASH
 *      of the NFC tag uid (never the uid itself, which is a physical
 *      authentication secret).
 *
 *      Rule 29/30 — ownership history is immutable: `transferOwnership`
 *      appends to a per-token append-only array that has no delete path, and
 *      `registerArtwork` reverts for an id that already exists, so an entry
 *      can never be rewritten.
 *
 *      §119/rule 41 — this contract records; it does not decide. The
 *      application gateway (OPERATOR_ROLE) is the policy gate that decides
 *      whether an artwork may be registered at all.
 */
contract ArtworkRegistry is ArtwallUpgradeable, IERC2981 {
    struct Artwork {
        address owner;
        address royaltyReceiver;
        uint96 royaltyBps;
        bytes32 metadataHash;
        bytes32 nfcTagUidHash;
        uint64 registeredAt;
        bool exists;
    }

    struct OwnershipRecord {
        address owner;
        uint64 at;
    }

    /// @dev Same backstop as ArtwallCOA.MAX_ROYALTY_BPS: the real, tunable
    ///      cap lives off-chain in commission_policies, this is defence in
    ///      depth.
    uint96 public constant MAX_ROYALTY_BPS = 1000; // 10%

    mapping(uint256 => Artwork) private _artworks;
    mapping(uint256 => OwnershipRecord[]) private _ownershipHistory;
    /// @dev One artwork per physical tag: a tag hash can only ever bind once.
    mapping(bytes32 => uint256) public artworkByNfcTagHash;
    uint256 public totalRegistered;

    // --- Phase 1 additions (appended; never reorder the slots above) ---
    enum Status {
        Active,
        Frozen,
        Retired
    }

    /// @dev A CoA (ArtwallCOA ERC-721) certificate bound to a registry id.
    struct CoaLink {
        address coa;
        uint256 coaTokenId;
    }

    mapping(uint256 => Status) private _status;
    /// @dev Versioned metadata commitments, oldest first; index 0 is the
    ///      hash given at registration. Append-only (rule 29/30).
    mapping(uint256 => bytes32[]) private _metadataHistory;
    mapping(uint256 => CoaLink) private _coaLink;
    /// @dev coa => coaTokenId => registry tokenId (0 = none). Keeps the
    ///      registry<->COA mapping 1:1 in both directions (D-3).
    mapping(address => mapping(uint256 => uint256)) private _registryIdOfCoa;
    MerkleVerifier public merkleVerifier;
    /// @notice The one ArtwallCOA contract certificates may be linked from
    ///         (admin-set). Without it the operator could link a certificate
    ///         "from" any contract, including one it deployed itself.
    ///         Appended; never reorder the slots above.
    address public allowedCoa;

    // --- Rule 15 additions (appended; never reorder the slots above) ---
    /// @notice A tag hash taken off an artwork by `replaceNfcTag` => the
    ///         artwork it belonged to. A retired chip can never be bound again,
    ///         to that artwork or any other: a damaged or stolen chip must not
    ///         come back as proof of a different (or counterfeit) piece.
    mapping(bytes32 => uint256) public retiredNfcTagOf;
    /// @dev Every tag hash an artwork has carried, oldest first (rule 15: a
    ///      replacement is a new immutable event, never an overwrite).
    mapping(uint256 => bytes32[]) private _nfcTagHistory;

    /// @notice Why a tag was replaced, as recorded in NfcTagReplaced.
    uint8 public constant REPLACE_DAMAGED = 1;
    uint8 public constant REPLACE_LOST = 2;
    uint8 public constant REPLACE_TAMPERED = 3;
    uint8 public constant REPLACE_OTHER = 4;

    event ArtworkRegistered(
        uint256 indexed tokenId, address indexed owner, bytes32 metadataHash, bytes32 nfcTagUidHash
    );
    event OwnershipTransferred(uint256 indexed tokenId, address indexed from, address indexed to);
    event RoyaltyUpdated(uint256 indexed tokenId, address receiver, uint96 bps);
    event NfcTagBound(uint256 indexed tokenId, bytes32 nfcTagUidHash);
    event NfcTagReplaced(uint256 indexed tokenId, bytes32 indexed oldHash, bytes32 indexed newHash, uint8 reason);
    event MetadataUpdated(uint256 indexed tokenId, uint256 version, bytes32 metadataHash);
    event StatusUpdated(uint256 indexed tokenId, Status status);
    event CoaLinked(uint256 indexed tokenId, address indexed coa, uint256 coaTokenId);
    event MerkleVerifierUpdated(address indexed merkleVerifier);
    event AllowedCoaUpdated(address indexed coa);

    error ArtworkAlreadyExists(uint256 tokenId);
    error UnknownArtwork(uint256 tokenId);
    error RoyaltyAboveCap(uint96 bps);
    error TagAlreadyBound(bytes32 nfcTagUidHash);
    error TagAlreadySet(uint256 tokenId, bytes32 existing);
    error TagRetired(bytes32 nfcTagUidHash, uint256 formerTokenId);
    error NoTagToReplace(uint256 tokenId);
    error SameTag(bytes32 nfcTagUidHash);
    error BadReplaceReason(uint8 reason);
    error ZeroAddress();
    error CoaNotAllowed(address coa);
    error RoyaltyWithoutReceiver(uint96 bps);
    error ZeroTokenId();
    error NotActive(uint256 tokenId, Status status);
    error SameMetadata(uint256 tokenId);
    error CoaAlreadyLinked(uint256 tokenId);
    error CoaTokenAlreadyLinked(address coa, uint256 coaTokenId);
    error MerkleVerifierNotSet();
    error InvalidProof(bytes32 leaf);

    function initialize(address admin, address operator) external initializer {
        __ArtwallUpgradeable_init(admin, operator);
    }

    /// @notice Record a new artwork. Reverts if the id is already taken —
    ///         registration is one-shot per token (rule 29/30).
    function registerArtwork(
        uint256 tokenId,
        address owner,
        bytes32 metadataHash,
        bytes32 nfcTagUidHash,
        address royaltyReceiver,
        uint96 royaltyBps
    ) external whenNotPaused onlyOperator rateLimited {
        _register(tokenId, owner, metadataHash, nfcTagUidHash, royaltyReceiver, royaltyBps);
    }

    /// @notice Lazy-mint path (Bible §14): register only if the artwork
    ///         commitment is included under the Merkle root anchored for
    ///         `dayIndex`. The leaf commits to every registered field,
    ///         royalty terms included, so a proof cannot be replayed with a
    ///         different royalty receiver or rate. See `lazyMintLeaf`.
    function registerWithProof(
        uint256 tokenId,
        address owner,
        bytes32 metadataHash,
        bytes32 nfcTagUidHash,
        address royaltyReceiver,
        uint96 royaltyBps,
        uint64 dayIndex,
        bytes32[] calldata proof
    ) external whenNotPaused onlyOperator rateLimited {
        if (address(merkleVerifier) == address(0)) revert MerkleVerifierNotSet();
        bytes32 leaf = lazyMintLeaf(tokenId, owner, metadataHash, nfcTagUidHash, royaltyReceiver, royaltyBps);
        if (!merkleVerifier.verifyForDay(dayIndex, proof, leaf)) revert InvalidProof(leaf);
        _register(tokenId, owner, metadataHash, nfcTagUidHash, royaltyReceiver, royaltyBps);
    }

    /// @notice The lazy-mint Merkle leaf, OpenZeppelin StandardMerkleTree form:
    ///         keccak256(bytes.concat(keccak256(abi.encode(tokenId, owner,
    ///         metadataHash, nfcTagUidHash, royaltyReceiver, royaltyBps)))).
    ///         The double hash stops a 64-byte inner node being passed off as
    ///         a leaf. The application (apps/web src/features/coa/hash.ts,
    ///         computeLazyMintLeaf) builds exactly this; a shared test vector
    ///         pins the two together.
    function lazyMintLeaf(
        uint256 tokenId,
        address owner,
        bytes32 metadataHash,
        bytes32 nfcTagUidHash,
        address royaltyReceiver,
        uint96 royaltyBps
    ) public pure returns (bytes32) {
        return keccak256(
            bytes.concat(keccak256(abi.encode(tokenId, owner, metadataHash, nfcTagUidHash, royaltyReceiver, royaltyBps)))
        );
    }

    function _register(
        uint256 tokenId,
        address owner,
        bytes32 metadataHash,
        bytes32 nfcTagUidHash,
        address royaltyReceiver,
        uint96 royaltyBps
    ) private {
        // tokenId 0 is the "unbound" sentinel in artworkByNfcTagHash, so it
        // can never be a real artwork or a tag could be rebound.
        if (tokenId == 0) revert ZeroTokenId();
        if (_artworks[tokenId].exists) revert ArtworkAlreadyExists(tokenId);
        if (owner == address(0)) revert ZeroAddress();
        if (royaltyBps > MAX_ROYALTY_BPS) revert RoyaltyAboveCap(royaltyBps);
        // A nonzero rate with no receiver would make royaltyInfo report "no
        // royalty" while the record says one is owed.
        if (royaltyBps != 0 && royaltyReceiver == address(0)) revert RoyaltyWithoutReceiver(royaltyBps);
        if (nfcTagUidHash != bytes32(0)) {
            _requireFreeTag(nfcTagUidHash);
            artworkByNfcTagHash[nfcTagUidHash] = tokenId;
            _nfcTagHistory[tokenId].push(nfcTagUidHash);
        }

        _artworks[tokenId] = Artwork({
            owner: owner,
            royaltyReceiver: royaltyReceiver,
            royaltyBps: royaltyBps,
            metadataHash: metadataHash,
            nfcTagUidHash: nfcTagUidHash,
            registeredAt: uint64(block.timestamp),
            exists: true
        });
        _ownershipHistory[tokenId].push(OwnershipRecord({owner: owner, at: uint64(block.timestamp)}));
        _metadataHistory[tokenId].push(metadataHash);
        totalRegistered++;

        emit ArtworkRegistered(tokenId, owner, metadataHash, nfcTagUidHash);
    }

    /// @notice Append a new owner. The previous record stays — history is
    ///         never rewritten (rule 30).
    function transferOwnership(uint256 tokenId, address to) external whenNotPaused onlyOperator rateLimited {
        Artwork storage a = _artworks[tokenId];
        if (!a.exists) revert UnknownArtwork(tokenId);
        if (_status[tokenId] != Status.Active) revert NotActive(tokenId, _status[tokenId]);
        if (to == address(0)) revert ZeroAddress();
        address from = a.owner;
        a.owner = to;
        _ownershipHistory[tokenId].push(OwnershipRecord({owner: to, at: uint64(block.timestamp)}));
        emit OwnershipTransferred(tokenId, from, to);
    }

    /// @notice Bind the NFC tag hash for an artwork registered without one.
    ///         A tag hash, once set, is never changed — rebinding would
    ///         break the physical-to-digital provenance commitment.
    function bindNfcTag(uint256 tokenId, bytes32 nfcTagUidHash) external whenNotPaused onlyOperator rateLimited {
        Artwork storage a = _artworks[tokenId];
        if (!a.exists) revert UnknownArtwork(tokenId);
        require(nfcTagUidHash != bytes32(0), "tag hash is zero");
        // Carries the stored hash so a gateway resubmitting after a lost receipt can tell "already done" from "different tag".
        if (a.nfcTagUidHash != bytes32(0)) revert TagAlreadySet(tokenId, a.nfcTagUidHash);
        _requireFreeTag(nfcTagUidHash);
        a.nfcTagUidHash = nfcTagUidHash;
        artworkByNfcTagHash[nfcTagUidHash] = tokenId;
        _nfcTagHistory[tokenId].push(nfcTagUidHash);
        emit NfcTagBound(tokenId, nfcTagUidHash);
    }

    /**
     * @notice Rule 15: put a new chip on an artwork that already has one (the
     *         old chip was damaged, lost or tampered with). The old hash is
     *         retired for good and both stay in the artwork's tag history; the
     *         replacement is its own event, never an overwrite of the record.
     * @dev    Admin-only (the Safe), not the operator: moving an artwork's
     *         physical proof to another chip is exactly what a stolen hot key
     *         would want to do. Replacements are rare, so a multisig signature
     *         each time is the right cost.
     */
    function replaceNfcTag(uint256 tokenId, bytes32 newHash, uint8 reason) external whenNotPaused onlyAdmin {
        Artwork storage a = _artworks[tokenId];
        if (!a.exists) revert UnknownArtwork(tokenId);
        bytes32 oldHash = a.nfcTagUidHash;
        if (oldHash == bytes32(0)) revert NoTagToReplace(tokenId);
        require(newHash != bytes32(0), "tag hash is zero");
        if (newHash == oldHash) revert SameTag(newHash);
        if (reason < REPLACE_DAMAGED || reason > REPLACE_OTHER) revert BadReplaceReason(reason);
        _requireFreeTag(newHash);

        // An artwork tagged before this upgrade has no history yet: start it
        // with the tag being replaced so the record is complete.
        bytes32[] storage history = _nfcTagHistory[tokenId];
        if (history.length == 0) history.push(oldHash);

        delete artworkByNfcTagHash[oldHash];
        retiredNfcTagOf[oldHash] = tokenId;
        a.nfcTagUidHash = newHash;
        artworkByNfcTagHash[newHash] = tokenId;
        history.push(newHash);
        emit NfcTagReplaced(tokenId, oldHash, newHash, reason);
    }

    /// @notice Every tag hash the artwork has carried, oldest first; the last
    ///         is the current one. Empty for an artwork never tagged.
    function nfcTagHistory(uint256 tokenId) external view returns (bytes32[] memory) {
        bytes32[] memory history = _nfcTagHistory[tokenId];
        bytes32 current = _artworks[tokenId].nfcTagUidHash;
        // Tagged before the rule 15 upgrade and never replaced: history was not kept yet.
        if (history.length == 0 && current != bytes32(0)) {
            history = new bytes32[](1);
            history[0] = current;
        }
        return history;
    }

    /// @dev A hash may be bound only if no artwork holds it and it was never retired.
    function _requireFreeTag(bytes32 nfcTagUidHash) private view {
        if (artworkByNfcTagHash[nfcTagUidHash] != 0) revert TagAlreadyBound(nfcTagUidHash);
        uint256 former = retiredNfcTagOf[nfcTagUidHash];
        if (former != 0) revert TagRetired(nfcTagUidHash, former);
    }

    /// @notice Royalty config IS mutable (unlike history): a receiver address
    ///         can be lost or rotated. Admin-only, not operator — changing
    ///         where money goes is not a routine gateway write.
    function setRoyalty(uint256 tokenId, address receiver, uint96 bps) external whenNotPaused onlyAdmin {
        Artwork storage a = _artworks[tokenId];
        if (!a.exists) revert UnknownArtwork(tokenId);
        if (bps > MAX_ROYALTY_BPS) revert RoyaltyAboveCap(bps);
        if (bps != 0 && receiver == address(0)) revert RoyaltyWithoutReceiver(bps);
        a.royaltyReceiver = receiver;
        a.royaltyBps = bps;
        emit RoyaltyUpdated(tokenId, receiver, bps);
    }

    /// @notice Correct the off-chain record commitment. Admin-only and
    ///         versioned: the old hash stays in `metadataHistory`.
    function updateMetadata(uint256 tokenId, bytes32 metadataHash) external whenNotPaused onlyAdmin {
        Artwork storage a = _artworks[tokenId];
        if (!a.exists) revert UnknownArtwork(tokenId);
        if (metadataHash == a.metadataHash) revert SameMetadata(tokenId);
        a.metadataHash = metadataHash;
        _metadataHistory[tokenId].push(metadataHash);
        emit MetadataUpdated(tokenId, _metadataHistory[tokenId].length - 1, metadataHash);
    }

    /// @notice Freeze (dispute) or retire an artwork; frozen/retired work
    ///         cannot change owner. Admin-only, reversible except by admin.
    function setStatus(uint256 tokenId, Status status) external whenNotPaused onlyAdmin {
        if (!_artworks[tokenId].exists) revert UnknownArtwork(tokenId);
        _status[tokenId] = status;
        emit StatusUpdated(tokenId, status);
    }

    /// @notice Bind an ArtwallCOA certificate to this registry id. One-shot
    ///         and 1:1 in both directions, so the two can never disagree
    ///         about which certificate belongs to which artwork (D-3).
    function linkCoa(uint256 tokenId, address coa, uint256 coaTokenId) external whenNotPaused onlyOperator rateLimited {
        if (!_artworks[tokenId].exists) revert UnknownArtwork(tokenId);
        if (coa == address(0)) revert ZeroAddress();
        if (coa != allowedCoa) revert CoaNotAllowed(coa);
        if (_coaLink[tokenId].coa != address(0)) revert CoaAlreadyLinked(tokenId);
        if (_registryIdOfCoa[coa][coaTokenId] != 0) revert CoaTokenAlreadyLinked(coa, coaTokenId);
        _coaLink[tokenId] = CoaLink({coa: coa, coaTokenId: coaTokenId});
        _registryIdOfCoa[coa][coaTokenId] = tokenId;
        emit CoaLinked(tokenId, coa, coaTokenId);
    }

    /// @notice Which ArtwallCOA certificates may be linked from. Admin-only:
    ///         it decides which certificates count as this registry's.
    function setAllowedCoa(address coa) external onlyAdmin {
        if (coa == address(0)) revert ZeroAddress();
        if (coa.code.length == 0) revert CoaNotAllowed(coa);
        allowedCoa = coa;
        emit AllowedCoaUpdated(coa);
    }

    function setMerkleVerifier(address verifier) external onlyAdmin {
        if (verifier == address(0)) revert ZeroAddress();
        merkleVerifier = MerkleVerifier(verifier);
        emit MerkleVerifierUpdated(verifier);
    }

    function statusOf(uint256 tokenId) external view returns (Status) {
        if (!_artworks[tokenId].exists) revert UnknownArtwork(tokenId);
        return _status[tokenId];
    }

    function metadataHistory(uint256 tokenId) external view returns (bytes32[] memory) {
        return _metadataHistory[tokenId];
    }

    function coaOf(uint256 tokenId) external view returns (CoaLink memory) {
        return _coaLink[tokenId];
    }

    function registryIdOfCoa(address coa, uint256 coaTokenId) external view returns (uint256) {
        return _registryIdOfCoa[coa][coaTokenId];
    }

    function getArtwork(uint256 tokenId) external view returns (Artwork memory) {
        Artwork memory a = _artworks[tokenId];
        if (!a.exists) revert UnknownArtwork(tokenId);
        return a;
    }

    function exists(uint256 tokenId) external view returns (bool) {
        return _artworks[tokenId].exists;
    }

    function ownerOf(uint256 tokenId) external view returns (address) {
        Artwork storage a = _artworks[tokenId];
        if (!a.exists) revert UnknownArtwork(tokenId);
        return a.owner;
    }

    function ownershipHistory(uint256 tokenId) external view returns (OwnershipRecord[] memory) {
        return _ownershipHistory[tokenId];
    }

    /// @inheritdoc IERC2981
    function royaltyInfo(uint256 tokenId, uint256 salePrice)
        external
        view
        override
        returns (address receiver, uint256 royaltyAmount)
    {
        Artwork storage a = _artworks[tokenId];
        if (a.royaltyReceiver == address(0)) return (address(0), 0);
        return (a.royaltyReceiver, (salePrice * a.royaltyBps) / 10_000);
    }

    function supportsInterface(bytes4 interfaceId)
        public
        view
        override(AccessControl, IERC165)
        returns (bool)
    {
        return interfaceId == type(IERC2981).interfaceId || super.supportsInterface(interfaceId);
    }
}
