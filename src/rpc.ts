/**
 * Thin wrappers over Solen JSON-RPC and the explorer REST API.  We don't pull
 * in the wallet-sdk-ts package because we need only a handful of methods and
 * keep the bot's dependency graph minimal.
 */

import bs58 from "bs58";
import type { IndexedEvent, SubmitConfirmResult, UserOperation } from "./types.js";

export class Rpc {
  constructor(
    public readonly rpcUrl: string,
    public readonly explorerUrl: string,
  ) {}

  /** Generic JSON-RPC call.  Returns `result` on success; throws on RPC error. */
  async call<T>(method: string, params: unknown[] = []): Promise<T> {
    const resp = await fetch(this.rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (!resp.ok) {
      throw new Error(`RPC ${method} HTTP ${resp.status}`);
    }
    const json = (await resp.json()) as {
      result?: T;
      error?: { code: number; message: string };
    };
    if (json.error) {
      throw new Error(`RPC ${method}: ${json.error.code} ${json.error.message}`);
    }
    return json.result as T;
  }

  async getNextNonce(senderHex: string): Promise<number> {
    return this.call<number>("solen_getNextNonce", [senderHex]);
  }

  async submitOperationConfirm(
    op: UserOperation,
    timeoutSecs = 60,
  ): Promise<SubmitConfirmResult> {
    return this.call<SubmitConfirmResult>("solen_submitOperationConfirm", [
      op,
      timeoutSecs,
    ]);
  }

  /**
   * Fetch the most recent N events from the indexer.
   *
   * The explorer's `/api/events` endpoint accepts `limit`. Filtering by topic
   * is done client-side here — keeps the bot simple, and event volume on
   * Solen is low enough that pulling 50–100 at a time is fine.
   */
  async getRecentEvents(limit = 100): Promise<IndexedEvent[]> {
    const u = `${this.explorerUrl}/api/events?limit=${limit}`;
    const resp = await fetch(u);
    if (!resp.ok) throw new Error(`GET /api/events: HTTP ${resp.status}`);
    return (await resp.json()) as IndexedEvent[];
  }
}

/** Decode a u128 little-endian from a 32-char hex slice. */
export function decodeU128LE(hex: string): bigint {
  if (hex.length < 32) return 0n;
  let v = 0n;
  for (let i = 30; i >= 0; i -= 2) {
    v = (v << 8n) | BigInt(parseInt(hex.substring(i, i + 2), 16));
  }
  return v;
}

/** Decode a 64-hex (32-byte) account ID — already hex. */
export function decode32Hex(hex: string): string {
  return hex.length >= 64 ? hex.substring(0, 64).toLowerCase() : "";
}

/**
 * Convert a Base58 address to a 64-char hex string. Pass-through if already
 * hex (with or without `0x`).
 */
export function addressToHex(address: string): string {
  const trimmed = address.trim();
  const noPrefix = trimmed.startsWith("0x") ? trimmed.slice(2) : trimmed;
  if (/^[0-9a-fA-F]{64}$/.test(noPrefix)) {
    return noPrefix.toLowerCase();
  }
  // Try Base58.
  const bytes = bs58.decode(trimmed);
  if (bytes.length !== 32) {
    throw new Error(`address must decode to 32 bytes, got ${bytes.length}`);
  }
  return Buffer.from(bytes).toString("hex");
}

export function hexToBytes(hex: string): number[] {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 2) {
    out.push(parseInt(clean.substring(i, i + 2), 16));
  }
  return out;
}

export function hexToBase58(hex: string): string {
  return bs58.encode(Buffer.from(hex, "hex"));
}
