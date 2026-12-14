// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtworkRegistry} from "../src/ArtworkRegistry.sol";
import {WallRegistry} from "../src/WallRegistry.sol";
import {RevenueDistributor} from "../src/RevenueDistributor.sol";
import {MerkleVerifier} from "../src/MerkleVerifier.sol";
import {ArtwallUpgradeable} from "../src/ArtwallUpgradeable.sol";

/// Phase 1: settlement records, lazy-mint registration, versioned metadata,
/// status, COA link, wall stats and the operator write cap.
contract Phase1Test is Test {
    ArtworkRegistry art;
    WallRegistry wall;
    RevenueDistributor rev;
    MerkleVerifier mv;

    address admin = address(0xAD41);
    address operator = address(0x0A7E);
    address anchor = address(0xA11C);
    address artist = address(0xBEEF);
    address wallOwner = address(0xFA11);
    address stranger = address(0x5717A26E);

    bytes32 constant META = keccak256("meta-v1");
    bytes32 constant TAG = keccak256("tag-1");

    function _proxy(address impl, bytes memory data) internal returns (address) {
        return address(new ERC1967Proxy(impl, data));
    }

    function setUp() public {
        art = ArtworkRegistry(_proxy(address(new ArtworkRegistry()), abi.encodeCall(ArtworkRegistry.initialize, (admin, operator))));
        wall = WallRegistry(_proxy(address(new WallRegistry()), abi.encodeCall(WallRegistry.initialize, (admin, operator))));
        mv = MerkleVerifier(_proxy(address(new MerkleVerifier()), abi.encodeCall(MerkleVerifier.initialize, (admin, anchor))));
        rev = RevenueDistributor(
            _proxy(address(new RevenueDistributor()), abi.encodeCall(RevenueDistributor.initialize, (admin, operator, 0)))
        );
        vm.startPrank(admin);
        rev.setRegistries(address(art), address(wall));
        wall.grantRole(wall.RECORDER_ROLE(), address(rev)); // distributor records sales on the wall
        art.setMerkleVerifier(address(mv));
        vm.etch(address(0xC0A), hex"00"); // stands in for the deployed ArtwallCOA
        art.setAllowedCoa(address(0xC0A));
        vm.stopPrank();
    }

    function _reg(uint256 id, uint96 royalty) internal {
        vm.prank(operator);
        art.registerArtwork(id, artist, META, bytes32(0), artist, royalty);
    }

    function _slot(uint256 id, uint16 shareBps) internal {
        vm.prank(operator);
        wall.registerSlot(id, keccak256("venue"), wallOwner, 1000, 800, shareBps);
    }

    function _bps(uint16 p, uint16 a, uint16 w, uint16 c, uint16 o) internal pure returns (RevenueDistributor.SplitBps memory) {
        return RevenueDistributor.SplitBps(p, a, w, c, o);
    }

    // ---------- settlement ----------

    function test_recordSettlement_primaryWithWall_countsOnWall() public {
        _reg(1, 400);
        _slot(7, 1000);
        vm.prank(operator);
        rev.recordSettlement(keccak256("s1"), 1, 50_000_00, RevenueDistributor.SaleType.Primary, 7, _bps(2000, 7000, 1000, 0, 0));
        assertEq(rev.getSettlement(keccak256("s1")).amountMinor, 50_000_00);
        assertEq(rev.totalSettledMinor(), 50_000_00);
        assertEq(wall.slotStats(7).salesCount, 1);
        assertEq(wall.slotStats(7).revenueMinor, 50_000_00);
        assertEq(address(rev).balance, 0, "no funds ever held");
    }

    function test_recordSettlement_secondary_enforcesRoyaltyFloor() public {
        _reg(1, 400);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(RevenueDistributor.RoyaltyBelowMinimum.selector, uint16(300), uint96(400)));
        rev.recordSettlement(keccak256("s"), 1, 100, RevenueDistributor.SaleType.Secondary, 0, _bps(2000, 7700, 0, 0, 300));
        vm.prank(operator);
        rev.recordSettlement(keccak256("s"), 1, 100, RevenueDistributor.SaleType.Secondary, 0, _bps(2000, 7600, 0, 0, 400));
    }

    function test_recordSettlement_primaryIgnoresRoyaltyFloor() public {
        _reg(1, 400);
        vm.prank(operator);
        rev.recordSettlement(keccak256("s"), 1, 100, RevenueDistributor.SaleType.Primary, 0, _bps(2000, 8000, 0, 0, 0));
    }

    function test_recordSettlement_rejectsBadSplitAndUnknowns() public {
        _reg(1, 0);
        _slot(7, 500);
        vm.startPrank(operator);
        vm.expectRevert(abi.encodeWithSelector(RevenueDistributor.BpsMustSumTo10000.selector, uint256(9999)));
        rev.recordSettlement(keccak256("a"), 1, 1, RevenueDistributor.SaleType.Primary, 0, _bps(2000, 7999, 0, 0, 0));
        vm.expectRevert(abi.encodeWithSelector(RevenueDistributor.UnknownArtwork.selector, uint256(99)));
        rev.recordSettlement(keccak256("b"), 99, 1, RevenueDistributor.SaleType.Primary, 0, _bps(2000, 8000, 0, 0, 0));
        vm.expectRevert(abi.encodeWithSelector(RevenueDistributor.WallShareAboveSlot.selector, uint16(600), uint16(500)));
        rev.recordSettlement(keccak256("c"), 1, 1, RevenueDistributor.SaleType.Primary, 7, _bps(2000, 7400, 600, 0, 0));
        vm.expectRevert(abi.encodeWithSelector(RevenueDistributor.WallShareWithoutSlot.selector, uint16(100)));
        rev.recordSettlement(keccak256("d"), 1, 1, RevenueDistributor.SaleType.Primary, 0, _bps(2000, 7900, 100, 0, 0));
        vm.expectRevert(RevenueDistributor.ZeroAmount.selector);
        rev.recordSettlement(keccak256("e"), 1, 0, RevenueDistributor.SaleType.Primary, 0, _bps(2000, 8000, 0, 0, 0));
        vm.stopPrank();
    }

    function test_recordSettlement_saleIdSingleUse_acrossBothPaths() public {
        _reg(1, 0);
        bytes32 id = keccak256("dup");
        vm.startPrank(operator);
        rev.recordSettlement(id, 1, 1, RevenueDistributor.SaleType.Primary, 0, _bps(2000, 8000, 0, 0, 0));
        vm.expectRevert(abi.encodeWithSelector(RevenueDistributor.SaleAlreadyDistributed.selector, id));
        rev.recordSettlement(id, 1, 1, RevenueDistributor.SaleType.Primary, 0, _bps(2000, 8000, 0, 0, 0));
        vm.deal(operator, 1 ether);
        vm.expectRevert(abi.encodeWithSelector(RevenueDistributor.SaleAlreadyDistributed.selector, id));
        rev.distribute{value: 1 ether}(id, 1, RevenueDistributor.Split(artist, artist, address(0), address(0), address(0), 10000, 0, 0, 0, 0));
        vm.stopPrank();
    }

    function test_recordSettlement_onlyOperator_andNeedsRegistries() public {
        vm.prank(stranger);
        vm.expectRevert(ArtwallUpgradeable.NotOperator.selector);
        rev.recordSettlement(keccak256("x"), 1, 1, RevenueDistributor.SaleType.Primary, 0, _bps(10000, 0, 0, 0, 0));

        RevenueDistributor bare = RevenueDistributor(
            _proxy(address(new RevenueDistributor()), abi.encodeCall(RevenueDistributor.initialize, (admin, operator, 0)))
        );
        vm.prank(operator);
        vm.expectRevert(RevenueDistributor.RegistriesNotSet.selector);
        bare.recordSettlement(keccak256("x"), 1, 1, RevenueDistributor.SaleType.Primary, 0, _bps(10000, 0, 0, 0, 0));
    }

    /// Fuzz: any split that sums to 10_000 and respects the floors is accepted
    /// and the stored amount is exactly what was sent (no rounding anywhere).
    function testFuzz_recordSettlement_acceptsValidSplits(uint16 a, uint16 w, uint16 c, uint16 o, uint128 amt) public {
        _reg(1, 0);
        _slot(7, 5000);
        a = uint16(bound(a, 0, 10_000));
        w = uint16(bound(w, 0, 5000));
        c = uint16(bound(c, 0, 10_000));
        o = uint16(bound(o, 0, 10_000));
        amt = uint128(bound(amt, 1, type(uint128).max));
        uint256 rest = uint256(a) + w + c + o;
        vm.assume(rest <= 10_000);
        uint16 p = uint16(10_000 - rest);
        vm.prank(operator);
        rev.recordSettlement(keccak256("f"), 1, amt, RevenueDistributor.SaleType.Primary, 7, _bps(p, a, w, c, o));
        assertEq(rev.getSettlement(keccak256("f")).amountMinor, amt);
    }

    address constant PF = address(0x9001);
    address constant AR = address(0x9002);
    address constant WO = address(0x9003);
    address constant CU = address(0x9004);
    address constant OA = address(0x9005);

    function _dist(uint16[5] memory b5, uint256 value) internal {
        RevenueDistributor.Split memory sp = RevenueDistributor.Split(PF, AR, WO, CU, OA, b5[0], b5[1], b5[2], b5[3], b5[4]);
        vm.deal(operator, value);
        vm.prank(operator);
        rev.distribute{value: value}(keccak256("fz"), 1, sp);
    }

    /// Fuzz the existing atomic payout: legs always sum to msg.value, nothing stranded.
    function testFuzz_distribute_noWeiLost(uint16 a, uint16 w, uint16 c, uint16 o, uint96 value) public {
        uint256 v = bound(value, 1, 1_000_000 ether);
        a = uint16(bound(a, 0, 10_000));
        w = uint16(bound(w, 0, 10_000));
        c = uint16(bound(c, 0, 10_000));
        o = uint16(bound(o, 0, 10_000));
        vm.assume(uint256(a) + w + c + o <= 10_000);
        _dist([uint16(10_000 - a - w - c - o), a, w, c, o], v);
        assertEq(PF.balance + AR.balance + WO.balance + CU.balance + OA.balance, v);
        assertEq(address(rev).balance, 0);
    }

    // ---------- registry: metadata, status, coa, lazy mint ----------

    function test_metadata_isVersioned_adminOnly() public {
        _reg(1, 0);
        bytes32 v2 = keccak256("meta-v2");
        vm.prank(operator);
        vm.expectRevert(ArtwallUpgradeable.NotAdmin.selector);
        art.updateMetadata(1, v2);

        vm.prank(admin);
        art.updateMetadata(1, v2);
        bytes32[] memory h = art.metadataHistory(1);
        assertEq(h.length, 2);
        assertEq(h[0], META);
        assertEq(h[1], v2);
        assertEq(art.getArtwork(1).metadataHash, v2);

        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.SameMetadata.selector, uint256(1)));
        art.updateMetadata(1, v2);
    }

    function test_status_freezeBlocksTransfer() public {
        _reg(1, 0);
        vm.prank(admin);
        art.setStatus(1, ArtworkRegistry.Status.Frozen);
        assertEq(uint8(art.statusOf(1)), uint8(ArtworkRegistry.Status.Frozen));
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.NotActive.selector, uint256(1), ArtworkRegistry.Status.Frozen));
        art.transferOwnership(1, stranger);
        vm.prank(admin);
        art.setStatus(1, ArtworkRegistry.Status.Active);
        vm.prank(operator);
        art.transferOwnership(1, stranger);
        assertEq(art.ownerOf(1), stranger);
    }

    function test_linkCoa_isOneShotAndOneToOne() public {
        _reg(1, 0);
        _reg(2, 0);
        address coa = address(0xC0A);
        vm.startPrank(operator);
        art.linkCoa(1, coa, 55);
        assertEq(art.coaOf(1).coaTokenId, 55);
        assertEq(art.registryIdOfCoa(coa, 55), 1);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.CoaAlreadyLinked.selector, uint256(1)));
        art.linkCoa(1, coa, 56);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.CoaTokenAlreadyLinked.selector, coa, uint256(55)));
        art.linkCoa(2, coa, 55);
        vm.stopPrank();
    }

    function test_linkCoa_onlyFromTheAllowedCoa() public {
        _reg(1, 0);
        address other = address(new ArtworkRegistry()); // any contract that is not the allowed COA
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.CoaNotAllowed.selector, other));
        art.linkCoa(1, other, 1);
    }

    function test_setAllowedCoa_adminOnly_andMustBeAContract() public {
        vm.prank(operator);
        vm.expectRevert(ArtwallUpgradeable.NotAdmin.selector);
        art.setAllowedCoa(address(0xC0A));
        vm.startPrank(admin);
        vm.expectRevert(ArtworkRegistry.ZeroAddress.selector);
        art.setAllowedCoa(address(0));
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.CoaNotAllowed.selector, address(0xDEAD)));
        art.setAllowedCoa(address(0xDEAD)); // no code
        vm.stopPrank();
    }

    function test_tokenIdZeroRejected_soTagCannotRebind() public {
        vm.prank(operator);
        vm.expectRevert(ArtworkRegistry.ZeroTokenId.selector);
        art.registerArtwork(0, artist, META, TAG, artist, 0);
    }

    function _leaf(uint256 id, bytes32 tag) internal view returns (bytes32) {
        return art.lazyMintLeaf(id, artist, META, tag, artist, 0);
    }

    function test_registerWithProof_happyAndRejects() public {
        bytes32 l1 = _leaf(1, bytes32(0));
        bytes32 l2 = _leaf(2, bytes32(0));
        bytes32 root = l1 < l2 ? keccak256(abi.encodePacked(l1, l2)) : keccak256(abi.encodePacked(l2, l1));
        uint64 day = mv.currentDayIndex();
        vm.prank(anchor);
        mv.postRoot(root, day, 2);

        bytes32[] memory proof1 = new bytes32[](1);
        proof1[0] = l2;
        vm.prank(operator);
        art.registerWithProof(1, artist, META, bytes32(0), artist, 0, day, proof1);
        assertTrue(art.exists(1));

        // wrong content for the same proof => leaf not in tree
        vm.prank(operator);
        vm.expectRevert();
        art.registerWithProof(3, artist, META, bytes32(0), artist, 0, day, proof1);

        // unanchored day
        vm.prank(operator);
        vm.expectRevert();
        art.registerWithProof(2, artist, META, bytes32(0), artist, 0, day + 1, proof1);
    }

    // ---------- wall ----------

    function test_updateSlot_andStatsMonotonic() public {
        _slot(7, 500);
        vm.prank(operator);
        wall.updateSlot(7, 1200, 900);
        assertEq(wall.getSlot(7).widthMm, 1200);
        vm.prank(operator);
        vm.expectRevert(bytes("dimensions must be nonzero"));
        wall.updateSlot(7, 0, 900);

        // Sales are recorded by the distributor (RECORDER_ROLE), never the operator.
        vm.startPrank(address(rev));
        wall.recordSale(7, 100);
        wall.recordSale(7, 250);
        vm.stopPrank();
        assertEq(wall.slotStats(7).salesCount, 2);
        assertEq(wall.slotStats(7).revenueMinor, 350);
    }

    // ---------- rate cap ----------

    function test_dailyWriteCap_blocksThenResetsNextDay() public {
        vm.prank(admin);
        art.setDailyWriteCap(2);
        _reg(1, 0);
        _reg(2, 0);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(ArtwallUpgradeable.DailyWriteCapReached.selector, uint256(2)));
        art.registerArtwork(3, artist, META, bytes32(0), artist, 0);
        vm.warp(block.timestamp + 1 days);
        _reg(3, 0);
        assertTrue(art.exists(3));
    }

    function test_dailyWriteCap_adminOnly() public {
        vm.prank(operator);
        vm.expectRevert(ArtwallUpgradeable.NotAdmin.selector);
        art.setDailyWriteCap(1);
    }

    function test_setRegistries_adminOnly_andNonZero() public {
        vm.prank(operator);
        vm.expectRevert(ArtwallUpgradeable.NotAdmin.selector);
        rev.setRegistries(address(art), address(wall));
        vm.prank(admin);
        vm.expectRevert(RevenueDistributor.ZeroAddress.selector);
        rev.setRegistries(address(0), address(wall));
    }

    /// Rule 29: every recorded settlement appends to the artwork's price
    /// history (in paise), oldest first, and the wei history stays untouched.
    function test_recordSettlement_appendsPaisePriceHistory() public {
        _reg(1, 400);
        vm.startPrank(operator);
        rev.recordSettlement(keccak256("p1"), 1, 25_000_00, RevenueDistributor.SaleType.Primary, 0, _bps(2000, 8000, 0, 0, 0));
        vm.warp(block.timestamp + 30 days);
        rev.recordSettlement(keccak256("p2"), 1, 40_000_00, RevenueDistributor.SaleType.Secondary, 0, _bps(2000, 7600, 0, 0, 400));
        vm.stopPrank();

        RevenueDistributor.PricePoint[] memory h = rev.settlementPriceHistory(1);
        assertEq(h.length, 2);
        assertEq(h[0].amountMinor, 25_000_00);
        assertEq(h[0].saleId, keccak256("p1"));
        assertEq(uint8(h[0].saleType), uint8(RevenueDistributor.SaleType.Primary));
        assertEq(h[1].amountMinor, 40_000_00);
        assertEq(uint8(h[1].saleType), uint8(RevenueDistributor.SaleType.Secondary));
        assertGt(h[1].at, h[0].at);
        assertEq(rev.priceHistory(1).length, 0, "paise never mixed into the wei history");
    }
}
