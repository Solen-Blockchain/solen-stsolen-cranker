# solen-stsolen-cranker

Bot that calls `crank_undelegations()` on the stSOLEN contract on a schedule.
The crank does two things:

1. **Pulls matured undelegations** from the staking system contract via
   `STAKING_ADDRESS:withdraw`, crediting `withdrawal_buffer` so the Claims
   tab can pay users out.
2. **Drains `pending_undelegate_op[]`** per operator into fresh
   `STAKING_ADDRESS:undelegate(op, amount)` calls so newly requested
   withdrawals start unbonding.

The contract's crank method is **permissionless** — anyone can call it. This
bot is the protocol team's "kept warm" implementation; if it falls over,
users can crank their own claims directly via the dapp.

## Quickstart

```bash
cd ~/solen-stsolen-cranker
npm install
cp .env.example .env
# fill in STSOLEN_ADDRESS and CRANKER_SEED_HEX
npm run loop
```

Default behavior is `DRY_RUN=true` — the bot logs decisions without
submitting. Flip `DRY_RUN=false` once you're ready.

## Trigger modes

`TRIGGER_MODE` selects when the bot fires:

- **`smart`** (default) — submit a crank when a `withdrawal_requested` event
  has fired since the last detected event, OR when no crank has been
  submitted in 24 minutes (force-flush matured undelegations).
- **`always`** — submit a crank every poll regardless. Simpler, slightly
  wasteful when idle (the contract's crank is a no-op when nothing's
  pending and nothing's matured, but you still pay gas for the call).

`smart` is recommended for production. `always` is useful for first-day
ops when you want belt-and-suspenders behavior while the dapp's traffic
patterns settle.

## Funding

The cranker key pays gas on every crank submission. Each crank costs a
few thousand gas units; default `MAX_FEE=100_000` covers any realistic
state of the contract. **Top up the cranker account with ~5 SOLEN** before
flipping `DRY_RUN=false`; a single 24-hour stretch with `smart` mode and
moderate withdrawal traffic will burn well under 1 SOLEN.

## Files

| File | Purpose |
|---|---|
| `src/index.ts` | Main loop + trigger logic |
| `src/sign.ts` | Ed25519 + BLAKE3 UserOp signing |
| `src/rpc.ts` | JSON-RPC + explorer wrappers |
| `src/state.ts` | `state.json` persistence (last event block, last crank block) |
| `src/types.ts` | Minimal type definitions |

## Kill switch

`touch STOP` pauses the loop without killing the process. Remove the
file to resume.

## Operational notes

- The cranker key needs **no contract permissions** — `crank_undelegations`
  is permissionless. Use a hot wallet isolated from any owner / oracle keys.
- If the cranker is offline, withdrawals don't fail — they just wait. Users
  can crank their own claims directly from the dapp's Claims tab. The bot
  is a UX nicety, not a correctness requirement.
- Multiple cranker bots running simultaneously is safe (the second one's op
  may revert or be a no-op, but won't cause double-action).
