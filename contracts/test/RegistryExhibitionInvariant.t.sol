// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtworkRegistry} from "../src/ArtworkRegistry.sol";
import {WallRegistry} from "../src/WallRegistry.sol";
import {ExhibitionManager} from "../src/ExhibitionManager.sol";

/// Drives random sequences of registry and exhibition writes. It holds every
/// role itself so the fuzzer explores the state space, not access control
/// (access control has its own matrix tests). Calls that revert are fine;
/// the invariants only care about the state that results.
contract RegistryExhibitionHandler is Test {
    ArtworkRegistry public art;
    WallRegistry public wall;
    ExhibitionManager public mgr;

    uint256 public constant TOKENS = 5;
    uint256 public constant SLOTS = 3;
    uint256 public constant EXHIBITIONS = 20;
    uint256 public constant TAGS = 8;

    /// Ghost: longest ownership history length seen per token (never shrinks).
    mapping(uint256 => uint256) public maxHistoryLen;

    constructor() {
        art = ArtworkRegistry(
            address(new ERC1967Proxy(address(new ArtworkRegistry()), abi.encodeCall(ArtworkRegistry.initialize, (address(this), address(this)))))
        );
        wall = WallRegistry(
            address(new ERC1967Proxy(address(new WallRegistry()), abi.encodeCall(WallRegistry.initialize, (address(this), address(this)))))
        );
        mgr = ExhibitionManager(
            address(
                new ERC1967Proxy(
                    address(new ExhibitionManager()),
                    abi.encodeCall(ExhibitionManager.initialize, (address(this), address(this), address(wall), address(art)))
                )
            )
        );
        wall.grantRole(wall.RECORDER_ROLE(), address(mgr));
        for (uint256 s = 1; s <= SLOTS; s++) {
            wall.registerSlot(s, keccak256(abi.encode("venue", s)), address(0xFA11), 1000, 800, 1000);
        }
    }

    function tagHash(uint256 i) public pure returns (bytes32) {
        return keccak256(abi.encode("tag", i));
    }

    function register(uint256 tokenSeed, uint256 tagSeed, bool withTag) external {
        uint256 id = bound(tokenSeed, 1, TOKENS);
        bytes32 tag = withTag ? tagHash(bound(tagSeed, 1, TAGS)) : bytes32(0);
        try art.registerArtwork(id, address(0xA27), keccak256(abi.encode("m", id)), tag, address(0xA27), 400) {} catch {}
        _snapHistory(id);
    }

    function transfer(uint256 tokenSeed, address to) external {
        uint256 id = bound(tokenSeed, 1, TOKENS);
        try art.transferOwnership(id, to) {} catch {}
        _snapHistory(id);
    }

    function bindTag(uint256 tokenSeed, uint256 tagSeed) external {
        uint256 id = bound(tokenSeed, 1, TOKENS);
        try art.bindNfcTag(id, tagHash(bound(tagSeed, 1, TAGS))) {} catch {}
    }

    function attest(uint256 tokenSeed, uint32 ttl) external {
        uint256 id = bound(tokenSeed, 1, TOKENS);
        uint64 until = uint64(block.timestamp) + uint64(bound(ttl, 1 hours, 300 days));
        try mgr.attestEligibility(id, until) {} catch {}
    }

    function schedule(uint256 exSeed, uint256 slotSeed, uint256 tokenSeed, uint32 delay, uint32 length) external {
        uint256 ex = bound(exSeed, 1, EXHIBITIONS);
        uint256 slot = bound(slotSeed, 1, SLOTS);
        uint256 id = bound(tokenSeed, 1, TOKENS);
        uint64 startAt = uint64(block.timestamp) + uint64(bound(delay, 0, 10 days));
        uint64 endAt = startAt + uint64(bound(length, 1 hours, 60 days));
        try mgr.scheduleExhibition(ex, slot, id, startAt, endAt) {} catch {}
    }

    function activate(uint256 exSeed) external {
        try mgr.activate(bound(exSeed, 1, EXHIBITIONS)) {} catch {}
    }

    function end(uint256 exSeed) external {
        try mgr.end(bound(exSeed, 1, EXHIBITIONS)) {} catch {}
    }

    function cancel(uint256 exSeed) external {
        try mgr.cancel(bound(exSeed, 1, EXHIBITIONS)) {} catch {}
    }

    function setSlotActive(uint256 slotSeed, bool active) external {
        try wall.setSlotActive(bound(slotSeed, 1, SLOTS), active) {} catch {}
    }

    function warp(uint32 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 15 days));
    }

    function _snapHistory(uint256 id) private {
        uint256 len = art.ownershipHistory(id).length;
        if (len > maxHistoryLen[id]) maxHistoryLen[id] = len;
    }
}

/// Invariants the auditor asked for (rules 15, 23, 30; §0):
///   registry  - a tag hash binds to at most one artwork, and that artwork
///               records the same tag; ownership history only grows.
///   exhibits  - at most one live (scheduled or active) exhibition per slot
///               and per artwork, and the pointers agree with the records.
contract RegistryExhibitionInvariantTest is Test {
    RegistryExhibitionHandler h;
    ArtworkRegistry art;
    ExhibitionManager mgr;

    function setUp() public {
        h = new RegistryExhibitionHandler();
        art = h.art();
        mgr = h.mgr();
        targetContract(address(h));
    }

    function invariant_oneArtworkPerTag() public view {
        for (uint256 t = 1; t <= h.TAGS(); t++) {
            bytes32 tag = h.tagHash(t);
            uint256 owner = art.artworkByNfcTagHash(tag);
            if (owner == 0) continue;
            assertEq(art.getArtwork(owner).nfcTagUidHash, tag, "tag points at an artwork that records another tag");
        }
        // And the reverse: no two artworks record the same tag.
        for (uint256 a = 1; a <= h.TOKENS(); a++) {
            if (!art.exists(a)) continue;
            bytes32 ta = art.getArtwork(a).nfcTagUidHash;
            if (ta == bytes32(0)) continue;
            assertEq(art.artworkByNfcTagHash(ta), a, "artwork's tag maps elsewhere");
            for (uint256 b = a + 1; b <= h.TOKENS(); b++) {
                if (art.exists(b)) assertTrue(art.getArtwork(b).nfcTagUidHash != ta, "two artworks share a tag");
            }
        }
    }

    function invariant_ownershipHistoryOnlyGrows() public view {
        for (uint256 id = 1; id <= h.TOKENS(); id++) {
            uint256 len = art.ownershipHistory(id).length;
            assertGe(len, h.maxHistoryLen(id), "ownership history shrank");
            if (art.exists(id)) {
                assertGe(len, 1, "registered artwork without history");
                ArtworkRegistry.OwnershipRecord[] memory hist = art.ownershipHistory(id);
                assertEq(hist[len - 1].owner, art.ownerOf(id), "last history entry is not the current owner");
            } else {
                assertEq(len, 0, "history for an unregistered id");
            }
        }
    }

    function invariant_oneLiveExhibitionPerSlotAndArtwork() public view {
        uint256[] memory livePerSlot = new uint256[](h.SLOTS() + 1);
        uint256[] memory livePerArtwork = new uint256[](h.TOKENS() + 1);
        for (uint256 ex = 1; ex <= h.EXHIBITIONS(); ex++) {
            ExhibitionManager.Exhibition memory e;
            try mgr.getExhibition(ex) returns (ExhibitionManager.Exhibition memory got) {
                e = got;
            } catch {
                continue; // never scheduled
            }
            bool live = e.status == ExhibitionManager.Status.Scheduled || e.status == ExhibitionManager.Status.Active;
            if (!live) continue;
            livePerSlot[e.slotId]++;
            livePerArtwork[e.artworkTokenId]++;
            assertEq(mgr.activeExhibitionOfSlot(e.slotId), ex, "slot pointer disagrees with a live record");
            assertEq(mgr.activeExhibitionOfArtwork(e.artworkTokenId), ex, "artwork pointer disagrees with a live record");
            assertGe(e.endAt, e.startAt, "live window ends before it starts");
        }
        for (uint256 s = 1; s <= h.SLOTS(); s++) {
            assertLe(livePerSlot[s], 1, "slot holds two live exhibitions");
            if (livePerSlot[s] == 0) assertEq(mgr.activeExhibitionOfSlot(s), 0, "free slot still pointed at");
        }
        for (uint256 a = 1; a <= h.TOKENS(); a++) {
            assertLe(livePerArtwork[a], 1, "artwork in two live exhibitions");
            if (livePerArtwork[a] == 0) assertEq(mgr.activeExhibitionOfArtwork(a), 0, "free artwork still pointed at");
        }
    }

    function invariant_endedNeverBeforeStart() public view {
        for (uint256 ex = 1; ex <= h.EXHIBITIONS(); ex++) {
            try mgr.getExhibition(ex) returns (ExhibitionManager.Exhibition memory e) {
                if (e.status == ExhibitionManager.Status.Ended) assertGe(e.endAt, e.startAt, "ended before it started");
            } catch {}
        }
    }
}
