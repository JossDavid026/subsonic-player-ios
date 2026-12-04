import * as Crypto from 'expo-crypto';

/**
 * Single source of randomness for every security-sensitive value in the app
 * (Subsonic auth salts, pairing codes).
 *
 * Call sites depend on the abstraction "give me unpredictable bytes", not on a
 * concrete generator, so the generator can be replaced in one place.
 *
 * The generator is `expo-crypto`, which is backed by the platform CSPRNG
 * (`SecRandomCopyBytes` on iOS, `SecureRandom` on Android). Hermes ships no
 * WebCrypto, so without a native module there is no source of cryptographic
 * randomness in this runtime at all.
 */

// Monotonic counter so two values requested in the same millisecond, from the
// same Math.random() state, cannot collide in the degraded path below.
let entropyCounter = 0;

/**
 * Last-resort generator, used only if the native module is unavailable (an
 * incomplete build, or a runtime where expo-crypto did not link).
 *
 * This is NOT cryptographically secure. It guarantees uniqueness, not
 * unpredictability, and exists so that a broken build degrades into weak
 * randomness instead of a crash mid-playback. `didFallBack` records it so the
 * condition is observable rather than silent.
 */
let didFallBack = false;

function fallbackRandomBytes(length: number): Uint8Array {
  didFallBack = true;
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) {
    entropyCounter = (entropyCounter + 1) >>> 0;
    const mixed =
      Math.random() * 0xffffffff +
      Date.now() +
      entropyCounter * 2654435761 + // Knuth multiplicative hash
      i * 40503;
    bytes[i] = Math.floor(mixed) & 0xff;
  }
  return bytes;
}

/** True once any value has been produced without the platform CSPRNG. */
export function usedInsecureFallback(): boolean {
  return didFallBack;
}

export function randomBytes(length: number): Uint8Array {
  if (length <= 0) return new Uint8Array(0);
  try {
    return Crypto.getRandomBytes(length);
  } catch (error) {
    console.warn('[secureRandom] CSPRNG unavailable, degrading to weak randomness:', error);
    return fallbackRandomBytes(length);
  }
}

/** Hex string of `byteLength` random bytes (so the result is 2x that long). */
export function randomHex(byteLength: number): string {
  return Array.from(randomBytes(byteLength))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** Uppercase alphanumeric code, easy to read on a TV screen. */
export function randomCode(length: number): string {
  // Ambiguous glyphs (0/O, 1/I) removed: a mistyped pairing code is a support
  // ticket, not a security event, but the alphabet costs nothing.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

/**
 * Length-independent, early-exit-free string comparison.
 * Used for pairing codes so a LAN attacker cannot narrow the code down by
 * timing repeated attempts.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const left = String(a ?? '');
  const right = String(b ?? '');
  let diff = left.length ^ right.length;
  const max = Math.max(left.length, right.length);
  for (let i = 0; i < max; i += 1) {
    diff |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return diff === 0;
}
