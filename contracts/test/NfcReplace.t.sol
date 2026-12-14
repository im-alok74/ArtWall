// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtworkRegistry} from "../src/ArtworkRegistry.sol";
import {ArtwallUpgradeable} from "../src/ArtwallUpgradeable.sol";

/// @notice Rule 15: "Tag replacement creates a new immutable event."
contract NfcReplaceTest is Test {
    ArtworkRegistry reg;

    address admin = address(0xAD41);
    address operator = address(0x0A7E);
    address artist = address(0xBEEF);

    bytes32 constant META = keccak256("metadata-v1");
    bytes32 constant OLD = keccak256("nfc-uid-1");
    bytes32 constant NEW = keccak256("nfc-uid-2");
    bytes32 constant THIRD = keccak256("nfc-uid-3");

    event NfcTagReplaced(uint256 indexed tokenId, bytes32 indexed oldHash, bytes32 indexed newHash, uint8 reason);

    function setUp() public {
        ArtworkRegistry impl = new ArtworkRegistry();
        bytes memory data = abi.encodeCall(ArtworkRegistry.initialize, (admin, operator));
        reg = ArtworkRegistry(address(new ERC1967Proxy(address(impl), data)));
        vm.prank(operator);
        reg.registerArtwork(1, artist, META, OLD, artist, 500);
    }

    function _replace(uint256 id, bytes32 newHash) internal {
        uint8 reason = reg.REPLACE_DAMAGED(); // read before prank: a call in the argument list would use it up
        vm.prank(admin);
        reg.replaceNfcTag(id, newHash, reason);
    }

    function test_replaceMovesTheArtworkToTheNewChipAndRetiresTheOld() public {
        uint8 damaged = reg.REPLACE_DAMAGED();
        vm.expectEmit(true, true, true, true, address(reg));
        emit NfcTagReplaced(1, OLD, NEW, damaged);
        _replace(1, NEW);

        assertEq(reg.getArtwork(1).nfcTagUidHash, NEW);
        assertEq(reg.artworkByNfcTagHash(NEW), 1);
        assertEq(reg.artworkByNfcTagHash(OLD), 0, "old chip no longer resolves");
        assertEq(reg.retiredNfcTagOf(OLD), 1);

        bytes32[] memory h = reg.nfcTagHistory(1);
        assertEq(h.length, 2);
        assertEq(h[0], OLD);
        assertEq(h[1], NEW);
    }

    function test_historyKeepsEveryReplacement() public {
        _replace(1, NEW);
        _replace(1, THIRD);
        bytes32[] memory h = reg.nfcTagHistory(1);
        assertEq(h.length, 3);
        assertEq(h[2], THIRD);
        assertEq(reg.retiredNfcTagOf(NEW), 1);
    }

    function test_onlyTheAdminCanReplace() public {
        vm.prank(operator);
        vm.expectRevert(ArtwallUpgradeable.NotAdmin.selector);
        reg.replaceNfcTag(1, NEW, 1);
    }

    function test_aRetiredChipCanNeverBeBoundAgain() public {
        _replace(1, NEW);
        // Not by a new registration...
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.TagRetired.selector, OLD, uint256(1)));
        reg.registerArtwork(2, artist, META, OLD, artist, 0);
        // ...not by binding an untagged artwork...
        vm.prank(operator);
        reg.registerArtwork(3, artist, META, bytes32(0), artist, 0);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.TagRetired.selector, OLD, uint256(1)));
        reg.bindNfcTag(3, OLD);
        // ...and not by replacing back to it.
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.TagRetired.selector, OLD, uint256(1)));
        reg.replaceNfcTag(1, OLD, 1);
    }

    function test_refusesAChipAnotherArtworkHolds() public {
        vm.prank(operator);
        reg.registerArtwork(2, artist, META, NEW, artist, 0);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.TagAlreadyBound.selector, NEW));
        reg.replaceNfcTag(1, NEW, 1);
    }

    function test_refusesNonsense() public {
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.UnknownArtwork.selector, uint256(9)));
        reg.replaceNfcTag(9, NEW, 1);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.SameTag.selector, OLD));
        reg.replaceNfcTag(1, OLD, 1);
        vm.expectRevert("tag hash is zero");
        reg.replaceNfcTag(1, bytes32(0), 1);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.BadReplaceReason.selector, uint8(0)));
        reg.replaceNfcTag(1, NEW, 0);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.BadReplaceReason.selector, uint8(5)));
        reg.replaceNfcTag(1, NEW, 5);
        vm.stopPrank();
    }

    function test_anUntaggedArtworkIsBoundNotReplaced() public {
        vm.prank(operator);
        reg.registerArtwork(2, artist, META, bytes32(0), artist, 0);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.NoTagToReplace.selector, uint256(2)));
        reg.replaceNfcTag(2, NEW, 1);
        assertEq(reg.nfcTagHistory(2).length, 0);
    }

    function test_bindStartsTheHistory() public {
        vm.prank(operator);
        reg.registerArtwork(2, artist, META, bytes32(0), artist, 0);
        vm.prank(operator);
        reg.bindNfcTag(2, NEW);
        bytes32[] memory h = reg.nfcTagHistory(2);
        assertEq(h.length, 1);
        assertEq(h[0], NEW);
    }

    function test_pauseBlocksReplacement() public {
        vm.prank(admin);
        reg.pause();
        vm.prank(admin);
        vm.expectRevert();
        reg.replaceNfcTag(1, NEW, 1);
    }
}
