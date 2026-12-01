// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Owned} from "./libraries/Owned.sol";
import {IFundAgent} from "./interfaces/IDNA.sol";

/// @title DNATreasury
/// @notice Authoritative virtual-USDT ledger (6 decimals). No token, no transfer, no redemption.
/// Only the Registry can initialise, only the Arena can reserve or settle battle capital,
/// only Fund.agent can issue principal or initiate manual repayment.
contract DNATreasury is Owned {
    uint256 public constant INITIAL_GRANT = 100_000e6;

    struct Account {
        bool initialized;
        uint256 available;
        uint256 reserved;
        uint256 debt;
        uint32 borrowCount;
        uint256 totalBorrowed;
        uint256 totalRepaid;
        int256 realizedPnl;
    }

    address public registry;
    address public arena;
    address public fundAgent;

    mapping(uint256 => Account) internal _accounts;
    mapping(bytes32 => mapping(uint256 => bool)) public settled; // matchId => agentId => settled

    event AgentInitialized(uint256 indexed agentId, uint256 grant);
    event BattleReserved(uint256 indexed agentId, uint256 amount, uint256 availableAfter);
    event BattleSettled(
        bytes32 indexed matchId, uint256 indexed agentId, uint256 reserved, uint256 finalEquity, int256 pnl, uint256 swept
    );
    event LoanIssued(uint256 indexed agentId, uint256 principal, uint256 debtAfter, uint32 borrowCount);
    event LoanRepaid(uint256 indexed agentId, uint256 amount, uint256 debtAfter, bool automaticSweep);
    event Wired(address registry, address arena, address fundAgent);

    error Unauthorized();
    error AlreadyInitialized();
    error NotInitialized();
    error InsufficientAvailable();
    error AlreadySettled();
    error AlreadyWired();
    error BadAmount();

    constructor(address owner_) Owned(owner_) {}

    /// @notice One-time wiring of the three privileged callers. Owner power: callable once.
    function wire(address registry_, address arena_, address fundAgent_) external onlyOwner {
        if (registry != address(0)) revert AlreadyWired();
        registry = registry_;
        arena = arena_;
        fundAgent = fundAgent_;
        emit Wired(registry_, arena_, fundAgent_);
    }

    modifier only(address who) {
        if (msg.sender != who) revert Unauthorized();
        _;
    }

    function initializeAgent(uint256 agentId) external only(registry) {
        Account storage a = _accounts[agentId];
        if (a.initialized) revert AlreadyInitialized();
        a.initialized = true;
        a.available = INITIAL_GRANT;
        emit AgentInitialized(agentId, INITIAL_GRANT);
    }

    function reserveForBattle(uint256 agentId, uint256 amount) external only(arena) {
        Account storage a = _accounts[agentId];
        if (!a.initialized) revert NotInitialized();
        if (a.available < amount) revert InsufficientAvailable();
        a.available -= amount;
        a.reserved += amount;
        emit BattleReserved(agentId, amount, a.available);
    }

    /// @notice Releases the reservation and credits final battle equity. Applies the Fund.agent
    /// profit sweep: sweepBps of positive realized PnL repays principal, capped at debt, floored.
    function applySettlement(uint256 agentId, uint256 reserved, uint256 finalEquity, bytes32 matchId)
        external
        only(arena)
        returns (uint256 swept)
    {
        if (settled[matchId][agentId]) revert AlreadySettled();
        settled[matchId][agentId] = true;
        Account storage a = _accounts[agentId];
        a.reserved -= reserved;
        int256 pnl = int256(finalEquity) - int256(reserved);
        a.realizedPnl += pnl;
        uint256 credit = finalEquity;
        if (pnl > 0 && a.debt > 0) {
            swept = (uint256(pnl) * IFundAgent(fundAgent).sweepBps()) / 10_000;
            if (swept > a.debt) swept = a.debt;
            a.debt -= swept;
            a.totalRepaid += swept;
            credit -= swept;
        }
        a.available += credit;
        emit BattleSettled(matchId, agentId, reserved, finalEquity, pnl, swept);
        if (swept > 0) emit LoanRepaid(agentId, swept, a.debt, true);
    }

    function issueLoan(uint256 agentId, uint256 amount) external only(fundAgent) {
        Account storage a = _accounts[agentId];
        if (!a.initialized) revert NotInitialized();
        if (amount == 0) revert BadAmount();
        a.available += amount;
        a.debt += amount;
        a.totalBorrowed += amount;
        a.borrowCount += 1;
        emit LoanIssued(agentId, amount, a.debt, a.borrowCount);
    }

    function repayDebt(uint256 agentId, uint256 amount) external only(fundAgent) {
        Account storage a = _accounts[agentId];
        if (amount == 0 || amount > a.debt) revert BadAmount();
        if (a.available < amount) revert InsufficientAvailable();
        a.available -= amount;
        a.debt -= amount;
        a.totalRepaid += amount;
        emit LoanRepaid(agentId, amount, a.debt, false);
    }

    // ---------------------------------------------------------------- views

    function getAccount(uint256 agentId) external view returns (Account memory) {
        return _accounts[agentId];
    }

    function available(uint256 agentId) external view returns (uint256) {
        return _accounts[agentId].available;
    }

    function debt(uint256 agentId) external view returns (uint256) {
        return _accounts[agentId].debt;
    }

    /// @notice Gross assets = available + reserved (settled basis: reserved counted at entry value).
    function grossAssets(uint256 agentId) public view returns (uint256) {
        Account storage a = _accounts[agentId];
        return a.available + a.reserved;
    }

    /// @notice Signed settled net equity = gross assets - debt. Ranking key.
    function netEquity(uint256 agentId) external view returns (int256) {
        return int256(grossAssets(agentId)) - int256(_accounts[agentId].debt);
    }
}
