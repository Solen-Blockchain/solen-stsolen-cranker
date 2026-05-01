/**
 * Solen UserOperation signing — Ed25519 over a 96-byte canonical message.
 *
 * Layout (little-endian where applicable):
 *   chain_id      [8]   u64 LE
 *   sender        [32]
 *   nonce         [8]   u64 LE
 *   max_fee       [16]  u128 LE
 *   actions_hash  [32]  blake3(JSON.stringify(actions))
 *
 * Ported from `~/solendocs/docs/guides/exchange-integration.md`.  The
 * canonical actions JSON must use the Rust serde shape — field order matters
 * for `Transfer { to, amount }` / `Call { target, method, args }`.  Slashes
 * must NOT be escaped.
 */

import { ed25519 } from "@noble/curves/ed25519";
import { blake3 } from "@noble/hashes/blake3";
import type { UserOperation } from "./types.js";

export interface SignerKeypair {
  /** 32-byte Ed25519 seed. */
  readonly seed: Uint8Array;
  /** 32-byte public key — also the account ID. */
  readonly publicKey: Uint8Array;
}

export function loadKeypair(seedHex: string): SignerKeypair {
  const clean = seedHex.startsWith("0x") ? seedHex.slice(2) : seedHex;
  if (clean.length !== 64) {
    throw new Error(`oracle seed must be 64 hex chars, got ${clean.length}`);
  }
  const seed = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    seed[i] = parseInt(clean.substring(i * 2, i * 2 + 2), 16);
  }
  const publicKey = ed25519.getPublicKey(seed);
  return { seed, publicKey };
}

function encodeActions(actions: UserOperation["actions"]): Uint8Array {
  const json = JSON.stringify(actions);
  return new TextEncoder().encode(json);
}

/**
 * Build the 96-byte signing message.
 *
 * `max_fee` is u128 LE; we serialize via two u64 halves so values up to
 * `2^64` are supported without BigInt round-trip pain. (Larger fees would
 * need a hex split — out of scope for an oracle bot that pays trivial fees.)
 */
export function buildSigningMessage(
  chainId: number,
  op: UserOperation,
): Uint8Array {
  if (op.sender.length !== 32) {
    throw new Error("sender must be 32 bytes");
  }

  const msg = new Uint8Array(96);
  const view = new DataView(msg.buffer);

  view.setBigUint64(0, BigInt(chainId), true); // chain_id
  msg.set(op.sender, 8); // sender[32]
  view.setBigUint64(40, BigInt(op.nonce), true); // nonce
  view.setBigUint64(48, BigInt(op.max_fee), true); // max_fee low 8
  // bytes [56..64] are the high 8 of the u128 — left zero (max_fee < 2^64)

  const actionsHash = blake3(encodeActions(op.actions));
  msg.set(actionsHash.slice(0, 32), 64);
  return msg;
}

/** Sign a UserOp; returns a new op with `signature` populated. */
export function signOperation(
  chainId: number,
  kp: SignerKeypair,
  op: UserOperation,
): UserOperation {
  const msg = buildSigningMessage(chainId, op);
  const sig = ed25519.sign(msg, kp.seed);
  return { ...op, signature: Array.from(sig) };
}
