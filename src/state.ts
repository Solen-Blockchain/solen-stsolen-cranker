/**
 * Persistent cranker state — the highest block we've seen a
 * `withdrawal_requested` event at. Used by the `smart` trigger to skip
 * cranking when there's been no new activity since the last successful run.
 */

import fs from "node:fs";

const STATE_FILE = "state.json";

export interface CrankerState {
  /** Highest block height where we've already detected a withdrawal_requested event. */
  last_event_block: number;
  /** Highest block height where our last crank op landed (success or skip). */
  last_crank_block: number;
}

const DEFAULT: CrankerState = {
  last_event_block: 0,
  last_crank_block: 0,
};

export function loadState(): CrankerState {
  try {
    const raw = fs.readFileSync(STATE_FILE, "utf-8");
    const parsed = JSON.parse(raw) as Partial<CrankerState>;
    return {
      last_event_block: parsed.last_event_block ?? 0,
      last_crank_block: parsed.last_crank_block ?? 0,
    };
  } catch {
    return { ...DEFAULT };
  }
}

export function saveState(state: CrankerState): void {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}
