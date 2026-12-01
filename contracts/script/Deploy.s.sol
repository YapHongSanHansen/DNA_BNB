// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {DNAAgentRegistry} from "../src/DNAAgentRegistry.sol";
import {DNATreasury} from "../src/DNATreasury.sol";
import {DNAArena} from "../src/DNAArena.sol";
import {DNAPriceOracle} from "../src/DNAPriceOracle.sol";
import {FundAgent} from "../src/FundAgent.sol";
import {MockPythCore} from "../src/mocks/MockPythCore.sol";
import {MockAgentID} from "../src/mocks/MockAgentID.sol";
import {IAgentID} from "../src/interfaces/IAgentID.sol";
import {IPythCore} from "../src/interfaces/IPythCore.sol";
import {IDNARegistry, IDNATreasury, IDNAArena} from "../src/interfaces/IDNA.sol";

/// @notice Deploys the full DNA stack.
/// BSC testnet (97): deploys MockAgentID + MockPythCore (no Agent ID or Pyth Core on testnet).
/// BSC mainnet (56): uses the official Agent ID registry and Pyth Core contract.
///
/// env: PRIVATE_KEY (deployer, owner, primary keeper), BACKUP_KEEPER_PRIVATE_KEY,
///      MOCK_PYTH_PUBLISHER_KEY (testnet only)
contract Deploy is Script {
    address constant AGENT_ID_MAINNET = 0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F;
    address constant PYTH_CORE_MAINNET = 0x4D7E825f80bDf85e913E0DD2A2D54927e9dE1594;

    // Pyth Core feed ids (hex ids used by Pyth Core and Hermes). Re-confirm against the Pyth
    // catalogue, historical payload access and replay before any mainnet launch.
    bytes32 constant BTC_USD = 0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43;
    bytes32 constant ETH_USD = 0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace;
    bytes32 constant BNB_USD = 0x2f95862b045670cd22bee3114c39763a4a08beeb663b145d283c31d7d1101c4f;
    bytes32 constant SOL_USD = 0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d;

    struct Out {
        address agentId;
        address pyth;
        address oracle;
        address treasury;
        address registry;
        address fund;
        address arena;
        uint32 rulesetSpec;
        uint32 rulesetDemo;
    }

    function run() external returns (Out memory o) {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(pk);
        address backup = vm.addr(vm.envUint("BACKUP_KEEPER_PRIVATE_KEY"));
        bool testnet = block.chainid != 56;

        vm.startBroadcast(pk);
        if (testnet) {
            address publisher = vm.addr(vm.envUint("MOCK_PYTH_PUBLISHER_KEY"));
            o.agentId = address(new MockAgentID());
            o.pyth = address(new MockPythCore(publisher, deployer));
        } else {
            o.agentId = AGENT_ID_MAINNET;
            o.pyth = PYTH_CORE_MAINNET;
        }
        DNAPriceOracle oracle = new DNAPriceOracle(IPythCore(o.pyth));
        DNATreasury treasury = new DNATreasury(deployer);
        DNAAgentRegistry registry = new DNAAgentRegistry(deployer, IAgentID(o.agentId));
        FundAgent fund = new FundAgent(deployer, IDNARegistry(address(registry)), IDNATreasury(address(treasury)));
        DNAArena arena =
            new DNAArena(deployer, IDNARegistry(address(registry)), IDNATreasury(address(treasury)), oracle);

        registry.setTreasury(IDNATreasury(address(treasury)));
        treasury.wire(address(registry), address(arena), address(fund));
        fund.setArena(IDNAArena(address(arena)));
        arena.setKeepers(deployer, backup);

        (bytes32[] memory feeds, string[] memory symbols) = _whitelist();
        uint8[] memory specLev = new uint8[](4);
        specLev[0] = 1;
        specLev[1] = 2;
        specLev[2] = 3;
        specLev[3] = 5;
        o.rulesetSpec = arena.addRuleset(_rules(600, 60, "spec-v1: 3x10min, 60s checkpoints", testnet), feeds, symbols, specLev);

        uint8[] memory demoLev = new uint8[](6);
        demoLev[0] = 1;
        demoLev[1] = 2;
        demoLev[2] = 3;
        demoLev[3] = 5;
        demoLev[4] = 10;
        demoLev[5] = 20;
        o.rulesetDemo =
            arena.addRuleset(_rules(120, 30, "demo-v1: 3x2min, 30s checkpoints, up to 20x", testnet), feeds, symbols, demoLev);
        vm.stopBroadcast();

        o.oracle = address(oracle);
        o.treasury = address(treasury);
        o.registry = address(registry);
        o.fund = address(fund);
        o.arena = address(arena);

        string memory k = "deployment";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "startBlock", block.number);
        vm.serializeBool(k, "mockAgentId", testnet);
        vm.serializeBool(k, "mockPyth", testnet);
        vm.serializeAddress(k, "owner", deployer);
        vm.serializeAddress(k, "primaryKeeper", deployer);
        vm.serializeAddress(k, "backupKeeper", backup);
        vm.serializeAddress(k, "agentId", o.agentId);
        vm.serializeAddress(k, "pyth", o.pyth);
        vm.serializeAddress(k, "DNAPriceOracle", o.oracle);
        vm.serializeAddress(k, "DNATreasury", o.treasury);
        vm.serializeAddress(k, "DNAAgentRegistry", o.registry);
        vm.serializeAddress(k, "FundAgent", o.fund);
        vm.serializeUint(k, "rulesetSpec", o.rulesetSpec);
        vm.serializeUint(k, "rulesetDemo", o.rulesetDemo);
        string memory json = vm.serializeAddress(k, "DNAArena", o.arena);
        vm.writeJson(json, string.concat("./deployments/", vm.toString(block.chainid), ".json"));

        console2.log("DNAArena", o.arena);
        console2.log("DNAAgentRegistry", o.registry);
        console2.log("DNATreasury", o.treasury);
        console2.log("FundAgent", o.fund);
        console2.log("DNAPriceOracle", o.oracle);
        console2.log("AgentID", o.agentId);
        console2.log("Pyth", o.pyth);
    }

    function _whitelist() internal pure returns (bytes32[] memory f, string[] memory s) {
        f = new bytes32[](4);
        s = new string[](4);
        (f[0], s[0]) = (BTC_USD, "BTC/USD");
        (f[1], s[1]) = (ETH_USD, "ETH/USD");
        (f[2], s[2]) = (BNB_USD, "BNB/USD");
        (f[3], s[3]) = (SOL_USD, "SOL/USD");
    }

    function _rules(uint32 round, uint32 cp, string memory name, bool mock) internal pure returns (DNAArena.Ruleset memory r) {
        r.roundDuration = round;
        r.checkpointInterval = cp;
        r.gracePeriod = 900;
        r.minLeadTime = 60;
        r.maxLeadTime = 7 days;
        r.priceWindow = 10;
        r.feeBps = 5;
        r.mmBps = 50;
        r.maxConfBps = 100;
        r.maxSummaryBytes = 140;
        r.maxRationaleBytes = 512;
        r.allocation = 10_000e6;
        r.active = true;
        r.isMockPricing = mock;
        r.name = name;
    }
}
