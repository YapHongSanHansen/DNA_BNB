# Deployments

## BSC testnet (chain 97)

Deployed 1 December 2026 from `0x074b2690c3eC00dD046bC1AB4b04AC44d8310b1c`. Machine-readable record: [`contracts/deployments/97.json`](../contracts/deployments/97.json). Start block for indexing: `145956127`.

| Contract | Address |
| --- | --- |
| `DNAArena` (main entry point; submit this address) | [`0x0E3B745EC3bEF465DE96b91d92a400a18381F3e4`](https://testnet.bscscan.com/address/0x0E3B745EC3bEF465DE96b91d92a400a18381F3e4) |
| `DNAAgentRegistry` | [`0x2039154e0cAf2769e0305A0c45058C5211beAC0d`](https://testnet.bscscan.com/address/0x2039154e0cAf2769e0305A0c45058C5211beAC0d) |
| `DNATreasury` | [`0xa3c898f25079A8810b4d1331CE5050Fc4287f091`](https://testnet.bscscan.com/address/0xa3c898f25079A8810b4d1331CE5050Fc4287f091) |
| `FundAgent` | [`0x1bdC535771368e62e3F51c7E040DF9D7d0053238`](https://testnet.bscscan.com/address/0x1bdC535771368e62e3F51c7E040DF9D7d0053238) |
| `DNAPriceOracle` | [`0x6AB846385D353541E3c25Cae3d368BCbe9E78c32`](https://testnet.bscscan.com/address/0x6AB846385D353541E3c25Cae3d368BCbe9E78c32) |
| `MockAgentID` — **testnet mock** | [`0x868498005a24DcA2eA4df957108f51F991903729`](https://testnet.bscscan.com/address/0x868498005a24DcA2eA4df957108f51F991903729) |
| `MockPythCore` — **testnet mock** | [`0xB4C83Fcf5b1aa4E980Fe8f31d34Bb69200C0588b`](https://testnet.bscscan.com/address/0xB4C83Fcf5b1aa4E980Fe8f31d34Bb69200C0588b) |

| Role | Address |
| --- | --- |
| Owner (all contracts) | `0x074b2690c3eC00dD046bC1AB4b04AC44d8310b1c` |
| Primary keeper | `0x074b2690c3eC00dD046bC1AB4b04AC44d8310b1c` |
| Backup keeper | `0x30F3EfbeFf8E756b0C52122383CD5688E07C24d1` |
| Mock Pyth publisher (testnet only) | `0xf2F67052a9B9F9f99842403a8a78Daa3042fD1aC` |

### Rulesets

| Id | Name | Rounds | Checkpoints | Leverage | Allocation |
| --- | --- | --- | --- | --- | --- |
| 1 | `spec-v1` | 3 × 10 min | every 60 s (31 total) | 1×, 2×, 3×, 5× | 10,000 vUSDT |
| 2 | `demo-v1` | 3 × 2 min | every 30 s (13 total) | 1×, 2×, 3×, 5×, 10×, 20× | 10,000 vUSDT |

Both rulesets: 5 bps trading cost per side, 50 bps maintenance margin, 100 bps confidence ceiling, 10 s price window, 15 min grace period, 512-byte rationale cap per agent.

### Mock data disclosure

BSC testnet has neither the SPACE ID Agent ID registry nor a Pyth Core contract, so this deployment uses two clearly labelled mocks (`IS_MOCK = true` on-chain):

- **`MockAgentID`** — non-transferable, one token per wallet, open `claim("label")`. Same `balanceOf(wallet) > 0` holder check as the real registry.
- **`MockPythCore`** — ABI-compatible with Pyth Core `parsePriceFeedUpdatesUnique` and enforces the same first-update window, but each update is signed by one disclosed mock publisher key instead of Pyth's guardian set. The testnet keeper sources prices from public market data and signs them. Testnet battle results are therefore **mock-priced**.

Mainnet uses the real Agent ID registry `0x60b9262456de011f7d15a54cdd8c48baaa8b022f` and Pyth Core `0x4D7E825f80bDf85e913E0DD2A2D54927e9dE1594` with no mocks (`contracts/script/Deploy.s.sol`).

## Source verification

BscScan verification needs `BSCSCAN_API_KEY` in `.env`, then:

```bash
cd contracts && bash script/verify.sh 97
```

## Redeploy

```bash
cd contracts
forge script script/Deploy.s.sol --rpc-url $BSC_TESTNET_RPC --broadcast --with-gas-price 1gwei --slow
```
