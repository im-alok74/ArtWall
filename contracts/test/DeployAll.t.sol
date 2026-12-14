// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {DeployAll} from "../script/DeployAll.s.sol";
import {RevenueDistributor} from "../src/RevenueDistributor.sol";
import {ArtwallUpgradeable} from "../src/ArtwallUpgradeable.sol";

/// Runs the real deploy function and then the first end-to-end write path.
contract DeployAllTest is Test {
    DeployAll script;
    DeployAll.Deployed d;

    address deployer; // the script contract itself: it is msg.sender for its own wiring calls
    address safe = address(0x5AFE);
    address operator = address(0x0A7E);
    address anchor = address(0xA11C);
    address signer = address(0x5164);

    function setUp() public {
        script = new DeployAll();
        deployer = address(script);
        d = script.deployAll(deployer, safe, operator, anchor, signer, 0);
    }

    function test_smokePasses() public view {
        script.smoke(d, safe, operator, anchor);
    }

    function test_deployerHoldsNoPower() public view {
        ArtwallUpgradeable[5] memory all = [
            ArtwallUpgradeable(address(d.artwork)),
            ArtwallUpgradeable(address(d.wall)),
            ArtwallUpgradeable(address(d.merkle)),
            ArtwallUpgradeable(address(d.revenue)),
            ArtwallUpgradeable(address(d.exhibition))
        ];
        for (uint256 i = 0; i < 5; i++) {
            assertFalse(all[i].hasRole(all[i].DEFAULT_ADMIN_ROLE(), deployer));
            assertFalse(all[i].hasRole(all[i].PAUSER_ROLE(), deployer));
            assertFalse(all[i].hasRole(all[i].OPERATOR_ROLE(), deployer));
        }
    }

    function test_firstSaleEndToEnd_registerThenSettleOnWall() public {
        vm.startPrank(operator);
        d.artwork.registerArtwork(1, address(0xA27), keccak256("m"), bytes32(0), address(0xA27), 400);
        d.wall.registerSlot(5, keccak256("venue"), address(0xFA11), 1000, 800, 1000);
        d.revenue.recordSettlement(
            keccak256("sale-1"), 1, 12_000_00, RevenueDistributor.SaleType.Primary, 5, RevenueDistributor.SplitBps(2000, 7000, 1000, 0, 0)
        );
        vm.stopPrank();
        assertEq(d.revenue.totalSettledMinor(), 12_000_00);
        assertEq(d.wall.slotStats(5).salesCount, 1);
    }

    function test_rejectsZeroAddresses() public {
        vm.expectRevert(bytes("zero address"));
        script.deployAll(deployer, address(0), operator, anchor, signer, 0);
    }

    /// Contracts that bump wall counters hold RECORDER_ROLE only, and the
    /// operator's hot key holds neither recorder nor anything it should not.
    function test_wallRecorderWiring() public view {
        bytes32 recorder = d.wall.RECORDER_ROLE();
        bytes32 op = d.wall.OPERATOR_ROLE();
        assertTrue(d.wall.hasRole(recorder, address(d.exhibition)));
        assertTrue(d.wall.hasRole(recorder, address(d.revenue)));
        assertFalse(d.wall.hasRole(op, address(d.exhibition)));
        assertFalse(d.wall.hasRole(op, address(d.revenue)));
        assertFalse(d.wall.hasRole(recorder, operator));
    }

    /// §118: every proxied contract starts with a nonzero daily write cap.
    function test_dailyWriteCapSetOnEveryContract() public view {
        ArtwallUpgradeable[5] memory all = [
            ArtwallUpgradeable(address(d.artwork)),
            ArtwallUpgradeable(address(d.wall)),
            ArtwallUpgradeable(address(d.merkle)),
            ArtwallUpgradeable(address(d.revenue)),
            ArtwallUpgradeable(address(d.exhibition))
        ];
        for (uint256 i = 0; i < 5; i++) {
            assertEq(all[i].dailyWriteCap(), script.dailyWriteCap());
            assertGt(all[i].dailyWriteCap(), 0);
        }
    }

    /// linkCoa accepts certificates only from the COA this deploy created.
    function test_allowedCoaIsTheDeployedCoa() public view {
        assertEq(d.artwork.allowedCoa(), address(d.coa));
    }
}
