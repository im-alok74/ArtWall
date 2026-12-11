// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtworkRegistry} from "../src/ArtworkRegistry.sol";
import {MerkleVerifier} from "../src/MerkleVerifier.sol";

/// Bible §14 lazy mint: the application builds commitments, anchors one root a
/// day on MerkleVerifier, and later registers an artwork with its proof. These
/// tests pin the leaf format the app uses (shared vector with
/// apps/web/src/features/coa/__tests__/lazy-mint-leaf.test.ts) and prove a
/// proof commits to the royalty terms.
contract LazyMintTest is Test {
    ArtworkRegistry art;
    MerkleVerifier mv;

    address admin = address(0xAD41);
    address operator = address(0x0A7E);
    address anchor = address(0xA2C4);

    // Shared vector: the same inputs and expected leaf are asserted in vitest.
    uint256 constant V_TOKEN = 42;
    address constant V_OWNER = 0x00000000000000000000000000000000000000Aa;
    bytes32 constant V_META = 0xabababababababababababababababababababababababababababababababab;
    bytes32 constant V_TAG = bytes32(0);
    address constant V_ROYALTY_TO = 0x00000000000000000000000000000000000000Aa;
    uint96 constant V_ROYALTY_BPS = 400;

    function setUp() public {
        art = ArtworkRegistry(
            address(new ERC1967Proxy(address(new ArtworkRegistry()), abi.encodeCall(ArtworkRegistry.initialize, (admin, operator))))
        );
        mv = MerkleVerifier(
            address(new ERC1967Proxy(address(new MerkleVerifier()), abi.encodeCall(MerkleVerifier.initialize, (admin, anchor))))
        );
        vm.prank(admin);
        art.setMerkleVerifier(address(mv));
        vm.warp(1_765_432_100); // a realistic 2025+ timestamp so day indices look like production
    }

    function _pair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(abi.encodePacked(a, b)) : keccak256(abi.encodePacked(b, a));
    }

    function test_leafMatchesDocumentedEncoding() public view {
        bytes32 expected = keccak256(
            bytes.concat(keccak256(abi.encode(V_TOKEN, V_OWNER, V_META, V_TAG, V_ROYALTY_TO, V_ROYALTY_BPS)))
        );
        assertEq(art.lazyMintLeaf(V_TOKEN, V_OWNER, V_META, V_TAG, V_ROYALTY_TO, V_ROYALTY_BPS), expected);
    }

    /// The shared vector: the same value is asserted in
    /// apps/web/src/features/coa/__tests__/lazy-mint-leaf.test.ts.
    function test_sharedVector() public view {
        bytes32 leaf = art.lazyMintLeaf(V_TOKEN, V_OWNER, V_META, V_TAG, V_ROYALTY_TO, V_ROYALTY_BPS);
        console.logBytes32(leaf);
        assertEq(leaf, bytes32(0x24968c1512b345abd8539007cf0bf0ea38045e936b12559ee385f8179810816d));
    }

    function _anchorTwo() internal returns (uint64 day, bytes32[] memory proofForVector) {
        bytes32 leaf = art.lazyMintLeaf(V_TOKEN, V_OWNER, V_META, V_TAG, V_ROYALTY_TO, V_ROYALTY_BPS);
        bytes32 other = art.lazyMintLeaf(43, V_OWNER, V_META, V_TAG, V_ROYALTY_TO, V_ROYALTY_BPS);
        day = mv.currentDayIndex();
        vm.prank(anchor);
        mv.postRoot(_pair(leaf, other), day, 2);
        proofForVector = new bytes32[](1);
        proofForVector[0] = other;
    }

    function test_appBuiltProofRegistersOnChain() public {
        (uint64 day, bytes32[] memory proof) = _anchorTwo();
        vm.prank(operator);
        art.registerWithProof(V_TOKEN, V_OWNER, V_META, V_TAG, V_ROYALTY_TO, V_ROYALTY_BPS, day, proof);
        ArtworkRegistry.Artwork memory a = art.getArtwork(V_TOKEN);
        assertEq(a.owner, V_OWNER);
        assertEq(a.royaltyReceiver, V_ROYALTY_TO);
        assertEq(a.royaltyBps, V_ROYALTY_BPS);
    }

    function test_changedRoyaltyRateFails() public {
        (uint64 day, bytes32[] memory proof) = _anchorTwo();
        bytes32 forged = art.lazyMintLeaf(V_TOKEN, V_OWNER, V_META, V_TAG, V_ROYALTY_TO, V_ROYALTY_BPS + 1);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.InvalidProof.selector, forged));
        art.registerWithProof(V_TOKEN, V_OWNER, V_META, V_TAG, V_ROYALTY_TO, V_ROYALTY_BPS + 1, day, proof);
    }

    function test_changedRoyaltyReceiverFails() public {
        (uint64 day, bytes32[] memory proof) = _anchorTwo();
        address thief = address(0xBAD);
        bytes32 forged = art.lazyMintLeaf(V_TOKEN, V_OWNER, V_META, V_TAG, thief, V_ROYALTY_BPS);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(ArtworkRegistry.InvalidProof.selector, forged));
        art.registerWithProof(V_TOKEN, V_OWNER, V_META, V_TAG, thief, V_ROYALTY_BPS, day, proof);
    }

    function test_unanchoredDayReverts() public {
        (uint64 day, bytes32[] memory proof) = _anchorTwo();
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(MerkleVerifier.UnknownRoot.selector, bytes32(0)));
        art.registerWithProof(V_TOKEN, V_OWNER, V_META, V_TAG, V_ROYALTY_TO, V_ROYALTY_BPS, day - 1, proof);
    }
}
