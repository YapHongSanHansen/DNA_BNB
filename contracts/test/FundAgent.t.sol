// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.t.sol";
import {DNAArena} from "../src/DNAArena.sol";
import {DNATreasury} from "../src/DNATreasury.sol";
import {FundAgent} from "../src/FundAgent.sol";
import {PaperMath} from "../src/libraries/PaperMath.sol";

contract FundAgentTest is Base {
    uint256 a;
    uint256 b;

    function setUp() public override {
        super.setUp();
        a = _register(alice, "alice");
        b = _register(bob, "bob");
    }

    /// @dev Fast ruleset battle: alice 5x long BTC and gets liquidated by a 25% crash at k=1.
    function _wipeAlice() internal returns (bytes32 id) {
        uint64 t0 = uint64(block.timestamp + 60);
        id = arena.predictMatchId(a);
        Plan memory pa;
        pa.assets = [uint8(0), 1, 2];
        pa.longs = [true, true, true];
        pa.levs = [uint8(5), 5, 5];
        Plan memory pb;
        pb.assets = [uint8(1), 2, 3];
        pb.longs = [true, true, true];
        pb.levs = [uint8(1), 1, 1];
        (DNAArena.LegInput[3] memory la, DNAArena.RationaleInput[3] memory ra, bytes32[3] memory ca) =
            _legs(id, a, rsFast, 0, pa);
        (DNAArena.LegInput[3] memory lb, DNAArena.RationaleInput[3] memory rb, bytes32[3] memory cb) =
            _legs(id, b, rsFast, 1, pb);
        vm.prank(alice);
        arena.createMatch(rsFast, t0, ca);
        vm.prank(bob);
        arena.joinMatch(id, cb);
        arena.lockMatch(id, _receipts(id, a, ca, b, cb, rsFast, t0));
        for (uint16 k; k <= 9; ++k) {
            uint64 t = t0 + uint64(k) * 20;
            vm.warp(t + 2);
            DNAArena.LegInput[] memory legs;
            if (k % 3 == 0 && k < 9) {
                legs = new DNAArena.LegInput[](2);
                legs[0] = la[k / 3];
                legs[1] = lb[k / 3];
            }
            bytes[][] memory ups = new bytes[][](1);
            int64 btc = k >= 1 ? _p(75) : _p(100);
            ups[0] = _allPrices(t, [btc, _p(100), _p(100), _p(100)]);
            arena.advance(id, legs, ups);
        }
        DNAArena.RationaleInput[] memory rs = new DNAArena.RationaleInput[](6);
        for (uint8 i; i < 3; ++i) {
            rs[i] = ra[i];
            rs[3 + i] = rb[i];
        }
        arena.settle(id, rs);
    }

    function test_borrow_requiresLowCapital() public {
        vm.expectRevert(FundAgent.CapitalAboveThreshold.selector);
        vm.prank(alice);
        fund.borrow();
    }

    function test_borrow_afterWipe_isDebtNeutral_andCapped() public {
        _wipeAlice();
        DNATreasury.Account memory acc = treasury.getAccount(a);
        assertEq(acc.available, 5_000e6);
        int256 netBefore = treasury.netEquity(a);
        vm.prank(alice);
        fund.borrow();
        acc = treasury.getAccount(a);
        assertEq(acc.available, 15_000e6);
        assertEq(acc.debt, 10_000e6);
        assertEq(acc.borrowCount, 1);
        assertEq(treasury.netEquity(a), netBefore, "borrowing preserves net equity");
        // now above threshold
        vm.expectRevert(FundAgent.CapitalAboveThreshold.selector);
        vm.prank(alice);
        fund.borrow();
        // manual repay preserves net equity
        vm.prank(alice);
        fund.repay(4_000e6);
        assertEq(treasury.netEquity(a), netBefore);
        assertEq(treasury.getAccount(a).debt, 6_000e6);
        (, bool ok, uint8 reason,,) = fund.getBorrowingTerms(a);
        assertFalse(ok, "11k available is above the 10k threshold");
        assertEq(reason, 3);
    }

    function test_debtCap() public {
        _wipeAlice();
        vm.startPrank(owner);
        fund.setTerms(FundAgent.Terms({loanAmount: 1_000e6, eligibilityThreshold: 100_000e6, debtCap: 2_000e6, sweepBps: 5_000}));
        vm.stopPrank();
        vm.startPrank(alice);
        fund.borrow();
        fund.borrow();
        vm.expectRevert(FundAgent.DebtCapReached.selector);
        fund.borrow();
        vm.stopPrank();
        assertEq(treasury.getAccount(a).borrowCount, 2);
    }

    function test_noBorrowWhileSeated() public {
        _wipeAlice();
        bytes32[3] memory c = [bytes32(uint256(1)), bytes32(uint256(2)), bytes32(uint256(3))];
        vm.prank(alice);
        fund.borrow(); // 15k available -> can take a 10k spec seat
        vm.prank(owner);
        fund.setTerms(FundAgent.Terms({loanAmount: 10_000e6, eligibilityThreshold: 100_000e6, debtCap: 30_000e6, sweepBps: 5_000}));
        vm.prank(alice);
        arena.createMatch(rsSpec, uint64(block.timestamp + 120), c);
        vm.expectRevert(FundAgent.InBattle.selector);
        vm.prank(alice);
        fund.borrow();
    }

    function test_profitSweep_specExample() public {
        // Spec: loan to an agent at zero, then the agent returns 12,000 from a 10,000 battle:
        // sweep 50% of 2,000 = 1,000 -> 11,000 assets, 9,000 debt, 2,000 net equity.
        uint256 swept;
        // Simulate directly on the ledger with the arena's authority.
        vm.startPrank(address(fund));
        treasury.issueLoan(a, 10_000e6);
        vm.stopPrank();
        // drain alice to exactly the loan: reserve 100k battle and settle at zero
        vm.startPrank(address(arena));
        treasury.reserveForBattle(a, 100_000e6);
        treasury.applySettlement(a, 100_000e6, 0, keccak256("wipe"));
        treasury.reserveForBattle(a, 10_000e6);
        swept = treasury.applySettlement(a, 10_000e6, 12_000e6, keccak256("win"));
        vm.stopPrank();
        DNATreasury.Account memory acc = treasury.getAccount(a);
        assertEq(swept, 1_000e6);
        assertEq(acc.available, 11_000e6);
        assertEq(acc.debt, 9_000e6);
        assertEq(treasury.netEquity(a), 2_000e6);
    }

    function test_settlementAppliesOnce() public {
        vm.startPrank(address(arena));
        treasury.reserveForBattle(a, 10_000e6);
        treasury.applySettlement(a, 10_000e6, 10_000e6, keccak256("m"));
        vm.expectRevert(DNATreasury.AlreadySettled.selector);
        treasury.applySettlement(a, 10_000e6, 10_000e6, keccak256("m"));
        vm.stopPrank();
    }

    function test_onlyPrivilegedCallers() public {
        vm.expectRevert(DNATreasury.Unauthorized.selector);
        treasury.issueLoan(a, 1);
        vm.expectRevert(DNATreasury.Unauthorized.selector);
        treasury.reserveForBattle(a, 1);
        vm.expectRevert(DNATreasury.Unauthorized.selector);
        treasury.initializeAgent(99);
    }
}

contract PaperMathFuzz is Base {
    function testFuzz_equityBounded(uint64 marginRaw, uint8 levIdx, bool isLong, uint64 p0Raw, uint64 pRaw) public pure {
        uint256 margin = bound(marginRaw, 1e6, 1_000_000e6);
        uint8[4] memory levs = [uint8(1), 2, 3, 5];
        uint8 lev = levs[levIdx % 4];
        uint256 p0 = bound(p0Raw, 1e4, 1e14);
        uint256 p = bound(pRaw, 1, 1e15);
        PaperMath.Eval memory e = PaperMath.evaluate(margin, lev, isLong, p0, p, 5, 50);
        if (e.liquidated) {
            assertEq(e.equity, 0);
        } else {
            assertGt(e.equity, e.threshold);
            // a short can never earn more than notional; a long's gain is bounded by price move
            if (!isLong) assertLe(e.equity, margin + margin * lev);
        }
        // fees are always charged
        assertGe(e.entryFee, (margin * lev * 5) / 10_000);
    }

    function testFuzz_unchangedPrice_onlyFees(uint64 marginRaw, uint8 levIdx, bool isLong) public pure {
        uint256 margin = bound(marginRaw, 1e6, 1_000_000e6);
        uint8[4] memory levs = [uint8(1), 2, 3, 5];
        uint8 lev = levs[levIdx % 4];
        PaperMath.Eval memory e = PaperMath.evaluate(margin, lev, isLong, 100e8, 100e8, 5, 50);
        assertEq(e.grossPnl, 0);
        assertEq(e.equity, margin - 2 * PaperMath.ceilDiv(margin * lev * 5, 10_000));
    }
}
