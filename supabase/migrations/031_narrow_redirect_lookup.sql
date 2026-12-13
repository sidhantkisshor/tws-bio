-- Migration 031: Narrow the anonymous redirect lookup, and stop anon calling the create RPCs
--
-- APPLIED to production on 2026-12-13 through the Supabase MCP (preflight and verify passed: owner postgres, anon can call the lookup but not the create functions, live redirects 307).
-- Before re-running anywhere else, run the preflight below: the remote has drifted from these files before (CLAUDE.md).
--
-- Why (audit 2026-12-13, findings A2 and R8): get_link_by_short_code is SECURITY
-- DEFINER, granted to anon and returned `SELECT *`. Anyone holding the public
-- anon key could read the whole row of any active link from its short code:
-- user_id, title, tags, max_clicks, total_clicks, campaign_id and the ghost
-- columns. The redirect reads only ten of them.
--
-- What changes:
--   1. get_link_by_short_code returns only the columns the redirect route
--      (src/app/[shortCode]/route.ts) and the create form's "is this code
--      taken" check use. total_clicks comes back only for a link with a click
--      limit, because the route needs it for nothing else; for every other
--      link it is NULL, so click totals are no longer public. The route reads
--      `link.max_clicks && (link.total_clicks ?? 0) >= link.max_clicks`, which
--      is unchanged by a NULL total on an uncapped link. The function keeps its
--      name and argument, so the code already deployed keeps working.
--      A RETURNS type cannot change through CREATE OR REPLACE, so it is dropped
--      and created again inside this migration's transaction, then re-granted.
--   2. create_link and create_deep_link: EXECUTE revoked from PUBLIC and anon,
--      granted to authenticated and service_role. Since 019 both refuse a call
--      with no session ("You must be signed in to create links"), so anon loses
--      nothing it could use. authenticated is granted explicitly because its
--      access may have come only through PUBLIC.
--
-- Not changed here: record_click_and_increment and resource_drop_link_id stay
-- anon-executable, because both redirect routes call them with the anon key.
-- get_links_by_ids is revoked in 032, after the app that stopped calling it is
-- deployed.
--
-- PREFLIGHT (read-only)
--
-- 1. Exactly one get_link_by_short_code, taking (p_short_code text). Safe when
--    this returns one row with args "p_short_code text".
--      SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
--      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--      WHERE n.nspname = 'public' AND p.proname = 'get_link_by_short_code';
--
-- 2. Nothing depends on it (a view or another function would block the DROP).
--    Safe when this returns 0 rows.
--      SELECT classid::regclass, objid, deptype FROM pg_depend
--      WHERE refobjid = 'public.get_link_by_short_code(text)'::regprocedure
--        AND deptype <> 'i';
--
-- 3. The create functions have the signatures named below. Safe when both rows
--    are listed.
--      SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
--      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--      WHERE n.nspname = 'public' AND p.proname IN ('create_link', 'create_deep_link');
--
-- 4. The role applying this owns the function and the table. DROP then CREATE
--    makes the applying role the new owner, and a SECURITY DEFINER lookup run
--    by an owner that neither owns links nor bypasses RLS would find nothing,
--    so every short link would 404. Safe when all three names match (checked
--    2026-12-13: postgres, postgres, postgres).
--      SELECT (SELECT proowner::regrole FROM pg_proc
--               WHERE oid = 'public.get_link_by_short_code(text)'::regprocedure) AS fn_owner,
--             (SELECT relowner::regrole FROM pg_class WHERE oid = 'public.links'::regclass) AS links_owner,
--             current_user;
--
-- VERIFY (after applying)
--   SELECT p.proname,
--          has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
--          has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
--          pg_get_function_result(p.oid) AS returns
--   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--   WHERE n.nspname = 'public'
--     AND p.proname IN ('get_link_by_short_code', 'create_link', 'create_deep_link');
--   Expected: get_link_by_short_code anon true, auth true, returns TABLE(id uuid, ...);
--   create_link and create_deep_link anon false, auth true.
--   Then a live click on a known short link still redirects (307) and records.

DROP FUNCTION public.get_link_by_short_code(text);

CREATE FUNCTION public.get_link_by_short_code(p_short_code text)
RETURNS TABLE (
  id uuid,
  short_code text,
  original_url text,
  ios_deep_link text,
  android_deep_link text,
  fallback_url text,
  link_type public.link_type,
  expires_at timestamptz,
  max_clicks integer,
  total_clicks integer,
  campaign_id uuid
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = 'public'
AS $$
  SELECT l.id,
         l.short_code,
         l.original_url,
         l.ios_deep_link,
         l.android_deep_link,
         l.fallback_url,
         l.link_type,
         l.expires_at,
         l.max_clicks,
         CASE WHEN l.max_clicks IS NOT NULL THEN l.total_clicks END,
         l.campaign_id
  FROM public.links l
  WHERE l.short_code = p_short_code AND l.is_active = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_link_by_short_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_link_by_short_code(text) TO anon, authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.create_link(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_link(text, text, uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.create_deep_link(text, text, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_deep_link(text, text, uuid, text, text, text) TO authenticated, service_role;
