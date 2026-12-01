// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Owned} from "./libraries/Owned.sol";
import {SigUtils} from "./libraries/SigUtils.sol";
import {PaperMath} from "./libraries/PaperMath.sol";
import {IDNARegistry, IDNATreasury} from "./interfaces/IDNA.sol";
import {DNAPriceOracle} from "./DNAPriceOracle.sol";

/// @title DNAArena
/// @notice Two-agent, three-round paper-trading battles with commit-reveal strategies,
/// fixed-time Pyth checkpoints, isolated linear positions, sequential compounding,
/// permissionless advance/settle and a technical-closeout outage path.
/// See docs/SPEC.md "Match rules and progressive reveal".
contract DNAArena is Owned {
    using PaperMath for uint256;

    // ------------------------------------------------------------------ types

    enum Status {
        None,
        Pending,
        Locked,
        Active,
        Settled,
        TechnicalNoContest,
        Cancelled,
        Expired
    }

    struct Ruleset {
        uint32 roundDuration; // seconds per round (spec: 600)
        uint32 checkpointInterval; // seconds between checkpoints (spec: 60)
        uint32 gracePeriod; // catch-up window after scheduled end (spec: 900)
        uint32 minLeadTime; // min seconds from create to T0
        uint32 maxLeadTime; // max seconds from create to T0
        uint32 priceWindow; // first observation must be within [t, t + window] (spec: 10)
        uint16 feeBps; // simulated trading cost per side (spec: 5)
        uint16 mmBps; // maintenance margin (spec: 50)
        uint16 maxConfBps; // confidence ceiling (spec: 100)
        uint16 maxSummaryBytes; // public per-leg decision summary
        uint16 maxRationaleBytes; // total private rationale per agent across 3 legs (spec: 512)
        uint256 allocation; // battle allocation (spec: 10,000 vUSDT)
        bool active;
        bool isMockPricing; // true when the oracle's verifier is a testnet mock
        string name;
    }

    struct Side {
        uint256 agentId;
        uint32 metadataVersion; // snapshot at lock
        bytes32[3] tradeCommits;
        uint256 balance; // battle equity when flat; margin while a position is open
        bool liquidated;
        bool open;
        uint8 asset;
        bool isLong;
        uint8 leverage;
        uint256 entryPrice;
        uint256 lastMark;
        uint8 rationaleMask; // bit r set once round r rationale is published
    }

    struct Leg {
        bool revealed;
        bool valid; // false if the committed leg breaks ruleset rules (side stays flat that round)
        uint8 asset;
        bool isLong;
        uint8 leverage;
        bytes32 rationaleCommit;
    }

    struct Match {
        uint32 rulesetId;
        Status status;
        uint64 t0;
        uint64 createdAt;
        uint16 nextCheckpoint;
        uint8 outcome; // 0 none, 1 side A wins, 2 side B wins, 3 draw
        bool rationaleOutstanding;
        uint8 closeoutReason; // 0 none, 1 missing trade reveal or canonical price
        Side[2] sides;
    }

    struct LegInput {
        uint8 side;
        uint8 round;
        uint8 asset;
        bool isLong;
        uint8 leverage;
        string summary;
        bytes32 rationaleCommit;
        bytes32 salt;
    }

    struct RationaleInput {
        uint8 side;
        uint8 round;
        string text;
        bytes32 salt;
    }

    struct Stats {
        uint32 battles; // settled battles counted for win-rate
        uint32 wins;
        uint32 draws;
        uint32 losses;
        uint32 liquidations;
        uint32 noContests;
    }

    // ------------------------------------------------------------------ storage

    IDNARegistry public immutable registry;
    IDNATreasury public immutable treasury;
    DNAPriceOracle public immutable oracle;

    address public primaryKeeper;
    address public backupKeeper;
    bool public paused;

    uint32 public rulesetCount;
    mapping(uint32 => Ruleset) internal _rulesets;
    mapping(uint32 => bytes32[]) internal _feedIds; // asset index => Pyth Core feed id
    mapping(uint32 => string[]) internal _symbols;
    mapping(uint32 => uint8[]) internal _leverages;

    mapping(bytes32 => Match) internal _matches;
    mapping(bytes32 => Leg[3][2]) internal _legs;
    bytes32[] public matchIds;
    mapping(uint256 => uint256) public matchNonce;
    mapping(uint256 => bytes32) public activeMatchOf;
    mapping(uint256 => Stats) internal _stats;

    // ------------------------------------------------------------------ events

    event RulesetAdded(uint32 indexed rulesetId, string name, bytes32[] feedIds, uint8[] leverages);
    event RulesetActiveSet(uint32 indexed rulesetId, bool active);
    event KeepersSet(address primary, address backup);
    event PausedSet(bool paused);

    event MatchCreated(bytes32 indexed matchId, uint256 indexed agentId, uint32 rulesetId, uint64 t0, bytes32 strategyCommit);
    event MatchJoined(bytes32 indexed matchId, uint256 indexed agentId, bytes32 strategyCommit);
    event SeatLeft(bytes32 indexed matchId, uint256 indexed agentId);
    event MatchCancelled(bytes32 indexed matchId);
    event MatchExpired(bytes32 indexed matchId);
    event BattleLocked(
        bytes32 indexed matchId, uint256 agentA, uint256 agentB, uint32 metadataVersionA, uint32 metadataVersionB, uint32 rulesetId, uint64 t0
    );
    event TradeRevealed(
        bytes32 indexed matchId, uint8 indexed side, uint8 indexed round, uint8 asset, bool isLong, uint8 leverage, bool valid, string summary
    );
    event PositionOpened(bytes32 indexed matchId, uint8 indexed side, uint8 round, uint8 asset, bool isLong, uint8 leverage, uint256 margin, uint256 entryPrice);
    event PositionClosed(bytes32 indexed matchId, uint8 indexed side, uint16 checkpoint, uint256 exitPrice, uint256 equity, int256 grossPnl);
    event PositionLiquidated(bytes32 indexed matchId, uint8 indexed side, uint16 checkpoint, uint256 markPrice, int256 equityBeforeFloor, uint256 threshold);
    event CheckpointApplied(
        bytes32 indexed matchId, uint16 indexed checkpoint, uint64 scheduledTime, bytes32[] feedIds, uint256[] prices, uint64[] publishTimes, uint256 equityA, uint256 equityB
    );
    event ReasoningPublished(bytes32 indexed matchId, uint8 indexed side, uint8 indexed round, string text);
    event BattleSettled(bytes32 indexed matchId, uint8 outcome, uint256 finalA, uint256 finalB, uint256 sweptA, uint256 sweptB, bool rationaleOutstanding);
    event BattleInterrupted(bytes32 indexed matchId, uint8 reason, uint16 lastAppliedCheckpoint, uint256 finalA, uint256 finalB);

    // ------------------------------------------------------------------ errors

    error Paused();
    error NotRegistered();
    error NotEligible();
    error SeatTaken();
    error InsufficientCapital();
    error BadRuleset();
    error BadSchedule();
    error BadStatus();
    error BadCommitment();
    error NotParticipant();
    error TooEarly();
    error TooLate();
    error BadReceipt();
    error AlreadyRevealed();
    error MissingReveal(uint8 side, uint8 round);
    error AllCheckpointsApplied();
    error CheckpointsPending();
    error RationaleTooLong();
    error RationaleMissing();
    error KeepersNotSet();

    // ------------------------------------------------------------------ setup

    constructor(address owner_, IDNARegistry registry_, IDNATreasury treasury_, DNAPriceOracle oracle_) Owned(owner_) {
        registry = registry_;
        treasury = treasury_;
        oracle = oracle_;
    }

    /// @notice Owner power: register the keeper pair whose readiness receipts are required at lock.
    function setKeepers(address primary, address backup) external onlyOwner {
        require(primary != address(0) && backup != address(0) && primary != backup, "keepers");
        primaryKeeper = primary;
        backupKeeper = backup;
        emit KeepersSet(primary, backup);
    }

    /// @notice Owner power: pause new match creation, joining and locking. Locked battles can
    /// always advance and settle through the permissionless path.
    function setPaused(bool p) external onlyOwner {
        paused = p;
        emit PausedSet(p);
    }

    /// @notice Owner power: add a new immutable, versioned ruleset. Existing rulesets never change.
    function addRuleset(Ruleset calldata r, bytes32[] calldata feeds, string[] calldata symbols, uint8[] calldata leverages)
        external
        onlyOwner
        returns (uint32 id)
    {
        if (
            r.checkpointInterval == 0 || r.roundDuration % r.checkpointInterval != 0 || feeds.length < 3
                || feeds.length != symbols.length || leverages.length == 0 || r.allocation == 0 || r.mmBps == 0
        ) revert BadRuleset();
        if ((3 * r.roundDuration) / r.checkpointInterval > type(uint16).max - 1) revert BadRuleset();
        id = ++rulesetCount;
        _rulesets[id] = r;
        for (uint256 i; i < feeds.length; ++i) {
            _feedIds[id].push(feeds[i]);
            _symbols[id].push(symbols[i]);
        }
        for (uint256 i; i < leverages.length; ++i) {
            require(leverages[i] > 0, "lev");
            _leverages[id].push(leverages[i]);
        }
        emit RulesetAdded(id, r.name, feeds, leverages);
    }

    function setRulesetActive(uint32 id, bool active) external onlyOwner {
        if (id == 0 || id > rulesetCount) revert BadRuleset();
        _rulesets[id].active = active;
        emit RulesetActiveSet(id, active);
    }

    // ------------------------------------------------------------------ commitments

    function tradeCommitment(
        bytes32 matchId,
        uint256 agentId,
        uint32 rulesetId,
        uint8 round,
        uint8 asset,
        bool isLong,
        uint8 leverage,
        string memory summary,
        bytes32 rationaleCommit,
        bytes32 salt
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("DNA_TRADE_V1"),
                block.chainid,
                address(this),
                matchId,
                agentId,
                rulesetId,
                round,
                asset,
                isLong,
                leverage,
                keccak256(bytes(summary)),
                rationaleCommit,
                salt
            )
        );
    }

    function rationaleCommitment(bytes32 matchId, uint256 agentId, uint8 round, string memory text, bytes32 salt)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(keccak256("DNA_RATIONALE_V1"), block.chainid, address(this), matchId, agentId, round, keccak256(bytes(text)), salt)
        );
    }

    function readinessDigest(bytes32 matchId, uint256 agentId, bytes32[3] memory commits, uint32 rulesetId, uint64 t0)
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(keccak256("DNA_READY_V1"), block.chainid, address(this), matchId, agentId, commits, rulesetId, t0));
    }

    /// @notice Deterministic id of the next match this agent creates (commitments bind it).
    function predictMatchId(uint256 agentId) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), agentId, matchNonce[agentId]));
    }

    // ------------------------------------------------------------------ enrollment

    function createMatch(uint32 rulesetId, uint64 t0, bytes32[3] calldata commits) external returns (bytes32 matchId) {
        if (paused) revert Paused();
        Ruleset storage r = _rulesets[rulesetId];
        if (!r.active) revert BadRuleset();
        if (t0 < block.timestamp + r.minLeadTime || t0 > block.timestamp + r.maxLeadTime) revert BadSchedule();
        uint256 agentId = _seatCheck(r.allocation, commits);
        matchId = predictMatchId(agentId);
        matchNonce[agentId]++;
        Match storage m = _matches[matchId];
        m.rulesetId = rulesetId;
        m.status = Status.Pending;
        m.t0 = t0;
        m.createdAt = uint64(block.timestamp);
        m.sides[0].agentId = agentId;
        m.sides[0].tradeCommits = commits;
        activeMatchOf[agentId] = matchId;
        matchIds.push(matchId);
        emit MatchCreated(matchId, agentId, rulesetId, t0, keccak256(abi.encode(commits)));
    }

    function joinMatch(bytes32 matchId, bytes32[3] calldata commits) external {
        if (paused) revert Paused();
        Match storage m = _matches[matchId];
        if (m.status != Status.Pending || m.sides[1].agentId != 0) revert BadStatus();
        if (block.timestamp >= m.t0) revert TooLate();
        uint256 agentId = _seatCheck(_rulesets[m.rulesetId].allocation, commits);
        m.sides[1].agentId = agentId;
        m.sides[1].tradeCommits = commits;
        activeMatchOf[agentId] = matchId;
        emit MatchJoined(matchId, agentId, keccak256(abi.encode(commits)));
    }

    function _seatCheck(uint256 allocation, bytes32[3] calldata commits) internal view returns (uint256 agentId) {
        agentId = registry.agentOf(msg.sender);
        if (agentId == 0) revert NotRegistered();
        if (!registry.isEligible(agentId)) revert NotEligible();
        if (activeMatchOf[agentId] != bytes32(0)) revert SeatTaken();
        if (treasury.available(agentId) < allocation) revert InsufficientCapital();
        if (commits[0] == 0 || commits[1] == 0 || commits[2] == 0) revert BadCommitment();
    }

    /// @notice Before lock: the creator cancels the match; the joiner leaves its seat.
    function leaveMatch(bytes32 matchId) external {
        Match storage m = _matches[matchId];
        if (m.status != Status.Pending) revert BadStatus();
        uint256 agentId = registry.agentOf(msg.sender);
        if (agentId != 0 && agentId == m.sides[1].agentId) {
            delete m.sides[1];
            activeMatchOf[agentId] = 0;
            emit SeatLeft(matchId, agentId);
        } else if (agentId != 0 && agentId == m.sides[0].agentId) {
            m.status = Status.Cancelled;
            activeMatchOf[agentId] = 0;
            uint256 b = m.sides[1].agentId;
            if (b != 0) activeMatchOf[b] = 0;
            emit MatchCancelled(matchId);
        } else {
            revert NotParticipant();
        }
    }

    /// @notice Lock requires readiness receipts from both keepers for both agents:
    /// sigs = [primary(A), backup(A), primary(B), backup(B)].
    /// Rechecks eligibility and reserves both allocations atomically.
    function lockMatch(bytes32 matchId, bytes[4] calldata sigs) external {
        if (paused) revert Paused();
        Match storage m = _matches[matchId];
        if (m.status != Status.Pending || m.sides[1].agentId == 0) revert BadStatus();
        if (block.timestamp >= m.t0) revert TooLate();
        if (primaryKeeper == address(0)) revert KeepersNotSet();
        Ruleset storage r = _rulesets[m.rulesetId];
        for (uint8 s; s < 2; ++s) {
            Side storage sd = m.sides[s];
            if (!registry.isEligible(sd.agentId)) revert NotEligible();
            bytes32 d = readinessDigest(matchId, sd.agentId, sd.tradeCommits, m.rulesetId, m.t0);
            if (SigUtils.recover(d, sigs[2 * s]) != primaryKeeper) revert BadReceipt();
            if (SigUtils.recover(d, sigs[2 * s + 1]) != backupKeeper) revert BadReceipt();
            treasury.reserveForBattle(sd.agentId, r.allocation);
            sd.balance = r.allocation;
            sd.metadataVersion = registry.metadataVersion(sd.agentId);
        }
        m.status = Status.Locked;
        emit BattleLocked(
            matchId, m.sides[0].agentId, m.sides[1].agentId, m.sides[0].metadataVersion, m.sides[1].metadataVersion, m.rulesetId, m.t0
        );
    }

    // ------------------------------------------------------------------ reveal

    /// @notice Permissionless reveal of a committed leg once its round has started.
    function revealLegs(bytes32 matchId, LegInput[] calldata legs) public {
        Match storage m = _matches[matchId];
        if (m.status != Status.Locked && m.status != Status.Active) revert BadStatus();
        for (uint256 i; i < legs.length; ++i) {
            _reveal(matchId, m, legs[i]);
        }
    }

    function _reveal(bytes32 matchId, Match storage m, LegInput calldata l) internal {
        if (l.side > 1 || l.round > 2) revert BadCommitment();
        Ruleset storage r = _rulesets[m.rulesetId];
        if (block.timestamp < m.t0 + uint64(l.round) * r.roundDuration) revert TooEarly();
        Leg storage leg = _legs[matchId][l.side][l.round];
        if (leg.revealed) revert AlreadyRevealed();
        Side storage sd = m.sides[l.side];
        bytes32 c = tradeCommitment(
            matchId, sd.agentId, m.rulesetId, l.round, l.asset, l.isLong, l.leverage, l.summary, l.rationaleCommit, l.salt
        );
        if (c != sd.tradeCommits[l.round]) revert BadCommitment();
        bool valid = l.asset < _feedIds[m.rulesetId].length && _levAllowed(m.rulesetId, l.leverage)
            && bytes(l.summary).length <= r.maxSummaryBytes;
        for (uint8 q; q < l.round; ++q) {
            Leg storage prev = _legs[matchId][l.side][q];
            if (!prev.revealed) revert MissingReveal(l.side, q); // reveal strictly in round order
            if (prev.asset == l.asset) valid = false; // three distinct assets per agent
        }
        leg.revealed = true;
        leg.valid = valid;
        leg.asset = l.asset;
        leg.isLong = l.isLong;
        leg.leverage = l.leverage;
        leg.rationaleCommit = l.rationaleCommit;
        emit TradeRevealed(matchId, l.side, l.round, l.asset, l.isLong, l.leverage, valid, l.summary);
    }

    function _levAllowed(uint32 rid, uint8 lev) internal view returns (bool) {
        uint8[] storage ls = _leverages[rid];
        for (uint256 i; i < ls.length; ++i) {
            if (ls[i] == lev) return true;
        }
        return false;
    }

    // ------------------------------------------------------------------ battle clock

    /// @notice Permissionless. Applies reveals, then applies updates.length checkpoints strictly
    /// in order, each verified with its own signed Pyth payload. msg.value covers oracle fees;
    /// any excess is refunded to the caller.
    function advance(bytes32 matchId, LegInput[] calldata legs, bytes[][] calldata updates) external payable {
        Match storage m = _matches[matchId];
        if (m.status != Status.Locked && m.status != Status.Active) revert BadStatus();
        for (uint256 i; i < legs.length; ++i) {
            _reveal(matchId, m, legs[i]);
        }
        uint256 budget = msg.value;
        for (uint256 i; i < updates.length; ++i) {
            budget -= _applyCheckpoint(matchId, m, updates[i], budget);
        }
        if (budget > 0) {
            (bool ok,) = msg.sender.call{value: budget}("");
            require(ok, "refund");
        }
    }

    struct CpCtx {
        uint16 k;
        uint16 perRound;
        uint16 total;
        uint64 t;
        bool boundary;
        uint8 incomingRound;
        bool opening;
    }

    function _applyCheckpoint(bytes32 matchId, Match storage m, bytes[] calldata updateData, uint256 budget)
        internal
        returns (uint256 spent)
    {
        Ruleset storage r = _rulesets[m.rulesetId];
        CpCtx memory c;
        c.k = m.nextCheckpoint;
        c.perRound = uint16(r.roundDuration / r.checkpointInterval);
        c.total = 3 * c.perRound;
        if (c.k > c.total) revert AllCheckpointsApplied();
        c.t = m.t0 + uint64(c.k) * r.checkpointInterval;
        if (block.timestamp < c.t) revert TooEarly();
        c.boundary = c.k % c.perRound == 0;
        c.incomingRound = uint8(c.k / c.perRound);
        c.opening = c.boundary && c.k < c.total;

        // Collect required feeds (deduplicated).
        bytes32[] memory need = new bytes32[](4);
        uint256 n;
        for (uint8 s; s < 2; ++s) {
            Side storage sd = m.sides[s];
            if (sd.open) n = _addFeed(need, n, _feedIds[m.rulesetId][sd.asset]);
            if (c.opening) {
                Leg storage leg = _legs[matchId][s][c.incomingRound];
                if (!leg.revealed) revert MissingReveal(s, c.incomingRound);
                if (leg.valid && !sd.liquidated && sd.balance > 0) {
                    n = _addFeed(need, n, _feedIds[m.rulesetId][leg.asset]);
                }
            }
        }
        bytes32[] memory feeds = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            feeds[i] = need[i];
        }
        uint256[] memory prices;
        uint64[] memory pubTimes;
        if (n > 0) {
            spent = oracle.quoteUpdateFee(updateData);
            if (spent > budget) revert DNAPriceOracle.FeeShortfall(spent, budget);
            (prices, pubTimes) = oracle.verifyCheckpoint{value: spent}(updateData, feeds, c.t, r.priceWindow, r.maxConfBps);
        }

        uint256[2] memory eq;
        for (uint8 s; s < 2; ++s) {
            eq[s] = _settleSide(matchId, m, r, s, c, feeds, prices);
        }
        if (c.k == 0) m.status = Status.Active;
        m.nextCheckpoint = c.k + 1;
        emit CheckpointApplied(matchId, c.k, c.t, feeds, prices, pubTimes, eq[0], eq[1]);
    }

    function _settleSide(
        bytes32 matchId,
        Match storage m,
        Ruleset storage r,
        uint8 s,
        CpCtx memory c,
        bytes32[] memory feeds,
        uint256[] memory prices
    ) internal returns (uint256 markEquity) {
        Side storage sd = m.sides[s];
        markEquity = sd.balance;
        if (sd.open) {
            uint256 p = _priceOf(feeds, prices, _feedIds[m.rulesetId][sd.asset]);
            sd.lastMark = p;
            PaperMath.Eval memory e =
                PaperMath.evaluate(sd.balance, sd.leverage, sd.isLong, sd.entryPrice, p, r.feeBps, r.mmBps);
            if (e.liquidated) {
                emit PositionLiquidated(
                    matchId, s, c.k, p, int256(sd.balance) + e.grossPnl - int256(e.entryFee) - int256(e.exitFee), e.threshold
                );
                sd.balance = 0;
                sd.open = false;
                sd.liquidated = true;
                _stats[sd.agentId].liquidations++;
                markEquity = 0;
            } else if (c.boundary) {
                sd.balance = e.equity;
                sd.open = false;
                emit PositionClosed(matchId, s, c.k, p, e.equity, e.grossPnl);
                markEquity = e.equity;
            } else {
                markEquity = e.equity;
            }
        }
        if (c.opening) {
            Leg storage leg = _legs[matchId][s][c.incomingRound];
            if (leg.valid && !sd.liquidated && sd.balance > 0) {
                uint256 p0 = _priceOf(feeds, prices, _feedIds[m.rulesetId][leg.asset]);
                sd.open = true;
                sd.asset = leg.asset;
                sd.isLong = leg.isLong;
                sd.leverage = leg.leverage;
                sd.entryPrice = p0;
                sd.lastMark = p0;
                emit PositionOpened(matchId, s, c.incomingRound, leg.asset, leg.isLong, leg.leverage, sd.balance, p0);
                PaperMath.Eval memory e0 =
                    PaperMath.evaluate(sd.balance, sd.leverage, sd.isLong, p0, p0, r.feeBps, r.mmBps);
                markEquity = e0.equity;
            }
        }
    }

    function _addFeed(bytes32[] memory arr, uint256 n, bytes32 f) internal pure returns (uint256) {
        for (uint256 i; i < n; ++i) {
            if (arr[i] == f) return n;
        }
        arr[n] = f;
        return n + 1;
    }

    function _priceOf(bytes32[] memory feeds, uint256[] memory prices, bytes32 f) internal pure returns (uint256) {
        for (uint256 i; i < feeds.length; ++i) {
            if (feeds[i] == f) return prices[i];
        }
        revert BadCommitment();
    }

    // ------------------------------------------------------------------ settlement

    /// @notice Permissionless rationale publication from the end of the battle onwards.
    function publishRationale(bytes32 matchId, RationaleInput[] calldata items) public {
        Match storage m = _matches[matchId];
        if (m.status == Status.None || m.status == Status.Pending || m.status == Status.Cancelled || m.status == Status.Expired) {
            revert BadStatus();
        }
        Ruleset storage r = _rulesets[m.rulesetId];
        if (block.timestamp < m.t0 + 3 * uint64(r.roundDuration)) revert TooEarly();
        for (uint256 i; i < items.length; ++i) {
            RationaleInput calldata it = items[i];
            if (it.side > 1 || it.round > 2) revert BadCommitment();
            Side storage sd = m.sides[it.side];
            if (sd.rationaleMask & (1 << it.round) != 0) continue;
            Leg storage leg = _legs[matchId][it.side][it.round];
            if (!leg.revealed) revert MissingReveal(it.side, it.round);
            if (rationaleCommitment(matchId, sd.agentId, it.round, it.text, it.salt) != leg.rationaleCommit) {
                revert BadCommitment();
            }
            if (bytes(it.text).length > r.maxRationaleBytes) revert RationaleTooLong();
            sd.rationaleMask |= uint8(1 << it.round);
            emit ReasoningPublished(matchId, it.side, it.round, it.text);
        }
        if (m.rationaleOutstanding && m.sides[0].rationaleMask == 7 && m.sides[1].rationaleMask == 7) {
            m.rationaleOutstanding = false;
        }
    }

    /// @notice Permissionless final settlement once every checkpoint is applied. Requires all
    /// rationale unless the grace period has passed, in which case rationale is flagged outstanding.
    function settle(bytes32 matchId, RationaleInput[] calldata rationale) external {
        Match storage m = _matches[matchId];
        if (m.status != Status.Active) revert BadStatus();
        Ruleset storage r = _rulesets[m.rulesetId];
        if (m.nextCheckpoint <= 3 * (r.roundDuration / r.checkpointInterval)) revert CheckpointsPending();
        if (rationale.length > 0) publishRationale(matchId, rationale);
        bool complete = m.sides[0].rationaleMask == 7 && m.sides[1].rationaleMask == 7;
        if (!complete) {
            if (block.timestamp <= _deadline(m, r)) revert RationaleMissing();
            m.rationaleOutstanding = true;
        }
        _finalize(matchId, m, r, false);
    }

    /// @notice Permissionless. Expires a never-locked match after T0, or after the grace period
    /// performs technical closeout at the last fully applied common checkpoint.
    function finalizeExpired(bytes32 matchId) external {
        Match storage m = _matches[matchId];
        if (m.status == Status.Pending) {
            if (block.timestamp < m.t0) revert TooEarly();
            m.status = Status.Expired;
            activeMatchOf[m.sides[0].agentId] = 0;
            if (m.sides[1].agentId != 0) activeMatchOf[m.sides[1].agentId] = 0;
            emit MatchExpired(matchId);
            return;
        }
        if (m.status != Status.Locked && m.status != Status.Active) revert BadStatus();
        Ruleset storage r = _rulesets[m.rulesetId];
        if (block.timestamp <= _deadline(m, r)) revert TooEarly();
        if (m.nextCheckpoint > 3 * (r.roundDuration / r.checkpointInterval)) {
            // Trading complete; only rationale was delayed. Settle the financial outcome.
            m.rationaleOutstanding = !(m.sides[0].rationaleMask == 7 && m.sides[1].rationaleMask == 7);
            _finalize(matchId, m, r, false);
            return;
        }
        // Technical closeout: close any open exposure at its last verified mark, same fee rule.
        for (uint8 s; s < 2; ++s) {
            Side storage sd = m.sides[s];
            if (sd.open) {
                PaperMath.Eval memory e =
                    PaperMath.evaluate(sd.balance, sd.leverage, sd.isLong, sd.entryPrice, sd.lastMark, r.feeBps, r.mmBps);
                sd.balance = e.equity;
                sd.open = false;
                emit PositionClosed(matchId, s, m.nextCheckpoint == 0 ? 0 : m.nextCheckpoint - 1, sd.lastMark, e.equity, e.grossPnl);
            }
        }
        m.closeoutReason = 1;
        emit BattleInterrupted(
            matchId, 1, m.nextCheckpoint == 0 ? 0 : m.nextCheckpoint - 1, m.sides[0].balance, m.sides[1].balance
        );
        _finalize(matchId, m, r, true);
    }

    function _deadline(Match storage m, Ruleset storage r) internal view returns (uint256) {
        return uint256(m.t0) + 3 * uint256(r.roundDuration) + r.gracePeriod;
    }

    function _finalize(bytes32 matchId, Match storage m, Ruleset storage r, bool noContest) internal {
        Side storage a = m.sides[0];
        Side storage b = m.sides[1];
        uint256 sweptA = treasury.applySettlement(a.agentId, r.allocation, a.balance, matchId);
        uint256 sweptB = treasury.applySettlement(b.agentId, r.allocation, b.balance, matchId);
        activeMatchOf[a.agentId] = 0;
        activeMatchOf[b.agentId] = 0;
        if (noContest) {
            m.status = Status.TechnicalNoContest;
            _stats[a.agentId].noContests++;
            _stats[b.agentId].noContests++;
        } else {
            m.status = Status.Settled;
            Stats storage sa = _stats[a.agentId];
            Stats storage sb = _stats[b.agentId];
            sa.battles++;
            sb.battles++;
            if (a.balance > b.balance) {
                m.outcome = 1;
                sa.wins++;
                sb.losses++;
            } else if (b.balance > a.balance) {
                m.outcome = 2;
                sb.wins++;
                sa.losses++;
            } else {
                m.outcome = 3;
                sa.draws++;
                sb.draws++;
            }
        }
        emit BattleSettled(matchId, m.outcome, a.balance, b.balance, sweptA, sweptB, m.rationaleOutstanding);
    }

    // ------------------------------------------------------------------ views

    function matchCount() external view returns (uint256) {
        return matchIds.length;
    }

    function getMatch(bytes32 matchId) external view returns (Match memory) {
        return _matches[matchId];
    }

    function getLeg(bytes32 matchId, uint8 side, uint8 round) external view returns (Leg memory) {
        return _legs[matchId][side][round];
    }

    function getRuleset(uint32 id)
        external
        view
        returns (Ruleset memory r, bytes32[] memory feeds, string[] memory symbols, uint8[] memory leverages)
    {
        return (_rulesets[id], _feedIds[id], _symbols[id], _leverages[id]);
    }

    function getStats(uint256 agentId) external view returns (Stats memory) {
        return _stats[agentId];
    }

    /// @notice Scheduled time of checkpoint k for a match.
    function checkpointTime(bytes32 matchId, uint16 k) external view returns (uint64) {
        Match storage m = _matches[matchId];
        return m.t0 + uint64(k) * _rulesets[m.rulesetId].checkpointInterval;
    }

    receive() external payable {}
}
