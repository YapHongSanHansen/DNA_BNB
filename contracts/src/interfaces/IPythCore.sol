// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal subset of the Pyth Core EVM interface used by DNA.
/// Struct layouts match PythStructs in pyth-sdk-solidity so the real
/// Pyth Core contract on BSC mainnet is ABI-compatible.
library PythStructs {
    struct Price {
        int64 price;
        uint64 conf;
        int32 expo;
        uint256 publishTime;
    }

    struct PriceFeed {
        bytes32 id;
        Price price;
        Price emaPrice;
    }
}

interface IPythCore {
    function getUpdateFee(bytes[] calldata updateData) external view returns (uint256 feeAmount);

    /// @notice Returns, for each id, the first update published in [minPublishTime, maxPublishTime]
    /// (i.e. prevPublishTime < minPublishTime <= publishTime <= maxPublishTime).
    function parsePriceFeedUpdatesUnique(
        bytes[] calldata updateData,
        bytes32[] calldata priceIds,
        uint64 minPublishTime,
        uint64 maxPublishTime
    ) external payable returns (PythStructs.PriceFeed[] memory priceFeeds);
}
