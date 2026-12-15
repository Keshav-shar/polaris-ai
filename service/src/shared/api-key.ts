import { API_KEYS } from "../config/constants";
import { sha256Hex } from "./ids";

// The plaintext of a new key from random bytes the caller supplies (composition: crypto.randomBytes), so the use-case
// stays deterministic under test (C156).
export function apiKeyFrom(bytes: Uint8Array): string {
  return `${API_KEYS.PREFIX}${Buffer.from(bytes).toString("base64url")}`;
}

// What is stored and looked up. A key is 256 random bits, so a fast hash is enough: there is nothing to brute-force.
export function hashApiKey(key: string): string {
  return sha256Hex(key);
}

export function apiKeyPrefix(key: string): string {
  return key.slice(0, API_KEYS.DISPLAY_CHARS);
}
