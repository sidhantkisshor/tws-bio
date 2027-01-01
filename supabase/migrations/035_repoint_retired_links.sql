-- 035: repoint two short links that open retired offers
--
-- APPLIED 2027-01-01. Data only, no schema change. Applied to production via Supabase API.
--
-- What changes:
--   cp   Dhan sign-up            -> https://twsgurukulx.com/hitpoint-live-invite
--        Dhan was removed as a Hitpoint Live Club broker on 2026-09-21. The
--        club page now lists CoinSwitch, Delta Exchange and Mudrex.
--   kit  twsgurukulx.com/algo-kit -> https://twsgurukulx.com/tools/scalping-algo
--        The Algo Kit was retired on 2026-10-29. The old page already answers
--        with a 301 to this address, so this only removes the extra hop.
--
-- Not changed: `dhan` opens the same Dhan sign-up as `cp` did. Old video
-- descriptions name Dhan next to it, so whether it moves too is the owner's
-- call. To move it, add 'dhan' beside 'cp' in the first UPDATE.
--
-- Click history stays: the rows are updated, never replaced. Deep links are
-- cleared so a phone cannot still open the old app.
--
-- PREFLIGHT (read-only). Save the output of 1, it is the rollback.
--   1. SELECT short_code, original_url, title, link_type, ios_deep_link,
--        android_deep_link, fallback_url, is_active, expires_at, max_clicks
--      FROM public.links WHERE short_code IN ('cp', 'kit', 'dhan');
--      Read is_active, expires_at and max_clicks for cp and kit. The UPDATEs do
--      not change them, so a link that is off, expired or out of clicks stays
--      dead after this runs. Fix that row in the dashboard first.
--   2. Every other link to a retired offer or a dead host. Review each row:
--      SELECT short_code, original_url, is_active, total_clicks
--      FROM public.links
--      WHERE concat_ws(' ', original_url, fallback_url, ios_deep_link, android_deep_link)
--        ~* '(dhan\.co|algo-kit|mentorship|cohort|11-day|findmyedge\.app|//(etm|wow|ic|rfactor)\.|twsgurukul\.com|hitpoint\.app)'
--      ORDER BY total_clicks DESC;
--
-- VERIFY: the UPDATEs return one row for cp and one for kit. Then
--   curl -sI https://tws.bio/cp   and   curl -sI https://tws.bio/kit

BEGIN;

UPDATE public.links
SET original_url = 'https://twsgurukulx.com/hitpoint-live-invite',
    title = 'Hitpoint Live Club',
    link_type = 'url',
    ios_deep_link = NULL,
    android_deep_link = NULL,
    fallback_url = NULL
WHERE short_code IN ('cp')
RETURNING short_code, original_url, is_active;

UPDATE public.links
SET original_url = 'https://twsgurukulx.com/tools/scalping-algo',
    title = 'Scalping algo',
    link_type = 'url',
    ios_deep_link = NULL,
    android_deep_link = NULL,
    fallback_url = NULL
WHERE short_code = 'kit'
RETURNING short_code, original_url, is_active;

COMMIT;
