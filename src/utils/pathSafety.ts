/**
 * Filesystem-name policy for values that come from outside the app.
 *
 * Song ids, cover art ids and playlist ids are chosen by the remote server, so
 * they are untrusted input even when the server is the user's own: a hostile or
 * compromised Navidrome/Subsonic instance can answer with `../../databases/foo`
 * and steer writes and deletes outside the cache directory.
 *
 * Every id that becomes part of a path must pass through here. Keeping the rule
 * in one module (instead of one ad-hoc regex per call site) is what makes that
 * guarantee auditable.
 */

const DEFAULT_MAX_LENGTH = 120;

/**
 * Collapse anything that is not `[A-Za-z0-9_-]` into `_`.
 * That removes `/`, `\`, `.` and NUL, so the result can never traverse or
 * escape the directory it is joined to.
 */
export function sanitizePathToken(value: string, maxLength: number = DEFAULT_MAX_LENGTH): string {
  return String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .slice(0, maxLength);
}

/**
 * Same rule for file extensions, which arrive as `Song.suffix`.
 * Extensions are short and alphanumeric by nature; anything else is dropped
 * rather than rewritten, so a bogus suffix yields an extension-less file
 * instead of a surprising one.
 */
export function sanitizeExtension(value: string | undefined): string {
  const cleaned = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  return cleaned.slice(0, 12);
}
