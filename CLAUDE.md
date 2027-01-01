# CLAUDE.md

## Project Overview

tws.bio is a URL shortener with analytics and mobile deep linking: Next.js 16 (App Router), React 19, TypeScript 6, Tailwind CSS v4, Supabase (PostgreSQL + Auth).

## Commands

```bash
npm run dev       # Start dev server (Next.js)
npm run build     # Production build
npm run start     # Start production server
npm run lint      # ESLint 10 (flat config, eslint.config.mjs): typescript-eslint recommended, Next.js rules, react-hooks
npm run test      # Vitest (run mode), unit tests for pure functions and the redirect routes
npm run typecheck # tsc --noEmit
```

`next build` does not run ESLint and there is no CI, so run `npm run lint`, `npm run typecheck` and `npm run test` before pushing.

Vitest (`vitest.config.ts`, `environment: node`); specs live in `src/**/__tests__/`. They cover the two redirect route handlers (`[shortCode]` and `r/[slug]`, run with Supabase and `after()` mocked), URL safety, short codes (including checks that every top-level route is reserved and that migration 027's SQL list matches), the measurement layer (`sgtm`, `forwardParams`, `shortLinkAttribution`, `clickContext`), and the dashboard logic modules. Add tests for pure/logic functions; there is no component/E2E harness.

**Runtime:** Node 24 is pinned via `engines.node` (`^24.0.0`) and `.nvmrc`. Vercel builds with `engines.node` (the dashboard "Node.js Version" setting still reads 22.x and is overridden). Keep the two files in step and check the build log after changing them: a range Vercel cannot resolve to a supported major (22.x, 24.x, 26.x) fails the build.

**Region:** functions are pinned to `bom1` (Mumbai) by `"regions"` in `vercel.json`, because the Supabase database is in AWS `ap-south-1` and most clicks come from India. Every redirect waits on one database lookup; in `iad1` (the default) a lookup took about 1 second. Keep the function region next to the database, use one region only. Check on a live response: `X-Vercel-Id` reads `<edge>::<function region>::<id>`.

## Environment Variables

Required in `.env.local`:
```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
NEXT_PUBLIC_APP_URL=              # e.g. http://localhost:3000
NEXT_PUBLIC_SHORT_DOMAIN=         # e.g. tws.bio
```

Optional, for server-side click measurement (see "Measurement and Tagging"). Each degrades to "measurement disabled" when unset. There is no client-side container ID here on purpose:
```
SGTM_CLICKS=                      # server-only, must be `on` to send clicks at all (off by default, see below)
SGTM_ENDPOINT=                    # server-only, GTM server container base URL
GA4_MEASUREMENT_ID=               # server-only, GA4 property the server container forwards to
SGTM_CID_SALT=                    # server-only, salt for the derived cookieless client ID
SHORTLINK_AUTOTAG=                # optional, `off` disables default utm auto-tagging (anything else, or unset, leaves it on)
```

Server-only, needed for clicks to be stored at all. Vercel has it (sensitive) for Production and Preview; without it the redirects still work, but no click is recorded and each one logs `CLICK_WRITE_KEY is not set`:
```
CLICK_WRITE_KEY=                  # server-only, checked by the database before it writes a click (migration 033)
```

## Architecture

### Supabase Client Pattern

Use the client that matches where the code runs (each reads the session from a different place):
- `src/lib/supabase/client.ts`: browser client (`createBrowserClient`), Client Components and hooks
- `src/lib/supabase/server.ts`: server client (async, `cookies()` from `next/headers`), Server Components and Route Handlers
- `src/lib/supabase/middleware.ts`: middleware client (on `NextRequest`), only used by `src/proxy.ts`

The two redirect route handlers (`[shortCode]` and `r/[slug]`) use a fourth kind: a module-level anon `supabase-js` client with no session, calling only SECURITY DEFINER RPCs that anon may execute (skips cookie work on the hottest path). Every call has a timeout (`.abortSignal(AbortSignal.timeout(...))`): 2.5 s for the link lookup, 5 s for the click write (`CLICK_RPC_TIMEOUT_MS` in `src/lib/clickContext.ts`).

### Middleware

The session-refresh middleware is `src/proxy.ts` (exports `proxy` + route matcher config), a Next.js 16 convention. If downgrading, rename to `src/middleware.ts`.

### Route Structure

| Route | Type | Purpose |
|---|---|---|
| `/` | Server Component + Client islands | Home page with link creation form. Static |
| `/login` | Server Component + client form | Email/password + Google OAuth login. Static |
| `/signup` | Server Component | Invite-only notice. Sign-ups are disabled on the Supabase project and the owner creates accounts, so there is no registration form. Static |
| `/dashboard/*` | Server Components | Overview, links, link detail, analytics, campaigns, campaign detail, create, health. `dashboard/layout.tsx` guards them all (`redirect('/login')`); each has a `loading.tsx` skeleton |
| `/dashboard/health` | Server Component + Server Action | Link problems from `linkHealth` rules (placeholder or looping destination, expired, near or at the click cap, paused, quiet). "Check destinations now" runs `checkDestinations` in a Server Action (`health/actions.ts`): re-checks the user, checks only the owner's active links, blocks private hosts, host names that resolve to a private address (DNS lookup on every hop) and the short domain on every redirect hop, retries HEAD failures with GET, stops starting new checks after a 45 s budget (`maxDuration` 60). Never runs on page load |
| `/[shortCode]` | Route Handler (GET) | Core redirect + deep link handling + analytics tracking. Next.js also runs it for HEAD |
| `/r/[slug]` | Route Handler (GET) | TWS Resource Drop short links: 302 to `twsgurukulx.com/r/{slug}` without waiting on the DB (`src/lib/resourceDrop.ts`). The Resource Drop Desk writes to the TWS CRM and cannot reach this database, so no link is created up front. In `after()`, `resource_drop_link_id_keyed` (migrations 021 and 033) finds or creates a `links` row `short_code = 'r/{slug}'` tagged `resource-drop`, then `record_click_keyed` logs the click. Bots skipped; creation capped at 20 new rows an hour. |
| `/auth/callback` | Route Handler (GET) | PKCE OAuth code exchange |
| `/auth/signout` | Route Handler | Signs out user, clears session |

### Key Data Flow

1. **Link creation**: requires authentication. Client calls `create_link` or `create_deep_link` Supabase RPC (SECURITY DEFINER); since migration 019 both reject callers with no session (`auth.uid() IS NULL` → "You must be signed in to create links") and own the row to the caller via `COALESCE(p_user_id, auth.uid())`. These RPCs are the only write path to `links`: since migration 026 there is no INSERT policy, so RLS refuses a direct REST insert. `CreateLinkForm` shows a sign-in gate to anonymous visitors. It also refuses a reserved code (`RESERVED_SHORT_CODES` in `src/lib/shortCodes.ts`: the app's own top-level route names, which Next.js serves before `[shortCode]`; migration 027 adds the same list as a CHECK) and a destination that is another tws.bio short link (`isValidUrl`, which treats `//code` and a trailing-dot host as the same path and host), and an app link on tws.bio itself (`pointsAtOwnHost`). A pasted destination loses the tags a short link stamped on it (`stripShortLinkTags`: when `utm_medium=short_link`, the three default `utm_*` keys come off), so they cannot freeze into the link. Create and Edit Link both run these. The home page lists only the signed-in owner's links: the old `anon_links` localStorage path for links made anonymously before 019 is gone.
2. **Redirect**: `GET /[shortCode]` first checks the path has the shape of a stored code (`hasShortCodeShape`), so `/favicon.ico`, `/robots.txt` and scanner probes get the branded 404 with no database call. Then it looks up the active link. A failed or timed-out lookup returns a logged 503 page with `Retry-After`, never "not found". An expired link, a link at its click limit, and a link whose destination or web fallback is the same short link (a loop) get a 410 page. Deep links get an Android intent redirect or the HTML page with a JS redirect and fallback timeout; standard links get a `no-store` 307. Status pages: `src/lib/linkPages.ts`.
3. **Analytics**: tracked via `after()` during redirect, calling the `record_click_keyed` RPC with `CLICK_WRITE_KEY` (migration 033). It checks the key's sha256 against `private.click_write_keys`, then runs `record_click_and_increment` (inserts into `clicks` and bumps `links.total_clicks`). The anon key ships to every browser, so the second, server-only key is what keeps anyone else from writing clicks straight through the REST API. Only the three responses that send the visitor on (307, Android intent, deep-link page) record a click, and only for a GET from a user agent that is not a bot or link preview (`shouldRecordClick` in `src/lib/clickContext.ts`). Click totals from before this filter shipped (October 2026) still include some bot and HEAD requests, left in on purpose.
4. **Auth**: email/password or Google OAuth → PKCE exchange at `/auth/callback` → session refreshed by middleware on every request. Sign-out uses `<form action="/auth/signout" method="post">`. Auth redirect routes resolve origin from `NEXT_PUBLIC_APP_URL`, falling back to `requestUrl.origin`.
5. **Dashboard**: Server Components. Each page starts its queries together, and a failing query shows an inline error in its own section. Every chart is server-rendered SVG (`BarChart`, `Heatmap`, `BarList`, `MiniSparkline`): no chart library. Overview, Analytics, link detail and campaign detail group referrers by platform (`src/lib/sources.ts`; the RPC names a missing referrer "Direct"), and their source panels never start before 2026-07-15 because older clicks have no stored referrer (`referrerWindowStart`). Migration 030 adds `get_click_heatmap` (IST weekday x hour) and `get_link_click_windows` (each link's clicks in this window and the one before), both SECURITY INVOKER, fetched via `src/lib/insights.ts`. Days are India Standard Time days (`src/lib/analytics.ts`, and `get_clicks_over_time` since migration 022). A window ends now, partway through today, so every Change figure compares it with the same length of time just before it (`rangeWindow().priorSince` = since - (now - since)); the dotted prior line on charts uses whole days (`chartPriorSince`). The Links page is server-paginated (`PAGE_SIZE` 20) through async `searchParams`.
6. **Auth on public pages**: `useAuth` (`src/hooks/useAuth.ts`) checks `document.cookie` for a Supabase session cookie first. With none it settles to signed-out without loading supabase-js, so anonymous visitors never download it.

### Deep Link System

`src/lib/deeplinks.ts` maps 30+ platform URLs to native app URI schemes (iOS/Android). `CreateLinkForm` calls `detectDeepLinks()` on URL input change to auto-fill deep link fields.

### Measurement and Tagging

tws.bio reports into the business's shared measurement stack and uses exactly one piece of it:
- Server container `GTM-PTXDM3M7` at `https://sgtm.tradingwithsidhant.com`. Its GA4 client claims `/g/collect`; an "All GA4 client events" trigger forwards everything to GA4 `G-L7PYFJM9QB`, the same property tradingwithsidhant.com reports into.
- Web container `GTM-P3PR2NBT` is **not** installed here, on purpose (below).

**There is deliberately no client-side tagging.** App pages (`/`, `/dashboard/*`, `/login`, ...) load no GTM container, no GA4, no pixel, no session recorder, and push nothing to a dataLayer. tws.bio is a private link tool built to replace a Bitly subscription; its users are the business itself, so there is no audience to build and no reason to hand a third party a record of internal work. Installing the shared web container would also fire the Meta pixel and Microsoft Clarity on every dashboard page (those tags fire on all pages with no hostname condition). Do not add a container here without deciding that question again.

What tws.bio measures is the **click**, server-side, whether or not anyone has the dashboard open. A short link is a redirect, so there is no page to run a tag on: `src/lib/sgtm.ts` posts a GA4 Measurement Protocol v2 hit from the `[shortCode]` redirect's `after()` block to the server container (`sendClickToServerContainer`, event `short_link_click`). The client ID is derived from IP + user agent + `SGTM_CID_SALT` (`deriveClientId`); the session ID buckets by a 30-minute window (`deriveSessionId`). `isLikelyBot()` drops crawler and uptime-monitor traffic before GA4, and `shouldRecordClick()` uses it to keep the same traffic out of the `clicks` table.

**This path is off by default.** It sends only when `SGTM_CLICKS=on` (`isClickTaggingEnabled`). A cookieless server hit cannot join the visitor's browser session, so in the shared property G-L7PYFJM9QB each click shows up as a new user with an "Unassigned / (not set)" session and drowns the real website numbers. Clicks are still stored in `clicks`, and the destination visit keeps the link's `utm_*` tags. Before turning it back on, point `GA4_MEASUREMENT_ID` at a separate GA4 property.

**Naming constraint**: the server container forwards a whitelist of standard GA4/Meta event names to the Meta Conversions API (pixel `1139413964970750`) as business conversions, including `page_view`, `sign_up` and `purchase`. The click event is named `short_link_click`, deliberately off that whitelist. Any new event sent from here must stay off it, or tool activity is counted as a business conversion and corrupts Meta's ad optimisation.

**Attribution forwarding and auto-tagging**: `src/lib/forwardParams.ts` forwards an allowlist of inbound `utm_*` params and vendor click IDs (`gclid`, `fbclid`, `ttclid`, ...) to the destination. `src/lib/shortLinkAttribution.ts` stamps default `utm_source`/`utm_medium`/`utm_campaign` on clicks that arrive with none: `utm_medium=short_link`, `utm_campaign=<short code>`, and `utm_source` is the clicking site from the `Referer` (`attributionSource`): host without `www.`, or the app's package name for an `android-app://` referrer (the 307 keeps the original page as referrer, so a fixed `tws.bio` would erase the real platform in GA4). With no referrer, or a tws.bio referrer, `utm_source` is `tws.bio`. A click from one of the business's own sites (`BUSINESS_DOMAINS`: tradingwithsidhant.com, twsgurukulx.com, hitpoint.live, hitpoint.app (old short links) and subdomains, all one GA4 property) gets nothing stamped, so the session keeps its original source. `resolveDestination()` in `src/lib/redirectSafety.ts` runs both in order: forward the click's own params, then stamp defaults only if neither the destination nor the click already carries `utm_source`/`medium`/`campaign`. Kill switch: `SHORTLINK_AUTOTAG=off`, effective next request, no deploy. Because `Location` depends on `Referer`, every redirect must stay `no-store` (a cacheable redirect would need `Vary: Referer`). `utm_medium=short_link` matches no GA4 default channel rule, so clicks from sites GA4 does not classify land in "Unassigned" unless the property gets a custom channel group.

### Security in Redirect Handler

`src/lib/redirectSafety.ts` validates URLs against a `SAFE_DEEP_LINK_SCHEMES` allowlist and the `BLOCKED_HOSTNAMES` regex, and rejects `javascript:`, `data:`, `vbscript:`. The route sets `Content-Security-Policy` and `X-Frame-Options: DENY` on deep link HTML responses.

### Database

Tables: `links` (short_code, original_url, ios/android deep links, fallback_url, link_type enum, total_clicks), `clicks` (per-click records), `profiles` (extends auth.users). Ghost tables not wired into the app: `custom_domains`, `api_keys`. Ghost columns on `links`: `password_hash`, `unique_clicks` (always 0, nothing increments it), `custom_meta`, `qr_code_url`. `tags` is live: Resource Drop rows carry `resource-drop` (migration 021).

RLS policies call `auth.uid()` directly, never the old `public.uid()` wrapper (migration 025 removed it and its check refuses a leftover call). Migration 029 masked pre-2026-07-15 click IPs; that cannot be undone.

RLS is enabled on all tables. `SECURITY DEFINER` RPCs (`create_link`, `create_deep_link`, `get_link_by_short_code`, `record_click_keyed`, `resource_drop_link_id_keyed` and the two unkeyed functions they call) bypass RLS intentionally, all with `SET search_path = 'public'`. The analytics aggregation RPCs (`get_clicks_over_time`, `get_*_breakdown`, `get_total_clicks`) are SECURITY INVOKER on purpose so clicks RLS applies. Anonymous SELECT on `links` is disabled (owner-only); the redirect path uses `get_link_by_short_code`, which since 031 returns only the columns the redirect reads (`total_clicks` only for a link with a click limit). `get_links_by_ids(uuid[])` (018) is no longer called by the app and 032 revoked it from every API role.

Click writes need `CLICK_WRITE_KEY` (033). The database stores only its sha256, in `private.click_write_keys` (the `private` schema is not exposed by the API and no API role can read it). To rotate: insert the new key's sha256 (`decode('<hex>', 'hex')`), set the new value in Vercel for Production and Preview, redeploy, check that a click records, then delete the old row.

Migrations are in `supabase/migrations/` (001-035 + a timestamped drop). The remote DB is managed via the Supabase MCP `apply_migration` tool; local files are the canonical intent but the remote drifted historically, so always preflight actual remote state (`pg_proc`, `pg_indexes`, `pg_policies`) before applying. All of 001-034 are applied to production (031 to 034 on 2026-12-13). 035 (repoints `cp` and `kit` away from retired offers) is data-only and NOT applied yet. 036 (adds `essentials`) waits in `supabase/migrations-pending/`, outside any bulk run, until twsgurukulx.com/essentials answers 200; apply it then and move it into `supabase/migrations/`. Since 034 the unkeyed `record_click_and_increment` and `resource_drop_link_id` are callable only by `service_role` and by the keyed functions' owner. Supabase's default privileges grant anon EXECUTE on every new public function, so if either is ever dropped and re-created, re-run 034 afterwards; and an Instant Rollback to a build from before PR 23 stores no clicks unless those grants are restored. Some (021 among them) were run in the SQL editor and are missing from `supabase_migrations.schema_migrations`: confirm what is applied from `pg_proc` / `pg_policies`, not from that table. `_repair_backup_20260718` holds the pre-repair state from migration 020 (link ownership, deep-link URIs, `total_clicks`); keep it until nobody needs a rollback. 029 masked the full IPs of 17,219 clicks from before 2026-07-15 (cannot be undone); newer rows get masked IPs, derived referrer domains, and country from `x-vercel-ip-country` (migration 017; NULL in local dev). Clicks before 2026-07-15 have NULL `referrer_domain` and `country`.

Since 028, `authenticated` may UPDATE only these columns of `links`: `original_url`, `ios_deep_link`, `android_deep_link`, `fallback_url`, `expires_at`, `max_clicks`, `is_active`, `campaign_id`; `anon` may UPDATE nothing. A new column the dashboard edits needs its own `GRANT UPDATE (<column>) ON public.links TO authenticated` in a migration first, or the save fails with "permission denied for table links". Since 027 and 028, links also refuse a reserved short code and a non-http(s) `original_url` (CHECK constraints, NOT VALID).

## Conventions

- **Path alias**: `@/*` maps to `./src/*`
- **Components**: named exports; `page.tsx` files use `export default` (Next.js requirement)
- **DB types**: derived from `Database` in `src/types/database.ts`
- **Styling**: inline Tailwind utility classes only. The look is "Day Book", an editorial ledger in the TWS brand colors (twsgurukulx palette: Deep Slate, Burnt Amber, warm paper, Wealth Teal, signal red). Use the semantic tokens in `src/app/globals.css` (`bg-page`, `bg-surface`, `bg-sunk`, `text-ink`, `text-text-2`, `text-text-3`, `border-rule`, `border-edge`, `bg-accent-fill`, `text-accent-text`, `bg-accent-soft`, `text-pos`, `text-neg`, `bg-hm0` to `bg-hm5`), never raw hex. The old shadcn names (`bg-primary`, `text-muted-foreground`...) map onto them. Amber has few jobs: the one filled action per view, the active tab underline, focus, text links, at most two marked points per chart. Gains are teal with a sign, losses red in parentheses (`ledgerFormat.ts`), so color is never the only signal. No glow, blur, gradient, shadow cards or rounded card grids: a section opens with a 2px ink rule (`rule-open`), a total or headline figure gets the double rule (`rule-total`). Radius 3px for controls (`rounded-ctl`), 6px for raised panels and dialogs (`rounded-panel`)
- **Theme**: light and dark. `ThemeScript` (`src/components/theme`) sets `data-theme` on `<html>` before first paint from localStorage `tws-theme` (light, dark, system), falling back to `prefers-color-scheme`. `dark:` utilities match `[data-theme=dark]`. Every new token needs a value in both themes, at 4.5:1 for text and 3:1 for control edges and chart marks
- **Design system**: controls use the primitive sizes, 44px tall on phones and 36px on desktop (`size="lg"` 40px, `size="sm"` 32px); no one-off heights. Focus uses the `focus-ring` utility, checkboxes the `checkbox` utility. Fonts (`src/app/fonts.ts`): Satoshi (local woff2 in `src/app/_fonts`, 400/500/700) for the interface, Newsreader (`font-serif`, `type-title` / `type-figure` / `type-h2`) for titles and KPI figures, JetBrains Mono (`font-mono`) only for short codes, URLs and UTM keys. Numbers are never mono: tabular figures. Shell and building blocks: `DashboardMasthead` ("/" opens `FindLink`), `PageHeader`, `Section`, `KpiRow` + `StatCell`, `BarList`, `SourcesPanel`, `AttributionPreview`. A link that looks like a button is `<Link className={buttonVariants(...)}>`, never `<Button render={<Link />}>`. Dates go through `formatDate` ("20 Oct 2026", India time). Copy feedback is the button label changing to "Copied", not a toast. The status pages in `src/lib/linkPages.ts` stay webfont-free (system serif and sans, light/dark via `prefers-color-scheme`)
- **Short codes**: 6-char alphanumeric random; custom codes are lowercase alphanumeric + hyphens and never a reserved route name (`RESERVED_SHORT_CODES`). A path not matching `SHORT_CODE_PATTERN` never reaches the database
- **Utilities** in `src/lib/utils.ts`: `cn()`, `generateShortCode()`, `getShortUrl()`, `isValidUrl()`, `normalizeUrl()`

## Known Issues

- No rate limiting on link creation or redirect endpoints (would need Redis/Upstash)
- A tag-server outage surfaces only as a `console.error` from `route.ts` (`'failed'` is logged, `'skipped'` deliberately is not). No alert; a sustained GA4 gap is found by reading logs
- `max_clicks` is a soft cap: the redirect checks the count, then records the click in a separate call, so a burst can pass the limit by a few. The Edit Link dialog says "Approximate"
- Safari on iPadOS 13+ sends the same user agent as Safari on a Mac, so those clicks are stored as macOS desktop and get the desktop redirect, not the app deep link (`src/lib/userAgent.ts`)
- The Links page and Health read every one of the owner's links (1,000 rows per request, extra pages in parallel) to count filter chips and rank problems. Fine at a few hundred links; Resource Drop adds rows on its own (up to 20 an hour), so if the count reaches the thousands, move the chip and kind counts into a SECURITY INVOKER `GROUP BY` RPC
- The destination check on Health sends HEAD, then GET when HEAD fails, from a Vercel function. Some sites answer bots differently, so "broken" is a reason to open the link, not proof. It resolves each host before fetching, but fetch resolves it again on connect, so a DNS answer that changes in between (rebinding) is not caught
- The Resource Drop creation cap (20 new rows an hour) is shared by every slug, and any well-formed slug is accepted because twsgurukulx.com answers 200 for unknown ones, so visits to made-up slugs can fill the cap for the hour. Clicks on a real new slug then go uncounted until it frees; the redirect itself is unaffected
- The markdown files in `docs/` are historical records of finished or superseded work. Do not execute them; this file and the code are the current state
