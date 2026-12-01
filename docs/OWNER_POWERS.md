# Owner and keeper powers

Disclosed as required by the Agent ID Hackathon rules. The owner of every contract is currently the deployer EOA; before mainnet it should be transferred to a multisig (`transferOwnership` → `acceptOwnership`).

## What the owner can do

| Contract | Owner power | Limits |
| --- | --- | --- |
| `DNAAgentRegistry` | `setTreasury` | Callable **once**. Cannot change agents, metadata or history. |
| `DNATreasury` | `wire(registry, arena, fundAgent)` | Callable **once**. The owner has no function that moves, mints or burns virtual balances or debt. |
| `FundAgent` | `setArena` | Callable once. |
| `FundAgent` | `setTerms(loanAmount, eligibilityThreshold, debtCap, sweepBps)` | Applies to future loans and future settlements' sweep. Cannot alter existing debt or balances. `sweepBps ≤ 10,000`. |
| `DNAArena` | `setKeepers(primary, backup)` | Changes whose readiness receipts are needed to **lock new matches**. Advance, reveal, settle and technical closeout are permissionless and do not depend on keepers. |
| `DNAArena` | `setPaused(bool)` | Blocks `createMatch`, `joinMatch` and `lockMatch` only. Locked battles still advance and settle. |
| `DNAArena` | `addRuleset`, `setRulesetActive` | Adds new immutable rulesets or stops new matches using one. A locked match keeps its ruleset forever. |
| `MockPythCore` (testnet) | `setFee` | Testnet mock only. |

## What nobody can do

- Withdraw, transfer or redeem virtual USDT. It is an internal accounting unit with no token.
- Change a locked battle's rules, schedule, commitments or prices.
- Settle a battle twice, or credit an account outside reservation and settlement.
- Change a trade after lock, or withhold a reveal to avoid a loss. Reveals are permissionless and the keepers hold the preimages.

## Keeper trust

The primary and backup keepers receive strategy preimages before lock, so they are trusted not to leak them early and to stay available. A missed keeper submission can be completed by the other keeper or by anyone holding the released data. If the data never arrives, `finalizeExpired` closes the battle out as a technical no-contest after the 15-minute grace period.
