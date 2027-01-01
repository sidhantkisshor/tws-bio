-- 036: tws.bio/essentials -> https://twsgurukulx.com/essentials
--
-- NOT APPLIED. Data only, no schema change. Run in the Supabase SQL editor.
--
-- APPLY ONLY AFTER https://twsgurukulx.com/essentials answers 200. On
-- 2027-01-01 it answered 404, and a short link to it would show that 404.
--
-- It waits in supabase/migrations-pending/ so that running every file in
-- supabase/migrations/ cannot publish the link early. Once it is applied, move
-- it to supabase/migrations/ and update the note in CLAUDE.md.
--
-- The new row belongs to the owner of tws.bio/cp, so it appears in the same
-- dashboard. create_link cannot be used here: it needs a signed-in session.
--
-- PREFLIGHT (read-only). Expect no row; any row is overwritten below:
--   SELECT short_code, original_url, is_active, expires_at, max_clicks
--   FROM public.links WHERE short_code = 'essentials';
--
-- VERIFY: the INSERT returns one row. Then curl -sI https://tws.bio/essentials
--
-- ROLLBACK: DELETE FROM public.links WHERE short_code = 'essentials';

INSERT INTO public.links (short_code, original_url, title, user_id)
SELECT 'essentials', 'https://twsgurukulx.com/essentials', 'Essentials', user_id
FROM public.links
WHERE short_code = 'cp'
ON CONFLICT (short_code) DO UPDATE
SET original_url = EXCLUDED.original_url,
    is_active = true
RETURNING short_code, original_url, is_active;
