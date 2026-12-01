#!/usr/bin/env bash
# Verify every DNA contract on BscScan (Etherscan v2 multichain API).
# Usage: set BSCSCAN_API_KEY in ../.env, then:  bash script/verify.sh [97|56]
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ../.env; set +a
CHAIN="${1:-97}"
D="deployments/${CHAIN}.json"
j() { python -c "import json,sys;print(json.load(open('$D'))['$1'])"; }

OWNER=$(j owner); ARENA=$(j DNAArena); REG=$(j DNAAgentRegistry); TRE=$(j DNATreasury)
FUND=$(j FundAgent); ORA=$(j DNAPriceOracle); AID=$(j agentId); PYTH=$(j pyth)
PUB=$(cast wallet address --private-key "${MOCK_PYTH_PUBLISHER_KEY:-0x01}")

v() { forge verify-contract "$1" "$2" --chain-id "$CHAIN" --etherscan-api-key "$BSCSCAN_API_KEY" --constructor-args "$3" --watch; }

v "$TRE"  src/DNATreasury.sol:DNATreasury           "$(cast abi-encode 'c(address)' "$OWNER")"
v "$REG"  src/DNAAgentRegistry.sol:DNAAgentRegistry "$(cast abi-encode 'c(address,address)' "$OWNER" "$AID")"
v "$FUND" src/FundAgent.sol:FundAgent               "$(cast abi-encode 'c(address,address,address)' "$OWNER" "$REG" "$TRE")"
v "$ORA"  src/DNAPriceOracle.sol:DNAPriceOracle     "$(cast abi-encode 'c(address)' "$PYTH")"
v "$ARENA" src/DNAArena.sol:DNAArena                "$(cast abi-encode 'c(address,address,address,address)' "$OWNER" "$REG" "$TRE" "$ORA")"
if [ "$CHAIN" != "56" ]; then
  v "$AID"  src/mocks/MockAgentID.sol:MockAgentID   "0x"
  v "$PYTH" src/mocks/MockPythCore.sol:MockPythCore "$(cast abi-encode 'c(address,address)' "$PUB" "$OWNER")"
fi
echo "All contracts submitted for verification on chain $CHAIN."
