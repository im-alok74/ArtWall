// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtworkRegistry} from "../src/ArtworkRegistry.sol";
import {WallRegistry} from "../src/WallRegistry.sol";
import {RevenueDistributor} from "../src/RevenueDistributor.sol";
import {ArtwallUpgradeable} from "../src/ArtwallUpgradeable.sol";

/// Phase 1 hardening: access-control matrix for every Phase 1 entrypoint, an
/// upgrade that must keep Phase 1 state, and append-only history.
contract Phase1HardeningTest is Test {
    ArtworkRegistry art;
    WallRegistry wall;
    RevenueDistributor rev;

    address admin = address(0xAD41);
    address operator = address(0x0A7E);
    address stranger = address(0x5717A26E);
    address artist = address(0xBEEF);
    address recorder = address(0x8EC0);
    bytes32 constant META = keccak256("m");

    function setUp() public {
        art = ArtworkRegistry(address(new ERC1967Proxy(address(new ArtworkRegistry()), abi.encodeCall(ArtworkRegistry.initialize, (admin, operator)))));
        wall = WallRegistry(address(new ERC1967Proxy(address(new WallRegistry()), abi.encodeCall(WallRegistry.initialize, (admin, operator)))));
        rev = RevenueDistributor(address(new ERC1967Proxy(address(new RevenueDistributor()), abi.encodeCall(RevenueDistributor.initialize, (admin, operator, 0)))));
        bytes32 recorderRole = wall.RECORDER_ROLE();
        vm.prank(admin);
        wall.grantRole(recorderRole, recorder);
        vm.etch(address(0xC0A), hex"00"); // stands in for the deployed ArtwallCOA
        vm.prank(admin);
        art.setAllowedCoa(address(0xC0A));
        vm.prank(operator);
        art.registerArtwork(1, artist, META, bytes32(0), artist, 100);
        vm.prank(operator);
        wall.registerSlot(7, keccak256("v"), artist, 1000, 800, 500);
    }

    /// Operator-only entrypoints reject a stranger AND an admin-without-operator.
    function test_operatorOnly_matrix() public {
        address[2] memory callers = [stranger, admin];
        for (uint256 i = 0; i < 2; i++) {
            vm.startPrank(callers[i]);
            vm.expectRevert(ArtwallUpgradeable.NotOperator.selector);
            art.registerArtwork(2, artist, META, bytes32(0), artist, 0);
            vm.expectRevert(ArtwallUpgradeable.NotOperator.selector);
            art.transferOwnership(1, stranger);
            vm.expectRevert(ArtwallUpgradeable.NotOperator.selector);
            art.linkCoa(1, address(0xC0A), 1);
            vm.expectRevert(ArtwallUpgradeable.NotOperator.selector);
            wall.updateSlot(7, 1, 1);
            vm.expectRevert(WallRegistry.NotRecorder.selector);
            wall.recordSale(7, 1);
            vm.expectRevert(ArtwallUpgradeable.NotOperator.selector);
            rev.recordSettlement(keccak256("x"), 1, 1, RevenueDistributor.SaleType.Primary, 0, RevenueDistributor.SplitBps(10000, 0, 0, 0, 0));
            vm.stopPrank();
        }
    }

    /// Admin-only entrypoints reject the operator (a hot key must not be able to
    /// rewrite metadata, status, registries or the cap).
    function test_adminOnly_matrix_operatorRejected() public {
        vm.startPrank(operator);
        vm.expectRevert(ArtwallUpgradeable.NotAdmin.selector);
        art.updateMetadata(1, keccak256("n"));
        vm.expectRevert(ArtwallUpgradeable.NotAdmin.selector);
        art.setStatus(1, ArtworkRegistry.Status.Retired);
        vm.expectRevert(ArtwallUpgradeable.NotAdmin.selector);
        art.setMerkleVerifier(address(1));
        vm.expectRevert(ArtwallUpgradeable.NotAdmin.selector);
        wall.setDailyWriteCap(1);
        vm.expectRevert(ArtwallUpgradeable.NotAdmin.selector);
        rev.setRegistries(address(1), address(2));
        vm.stopPrank();
    }

    /// Paused: every Phase 1 write stops (pause is incident response).
    function test_pause_blocksPhase1Writes() public {
        vm.prank(admin);
        art.pause();
        vm.prank(operator);
        vm.expectRevert();
        art.linkCoa(1, address(0xC0A), 1);
        vm.prank(admin);
        vm.expectRevert();
        art.updateMetadata(1, keccak256("n"));
    }

    /// An upgrade keeps Phase 1 state (storage layout is append-only in practice).
    function test_upgrade_preservesPhase1State() public {
        vm.startPrank(admin);
        art.updateMetadata(1, keccak256("m2"));
        vm.stopPrank();
        vm.prank(operator);
        art.linkCoa(1, address(0xC0A), 9);

        address v2 = address(new ArtworkRegistry());
        vm.prank(admin);
        art.scheduleUpgrade(v2);
        vm.warp(block.timestamp + 2 days + 1);
        vm.prank(admin);
        art.upgradeToAndCall(v2, "");

        assertEq(art.metadataHistory(1).length, 2);
        assertEq(art.coaOf(1).coaTokenId, 9);
        assertEq(art.registryIdOfCoa(address(0xC0A), 9), 1);
        assertEq(art.ownerOf(1), artist);
    }

    /// Ownership and metadata history are append-only: after any number of
    /// changes the earlier entries are unchanged.
    function testFuzz_history_isAppendOnly(uint8 n) public {
        n = uint8(bound(n, 1, 12));
        bytes32 first = art.metadataHistory(1)[0];
        for (uint256 i = 0; i < n; i++) {
            vm.prank(admin);
            art.updateMetadata(1, keccak256(abi.encode("v", i)));
            vm.prank(operator);
            art.transferOwnership(1, address(uint160(0x1000 + i)));
        }
        bytes32[] memory mh = art.metadataHistory(1);
        ArtworkRegistry.OwnershipRecord[] memory oh = art.ownershipHistory(1);
        assertEq(mh.length, uint256(n) + 1);
        assertEq(oh.length, uint256(n) + 1);
        assertEq(mh[0], first);
        assertEq(oh[0].owner, artist);
    }

    /// Slot stats never decrease and sale counts equal the calls made.
    function testFuzz_slotStats_monotonic(uint64 a, uint64 b) public {
        vm.startPrank(recorder);
        wall.recordSale(7, a);
        uint256 afterFirst = wall.slotStats(7).revenueMinor;
        wall.recordSale(7, b);
        vm.stopPrank();
        assertGe(wall.slotStats(7).revenueMinor, afterFirst);
        assertEq(wall.slotStats(7).salesCount, 2);
        assertEq(wall.slotStats(7).revenueMinor, uint256(a) + uint256(b));
    }

    /// The operator's hot key cannot bump a wall's counters directly; only the
    /// contracts holding RECORDER_ROLE can.
    function test_operatorCannotInflateWallCounters() public {
        vm.startPrank(operator);
        vm.expectRevert(WallRegistry.NotRecorder.selector);
        wall.recordSale(7, 1);
        vm.expectRevert(WallRegistry.NotRecorder.selector);
        wall.recordExhibition(7);
        vm.stopPrank();
    }
}
