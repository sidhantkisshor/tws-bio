'use client'

import { useState, useEffect, useCallback } from 'react'
import type { Database } from '@/types/database'

// Only the columns the home links list actually renders: keeps the query
// payload small and the ghost columns (custom_meta, tags, qr_code_url,
// password_hash) out of the wire format.
export type HomeLink = Pick<
  Database['public']['Tables']['links']['Row'],
  'id' | 'short_code' | 'original_url' | 'link_type' | 'total_clicks' | 'created_at'
>

const HOME_LINK_COLUMNS =
  'id, short_code, original_url, link_type, total_clicks, created_at'

export function useLinks(
  userId: string | null | undefined,
  authLoading = false
) {
  const [links, setLinks] = useState<HomeLink[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  // Bumped by retry() to run the fetch again with the same inputs.
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    // Wait for auth to resolve before fetching: firing with userId=undefined
    // while a session is still being read would issue a throwaway request
    // that is superseded moments later.
    if (authLoading) return

    let ignore = false

    async function fetchLinks() {
      // Links are owner-only: a signed-out visitor has none to list and never
      // downloads supabase-js for this.
      if (!userId) {
        setLinks([])
        setError(false)
        setLoading(false)
        return
      }

      setLoading(true)
      setError(false)

      try {
        // The dynamic import keeps supabase-js out of the static home-page
        // bundle.
        const { createClient } = await import('@/lib/supabase/client')
        const { data, error: queryError } = await createClient()
          .from('links')
          .select(HOME_LINK_COLUMNS)
          .eq('user_id', userId)
          .order('created_at', { ascending: false })
          .limit(10)
        if (queryError) throw queryError
        if (!ignore) setLinks(data ?? [])
      } catch (err) {
        // Without this, a failed load looks exactly like having no links.
        console.error('Failed to load links:', err)
        if (!ignore) setError(true)
      } finally {
        if (!ignore) setLoading(false)
      }
    }

    void fetchLinks()

    return () => {
      ignore = true
    }
  }, [userId, authLoading, attempt])

  const addLink = useCallback((link: HomeLink) => {
    setLinks((prev) => [link, ...prev])
  }, [])

  const retry = useCallback(() => {
    setAttempt((n) => n + 1)
  }, [])

  return { links, loading, error, addLink, retry }
}
