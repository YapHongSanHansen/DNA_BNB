// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice The documented holder check for the SPACE ID Agent ID ERC-721 on BSC
/// (0x60b9262456de011f7d15a54cdd8c48baaa8b022f): balanceOf(wallet) > 0.
interface IAgentID {
    function balanceOf(address owner) external view returns (uint256);
}
