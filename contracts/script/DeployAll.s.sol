// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtworkRegistry} from "../src/ArtworkRegistry.sol";
import {WallRegistry} from "../src/WallRegistry.sol";
import {ExhibitionManager} from "../src/ExhibitionManager.sol";
import {RevenueDistributor} from "../src/RevenueDistributor.sol";
import {MerkleVerifier} from "../src/MerkleVerifier.sol";
import {ArtwallCOA} from "../src/ArtwallCOA.sol";
import {ArtwallUpgradeable} from "../src/ArtwallUpgradeable.sol";

/**
 * Phase 2: one-command deploy of the six upgradeable contracts + COA behind
 * ERC1967 proxies, with all cross-contract role wiring, then hand-over of
 * admin to the final admin (a Safe multisig in production).
 *
 * Env (all addresses; never private keys in files):
 *   DEPLOYER_PRIVATE_KEY   - temporary admin that does the wiring (hot, throwaway)
 *   FINAL_ADMIN_ADDRESS    - receives DEFAULT_ADMIN_ROLE + PAUSER_ROLE (Safe)
 *   OPERATOR_ADDRESS       - application gateway (OPERATOR + ATTESTOR)
 *   ANCHOR_ADDRESS         - daily Merkle-root cron key
 *   MINT_SIGNER_ADDRESS    - ArtwallCOA voucher signer
 *   MAX_SALE_VALUE_WEI     - optional, default 0 (no cap)
 *   DAILY_WRITE_CAP        - optional, default 500 operator writes per UTC day per contract
 *                            (§118 rate cap; 0 is refused so a leaked operator key is always bounded)
 *
 * Run (testnet):
 *   forge script script/DeployAll.s.sol --rpc-url $BASE_SEPOLIA_RPC_URL --broadcast --verify -vvv
 * Addresses are written to deployments/<chainid>.json.
 */
contract DeployAll is Script {
    struct Deployed {
        ArtworkRegistry artwork;
        WallRegistry wall;
        ExhibitionManager exhibition;
        RevenueDistributor revenue;
        MerkleVerifier merkle;
        ArtwallCOA coa;
    }

    /// @notice §118 rate cap applied to every proxied contract at deploy time.
    ///         The Safe can raise it later with setDailyWriteCap.
    uint256 public dailyWriteCap = 500;

    function run() external returns (Deployed memory d) {
        uint256 key = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(key);
        address finalAdmin = vm.envAddress("FINAL_ADMIN_ADDRESS");
        address operator = vm.envAddress("OPERATOR_ADDRESS");
        address anchor = vm.envAddress("ANCHOR_ADDRESS");
        address signer = vm.envAddress("MINT_SIGNER_ADDRESS");
        uint256 maxSale = vm.envOr("MAX_SALE_VALUE_WEI", uint256(0));
        dailyWriteCap = vm.envOr("DAILY_WRITE_CAP", uint256(500));

        vm.startBroadcast(key);
        d = deployAll(deployer, finalAdmin, operator, anchor, signer, maxSale);
        vm.stopBroadcast();

        smoke(d, finalAdmin, operator, anchor);
        _write(d);
    }

    /// @dev Caller context must already be `deployer` (broadcast or prank).
    function deployAll(
        address deployer,
        address finalAdmin,
        address operator,
        address anchor,
        address signer,
        uint256 maxSale
    ) public returns (Deployed memory d) {
        require(finalAdmin != address(0) && operator != address(0) && anchor != address(0), "zero address");

        // Deployer is the temporary admin so it can wire roles, then steps down.
        d.artwork = ArtworkRegistry(_proxy(address(new ArtworkRegistry()), abi.encodeCall(ArtworkRegistry.initialize, (deployer, operator))));
        d.wall = WallRegistry(_proxy(address(new WallRegistry()), abi.encodeCall(WallRegistry.initialize, (deployer, operator))));
        d.merkle = MerkleVerifier(_proxy(address(new MerkleVerifier()), abi.encodeCall(MerkleVerifier.initialize, (deployer, anchor))));
        d.revenue = RevenueDistributor(
            _proxy(address(new RevenueDistributor()), abi.encodeCall(RevenueDistributor.initialize, (deployer, operator, maxSale)))
        );
        d.exhibition = ExhibitionManager(
            _proxy(
                address(new ExhibitionManager()),
                abi.encodeCall(ExhibitionManager.initialize, (deployer, operator, address(d.wall), address(d.artwork)))
            )
        );
        d.coa = new ArtwallCOA(finalAdmin, signer); // COA is not behind a proxy; admin is final from the start

        // Wiring.
        // The two contracts that bump wall counters get RECORDER_ROLE, not
        // OPERATOR_ROLE: they can bump counters and nothing else, and the
        // operator's hot key cannot bump counters at all.
        bytes32 recorder = d.wall.RECORDER_ROLE();
        d.wall.grantRole(recorder, address(d.exhibition)); // recordExhibition
        d.wall.grantRole(recorder, address(d.revenue)); // recordSale
        d.revenue.setRegistries(address(d.artwork), address(d.wall));
        d.artwork.setMerkleVerifier(address(d.merkle));
        d.artwork.setAllowedCoa(address(d.coa));

        // §118: bound what a leaked operator key can write per day, from block one.
        require(dailyWriteCap != 0, "daily write cap must be nonzero");
        d.artwork.setDailyWriteCap(dailyWriteCap);
        d.wall.setDailyWriteCap(dailyWriteCap);
        d.merkle.setDailyWriteCap(dailyWriteCap);
        d.revenue.setDailyWriteCap(dailyWriteCap);
        d.exhibition.setDailyWriteCap(dailyWriteCap);

        // Hand-over: final admin gets admin+pauser, deployer renounces both.
        if (finalAdmin != deployer) {
            _handOver(ArtwallUpgradeable(address(d.artwork)), deployer, finalAdmin);
            _handOver(ArtwallUpgradeable(address(d.wall)), deployer, finalAdmin);
            _handOver(ArtwallUpgradeable(address(d.merkle)), deployer, finalAdmin);
            _handOver(ArtwallUpgradeable(address(d.revenue)), deployer, finalAdmin);
            _handOver(ArtwallUpgradeable(address(d.exhibition)), deployer, finalAdmin);
        }
    }

    /// @notice Post-deploy read-only check. Reverts on any mismatch.
    function smoke(Deployed memory d, address finalAdmin, address operator, address anchor) public view {
        ArtwallUpgradeable[5] memory all = [
            ArtwallUpgradeable(address(d.artwork)),
            ArtwallUpgradeable(address(d.wall)),
            ArtwallUpgradeable(address(d.merkle)),
            ArtwallUpgradeable(address(d.revenue)),
            ArtwallUpgradeable(address(d.exhibition))
        ];
        for (uint256 i = 0; i < all.length; i++) {
            require(all[i].hasRole(all[i].DEFAULT_ADMIN_ROLE(), finalAdmin), "final admin missing");
            require(all[i].hasRole(all[i].PAUSER_ROLE(), finalAdmin), "final pauser missing");
            require(!all[i].paused(), "paused after deploy");
            require(all[i].dailyWriteCap() != 0, "daily write cap not set");
        }
        require(d.artwork.hasRole(d.artwork.OPERATOR_ROLE(), operator), "operator role");
        require(d.merkle.hasRole(d.merkle.ANCHOR_ROLE(), anchor), "anchor role");
        require(d.wall.hasRole(d.wall.RECORDER_ROLE(), address(d.exhibition)), "exhibition not wall recorder");
        require(d.wall.hasRole(d.wall.RECORDER_ROLE(), address(d.revenue)), "revenue not wall recorder");
        require(!d.wall.hasRole(d.wall.RECORDER_ROLE(), operator), "operator holds wall recorder");
        require(!d.wall.hasRole(d.wall.OPERATOR_ROLE(), address(d.exhibition)), "exhibition holds wall operator");
        require(!d.wall.hasRole(d.wall.OPERATOR_ROLE(), address(d.revenue)), "revenue holds wall operator");
        require(address(d.revenue.artworkRegistry()) == address(d.artwork), "revenue->artwork");
        require(address(d.revenue.wallRegistry()) == address(d.wall), "revenue->wall");
        require(address(d.artwork.merkleVerifier()) == address(d.merkle), "artwork->merkle");
        require(d.artwork.allowedCoa() == address(d.coa), "artwork->coa");
        require(d.artwork.totalRegistered() == 0 && d.wall.totalSlots() == 0, "state not empty");
    }

    function _handOver(ArtwallUpgradeable c, address deployer, address finalAdmin) private {
        c.grantRole(c.DEFAULT_ADMIN_ROLE(), finalAdmin);
        c.grantRole(c.PAUSER_ROLE(), finalAdmin);
        c.renounceRole(c.PAUSER_ROLE(), deployer);
        c.renounceRole(c.DEFAULT_ADMIN_ROLE(), deployer);
    }

    function _proxy(address impl, bytes memory data) private returns (address) {
        return address(new ERC1967Proxy(impl, data));
    }

    function _write(Deployed memory d) private {
        string memory k = "deployed";
        vm.serializeAddress(k, "ArtworkRegistry", address(d.artwork));
        vm.serializeAddress(k, "WallRegistry", address(d.wall));
        vm.serializeAddress(k, "MerkleVerifier", address(d.merkle));
        vm.serializeAddress(k, "RevenueDistributor", address(d.revenue));
        vm.serializeAddress(k, "ExhibitionManager", address(d.exhibition));
        string memory out = vm.serializeAddress(k, "ArtwallCOA", address(d.coa));
        vm.writeJson(out, string.concat("deployments/", vm.toString(block.chainid), ".json"));
        console.log("addresses written to deployments/%s.json", block.chainid);
    }
}
