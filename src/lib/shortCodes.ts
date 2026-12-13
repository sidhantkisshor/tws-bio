/**
 * Short codes share the URL root with the app's own routes: `/dashboard` is a
 * page, `/abc123` is a link. Next.js matches a static route before the
 * `[shortCode]` route, so a link saved under one of these names is created but
 * can never be opened. Every top-level route in src/app must be listed here
 * (src/lib/__tests__/shortCodes.test.ts enforces it), and the database keeps
 * the same list in the `short_code_not_reserved` check constraint.
 */
export const RESERVED_SHORT_CODES: ReadonlySet<string> = new Set([
  // Routes in src/app
  'auth',
  'dashboard',
  'login',
  'r',
  'resources',
  'signup',
  // Next.js metadata routes (opengraph-image.tsx today, the rest if added)
  'apple-icon',
  'icon',
  'manifest',
  'opengraph-image',
  'robots',
  'sitemap',
  'twitter-image',
  // Names an app route may want later
  'admin',
  'api',
  'settings',
])

export function isReservedShortCode(code: string): boolean {
  return RESERVED_SHORT_CODES.has(code.trim().toLowerCase())
}

/**
 * The shape every stored short code has: the create RPCs have only accepted
 * `[a-zA-Z0-9-]` since migration 007, and `chk_short_code_length` caps codes
 * at 50. A path segment outside this shape (`favicon.ico`, `wp-login.php`,
 * `.env`) cannot be a link, so the redirect answers it without a lookup.
 */
export const SHORT_CODE_PATTERN = /^[A-Za-z0-9-]{1,50}$/

export function hasShortCodeShape(code: string): boolean {
  return SHORT_CODE_PATTERN.test(code)
}

// Punctuation that video descriptions and captions glue onto the end of a link:
// a footnote star ("tws.bio/dhan*"), a full stop, a comma, a closing bracket or
// quote. YouTube keeps the star in the URL it opens (seen 2026-11-29: two
// descriptions open tws.bio/dhan%2A), so without this the visitor gets a 404.
// Phone keyboards and document editors curl quotes and fold "..." into one
// ellipsis character, so those come too: right single quote (U+2019), right
// double quote (U+201D), ellipsis (U+2026), right guillemet (U+00BB) and ">".
const TRAILING_PUNCTUATION = /[*.,;:!?)\]}'">\u2019\u201D\u2026\u00BB]+$/

/**
 * `segment` with trailing punctuation removed, or null when it has none or is
 * not valid percent-encoding. The result is not checked against any shape:
 * each route checks it against its own (a short code, a Resource Drop slug).
 */
export function stripTrailingPunctuation(segment: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(segment)
  } catch {
    return null
  }
  const cleaned = decoded.replace(TRAILING_PUNCTUATION, '')
  return cleaned === decoded ? null : cleaned
}

/**
 * The code a mangled path segment was meant to be, or null when there is none.
 * Only trailing punctuation is removed, and only when what is left has the
 * stored shape, so `favicon.ico`, `wp-login.php` and `.env` stay unmatched. The
 * lookup still decides whether the cleaned code is a real link.
 */
export function codeWithoutTrailingPunctuation(segment: string): string | null {
  const cleaned = stripTrailingPunctuation(segment)
  if (cleaned === null || !hasShortCodeShape(cleaned)) return null
  return cleaned
}
