/**
 * stSOLEN cranker bot.
 *
 *   npm run loop                        # poll forever, dry-run by default
 *   DRY_RUN=false npm run loop          # actually submit on-chain
 *
 * Calls `crank_undelegations()` on the stSOLEN contract on a schedule.  The
 * crank does two things:
 *
 *   1. Pulls matured undelegations from the staking system contract via
 *      `STAKING_ADDRESS:withdraw`, crediting `withdrawal_buffer` so the
 *      Claims tab can pay users out.
 *   2. Drains `pending_undelegate_op[]` per operator into fresh
 *      `STAKING_ADDRESS:undelegate(op, amount)` calls so newly requested
 *      withdrawals start unbonding.
 *
 * The contract's crank method is permissionless — anyone can call it.  This
 * bot is the protocol team's "kept warm" implementation; if it falls over,
 * users can crank their own claims directly via the dapp.
 *
 * Trigger modes (`TRIGGER_MODE`):
 *   - `always` — submit a crank every poll regardless of pending work.
 *     Simplest, slightly wasteful when idle.
 *   - `smart`  — only crank when a `withdrawal_requested` event has fired
 *     since the last successful crank, OR every 7 epochs (~24 min) to
 *     drain anything that might have matured. Default.
 *
 * Kill switch: `touch STOP` in the project root pauses the loop without
 * killing the process; remove the file to resume.
 */

import "dotenv/config";
import fs from "node:fs";

import { Rpc, addressToHex, hexToBytes } from "./rpc.js";
import { loadKeypair, signOperation, type SignerKeypair } from "./sign.js";
import { loadState, saveState, type CrankerState } from "./state.js";
import type { IndexedEvent, UserOperation } from "./types.js";
import bs58 from "bs58";

const STOP_FILE = "STOP";

/** Force-crank this often even if no events fire — guarantees matured
 *  undelegations get pulled. 7 epochs × 100 blocks × 2 s = 1400 s ≈ 23 min. */
const FORCE_CRANK_INTERVAL_MS = 24 * 60 * 1000;

interface Config {
  rpcUrl: string;
  explorerUrl: string;
  chainId: number;
  stsolenHex: string;
  cranker: SignerKeypair;
  pollMs: number;
  dryRun: boolean;
  triggerMode: "always" | "smart";
  maxFee: number;
}

function loadConfig(): Config {
  const need = (k: string) => {
    const v = process.env[k];
    if (!v) throw new Error(`missing env: ${k}`);
    return v;
  };

  const stsolenHex = addressToHex(need("STSOLEN_ADDRESS"));
  const cranker = loadKeypair(need("CRANKER_SEED_HEX"));

  const triggerRaw = (process.env.TRIGGER_MODE ?? "smart").toLowerCase();
  const triggerMode = triggerRaw === "always" ? "always" : "smart";

  return {
    rpcUrl: need("RPC_URL"),
    explorerUrl: need("EXPLORER_URL"),
    chainId: Number(process.env.CHAIN_ID ?? 1),
    stsolenHex,
    cranker,
    pollMs: Number(process.env.POLL_INTERVAL_MS ?? 60_000),
    dryRun: (process.env.DRY_RUN ?? "true") !== "false",
    triggerMode,
    maxFee: Number(process.env.MAX_FEE ?? 100_000),
  };
}

function buildCrankOp(cfg: Config, nonce: number): UserOperation {
  return {
    sender: Array.from(cfg.cranker.publicKey),
    nonce,
    actions: [
      {
        Call: {
          target: hexToBytes(cfg.stsolenHex),
          method: "crank_undelegations",
          args: [],
        },
      },
    ],
    max_fee: cfg.maxFee,
    signature: [],
  };
}

/** Has any `withdrawal_requested` event from stSOLEN landed since `since`? */
async function hasNewWithdrawalRequests(
  cfg: Config,
  rpc: Rpc,
  state: CrankerState,
): Promise<{ found: boolean; latest_block: number }> {
  let events: IndexedEvent[];
  try {
    events = await rpc.getRecentEvents(100);
  } catch (e) {
    console.warn(`[poll] events fetch failed: ${(e as Error).message}`);
    return { found: false, latest_block: state.last_event_block };
  }

  const stsolenB58 = bs58.encode(Buffer.from(cfg.stsolenHex, "hex"));
  let latest = state.last_event_block;
  let found = false;
  for (const ev of events) {
    if (ev.topic !== "withdrawal_requested") continue;
    const emitter = ev.emitter.trim();
    if (emitter !== cfg.stsolenHex && emitter !== stsolenB58) continue;
    if (ev.block_height > state.last_event_block) {
      found = true;
      if (ev.block_height > latest) latest = ev.block_height;
    }
  }
  return { found, latest_block: latest };
}

/** Wall-clock timestamp (ms) of the last successful crank submission. */
let lastCrankWallMs = 0;

async function tick(
  cfg: Config,
  rpc: Rpc,
  state: CrankerState,
): Promise<void> {
  let shouldCrank = false;
  let reason = "";

  if (cfg.triggerMode === "always") {
    shouldCrank = true;
    reason = "trigger=always";
  } else {
    // Smart mode: crank when (a) a new `withdrawal_requested` has fired
    // since our last detected event, OR (b) we haven't cranked in
    // FORCE_CRANK_INTERVAL_MS — to flush matured undelegations even when
    // no new withdrawals arrived.
    const { found, latest_block } = await hasNewWithdrawalRequests(
      cfg,
      rpc,
      state,
    );
    if (found) {
      shouldCrank = true;
      reason = `new_withdrawal_requested up to block ${latest_block}`;
      state.last_event_block = latest_block;
    } else if (Date.now() - lastCrankWallMs >= FORCE_CRANK_INTERVAL_MS) {
      shouldCrank = true;
      reason = `force_crank (no event in ${Math.round(
        FORCE_CRANK_INTERVAL_MS / 1000,
      )}s)`;
    }
  }

  if (!shouldCrank) {
    saveState(state);
    return;
  }

  console.log(`[crank] firing — ${reason}`);

  if (cfg.dryRun) {
    console.log(`[crank] DRY_RUN — would submit crank_undelegations`);
    saveState(state);
    return;
  }

  const senderB58 = bs58.encode(Buffer.from(cfg.cranker.publicKey));
  let nonce: number;
  try {
    nonce = await rpc.getNextNonce(senderB58);
  } catch (e) {
    console.warn(`[crank] getNextNonce failed: ${(e as Error).message}`);
    return;
  }

  const unsigned = buildCrankOp(cfg, nonce);
  const signed = signOperation(cfg.chainId, cfg.cranker, unsigned);

  try {
    const result = await rpc.submitOperationConfirm(signed, 60);
    if (!result.accepted) {
      console.error(`[crank] mempool rejected: ${result.error}`);
      return;
    }
    if (!result.confirmed) {
      console.warn(`[crank] not confirmed within timeout: ${result.error}`);
      return;
    }
    if (!result.success) {
      console.error(
        `[crank] reverted on-chain: tx=${result.tx_hash} err=${result.error}`,
      );
      return;
    }
    console.log(
      `[crank] ok tx=${result.tx_hash.slice(0, 12)}… block=${result.block_height} gas=${result.gas_used}`,
    );
    state.last_crank_block = result.block_height;
    lastCrankWallMs = Date.now();
    saveState(state);
  } catch (e) {
    console.error(`[crank] submit error: ${(e as Error).message}`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const cfg = loadConfig();
  const rpc = new Rpc(cfg.rpcUrl, cfg.explorerUrl);

  const senderB58 = bs58.encode(Buffer.from(cfg.cranker.publicKey));
  console.log(
    `[boot] mode=${cfg.triggerMode} dryRun=${cfg.dryRun} ` +
      `pollMs=${cfg.pollMs} cranker=${senderB58.slice(0, 8)}… ` +
      `stsolen=${cfg.stsolenHex.slice(0, 8)}…`,
  );

  process.on("unhandledRejection", (reason) => {
    console.error(
      "[loop] unhandled rejection:",
      reason instanceof Error ? reason.message : String(reason),
    );
  });

  let shutdown = false;
  process.on("SIGINT", () => {
    console.log("\n[loop] SIGINT — exiting after this tick");
    shutdown = true;
  });

  const state = loadState();
  while (!shutdown) {
    if (fs.existsSync(STOP_FILE)) {
      console.log(`[loop] ${STOP_FILE} present — paused`);
      await sleep(5000);
      continue;
    }
    try {
      await tick(cfg, rpc, state);
    } catch (e) {
      console.error("[tick] error:", (e as Error).message);
    }
    await sleep(cfg.pollMs);
  }

  console.log("[loop] exited");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
