// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtworkRegistry} from "../src/ArtworkRegistry.sol";
import {ArtwallUpgradeable} from "../src/ArtwallUpgradeable.sol";

/// @notice §118 rate cap: bindNfcTag counts against the daily write cap like
///         every other operator write, so a leaked operator key cannot burn
///         through the tag namespace (each bind is permanent) without limit.
contract NfcBindRateLimitTest is Test {
    ArtworkRegistry reg;
    address admin = address(0xAD41);
    address operator = address(0x0A7E);
    address artist = address(0xBEEF);
    bytes32 constant META = keccak256("metadata-v1");

    function setUp() public {
        ArtworkRegistry impl = new ArtworkRegistry();
        bytes memory data = abi.encodeCall(ArtworkRegistry.initialize, (admin, operator));
        reg = ArtworkRegistry(address(new ERC1967Proxy(address(impl), data)));
        vm.startPrank(operator);
        for (uint256 id = 1; id <= 3; id++) {
            reg.registerArtwork(id, artist, META, bytes32(0), artist, 0);
        }
        vm.stopPrank();
    }

    function test_bindCountsAgainstTheDailyCap() public {
        // Registrations above happened with no cap set; start a fresh day with cap 2.
        vm.warp(block.timestamp + 1 days);
        vm.prank(admin);
        reg.setDailyWriteCap(2);

        vm.startPrank(operator);
        reg.bindNfcTag(1, keccak256("tag-1"));
        reg.bindNfcTag(2, keccak256("tag-2"));
        vm.expectRevert(abi.encodeWithSelector(ArtwallUpgradeable.DailyWriteCapReached.selector, uint256(2)));
        reg.bindNfcTag(3, keccak256("tag-3"));
        vm.stopPrank();

        vm.warp(block.timestamp + 1 days);
        vm.prank(operator);
        reg.bindNfcTag(3, keccak256("tag-3"));
        assertEq(reg.getArtwork(3).nfcTagUidHash, keccak256("tag-3"));
    }

    function test_bindsAndRegistrationsShareOneCap() public {
        vm.warp(block.timestamp + 1 days);
        vm.prank(admin);
        reg.setDailyWriteCap(1);
        vm.startPrank(operator);
        reg.registerArtwork(4, artist, META, bytes32(0), artist, 0);
        vm.expectRevert(abi.encodeWithSelector(ArtwallUpgradeable.DailyWriteCapReached.selector, uint256(1)));
        reg.bindNfcTag(4, keccak256("tag-4"));
        vm.stopPrank();
    }
}
