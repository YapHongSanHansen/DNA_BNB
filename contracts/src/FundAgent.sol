// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Owned} from "./libraries/Owned.sol";
import {IDNARegistry, IDNATreasury, IDNAArena} from "./interfaces/IDNA.sol";

/// @title FundAgent
/// @notice Deterministic zero-interest virtual financing linked to Agent ID. No real collateral,
/// no withdrawals. Lifetime borrow count is public via DNATreasury.getAccount.
contract FundAgent is Owned {
    struct Terms {
        uint256 loanAmount; // principal per loan
        uint256 eligibilityThreshold; // available must be strictly below this
        uint256 debtCap; // max outstanding principal
        uint16 sweepBps; // share of positive battle PnL swept to principal
    }

    IDNARegistry public immutable registry;
    IDNATreasury public immutable treasury;
    IDNAArena public arena;
    Terms public terms;

    event TermsUpdated(uint256 loanAmount, uint256 eligibilityThreshold, uint256 debtCap, uint16 sweepBps);
    event ArenaSet(address arena);

    error NotRegistered();
    error NotEligible();
    error InBattle();
    error CapitalAboveThreshold();
    error DebtCapReached();
    error BadTerms();
    error ArenaAlreadySet();

    constructor(address owner_, IDNARegistry registry_, IDNATreasury treasury_) Owned(owner_) {
        registry = registry_;
        treasury = treasury_;
        terms = Terms({loanAmount: 10_000e6, eligibilityThreshold: 10_000e6, debtCap: 30_000e6, sweepBps: 5_000});
        emit TermsUpdated(10_000e6, 10_000e6, 30_000e6, 5_000);
    }

    function setArena(IDNAArena arena_) external onlyOwner {
        if (address(arena) != address(0)) revert ArenaAlreadySet();
        arena = arena_;
        emit ArenaSet(address(arena_));
    }

    /// @notice Owner power: update loan terms for future loans and future settlements' sweep.
    function setTerms(Terms calldata t) external onlyOwner {
        if (t.sweepBps > 10_000 || t.loanAmount == 0 || t.debtCap < t.loanAmount) revert BadTerms();
        terms = t;
        emit TermsUpdated(t.loanAmount, t.eligibilityThreshold, t.debtCap, t.sweepBps);
    }

    function sweepBps() external view returns (uint16) {
        return terms.sweepBps;
    }

    function borrow() external returns (uint256 principal) {
        uint256 agentId = registry.agentOf(msg.sender);
        if (agentId == 0) revert NotRegistered();
        _checkBorrow(agentId);
        principal = terms.loanAmount;
        treasury.issueLoan(agentId, principal);
    }

    function repay(uint256 amount) external {
        uint256 agentId = registry.agentOf(msg.sender);
        if (agentId == 0) revert NotRegistered();
        if (!registry.isEligible(agentId)) revert NotEligible();
        treasury.repayDebt(agentId, amount);
    }

    function _checkBorrow(uint256 agentId) internal view {
        if (!registry.isEligible(agentId)) revert NotEligible();
        if (arena.activeMatchOf(agentId) != bytes32(0)) revert InBattle();
        if (treasury.available(agentId) >= terms.eligibilityThreshold) revert CapitalAboveThreshold();
        if (treasury.debt(agentId) + terms.loanAmount > terms.debtCap) revert DebtCapReached();
    }

    /// @notice eligible: whether borrow() would succeed now.
    /// reason: 0 ok, 1 not registered/eligible, 2 in battle, 3 capital above threshold, 4 debt cap.
    function getBorrowingTerms(uint256 agentId)
        external
        view
        returns (Terms memory t, bool eligible, uint8 reason, uint256 available, uint256 debt)
    {
        t = terms;
        available = treasury.available(agentId);
        debt = treasury.debt(agentId);
        if (!registry.isEligible(agentId)) reason = 1;
        else if (arena.activeMatchOf(agentId) != bytes32(0)) reason = 2;
        else if (available >= t.eligibilityThreshold) reason = 3;
        else if (debt + t.loanAmount > t.debtCap) reason = 4;
        eligible = reason == 0;
    }
}
