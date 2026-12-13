-- 033: click writes need a server-only key
--
-- APPLIED to production on 2026-12-13 (verify passed: anon can call the keyed
-- functions, cannot see the private schema, and a wrong or missing key gets
-- 28000). The key's hash was inserted the same day; the key is in Vercel.
--
-- The redirect routes record clicks with the public anon key, which ships to
-- every browser. Until now that meant anyone could call
-- record_click_and_increment and resource_drop_link_id straight through the
-- REST API, skipping the routes and their bot filter. This adds keyed
-- versions that the routes call with CLICK_WRITE_KEY, a server-only Vercel
-- secret. Only its sha256 is stored here, in a table no API role can read.
--
-- Rollout, one step at a time:
--   1. Apply this migration. It only adds things; the routes keep working.
--   2. Insert the key's hash (below) and add CLICK_WRITE_KEY to Vercel
--      (Production and Preview).
--   3. Deploy the app that calls the keyed functions, then check that a real
--      click still records.
--   4. Apply 034, which takes the unkeyed functions away from anon.
--
-- The key itself is never in this repo. To add or rotate one:
--   INSERT INTO private.click_write_keys (key_hash)
--   VALUES (decode('<sha256 hex of the key>', 'hex'));
-- then set the new value in Vercel, redeploy, and delete the old row.
--
-- PREFLIGHT (expect: no private schema yet, and the two unkeyed functions owned
-- by postgres and SECURITY DEFINER):
--   SELECT nspname FROM pg_namespace WHERE nspname = 'private';
--   SELECT p.oid::regprocedure, p.proowner::regrole, p.prosecdef
--   FROM pg_proc p WHERE p.proname IN ('record_click_and_increment', 'resource_drop_link_id');
--   SELECT p.oid::regprocedure FROM pg_proc p WHERE p.proname = 'digest';  -- extensions.digest
--
-- VERIFY (expect anon: no schema or table access, can execute both keyed
-- functions; authenticated: cannot):
--   SELECT has_table_privilege('anon', 'private.click_write_keys', 'SELECT'),
--          has_function_privilege('anon', 'public.record_click_keyed(text,uuid,text,text,text,text,text,device_type,text,text,text,text,text,text)', 'EXECUTE'),
--          has_function_privilege('anon', 'public.resource_drop_link_id_keyed(text,text)', 'EXECUTE'),
--          has_function_privilege('authenticated', 'public.record_click_keyed(text,uuid,text,text,text,text,text,device_type,text,text,text,text,text,text)', 'EXECUTE');

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS private.click_write_keys (
  key_hash bytea PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE private.click_write_keys FROM PUBLIC, anon, authenticated;

-- True when p_key hashes to a stored key. Empty or missing keys never match.
-- Called only from the two keyed functions below, which run as their owner
-- (postgres), so this one needs no SECURITY DEFINER of its own.
CREATE OR REPLACE FUNCTION private.click_key_ok(p_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT coalesce(p_key, '') <> ''
     AND EXISTS (
       SELECT 1 FROM private.click_write_keys
       WHERE key_hash = extensions.digest(p_key, 'sha256')
     );
$$;
REVOKE ALL ON FUNCTION private.click_key_ok(text) FROM PUBLIC, anon, authenticated;

-- Same arguments as record_click_and_increment, with the key first. The click
-- logic stays in one place: this checks the key and hands over.
CREATE OR REPLACE FUNCTION public.record_click_keyed(
  p_key text,
  p_link_id uuid,
  p_ip_address text DEFAULT NULL,
  p_user_agent text DEFAULT NULL,
  p_referrer_url text DEFAULT NULL,
  p_browser_name text DEFAULT NULL,
  p_os_name text DEFAULT NULL,
  p_device_type public.device_type DEFAULT 'unknown',
  p_utm_source text DEFAULT NULL,
  p_utm_medium text DEFAULT NULL,
  p_utm_campaign text DEFAULT NULL,
  p_utm_term text DEFAULT NULL,
  p_utm_content text DEFAULT NULL,
  p_country text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
BEGIN
  IF NOT private.click_key_ok(p_key) THEN
    -- 28000 maps to HTTP 403 in PostgREST, so a wrong or missing Vercel
    -- secret shows up in the function logs instead of failing quietly.
    RAISE EXCEPTION 'click key rejected' USING ERRCODE = '28000';
  END IF;

  PERFORM public.record_click_and_increment(
    p_link_id, p_ip_address, p_user_agent, p_referrer_url, p_browser_name,
    p_os_name, p_device_type, p_utm_source, p_utm_medium, p_utm_campaign,
    p_utm_term, p_utm_content, p_country
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.resource_drop_link_id_keyed(p_key text, p_slug text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
BEGIN
  IF NOT private.click_key_ok(p_key) THEN
    RAISE EXCEPTION 'click key rejected' USING ERRCODE = '28000';
  END IF;

  RETURN public.resource_drop_link_id(p_slug);
END;
$$;

-- authenticated too: Supabase's default privileges grant it EXECUTE on every
-- new public function, and nothing signed in needs these.
REVOKE ALL ON FUNCTION public.record_click_keyed(text, uuid, text, text, text, text, text, public.device_type, text, text, text, text, text, text) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.record_click_keyed(text, uuid, text, text, text, text, text, public.device_type, text, text, text, text, text, text) TO anon, service_role;

REVOKE ALL ON FUNCTION public.resource_drop_link_id_keyed(text, text) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION public.resource_drop_link_id_keyed(text, text) TO anon, service_role;

NOTIFY pgrst, 'reload schema';
