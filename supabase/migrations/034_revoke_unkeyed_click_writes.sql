-- 034: take the unkeyed click writes away from the API roles
--
-- APPLY ONLY AFTER the app that calls record_click_keyed and
-- resource_drop_link_id_keyed (033) is live AND a real click on production has
-- been seen to record. Applied any earlier, every click stops being stored.
--
-- The keyed functions still reach these two: they are SECURITY DEFINER and
-- owned by postgres, which keeps EXECUTE.
--
-- VERIFY (expect false, false, true):
--   SELECT has_function_privilege('anon', 'public.record_click_and_increment(uuid,text,text,text,text,text,device_type,text,text,text,text,text,text)', 'EXECUTE'),
--          has_function_privilege('anon', 'public.resource_drop_link_id(text)', 'EXECUTE'),
--          has_function_privilege('anon', 'public.record_click_keyed(text,uuid,text,text,text,text,text,device_type,text,text,text,text,text,text)', 'EXECUTE');

REVOKE EXECUTE ON FUNCTION public.record_click_and_increment(uuid, text, text, text, text, text, public.device_type, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_click_and_increment(uuid, text, text, text, text, text, public.device_type, text, text, text, text, text, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.resource_drop_link_id(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resource_drop_link_id(text) TO service_role;

NOTIFY pgrst, 'reload schema';
