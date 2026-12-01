// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title MockAgentID — TESTNET ONLY
/// @notice Stand-in for the SPACE ID Agent ID ERC-721 (BSC mainnet
/// 0x60b9262456de011f7d15a54cdd8c48baaa8b022f), which has no BSC testnet deployment.
/// Non-transferable, one token per wallet, open self-claim so testers can obtain an identity.
/// Exposes the same documented holder check: balanceOf(wallet) > 0.
contract MockAgentID {
    bool public constant IS_MOCK = true;
    string public constant name = "Mock SPACE ID Agent ID (testnet)";
    string public constant symbol = "AI";

    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(uint256 => address) public ownerOf;
    mapping(uint256 => string) public nameOf; // tokenId => "label.ai"
    mapping(address => uint256) public tokenOf;

    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    event Claimed(address indexed owner, uint256 indexed tokenId, string aiName);

    error AlreadyHolder();
    error NonTransferable();

    function claim(string calldata label) external returns (uint256 tokenId) {
        if (balanceOf[msg.sender] != 0) revert AlreadyHolder();
        tokenId = ++totalSupply;
        balanceOf[msg.sender] = 1;
        ownerOf[tokenId] = msg.sender;
        tokenOf[msg.sender] = tokenId;
        string memory aiName = string.concat(label, ".ai");
        nameOf[tokenId] = aiName;
        emit Transfer(address(0), msg.sender, tokenId);
        emit Claimed(msg.sender, tokenId, aiName);
    }

    function transferFrom(address, address, uint256) external pure {
        revert NonTransferable();
    }

    function safeTransferFrom(address, address, uint256) external pure {
        revert NonTransferable();
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x80ac58cd || id == 0x01ffc9a7;
    }
}
