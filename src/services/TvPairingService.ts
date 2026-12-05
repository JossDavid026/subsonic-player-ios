/**
 * Policy for pairing a television with a cloud account.
 *
 * The previous design handed the Navidrome password to whatever address a QR
 * code named, over plain HTTP on the local network. This one inverts the flow:
 * the television asks the API for a pairing request, shows the short code it
 * gets back, and polls until an already-authenticated phone approves it. What
 * the TV finally receives is a session token of its own, revocable from the
 * phone, which it uses over TLS to read the server configuration.
 *
 * That leaves nothing sensitive on the local network — the QR carries only a
 * code that is useless without an approving account — so this module has no
 * network concerns left, only the rules about what a code may look like.
 *
 * Keeping those rules here (and not inline in the two screens) is what stops
 * the two ends of the handshake from drifting apart, which is exactly how the
 * old version ended up accepting payloads the sender never validated.
 */

export const TV_PAIRING_ACTION = 'subsonic_tv_pair_v3';
export const TV_PAIRING_CODE_LENGTH = 8;

/** Payload encoded in the QR the TV renders. */
export interface TvPairingOffer {
  action: typeof TV_PAIRING_ACTION;
  code: string;
}

export interface TvPairingParseResult<T> {
  value: T | null;
  error: string | null;
}

export class TvPairingService {
  static encodeOffer(code: string): string {
    const offer: TvPairingOffer = { action: TV_PAIRING_ACTION, code };
    return JSON.stringify(offer);
  }

  /** Shared shape check, so the QR path and the typed path cannot diverge. */
  static normalizeCode(value: string): string {
    return String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  static isValidCode(value: string): boolean {
    const code = TvPairingService.normalizeCode(value);
    return code.length === TV_PAIRING_CODE_LENGTH;
  }

  /**
   * Phone side. A scanned code is not a secret and cannot redirect anything —
   * approval always goes to this app's own API over TLS — so the only thing to
   * reject here is a code that is not ours.
   */
  static parseOffer(raw: string): TvPairingParseResult<string> {
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { value: null, error: 'Este código QR no pertenece a Disaylix TV.' };
    }

    if (!parsed || parsed.action !== TV_PAIRING_ACTION) {
      return {
        value: null,
        error:
          'Este código QR no pertenece a Disaylix TV, o la app de la televisión ' +
          'es una versión anterior. Actualízala.',
      };
    }

    const code = TvPairingService.normalizeCode(parsed.code);
    if (code.length !== TV_PAIRING_CODE_LENGTH) {
      return { value: null, error: 'El código de emparejamiento no es válido.' };
    }

    return { value: code, error: null };
  }

  /** Human-friendly grouping: ABCD-EFGH. Display only. */
  static formatCodeForDisplay(code: string): string {
    const normalized = TvPairingService.normalizeCode(code);
    if (normalized.length !== TV_PAIRING_CODE_LENGTH) return normalized;
    return `${normalized.slice(0, 4)}-${normalized.slice(4)}`;
  }
}
