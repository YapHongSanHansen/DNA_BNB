// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IPythCore, PythStructs} from "../interfaces/IPythCore.sol";
import {SigUtils} from "../libraries/SigUtils.sol";

/// @title MockPythCore — TESTNET ONLY
/// @notice Pyth lists no Pyth Core contract on BSC testnet, so the testnet deployment uses
/// this ABI-compatible stand-in. Each update is signed by a single disclosed mock publisher
/// key instead of Pyth's Wormhole guardians. It enforces the same first-update window rule
/// as Pyth Core's parsePriceFeedUpdatesUnique: prevPublishTime < min <= publishTime <= max.
/// Data verified by this contract is MOCK data and must be labelled as such.
///
/// updateData[i] = abi.encode(bytes32 id, int64 price, uint64 conf, int32 expo,
///                            uint64 publishTime, uint64 prevPublishTime, bytes signature)
/// signature over keccak256(abi.encode(block.chainid, address(this), id, price, conf, expo,
///                                     publishTime, prevPublishTime)) (EIP-191 prefixed)
contract MockPythCore is IPythCore {
    bool public constant IS_MOCK = true;
    address public immutable publisher;
    uint256 public fee;
    address public immutable admin;

    error NoUpdateForFeed(bytes32 id);
    error BadPublisher();
    error InsufficientFee();

    constructor(address publisher_, address admin_) {
        publisher = publisher_;
        admin = admin_;
    }

    function setFee(uint256 fee_) external {
        require(msg.sender == admin, "admin");
        fee = fee_;
    }

    function getUpdateFee(bytes[] calldata updateData) external view returns (uint256) {
        return fee * updateData.length;
    }

    function digest(
        bytes32 id,
        int64 price,
        uint64 conf,
        int32 expo,
        uint64 publishTime,
        uint64 prevPublishTime
    ) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), id, price, conf, expo, publishTime, prevPublishTime));
    }

    function parsePriceFeedUpdatesUnique(
        bytes[] calldata updateData,
        bytes32[] calldata priceIds,
        uint64 minPublishTime,
        uint64 maxPublishTime
    ) external payable returns (PythStructs.PriceFeed[] memory feeds) {
        if (msg.value < fee * updateData.length) revert InsufficientFee();
        feeds = new PythStructs.PriceFeed[](priceIds.length);
        for (uint256 j; j < priceIds.length; ++j) {
            bool found;
            for (uint256 i; i < updateData.length && !found; ++i) {
                (
                    bytes32 id,
                    int64 price,
                    uint64 conf,
                    int32 expo,
                    uint64 publishTime,
                    uint64 prevPublishTime,
                    bytes memory sig
                ) = abi.decode(updateData[i], (bytes32, int64, uint64, int32, uint64, uint64, bytes));
                if (id != priceIds[j]) continue;
                if (!(prevPublishTime < minPublishTime && minPublishTime <= publishTime && publishTime <= maxPublishTime)) {
                    continue;
                }
                if (SigUtils.recover(digest(id, price, conf, expo, publishTime, prevPublishTime), sig) != publisher) {
                    revert BadPublisher();
                }
                PythStructs.Price memory p = PythStructs.Price(price, conf, expo, publishTime);
                feeds[j] = PythStructs.PriceFeed(id, p, p);
                found = true;
            }
            if (!found) revert NoUpdateForFeed(priceIds[j]);
        }
    }
}
