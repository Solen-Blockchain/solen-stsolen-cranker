/**
 * Minimal type surface for the cranker bot. Mirrors `solen-stsolen-oracle`
 * so the two share signing / RPC code.
 */

export type Action =
  | { Transfer: { to: number[]; amount: number } }
  | { Call: { target: number[]; method: string; args: number[] } };

export interface UserOperation {
  sender: number[];
  nonce: number;
  actions: Action[];
  max_fee: number;
  signature: number[];
}

export interface SubmitConfirmResult {
  accepted: boolean;
  confirmed: boolean;
  success: boolean;
  block_height: number;
  tx_hash: string;
  sender: string;
  nonce: number;
  gas_used: number;
  error: string | null;
}

export interface IndexedEvent {
  block_height: number;
  tx_hash?: string;
  emitter: string;
  topic: string;
  data: string;
}
