import { beforeEach, describe, expect, it, vi } from 'vitest'

const signOut = vi.fn()
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({ auth: { signOut } })),
}))

import { POST } from '../route'

describe('POST /auth/signout', () => {
  beforeEach(() => {
    signOut.mockReset()
    signOut.mockResolvedValue({ error: null })
  })

  it('signs out this device only, not every session of the user', async () => {
    await POST(new Request('https://tws.bio/auth/signout', { method: 'POST' }))
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' })
  })

  it('still redirects home when sign-out fails', async () => {
    signOut.mockRejectedValue(new Error('network'))
    const res = await POST(new Request('https://tws.bio/auth/signout', { method: 'POST' }))
    expect(res.status).toBe(303)
  })
})
