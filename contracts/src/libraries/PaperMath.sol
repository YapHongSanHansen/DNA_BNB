// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Isolated linear paper-position accounting (docs/SPEC.md "Sequential compounding").
/// Amounts are virtual USDT with 6 decimals. Prices are normalized to 8 decimals.
/// Rounding policy: credits (PnL) are floored toward negative infinity, charges
/// (fees, maintenance threshold) are rounded up.
library PaperMath {
    uint256 internal constant BPS = 10_000;

    struct Eval {
        uint256 equity; // equity after estimated exit cost, zero-floored; 0 if liquidated
        int256 grossPnl;
        uint256 entryFee;
        uint256 exitFee;
        uint256 markNotional;
        uint256 threshold;
        bool liquidated;
    }

    function ceilDiv(uint256 a, uint256 b) internal pure returns (uint256) {
        return a == 0 ? 0 : (a - 1) / b + 1;
    }

    function floorDivSigned(int256 a, int256 b) internal pure returns (int256 q) {
        q = a / b;
        if ((a % b != 0) && ((a < 0) != (b < 0))) q -= 1;
    }

    function entryFee(uint256 margin, uint8 leverage, uint16 feeBps) internal pure returns (uint256) {
        return ceilDiv(margin * leverage * feeBps, BPS);
    }

    /// @param margin isolated margin M
    /// @param leverage L
    /// @param isLong d = +1 if long else -1
    /// @param p0 verified opening mark (8 dp)
    /// @param p verified later mark (8 dp)
    function evaluate(
        uint256 margin,
        uint8 leverage,
        bool isLong,
        uint256 p0,
        uint256 p,
        uint16 feeBps,
        uint16 mmBps
    ) internal pure returns (Eval memory e) {
        uint256 entryNotional = margin * leverage;
        e.entryFee = ceilDiv(entryNotional * feeBps, BPS);
        e.markNotional = ceilDiv(entryNotional * p, p0);
        e.exitFee = ceilDiv(e.markNotional * feeBps, BPS);
        int256 diff = int256(p) - int256(p0);
        if (!isLong) diff = -diff;
        e.grossPnl = floorDivSigned(int256(entryNotional) * diff, int256(p0));
        e.threshold = ceilDiv(e.markNotional * mmBps, BPS);
        int256 eq = int256(margin) + e.grossPnl - int256(e.entryFee) - int256(e.exitFee);
        if (eq <= int256(e.threshold)) {
            e.liquidated = true;
            e.equity = 0;
        } else {
            e.equity = uint256(eq);
        }
    }
}
