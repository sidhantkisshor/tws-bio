-- 034: take the unkeyed click writes away from the API roles
--
-- APPLIED to production on 2026-12-13, after PR 23 went live and a real click
-- on each route recorded through the keyed functions. Verify passed, a real
-- click still recorded afterwards, and a direct REST call to the unkeyed
-- function now gets 42501.
--
-- APPLY ONLY AFTER the app that calls record_click_keyed and
-- resource_drop_link_id_keyed (033) is live AND a real click on production has
-- been seen to record. Applied any earlier, every click stops being stored.
--
-- The keyed functions still reach these two: they are SECURITY DEFINER and
-- owned by postgres, which keeps EXECUTE.
--
-- After this, a Vercel Instant Rollback to a deployment from before PR 23
-- stores no clicks (each fails with 42501, permission denied). Roll back past
-- PR 23 only together with a GRANT of these two back to anon.
--
-- Supabase's default privileges grant anon EXECUTE on every new public
-- function, so if either function is ever dropped and re-created, run this
-- file again afterwards.
--
-- PREFLIGHT (checked clean on 2026-12-13): no other way for anon to write
-- clicks. Expect only the two functions below and the two keyed ones, and no
-- INSERT/UPDATE/ALL policy on clicks:
--   SELECT oid::regprocedure, prosecdef, has_function_privilege('anon', oid, 'EXECUTE')
--   FROM pg_proc WHERE pronamespace = 'public'::regnamespace
--     AND (proname ~ 'click|resource_drop' OR prosrc ~* 'clicks|total_clicks');
--   SELECT policyname, cmd, roles FROM pg_policies
--   WHERE tablename IN ('clicks', 'links') AND cmd IN ('INSERT', 'UPDATE', 'ALL');
--
-- VERIFY (expect false, false, true, true): the last one is the keyed
-- function's owner, which must still reach the unkeyed write.
--   SELECT has_function_privilege('anon', 'public.record_click_and_increment(uuid,text,text,text,text,text,device_type,text,text,text,text,text,text)', 'EXECUTE'),
--          has_function_privilege('anon', 'public.resource_drop_link_id(text)', 'EXECUTE'),
--          has_function_privilege('anon', 'public.record_click_keyed(text,uuid,text,text,text,text,text,device_type,text,text,text,text,text,text)', 'EXECUTE'),
--          has_function_privilege((SELECT proowner::regrole::text FROM pg_proc WHERE proname = 'record_click_keyed'),
--            'public.record_click_and_increment(uuid,text,text,text,text,text,device_type,text,text,text,text,text,text)', 'EXECUTE');

REVOKE EXECUTE ON FUNCTION public.record_click_and_increment(uuid, text, text, text, text, text, public.device_type, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_click_and_increment(uuid, text, text, text, text, text, public.device_type, text, text, text, text, text, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.resource_drop_link_id(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resource_drop_link_id(text) TO service_role;

NOTIFY pgrst, 'reload schema';
