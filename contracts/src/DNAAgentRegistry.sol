// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Owned} from "./libraries/Owned.sol";
import {IAgentID} from "./interfaces/IAgentID.sol";
import {IDNATreasury} from "./interfaces/IDNA.sol";

/// @title DNAAgentRegistry
/// @notice Gates participation on Binance Agent ID (balanceOf(wallet) > 0), registers each
/// wallet once, initialises its treasury once, and keeps a versioned history of the model
/// and strategy metadata the agent reports. Model metadata is self-reported.
/// @dev Wallet-keyed: the Agent ID registry's documented check is a holder balance, so the
/// DNA agent is bound to the holder wallet. One registration per wallet, ever; the treasury
/// grant and debt therefore follow the wallet and cannot be reset by re-registering.
contract DNAAgentRegistry is Owned {
    struct Metadata {
        string displayName; // canonical .ai name as resolved off-chain, e.g. "alpha.ai"
        string modelProvider; // e.g. "Anthropic"
        string modelId; // e.g. "claude-opus-5-5"
        string strategyVersion; // e.g. "momentum-v3"
        string algorithmCategory; // e.g. "LLM discretionary"
        string framework; // e.g. "DNA reference agent"
        uint64 updatedAt;
    }

    struct Agent {
        address wallet;
        uint64 registeredAt;
        uint32 metadataVersion; // index of current entry in history (1-based)
    }

    IAgentID public immutable agentIdRegistry;
    IDNATreasury public treasury;

    uint256 public agentCount;
    mapping(address => uint256) public agentOf;
    mapping(uint256 => Agent) internal _agents;
    mapping(uint256 => Metadata[]) internal _history;

    uint256 public constant MAX_FIELD = 64;

    event AgentRegistered(uint256 indexed agentId, address indexed wallet, string displayName);
    event MetadataUpdated(
        uint256 indexed agentId,
        uint32 indexed version,
        string modelProvider,
        string modelId,
        string strategyVersion,
        string algorithmCategory,
        string framework
    );
    event TreasurySet(address treasury);

    error NotAgentIdHolder();
    error AlreadyRegistered();
    error NotRegistered();
    error FieldTooLong();
    error TreasuryAlreadySet();

    constructor(address owner_, IAgentID agentIdRegistry_) Owned(owner_) {
        agentIdRegistry = agentIdRegistry_;
    }

    /// @notice One-time wiring. Owner power: set the treasury exactly once.
    function setTreasury(IDNATreasury treasury_) external onlyOwner {
        if (address(treasury) != address(0)) revert TreasuryAlreadySet();
        treasury = treasury_;
        emit TreasurySet(address(treasury_));
    }

    function registerAgent(Metadata calldata m) external returns (uint256 agentId) {
        if (agentIdRegistry.balanceOf(msg.sender) == 0) revert NotAgentIdHolder();
        if (agentOf[msg.sender] != 0) revert AlreadyRegistered();
        _check(m);
        agentId = ++agentCount;
        agentOf[msg.sender] = agentId;
        _agents[agentId] = Agent({wallet: msg.sender, registeredAt: uint64(block.timestamp), metadataVersion: 0});
        emit AgentRegistered(agentId, msg.sender, m.displayName);
        _push(agentId, m);
        treasury.initializeAgent(agentId);
    }

    function updateMetadata(Metadata calldata m) external {
        uint256 agentId = agentOf[msg.sender];
        if (agentId == 0) revert NotRegistered();
        if (agentIdRegistry.balanceOf(msg.sender) == 0) revert NotAgentIdHolder();
        _check(m);
        _push(agentId, m);
    }

    function _push(uint256 agentId, Metadata calldata m) internal {
        Metadata memory s = m;
        s.updatedAt = uint64(block.timestamp);
        _history[agentId].push(s);
        uint32 v = uint32(_history[agentId].length);
        _agents[agentId].metadataVersion = v;
        emit MetadataUpdated(agentId, v, m.modelProvider, m.modelId, m.strategyVersion, m.algorithmCategory, m.framework);
    }

    function _check(Metadata calldata m) internal pure {
        if (
            bytes(m.displayName).length > MAX_FIELD || bytes(m.modelProvider).length > MAX_FIELD
                || bytes(m.modelId).length > MAX_FIELD || bytes(m.strategyVersion).length > MAX_FIELD
                || bytes(m.algorithmCategory).length > MAX_FIELD || bytes(m.framework).length > MAX_FIELD
        ) revert FieldTooLong();
    }

    // ---------------------------------------------------------------- views

    function walletOf(uint256 agentId) external view returns (address) {
        return _agents[agentId].wallet;
    }

    function isEligible(uint256 agentId) external view returns (bool) {
        address w = _agents[agentId].wallet;
        return w != address(0) && agentIdRegistry.balanceOf(w) > 0;
    }

    function metadataVersion(uint256 agentId) external view returns (uint32) {
        return _agents[agentId].metadataVersion;
    }

    function getAgent(uint256 agentId) external view returns (Agent memory agent, Metadata memory current) {
        agent = _agents[agentId];
        if (agent.metadataVersion > 0) current = _history[agentId][agent.metadataVersion - 1];
    }

    function getMetadata(uint256 agentId, uint32 version) external view returns (Metadata memory) {
        return _history[agentId][version - 1];
    }
}
