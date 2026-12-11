// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ExhibitionManager} from "../src/ExhibitionManager.sol";
import {ArtworkRegistry} from "../src/ArtworkRegistry.sol";
import {WallRegistry} from "../src/WallRegistry.sol";
import {ArtwallUpgradeable} from "../src/ArtwallUpgradeable.sol";

contract ExhibitionManagerTest is Test {
    ExhibitionManager mgr;
    ArtworkRegistry artworks;
    WallRegistry walls;

    address admin = address(0xAD41);
    address gateway = address(0x0A7E); // operator + attestor
    address artist = address(0xBEEF);
    address venueHost = address(0x9E0E);
    address stranger = address(0x5717A26E);

    bytes32 constant VENUE = keccak256("venue-uuid-1");
    uint256 constant TOKEN = 1;
    uint256 constant SLOT = 1;

    function setUp() public {
        artworks = ArtworkRegistry(
            address(
                new ERC1967Proxy(
                    address(new ArtworkRegistry()), abi.encodeCall(ArtworkRegistry.initialize, (admin, gateway))
                )
            )
        );
        walls = WallRegistry(
            address(
                new ERC1967Proxy(address(new WallRegistry()), abi.encodeCall(WallRegistry.initialize, (admin, gateway)))
            )
        );
        mgr = ExhibitionManager(
            address(
                new ERC1967Proxy(
                    address(new ExhibitionManager()),
                    abi.encodeCall(ExhibitionManager.initialize, (admin, gateway, address(walls), address(artworks)))
                )
            )
        );
        // ExhibitionManager must be able to bump the wall's counter.
        // `walls.RECORDER_ROLE()` is itself a call, so reading it inline would
        // consume the single-call prank and `grantRole` would run as the
        // default sender — which holds no admin role.
        bytes32 wallsRecorder = walls.RECORDER_ROLE();
        vm.prank(admin);
        walls.grantRole(wallsRecorder, address(mgr));

        vm.startPrank(gateway);
        artworks.registerArtwork(TOKEN, artist, keccak256("meta"), keccak256("tag"), artist, 500);
        walls.registerSlot(SLOT, VENUE, venueHost, 1200, 900, 1500);
        vm.stopPrank();
    }

    function _attest() internal {
        vm.prank(gateway);
        mgr.attestEligibility(TOKEN, uint64(block.timestamp + 30 days));
    }

    function _schedule(uint256 exhibitionId) internal {
        vm.prank(gateway);
        mgr.scheduleExhibition(
            exhibitionId, SLOT, TOKEN, uint64(block.timestamp), uint64(block.timestamp + 7 days)
        );
    }

    /// §119 + rule 41: the chain rejects, but only because the application
    /// said so. No attestation => no exhibition.
    function test_scheduleRejectsUnattestedArtwork() public {
        vm.prank(gateway);
        vm.expectRevert(abi.encodeWithSelector(ExhibitionManager.ArtworkNotEligible.selector, TOKEN));
        mgr.scheduleExhibition(1, SLOT, TOKEN, uint64(block.timestamp), uint64(block.timestamp + 1 days));
    }

    function test_scheduleSucceedsOnceAttested() public {
        _attest();
        _schedule(1);
        ExhibitionManager.Exhibition memory e = mgr.getExhibition(1);
        assertEq(e.slotId, SLOT);
        assertEq(e.artworkTokenId, TOKEN);
        assertEq(uint8(e.status), uint8(ExhibitionManager.Status.Scheduled));
        assertEq(mgr.totalExhibitions(), 1);
        assertEq(walls.getSlot(SLOT).exhibitionCount, 1, "wall counter not bumped");
    }

    function test_attestationExpires() public {
        vm.prank(gateway);
        mgr.attestEligibility(TOKEN, uint64(block.timestamp + 1 days));
        vm.warp(block.timestamp + 2 days);
        assertFalse(mgr.isEligible(TOKEN));
        vm.prank(gateway);
        vm.expectRevert(abi.encodeWithSelector(ExhibitionManager.ArtworkNotEligible.selector, TOKEN));
        mgr.scheduleExhibition(1, SLOT, TOKEN, uint64(block.timestamp), uint64(block.timestamp + 1 days));
    }

    function test_revokedAttestationBlocksActivation() public {
        _attest();
        _schedule(1);
        vm.prank(gateway);
        mgr.revokeEligibility(TOKEN);
        vm.prank(gateway);
        vm.expectRevert(abi.encodeWithSelector(ExhibitionManager.ArtworkNotEligible.selector, TOKEN));
        mgr.activate(1);
    }

    function test_onlyAttestorCanAttest() public {
        vm.prank(stranger);
        vm.expectRevert(ExhibitionManager.NotAttestor.selector);
        mgr.attestEligibility(TOKEN, uint64(block.timestamp + 1 days));
    }

    function test_cannotAttestUnknownArtwork() public {
        vm.prank(gateway);
        vm.expectRevert(abi.encodeWithSelector(ExhibitionManager.UnknownArtwork.selector, uint256(42)));
        mgr.attestEligibility(42, uint64(block.timestamp + 1 days));
    }

    function test_slotCannotHoldTwoExhibitionsAtOnce() public {
        _attest();
        _schedule(1);
        vm.prank(gateway);
        vm.expectRevert(abi.encodeWithSelector(ExhibitionManager.SlotNotAvailable.selector, SLOT));
        mgr.scheduleExhibition(2, SLOT, TOKEN, uint64(block.timestamp), uint64(block.timestamp + 1 days));
    }

    function test_inactiveSlotRejected() public {
        _attest();
        vm.prank(gateway);
        walls.setSlotActive(SLOT, false);
        vm.prank(gateway);
        vm.expectRevert(abi.encodeWithSelector(ExhibitionManager.SlotNotAvailable.selector, SLOT));
        mgr.scheduleExhibition(1, SLOT, TOKEN, uint64(block.timestamp), uint64(block.timestamp + 1 days));
    }

    function test_badWindowRejected() public {
        _attest();
        uint64 t = uint64(block.timestamp + 100);
        vm.prank(gateway);
        vm.expectRevert(abi.encodeWithSelector(ExhibitionManager.BadWindow.selector, t, t));
        mgr.scheduleExhibition(1, SLOT, TOKEN, t, t);
    }

    function test_lifecycleAndSlotRelease() public {
        _attest();
        _schedule(1);
        vm.startPrank(gateway);
        mgr.activate(1);
        assertEq(uint8(mgr.getExhibition(1).status), uint8(ExhibitionManager.Status.Active));
        mgr.end(1);
        vm.stopPrank();

        assertEq(uint8(mgr.getExhibition(1).status), uint8(ExhibitionManager.Status.Ended));
        assertEq(mgr.activeExhibitionOfSlot(SLOT), 0, "slot not released");

        // Slot is reusable; the old record still resolves (rule 30).
        _schedule(2);
        assertEq(mgr.getExhibition(1).artworkTokenId, TOKEN);
        assertEq(walls.getSlot(SLOT).exhibitionCount, 2);
    }

    function test_cannotEndTwice() public {
        _attest();
        _schedule(1);
        vm.startPrank(gateway);
        mgr.end(1);
        vm.expectRevert(
            abi.encodeWithSelector(
                ExhibitionManager.IllegalTransition.selector,
                ExhibitionManager.Status.Ended,
                ExhibitionManager.Status.Ended
            )
        );
        mgr.end(1);
        vm.stopPrank();
    }

    function test_cancelReleasesSlotAndKeepsRecord() public {
        _attest();
        _schedule(1);
        vm.prank(gateway);
        mgr.cancel(1);
        assertEq(uint8(mgr.getExhibition(1).status), uint8(ExhibitionManager.Status.Cancelled));
        assertEq(mgr.activeExhibitionOfSlot(SLOT), 0);
    }

    function test_duplicateExhibitionIdRejected() public {
        _attest();
        _schedule(1);
        vm.prank(gateway);
        mgr.end(1);
        vm.prank(gateway);
        vm.expectRevert(abi.encodeWithSelector(ExhibitionManager.ExhibitionAlreadyExists.selector, uint256(1)));
        mgr.scheduleExhibition(1, SLOT, TOKEN, uint64(block.timestamp), uint64(block.timestamp + 1 days));
    }

    function test_onlyOperatorCanSchedule() public {
        _attest();
        vm.prank(stranger);
        vm.expectRevert(ArtwallUpgradeable.NotOperator.selector);
        mgr.scheduleExhibition(1, SLOT, TOKEN, uint64(block.timestamp), uint64(block.timestamp + 1 days));
    }

    /// One attestation cannot outlive the on-chain ceiling, so a bad write or
    /// a leaked attestor key cannot mark an artwork eligible for decades.
    function test_attestationCappedAtMaxTtl() public {
        uint64 maxUntil = uint64(block.timestamp) + mgr.MAX_ATTESTATION_TTL();
        vm.prank(gateway);
        mgr.attestEligibility(TOKEN, maxUntil);
        assertEq(mgr.eligibleUntil(TOKEN), maxUntil);

        vm.prank(gateway);
        vm.expectRevert(abi.encodeWithSelector(ExhibitionManager.AttestationTooLong.selector, maxUntil + 1, maxUntil));
        mgr.attestEligibility(TOKEN, maxUntil + 1);
    }

    /// A closed window cannot be hung; the gateway ends or cancels it instead.
    function test_cannotActivateAfterWindowCloses() public {
        vm.prank(gateway);
        mgr.attestEligibility(TOKEN, uint64(block.timestamp + 60 days));
        _schedule(1); // 7-day window
        uint64 endAt = mgr.getExhibition(1).endAt;
        vm.warp(endAt);
        vm.prank(gateway);
        vm.expectRevert(abi.encodeWithSelector(ExhibitionManager.WindowOver.selector, uint256(1), endAt));
        mgr.activate(1);

        vm.prank(gateway);
        mgr.cancel(1);
        assertEq(mgr.activeExhibitionOfSlot(SLOT), 0);
    }

    function test_pauseBlocksScheduling() public {
        _attest();
        vm.prank(admin);
        mgr.pause();
        vm.prank(gateway);
        vm.expectRevert();
        mgr.scheduleExhibition(1, SLOT, TOKEN, uint64(block.timestamp), uint64(block.timestamp + 1 days));
    }

    function test_onlyAttestorCanRevoke() public {
        _attest();
        vm.prank(stranger);
        vm.expectRevert(ExhibitionManager.NotAttestor.selector);
        mgr.revokeEligibility(TOKEN);
        assertTrue(mgr.isEligible(TOKEN));
    }

    /// The gateway's own key cannot bump the wall counter outside scheduling.
    function test_gatewayCannotBumpWallCounterDirectly() public {
        vm.prank(gateway);
        vm.expectRevert(WallRegistry.NotRecorder.selector);
        walls.recordExhibition(SLOT);
    }

    /// Rule 23 / §0: one artwork cannot be booked on two slots at once.
    function test_artworkCannotBeDoubleBooked() public {
        uint256 slot2 = 2;
        vm.prank(gateway);
        walls.registerSlot(slot2, VENUE, venueHost, 1000, 800, 1000);
        _attest();
        _schedule(1);
        assertEq(mgr.activeExhibitionOfArtwork(TOKEN), 1);

        vm.prank(gateway);
        vm.expectRevert(abi.encodeWithSelector(ExhibitionManager.ArtworkAlreadyExhibiting.selector, TOKEN, uint256(1)));
        mgr.scheduleExhibition(2, slot2, TOKEN, uint64(block.timestamp), uint64(block.timestamp + 1 days));

        // Once the first exhibition is closed the artwork is free again.
        vm.prank(gateway);
        mgr.cancel(1);
        assertEq(mgr.activeExhibitionOfArtwork(TOKEN), 0);
        vm.prank(gateway);
        mgr.scheduleExhibition(2, slot2, TOKEN, uint64(block.timestamp), uint64(block.timestamp + 1 days));
        assertEq(mgr.activeExhibitionOfArtwork(TOKEN), 2);
    }

    /// Ending a window that has not started would write endAt < startAt; the
    /// contract makes the gateway cancel it instead.
    function test_cannotEndBeforeStart() public {
        _attest();
        uint64 startAt = uint64(block.timestamp + 3 days);
        vm.prank(gateway);
        mgr.scheduleExhibition(1, SLOT, TOKEN, startAt, startAt + 7 days);
        vm.prank(gateway);
        vm.expectRevert(abi.encodeWithSelector(ExhibitionManager.NotStartedUseCancel.selector, uint256(1), startAt));
        mgr.end(1);

        vm.prank(gateway);
        mgr.cancel(1);
        ExhibitionManager.Exhibition memory e = mgr.getExhibition(1);
        assertEq(uint8(e.status), uint8(ExhibitionManager.Status.Cancelled));
        assertEq(e.endAt, startAt + 7 days, "cancel leaves the planned window untouched");
    }

    /// §118: exhibition writes count against the daily cap.
    function test_exhibitionWritesAreRateLimited() public {
        vm.prank(admin);
        mgr.setDailyWriteCap(2);
        vm.prank(gateway);
        mgr.attestEligibility(TOKEN, uint64(block.timestamp + 30 days)); // 1
        _schedule(1); // 2
        vm.prank(gateway);
        vm.expectRevert(abi.encodeWithSelector(ArtwallUpgradeable.DailyWriteCapReached.selector, uint256(2)));
        mgr.activate(1);

        vm.warp(block.timestamp + 1 days); // new UTC day, fresh budget
        vm.prank(gateway);
        mgr.cancel(1);
    }

    /// Rule 30: an exhibition cannot be hung before its window, so its record
    /// never says Active early. Once the window opens, activate and end both work.
    function test_activateBeforeStartReverts_thenWorksAtStart() public {
        _attest();
        uint64 startAt = uint64(block.timestamp + 2 days);
        vm.prank(gateway);
        mgr.scheduleExhibition(1, SLOT, TOKEN, startAt, startAt + 7 days);

        vm.prank(gateway);
        vm.expectRevert(abi.encodeWithSelector(ExhibitionManager.NotStarted.selector, uint256(1), startAt));
        mgr.activate(1);

        vm.warp(startAt);
        vm.startPrank(gateway);
        mgr.activate(1);
        vm.warp(startAt + 1 days);
        mgr.end(1);
        vm.stopPrank();
        ExhibitionManager.Exhibition memory e = mgr.getExhibition(1);
        assertEq(uint8(e.status), uint8(ExhibitionManager.Status.Ended));
        assertEq(e.endAt, startAt + 1 days);
    }

    /// A window that has already closed is refused, so it cannot block the
    /// slot and the artwork for an exhibition that can never run.
    function test_scheduleRejectsWindowAlreadyOver() public {
        _attest();
        vm.warp(block.timestamp + 10 days);
        uint64 startAt = uint64(block.timestamp - 5 days);
        uint64 endAt = uint64(block.timestamp);
        vm.prank(gateway);
        vm.expectRevert(abi.encodeWithSelector(ExhibitionManager.BadWindow.selector, startAt, endAt));
        mgr.scheduleExhibition(1, SLOT, TOKEN, startAt, endAt);
        assertEq(mgr.activeExhibitionOfSlot(SLOT), 0);
        assertEq(mgr.activeExhibitionOfArtwork(TOKEN), 0);
    }
}
