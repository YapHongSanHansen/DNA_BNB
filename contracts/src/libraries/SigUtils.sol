// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal ECDSA recovery over EIP-191 "\x19Ethereum Signed Message:\n32" digests,
/// rejecting malleable (high-s) signatures.
library SigUtils {
    error BadSignature();

    uint256 private constant HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    function toEthSigned(bytes32 digest) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", digest));
    }

    function recover(bytes32 digest, bytes memory sig) internal pure returns (address signer) {
        if (sig.length != 65) revert BadSignature();
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly ("memory-safe") {
            r := mload(add(sig, 0x20))
            s := mload(add(sig, 0x40))
            v := byte(0, mload(add(sig, 0x60)))
        }
        if (uint256(s) > HALF_N) revert BadSignature();
        if (v < 27) v += 27;
        if (v != 27 && v != 28) revert BadSignature();
        signer = ecrecover(toEthSigned(digest), v, r, s);
        if (signer == address(0)) revert BadSignature();
    }
}
