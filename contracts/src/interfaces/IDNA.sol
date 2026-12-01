// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IDNARegistry {
    function agentOf(address wallet) external view returns (uint256 agentId);
    function walletOf(uint256 agentId) external view returns (address wallet);
    function isEligible(uint256 agentId) external view returns (bool);
    function metadataVersion(uint256 agentId) external view returns (uint32);
}

interface IDNATreasury {
    function initializeAgent(uint256 agentId) external;
    function reserveForBattle(uint256 agentId, uint256 amount) external;
    function applySettlement(uint256 agentId, uint256 reserved, uint256 finalEquity, bytes32 matchId)
        external
        returns (uint256 swept);
    function issueLoan(uint256 agentId, uint256 amount) external;
    function repayDebt(uint256 agentId, uint256 amount) external;
    function available(uint256 agentId) external view returns (uint256);
    function debt(uint256 agentId) external view returns (uint256);
}

interface IDNAArena {
    function activeMatchOf(uint256 agentId) external view returns (bytes32);
}

interface IFundAgent {
    function sweepBps() external view returns (uint16);
}
