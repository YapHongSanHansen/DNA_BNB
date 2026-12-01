// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IPythCore, PythStructs} from "./interfaces/IPythCore.sol";

/// @title DNAPriceOracle
/// @notice Verifies Pyth Core signed payloads for a fixed checkpoint time t, using the
/// first-update semantics of parsePriceFeedUpdatesUnique over [t, t + window]. Normalizes
/// prices to 8 decimals and applies the price-validation policy pinned in each ruleset.
/// Latest-price reads and keeper-supplied unsigned prices are never accepted.
contract DNAPriceOracle {
    uint8 public constant PRICE_DECIMALS = 8;

    IPythCore public immutable pyth;

    error FeedMismatch(uint256 index);
    error NonPositivePrice(bytes32 feedId);
    error BadExponent(bytes32 feedId, int32 expo);
    error ConfidenceTooWide(bytes32 feedId, uint64 conf, int64 price);
    error OutOfWindow(bytes32 feedId, uint256 publishTime);
    error FeeShortfall(uint256 required, uint256 provided);

    constructor(IPythCore pyth_) {
        pyth = pyth_;
    }

    function quoteUpdateFee(bytes[] calldata updateData) external view returns (uint256) {
        return pyth.getUpdateFee(updateData);
    }

    /// @param feedIds feeds required at this checkpoint (deduplicated by caller)
    /// @param t scheduled checkpoint time
    /// @param window max seconds after t that the first observation may be published
    /// @param maxConfBps confidence-to-price ceiling in basis points
    /// @return prices normalized 8-dp prices, same order as feedIds
    /// @return publishTimes signed publication time of each observation
    function verifyCheckpoint(
        bytes[] calldata updateData,
        bytes32[] calldata feedIds,
        uint64 t,
        uint64 window,
        uint16 maxConfBps
    ) external payable returns (uint256[] memory prices, uint64[] memory publishTimes) {
        uint256 fee = pyth.getUpdateFee(updateData);
        if (msg.value < fee) revert FeeShortfall(fee, msg.value);
        PythStructs.PriceFeed[] memory feeds =
            pyth.parsePriceFeedUpdatesUnique{value: fee}(updateData, feedIds, t, t + window);
        prices = new uint256[](feedIds.length);
        publishTimes = new uint64[](feedIds.length);
        for (uint256 i; i < feedIds.length; ++i) {
            PythStructs.PriceFeed memory f = feeds[i];
            if (f.id != feedIds[i]) revert FeedMismatch(i);
            PythStructs.Price memory p = f.price;
            if (p.publishTime < t || p.publishTime > t + window) revert OutOfWindow(f.id, p.publishTime);
            if (p.price <= 0) revert NonPositivePrice(f.id);
            if (p.expo > 0 || p.expo < -18) revert BadExponent(f.id, p.expo);
            // conf / price <= maxConfBps / 10_000
            if (uint256(p.conf) * 10_000 > uint256(uint64(p.price)) * maxConfBps) {
                revert ConfidenceTooWide(f.id, p.conf, p.price);
            }
            prices[i] = _normalize(uint256(uint64(p.price)), p.expo);
            if (prices[i] == 0) revert NonPositivePrice(f.id);
            publishTimes[i] = uint64(p.publishTime);
        }
        // Refund any excess fee to the caller (the Arena forwards it back to the keeper).
        if (msg.value > fee) {
            (bool ok,) = msg.sender.call{value: msg.value - fee}("");
            require(ok, "refund");
        }
    }

    function _normalize(uint256 price, int32 expo) internal pure returns (uint256) {
        int32 shift = int32(int8(PRICE_DECIMALS)) + expo; // target 1e8
        if (shift >= 0) return price * (10 ** uint32(shift));
        return price / (10 ** uint32(-shift));
    }
}
