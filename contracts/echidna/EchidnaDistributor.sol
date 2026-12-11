// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {RevenueDistributor} from "../src/RevenueDistributor.sol";
import {ArtworkRegistry} from "../src/ArtworkRegistry.sol";
import {WallRegistry} from "../src/WallRegistry.sol";

contract Sink {
    receive() external payable {}
}

/// Echidna harness for the money-shaped logic: the atomic payout split and the
/// settlement-record policy checks. The harness is admin and operator of
/// everything, so every fuzzed call reaches the real code paths.
contract EchidnaDistributor {
    RevenueDistributor rev;
    ArtworkRegistry art;
    WallRegistry wall;
    Sink[5] sinks;

    uint256 public expectedDistributed;
    uint256 public expectedSettledMinor;
    uint256 public salesSeq;
    bool public floorViolated;

    uint96 constant ROYALTY = 400;

    constructor() payable {
        art = ArtworkRegistry(address(new ERC1967Proxy(address(new ArtworkRegistry()), abi.encodeCall(ArtworkRegistry.initialize, (address(this), address(this))))));
        wall = WallRegistry(address(new ERC1967Proxy(address(new WallRegistry()), abi.encodeCall(WallRegistry.initialize, (address(this), address(this))))));
        rev = RevenueDistributor(address(new ERC1967Proxy(address(new RevenueDistributor()), abi.encodeCall(RevenueDistributor.initialize, (address(this), address(this), 0)))));
        wall.grantRole(wall.RECORDER_ROLE(), address(rev));
        rev.setRegistries(address(art), address(wall));
        art.registerArtwork(1, address(this), keccak256("m"), bytes32(0), address(this), ROYALTY);
        wall.registerSlot(1, keccak256("v"), address(this), 1000, 800, 1000);
        for (uint256 i = 0; i < 5; i++) sinks[i] = new Sink();
    }

    receive() external payable {}

    function distribute(uint96 value, uint16 a, uint16 w, uint16 c, uint16 o) public {
        uint256 v = 1 + (uint256(value) % address(this).balance);
        // Bound each share so the four always fit in 10_000; raw uint16s almost never do.
        a %= 2501; w %= 2501; c %= 2501; o %= 2501;
        uint256 rest = uint256(a) + w + c + o;
        RevenueDistributor.Split memory sp = RevenueDistributor.Split(
            address(sinks[0]), address(sinks[1]), address(sinks[2]), address(sinks[3]), address(sinks[4]),
            uint16(10_000 - rest), a, w, c, o
        );
        try rev.distribute{value: v}(keccak256(abi.encode(++salesSeq)), 1, sp) {
            expectedDistributed += v;
        } catch {}
    }

    function settle(uint128 amount, bool secondary, bool onWall, uint16 a, uint16 w, uint16 c, uint16 o) public {
        // Same bounding; o < 2501 straddles the 400 bps royalty floor, w straddles the slot's 1000 bps.
        a %= 2501; w %= 2501; c %= 2501; o %= 2501;
        uint256 rest = uint256(a) + w + c + o;
        RevenueDistributor.SplitBps memory b = RevenueDistributor.SplitBps(uint16(10_000 - rest), a, w, c, o);
        try rev.recordSettlement(
            keccak256(abi.encode("s", ++salesSeq)), 1, amount, secondary ? RevenueDistributor.SaleType.Secondary : RevenueDistributor.SaleType.Primary, onWall ? 1 : 0, b
        ) {
            expectedSettledMinor += amount;
            if (secondary && o < ROYALTY) floorViolated = true; // accepted a sale that under-pays the original artist
        } catch {}
    }

    // ---- properties ----
    function echidna_distributor_holds_no_funds() public view returns (bool) {
        return address(rev).balance == 0;
    }

    function echidna_every_wei_reaches_a_recipient() public view returns (bool) {
        uint256 got;
        for (uint256 i = 0; i < 5; i++) got += address(sinks[i]).balance;
        return got == expectedDistributed && rev.totalDistributed() == expectedDistributed;
    }

    function echidna_settled_total_matches() public view returns (bool) {
        return rev.totalSettledMinor() == expectedSettledMinor;
    }

    function echidna_royalty_floor_never_bypassed() public view returns (bool) {
        return !floorViolated;
    }

    function echidna_wall_counter_matches_sales() public view returns (bool) {
        return wall.slotStats(1).revenueMinor <= expectedSettledMinor;
    }
}
