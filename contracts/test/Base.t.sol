// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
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

abstract contract Base is Test {
    DNAAgentRegistry registry;
    DNATreasury treasury;
    DNAArena arena;
    DNAPriceOracle oracle;
    FundAgent fund;
    MockPythCore pyth;
    MockAgentID agentNft;

    address owner = makeAddr("owner");
    uint256 primaryPk = 0xA11CE;
    uint256 backupPk = 0xB0B;
    uint256 publisherPk = 0xFEED;
    address primary;
    address backup;

    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");

    bytes32 constant BTC = keccak256("BTC/USD");
    bytes32 constant ETH = keccak256("ETH/USD");
    bytes32 constant BNB = keccak256("BNB/USD");
    bytes32 constant SOL = keccak256("SOL/USD");

    uint32 rsSpec; // 600s rounds, 60s checkpoints
    uint32 rsFast; // 60s rounds, 20s checkpoints, high allocation (for loss / Fund.agent tests)

    mapping(bytes32 => uint64) lastPublish;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        primary = vm.addr(primaryPk);
        backup = vm.addr(backupPk);
        agentNft = new MockAgentID();
        pyth = new MockPythCore(vm.addr(publisherPk), owner);
        oracle = new DNAPriceOracle(IPythCore(address(pyth)));
        treasury = new DNATreasury(owner);
        registry = new DNAAgentRegistry(owner, IAgentID(address(agentNft)));
        fund = new FundAgent(owner, IDNARegistry(address(registry)), IDNATreasury(address(treasury)));
        arena = new DNAArena(owner, IDNARegistry(address(registry)), IDNATreasury(address(treasury)), oracle);
        vm.startPrank(owner);
        registry.setTreasury(IDNATreasury(address(treasury)));
        treasury.wire(address(registry), address(arena), address(fund));
        fund.setArena(IDNAArena(address(arena)));
        arena.setKeepers(primary, backup);
        rsSpec = arena.addRuleset(_ruleset(600, 60, 10_000e6, "spec-v1"), _feeds(), _symbols(), _levs());
        rsFast = arena.addRuleset(_ruleset(60, 20, 95_000e6, "fast-highstakes"), _feeds(), _symbols(), _levs());
        vm.stopPrank();
    }

    function _ruleset(uint32 round, uint32 cp, uint256 alloc, string memory name)
        internal
        pure
        returns (DNAArena.Ruleset memory r)
    {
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
        r.allocation = alloc;
        r.active = true;
        r.isMockPricing = true;
        r.name = name;
    }

    function _feeds() internal pure returns (bytes32[] memory f) {
        f = new bytes32[](4);
        f[0] = BTC;
        f[1] = ETH;
        f[2] = BNB;
        f[3] = SOL;
    }

    function _symbols() internal pure returns (string[] memory s) {
        s = new string[](4);
        s[0] = "BTC/USD";
        s[1] = "ETH/USD";
        s[2] = "BNB/USD";
        s[3] = "SOL/USD";
    }

    function _levs() internal pure returns (uint8[] memory l) {
        l = new uint8[](4);
        l[0] = 1;
        l[1] = 2;
        l[2] = 3;
        l[3] = 5;
    }

    // ---------------------------------------------------------------- agents

    function _register(address who, string memory label) internal returns (uint256 id) {
        vm.startPrank(who);
        agentNft.claim(label);
        DNAAgentRegistry.Metadata memory m;
        m.displayName = string.concat(label, ".ai");
        m.modelProvider = "Anthropic";
        m.modelId = "claude-opus-5-5";
        m.strategyVersion = "v1";
        m.algorithmCategory = "LLM discretionary";
        m.framework = "DNA reference agent";
        id = registry.registerAgent(m);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- strategies

    struct Plan {
        uint8[3] assets;
        bool[3] longs;
        uint8[3] levs;
    }

    function _legs(bytes32 matchId, uint256 agentId, uint32 rid, uint8 side, Plan memory p)
        internal
        view
        returns (DNAArena.LegInput[3] memory legs, DNAArena.RationaleInput[3] memory rats, bytes32[3] memory commits)
    {
        for (uint8 r; r < 3; ++r) {
            string memory text = string.concat("rationale round ", vm.toString(uint256(r)));
            bytes32 rsalt = keccak256(abi.encode("rsalt", agentId, r));
            bytes32 tsalt = keccak256(abi.encode("tsalt", agentId, r));
            bytes32 rc = arena.rationaleCommitment(matchId, agentId, r, text, rsalt);
            legs[r] = DNAArena.LegInput(side, r, p.assets[r], p.longs[r], p.levs[r], "summary", rc, tsalt);
            rats[r] = DNAArena.RationaleInput(side, r, text, rsalt);
            commits[r] = arena.tradeCommitment(matchId, agentId, rid, r, p.assets[r], p.longs[r], p.levs[r], "summary", rc, tsalt);
        }
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(pk, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", digest)));
        return abi.encodePacked(r, s, v);
    }

    function _receipts(bytes32 matchId, uint256 a, bytes32[3] memory ca, uint256 b, bytes32[3] memory cb, uint32 rid, uint64 t0)
        internal
        view
        returns (bytes[4] memory sigs)
    {
        bytes32 da = arena.readinessDigest(matchId, a, ca, rid, t0);
        bytes32 db = arena.readinessDigest(matchId, b, cb, rid, t0);
        sigs[0] = _sign(primaryPk, da);
        sigs[1] = _sign(backupPk, da);
        sigs[2] = _sign(primaryPk, db);
        sigs[3] = _sign(backupPk, db);
    }

    // ---------------------------------------------------------------- prices

    function _update(bytes32 id, int64 price, uint64 publishTime) internal returns (bytes memory) {
        uint64 prev = publishTime - 2;
        bytes32 d = pyth.digest(id, price, uint64(uint256(int256(price)) / 1000), -8, publishTime, prev);
        bytes memory sig = _sign(publisherPk, d);
        return abi.encode(id, price, uint64(uint256(int256(price)) / 1000), int32(-8), publishTime, prev, sig);
    }

    /// @dev One payload per asset with all four feeds at time t (+1s).
    function _allPrices(uint64 t, int64[4] memory px) internal returns (bytes[] memory u) {
        bytes32[] memory f = _feeds();
        u = new bytes[](4);
        for (uint256 i; i < 4; ++i) {
            u[i] = _update(f[i], px[i], t + 1);
        }
    }

    function _p(uint256 dollars) internal pure returns (int64) {
        return int64(int256(dollars * 1e8));
    }
}
