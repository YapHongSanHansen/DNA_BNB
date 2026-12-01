// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Base} from "./Base.t.sol";
import {DNAArena} from "../src/DNAArena.sol";
import {DNATreasury} from "../src/DNATreasury.sol";
import {DNAAgentRegistry} from "../src/DNAAgentRegistry.sol";
import {PaperMath} from "../src/libraries/PaperMath.sol";

contract ArenaTest is Base {
    uint256 a;
    uint256 b;

    function setUp() public override {
        super.setUp();
        a = _register(alice, "alice");
        b = _register(bob, "bob");
    }

    struct Battle {
        bytes32 id;
        uint64 t0;
        uint32 rid;
        DNAArena.LegInput[3] la;
        DNAArena.LegInput[3] lb;
        DNAArena.RationaleInput[3] ra;
        DNAArena.RationaleInput[3] rb;
    }

    function _setupBattle(uint32 rid, Plan memory pa, Plan memory pb) internal returns (Battle memory bt) {
        bt.rid = rid;
        bt.t0 = uint64(block.timestamp + 120);
        bt.id = arena.predictMatchId(a);
        bytes32[3] memory ca;
        bytes32[3] memory cb;
        (bt.la, bt.ra, ca) = _legs(bt.id, a, rid, 0, pa);
        (bt.lb, bt.rb, cb) = _legs(bt.id, b, rid, 1, pb);
        vm.prank(alice);
        assertEq(arena.createMatch(rid, bt.t0, ca), bt.id);
        vm.prank(bob);
        arena.joinMatch(bt.id, cb);
        arena.lockMatch(bt.id, _receipts(bt.id, a, ca, b, cb, rid, bt.t0));
    }

    function _plan(uint8 a0, uint8 a1, uint8 a2, bool l, uint8 lev) internal pure returns (Plan memory p) {
        p.assets = [a0, a1, a2];
        p.longs = [l, l, l];
        p.levs = [lev, lev, lev];
    }

    function _revealRound(Battle memory bt, uint8 r) internal pure returns (DNAArena.LegInput[] memory legs) {
        legs = new DNAArena.LegInput[](2);
        legs[0] = bt.la[r];
        legs[1] = bt.lb[r];
    }

    /// @dev Runs every checkpoint with the given per-checkpoint price function.
    function _runAll(Battle memory bt, function(uint16) internal returns (int64[4] memory) priceAt) internal {
        (DNAArena.Ruleset memory r,,,) = arena.getRuleset(bt.rid);
        uint16 perRound = uint16(r.roundDuration / r.checkpointInterval);
        for (uint16 k; k <= 3 * perRound; ++k) {
            uint64 t = bt.t0 + uint64(k) * r.checkpointInterval;
            vm.warp(t + 2);
            DNAArena.LegInput[] memory legs;
            if (k % perRound == 0 && k < 3 * perRound) legs = _revealRound(bt, uint8(k / perRound));
            bytes[][] memory ups = new bytes[][](1);
            ups[0] = _allPrices(t, priceAt(k));
            arena.advance(bt.id, legs, ups);
        }
    }

    function _rats(Battle memory bt) internal pure returns (DNAArena.RationaleInput[] memory rs) {
        rs = new DNAArena.RationaleInput[](6);
        for (uint8 i; i < 3; ++i) {
            rs[i] = bt.ra[i];
            rs[3 + i] = bt.rb[i];
        }
    }

    // ------------------------------------------------------------ price paths

    function _flat(uint16) internal pure returns (int64[4] memory px) {
        px = [_p(100), _p(100), _p(100), _p(100)];
    }

    /// Every asset rises 1% per checkpoint (compounded linear per round from the entry).
    function _upTrend(uint16 k) internal pure returns (int64[4] memory px) {
        int64 v = int64(int256(100e8 + uint256(k) * 1e8));
        px = [v, v, v, v];
    }

    // ------------------------------------------------------------ tests

    function test_registration_grantsOnce() public {
        DNATreasury.Account memory acc = treasury.getAccount(a);
        assertEq(acc.available, 100_000e6);
        vm.expectRevert(DNAAgentRegistry.AlreadyRegistered.selector);
        vm.prank(alice);
        registry.registerAgent(_meta());
    }

    function test_registration_requiresAgentId() public {
        vm.expectRevert(DNAAgentRegistry.NotAgentIdHolder.selector);
        vm.prank(carol);
        registry.registerAgent(_meta());
    }

    function _meta() internal pure returns (DNAAgentRegistry.Metadata memory m) {
        m.displayName = "x.ai";
        m.modelId = "m";
    }

    function test_fullBattle_flatPrices_feesOnly_draw() public {
        Battle memory bt = _setupBattle(rsSpec, _plan(0, 1, 2, true, 2), _plan(0, 1, 2, false, 2));
        assertEq(treasury.getAccount(a).available, 90_000e6);
        assertEq(treasury.getAccount(a).reserved, 10_000e6);
        _runAll(bt, _flat);
        arena.settle(bt.id, _rats(bt));
        DNAArena.Match memory m = arena.getMatch(bt.id);
        assertEq(uint8(m.status), uint8(DNAArena.Status.Settled));
        assertEq(m.outcome, 3, "draw");
        // each round costs 2 x 5bps on 2x notional = 20 bps of margin
        uint256 e = 10_000e6;
        for (uint256 i; i < 3; ++i) {
            e = e - PaperMath.ceilDiv(e * 2 * 5, 10_000) * 2;
        }
        assertEq(m.sides[0].balance, e);
        assertEq(m.sides[1].balance, e);
        assertEq(treasury.getAccount(a).available, 90_000e6 + e);
        assertEq(arena.activeMatchOf(a), bytes32(0));
        assertEq(arena.getStats(a).draws, 1);
    }

    function test_fullBattle_trend_longBeatsShort_andCompounds() public {
        Battle memory bt = _setupBattle(rsSpec, _plan(0, 1, 3, true, 1), _plan(1, 2, 3, false, 1));
        _runAll(bt, _upTrend);
        arena.settle(bt.id, _rats(bt));
        DNAArena.Match memory m = arena.getMatch(bt.id);
        assertEq(m.outcome, 1);
        assertGt(m.sides[0].balance, 10_000e6);
        assertLt(m.sides[1].balance, 10_000e6);
        DNAArena.Stats memory sa = arena.getStats(a);
        assertEq(sa.wins, 1);
        assertEq(arena.getStats(b).losses, 1);
        // Round 1: long BTC 1x from 100 to 110 → +10% minus fees.
        uint256 e1 = _round(10_000e6, 1, true, 100e8, 110e8);
        uint256 e2 = _round(e1, 1, true, 110e8, 120e8);
        uint256 e3 = _round(e2, 1, true, 120e8, 130e8);
        assertEq(m.sides[0].balance, e3);
    }

    function _round(uint256 margin, uint8 lev, bool isLong, uint256 p0, uint256 p1) internal pure returns (uint256) {
        return PaperMath.evaluate(margin, lev, isLong, p0, p1, 5, 50).equity;
    }

    function test_specLiquidationExample() public pure {
        PaperMath.Eval memory e = PaperMath.evaluate(10_000e6, 5, true, 100e8, 80.4e8, 5, 50);
        assertEq(e.entryFee, 25e6);
        assertEq(e.exitFee, 20.1e6);
        assertEq(e.markNotional, 40_200e6);
        assertEq(e.threshold, 201e6);
        assertEq(e.grossPnl, -9_800e6);
        assertTrue(e.liquidated);
    }

    function _crash(uint16 k) internal pure returns (int64[4] memory px) {
        // BTC drops 25% at checkpoint 5 and stays there; others flat.
        int64 btc = k >= 5 ? _p(75) : _p(100);
        px = [btc, _p(100), _p(100), _p(100)];
    }

    function test_liquidation_zeroesSide_otherContinues() public {
        Battle memory bt = _setupBattle(rsSpec, _plan(0, 1, 2, true, 5), _plan(1, 2, 3, true, 1));
        _runAll(bt, _crash);
        arena.settle(bt.id, _rats(bt));
        DNAArena.Match memory m = arena.getMatch(bt.id);
        assertTrue(m.sides[0].liquidated);
        assertEq(m.sides[0].balance, 0);
        assertEq(m.outcome, 2);
        assertEq(arena.getStats(a).liquidations, 1);
        // liquidation cannot touch treasury outside the battle
        assertEq(treasury.getAccount(a).available, 90_000e6);
    }

    function test_reveal_mismatchRejected_andTooEarly() public {
        Battle memory bt = _setupBattle(rsSpec, _plan(0, 1, 2, true, 2), _plan(1, 2, 3, true, 2));
        DNAArena.LegInput[] memory legs = new DNAArena.LegInput[](1);
        legs[0] = bt.la[1];
        vm.warp(bt.t0 + 1);
        vm.expectRevert(DNAArena.TooEarly.selector);
        arena.revealLegs(bt.id, legs);
        legs[0] = bt.la[0];
        legs[0].leverage = 5; // tampered
        vm.expectRevert(DNAArena.BadCommitment.selector);
        arena.revealLegs(bt.id, legs);
    }

    function test_duplicateAssetLeg_staysFlat() public {
        Battle memory bt = _setupBattle(rsSpec, _plan(0, 0, 2, true, 1), _plan(1, 2, 3, true, 1));
        _runAll(bt, _upTrend);
        assertFalse(arena.getLeg(bt.id, 0, 1).valid);
    }

    function test_lock_badReceiptRejected() public {
        uint64 t0 = uint64(block.timestamp + 120);
        bytes32 id = arena.predictMatchId(a);
        (,, bytes32[3] memory ca) = _legs(id, a, rsSpec, 0, _plan(0, 1, 2, true, 1));
        (,, bytes32[3] memory cb) = _legs(id, b, rsSpec, 1, _plan(0, 1, 2, true, 1));
        vm.prank(alice);
        arena.createMatch(rsSpec, t0, ca);
        vm.prank(bob);
        arena.joinMatch(id, cb);
        bytes[4] memory sigs = _receipts(id, a, ca, b, cb, rsSpec, t0);
        sigs[1] = sigs[0]; // primary signed twice, backup missing
        vm.expectRevert(DNAArena.BadReceipt.selector);
        arena.lockMatch(id, sigs);
    }

    function test_oneSeatPerAgent() public {
        bytes32[3] memory c = [bytes32(uint256(1)), bytes32(uint256(2)), bytes32(uint256(3))];
        vm.prank(alice);
        arena.createMatch(rsSpec, uint64(block.timestamp + 120), c);
        vm.expectRevert(DNAArena.SeatTaken.selector);
        vm.prank(alice);
        arena.createMatch(rsSpec, uint64(block.timestamp + 120), c);
    }

    function test_pendingExpires_andCancel() public {
        bytes32[3] memory c = [bytes32(uint256(1)), bytes32(uint256(2)), bytes32(uint256(3))];
        vm.prank(alice);
        bytes32 id = arena.createMatch(rsSpec, uint64(block.timestamp + 120), c);
        vm.expectRevert(DNAArena.TooEarly.selector);
        arena.finalizeExpired(id);
        uint256 later = vm.getBlockTimestamp() + 121;
        vm.warp(later);
        arena.finalizeExpired(id);
        assertEq(uint8(arena.getMatch(id).status), uint8(DNAArena.Status.Expired));
        assertEq(arena.activeMatchOf(a), bytes32(0));
        vm.prank(alice);
        bytes32 id2 = arena.createMatch(rsSpec, uint64(later + 120), c);
        vm.prank(alice);
        arena.leaveMatch(id2);
        assertEq(uint8(arena.getMatch(id2).status), uint8(DNAArena.Status.Cancelled));
    }

    function test_settle_requiresRationaleUntilGrace() public {
        Battle memory bt = _setupBattle(rsSpec, _plan(0, 1, 2, true, 1), _plan(1, 2, 3, true, 1));
        _runAll(bt, _flat);
        DNAArena.RationaleInput[] memory none;
        vm.expectRevert(DNAArena.RationaleMissing.selector);
        arena.settle(bt.id, none);
        vm.warp(bt.t0 + 1800 + 901);
        arena.settle(bt.id, none);
        DNAArena.Match memory m = arena.getMatch(bt.id);
        assertTrue(m.rationaleOutstanding);
        arena.publishRationale(bt.id, _rats(bt));
        assertFalse(arena.getMatch(bt.id).rationaleOutstanding);
    }

    function test_settle_rejectsWrongRationale() public {
        Battle memory bt = _setupBattle(rsSpec, _plan(0, 1, 2, true, 1), _plan(1, 2, 3, true, 1));
        _runAll(bt, _flat);
        DNAArena.RationaleInput[] memory rs = _rats(bt);
        rs[0].text = "edited after the fact";
        vm.expectRevert(DNAArena.BadCommitment.selector);
        arena.settle(bt.id, rs);
    }

    function test_technicalCloseout_afterOutage() public {
        Battle memory bt = _setupBattle(rsSpec, _plan(0, 1, 2, true, 2), _plan(1, 2, 3, true, 2));
        // Apply checkpoints 0..3 only, then the keeper disappears.
        for (uint16 k; k < 4; ++k) {
            uint64 t = bt.t0 + uint64(k) * 60;
            vm.warp(t + 2);
            DNAArena.LegInput[] memory legs;
            if (k == 0) legs = _revealRound(bt, 0);
            bytes[][] memory ups = new bytes[][](1);
            ups[0] = _allPrices(t, [_p(101), _p(99), _p(100), _p(100)]);
            arena.advance(bt.id, legs, ups);
        }
        vm.expectRevert(DNAArena.TooEarly.selector);
        arena.finalizeExpired(bt.id);
        vm.warp(bt.t0 + 1800 + 901);
        arena.finalizeExpired(bt.id);
        DNAArena.Match memory m = arena.getMatch(bt.id);
        assertEq(uint8(m.status), uint8(DNAArena.Status.TechnicalNoContest));
        assertEq(m.sides[0].balance, _round(10_000e6, 2, true, 101e8, 101e8));
        assertEq(arena.getStats(a).noContests, 1);
        assertEq(arena.getStats(a).battles, 0, "excluded from win-rate");
        assertEq(treasury.getAccount(a).reserved, 0);
    }

    function test_checkpointsStrictlyInOrder_andNotEarly() public {
        Battle memory bt = _setupBattle(rsSpec, _plan(0, 1, 2, true, 1), _plan(1, 2, 3, true, 1));
        vm.warp(bt.t0 - 1);
        bytes[][] memory ups = new bytes[][](1);
        ups[0] = _allPrices(bt.t0, _flat(0));
        DNAArena.LegInput[] memory legs;
        vm.expectRevert(DNAArena.TooEarly.selector);
        arena.advance(bt.id, legs, ups);
        vm.warp(bt.t0 + 2);
        vm.expectRevert(abi.encodeWithSelector(DNAArena.MissingReveal.selector, 0, 0));
        arena.advance(bt.id, legs, ups);
    }

    function test_priceOutsideWindowRejected() public {
        Battle memory bt = _setupBattle(rsSpec, _plan(0, 1, 2, true, 1), _plan(1, 2, 3, true, 1));
        vm.warp(bt.t0 + 30);
        bytes[][] memory ups = new bytes[][](1);
        ups[0] = _allPrices(bt.t0 + 15, _flat(0)); // published 16s after t: outside 10s window
        vm.expectRevert();
        arena.advance(bt.id, _revealRound(bt, 0), ups);
    }

    function test_catchUp_multipleCheckpointsInOneCall() public {
        Battle memory bt = _setupBattle(rsSpec, _plan(0, 1, 2, true, 1), _plan(1, 2, 3, true, 1));
        vm.warp(bt.t0 + 300);
        bytes[][] memory ups = new bytes[][](5);
        for (uint16 k; k < 5; ++k) {
            ups[k] = _allPrices(bt.t0 + uint64(k) * 60, _flat(k));
        }
        arena.advance(bt.id, _revealRound(bt, 0), ups);
        assertEq(arena.getMatch(bt.id).nextCheckpoint, 5);
    }
}
