import { describe, it, expect, vi } from 'vitest'
import { checkDestination, checkDestinations, type ResolveHost } from '../destinationCheck'

// Tests that do not pass their own resolver must never reach real DNS: every
// name resolves to a public address.
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
}))

/** A fake resolver driven by a table of host to addresses (or an Error). Records every host. */
function fakeResolver(table: Record<string, string[] | Error>) {
  const hosts: string[] = []
  const impl: ResolveHost = async (host) => {
    hosts.push(host)
    const entry = table[host]
    if (!entry) throw new Error(`unexpected lookup ${host}`)
    if (entry instanceof Error) throw entry
    return entry.map((address) => ({ address }))
  }
  return { impl, hosts }
}

type Reply = { status: number; location?: string } | Error

/** A fake fetch driven by a table of `METHOD url` to reply. Records every call. */
function fakeFetch(table: Record<string, Reply>) {
  const calls: { method: string; url: string; headers: Record<string, string>; redirect?: string }[] = []
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    calls.push({
      method,
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      redirect: init?.redirect,
    })
    const reply = table[`${method} ${url}`]
    if (!reply) throw new Error(`unexpected ${method} ${url}`)
    if (reply instanceof Error) throw reply
    const headers = new Headers()
    if (reply.location) headers.set('location', reply.location)
    return new Response(null, { status: reply.status, headers })
  }) as typeof fetch
  return { impl, calls }
}

describe('checkDestination', () => {
  it('returns ok for a 2xx HEAD and sends the checker user agent without following redirects', async () => {
    const f = fakeFetch({ 'HEAD https://a.com/': { status: 200 } })
    const r = await checkDestination('https://a.com/', { fetchImpl: f.impl })
    expect(r).toMatchObject({ status: 'ok', httpStatus: 200, finalUrl: 'https://a.com/' })
    expect(typeof r.ms).toBe('number')
    expect(f.calls[0].headers['User-Agent']).toBe('tws.bio link checker')
    expect(f.calls[0].redirect).toBe('manual')
  })

  it('follows redirects manually and reports redirect with the final URL', async () => {
    const f = fakeFetch({
      'HEAD https://a.com/': { status: 301, location: '/b' },
      'HEAD https://a.com/b': { status: 302, location: 'https://c.com/x' },
      'HEAD https://c.com/x': { status: 200 },
    })
    const r = await checkDestination('https://a.com/', { fetchImpl: f.impl })
    expect(r).toMatchObject({ status: 'redirect', httpStatus: 200, finalUrl: 'https://c.com/x' })
  })

  it('gives error when the redirect chain is longer than 5 hops', async () => {
    const table: Record<string, Reply> = {}
    for (let i = 0; i < 10; i++) {
      table[`HEAD https://a.com/${i}`] = { status: 302, location: `/${i + 1}` }
    }
    const f = fakeFetch(table)
    const r = await checkDestination('https://a.com/0', { fetchImpl: f.impl })
    expect(r.status).toBe('error')
    expect(f.calls).toHaveLength(6)
  })

  it('allows exactly 5 redirects', async () => {
    const table: Record<string, Reply> = { 'HEAD https://a.com/5': { status: 200 } }
    for (let i = 0; i < 5; i++) table[`HEAD https://a.com/${i}`] = { status: 302, location: `/${i + 1}` }
    const r = await checkDestination('https://a.com/0', { fetchImpl: fakeFetch(table).impl })
    expect(r.status).toBe('redirect')
  })

  it('gives error for a redirect with no Location', async () => {
    const f = fakeFetch({ 'HEAD https://a.com/': { status: 302 } })
    expect((await checkDestination('https://a.com/', { fetchImpl: f.impl })).status).toBe('error')
  })

  it('blocks a redirect hop that points at a private host', async () => {
    const f = fakeFetch({ 'HEAD https://a.com/': { status: 302, location: 'http://169.254.169.254/latest' } })
    const r = await checkDestination('https://a.com/', { fetchImpl: f.impl })
    expect(r.status).toBe('blocked')
    expect(f.calls).toHaveLength(1)
  })

  it.each([
    'http://localhost:3000/x',
    'http://127.0.0.1/',
    'http://10.0.0.5/',
    'http://192.168.1.1/',
    'http://[::1]/',
    'https://printer.local/',
    'https://db.internal/x',
    'https://tws.bio/abc',
    'https://www.tws.bio/abc',
    'https://x.tws.bio/abc',
  ])('blocks %s without calling fetch', async (url) => {
    const f = fakeFetch({})
    const r = await checkDestination(url, { fetchImpl: f.impl })
    expect(r.status).toBe('blocked')
    expect(f.calls).toHaveLength(0)
  })

  it('uses the shortDomain option when given', async () => {
    const f = fakeFetch({})
    const r = await checkDestination('https://go.example.net/a', { fetchImpl: f.impl, shortDomain: 'go.example.net' })
    expect(r.status).toBe('blocked')
  })

  it('gives error for non-http schemes and unparseable input', async () => {
    const f = fakeFetch({})
    expect((await checkDestination('ftp://a.com/', { fetchImpl: f.impl })).status).toBe('error')
    expect((await checkDestination('javascript:alert(1)', { fetchImpl: f.impl })).status).toBe('error')
    expect((await checkDestination('', { fetchImpl: f.impl })).status).toBe('error')
    expect(f.calls).toHaveLength(0)
  })

  it.each([400, 403, 404, 405, 501])('falls back to GET when HEAD returns %i', async (code) => {
    const f = fakeFetch({
      'HEAD https://a.com/': { status: code },
      'GET https://a.com/': { status: 200 },
    })
    const r = await checkDestination('https://a.com/', { fetchImpl: f.impl })
    expect(r.status).toBe('ok')
    expect(f.calls.map((c) => c.method)).toEqual(['HEAD', 'GET'])
  })

  it('does not retry other statuses with GET', async () => {
    for (const code of [401, 410, 429, 500, 503]) {
      const f = fakeFetch({ [`HEAD https://a.com/${code}`]: { status: code } })
      const r = await checkDestination(`https://a.com/${code}`, { fetchImpl: f.impl })
      expect(r).toMatchObject({ status: 'broken', httpStatus: code })
      expect(f.calls.map((c) => c.method)).toEqual(['HEAD'])
    }
  })

  it('follows a redirect from the GET retry', async () => {
    const f = fakeFetch({
      'HEAD https://x.com/a': { status: 403 },
      'GET https://x.com/a': { status: 302, location: 'https://x.com/b' },
      'HEAD https://x.com/b': { status: 200 },
    })
    const r = await checkDestination('https://x.com/a', { fetchImpl: f.impl })
    expect(r).toMatchObject({ status: 'redirect', httpStatus: 200, finalUrl: 'https://x.com/b' })
  })

  // A HEAD 404 now gets a GET before the link counts as broken (deliberate
  // change: many sites answer HEAD with 404), so the table has a GET row too.
  it('reports broken for 404, 500, and a GET that still gives 403', async () => {
    const f = fakeFetch({
      'HEAD https://a.com/404': { status: 404 },
      'GET https://a.com/404': { status: 404 },
      'HEAD https://a.com/500': { status: 500 },
      'HEAD https://a.com/403': { status: 403 },
      'GET https://a.com/403': { status: 403 },
    })
    expect(await checkDestination('https://a.com/404', { fetchImpl: f.impl })).toMatchObject({ status: 'broken', httpStatus: 404 })
    expect(await checkDestination('https://a.com/500', { fetchImpl: f.impl })).toMatchObject({ status: 'broken', httpStatus: 500 })
    expect(await checkDestination('https://a.com/403', { fetchImpl: f.impl })).toMatchObject({ status: 'broken', httpStatus: 403 })
  })

  it('reports timeout when fetch aborts with a TimeoutError', async () => {
    const err = new DOMException('The operation timed out', 'TimeoutError')
    const f = fakeFetch({ 'HEAD https://a.com/': err })
    expect((await checkDestination('https://a.com/', { fetchImpl: f.impl })).status).toBe('timeout')
  })

  it('times out for real when fetch honours the signal and never answers', async () => {
    const impl = ((_: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })) as unknown as typeof fetch
    const r = await checkDestination('https://a.com/', { fetchImpl: impl, timeoutMs: 20 })
    expect(r.status).toBe('timeout')
  })

  it('reports error for a network failure', async () => {
    const f = fakeFetch({ 'HEAD https://a.com/': new TypeError('fetch failed') })
    expect((await checkDestination('https://a.com/', { fetchImpl: f.impl })).status).toBe('error')
  })
})

describe('checkDestinations', () => {
  it('keeps input order and never exceeds the concurrency limit', async () => {
    let active = 0
    let peak = 0
    const impl = (async (input: RequestInfo | URL) => {
      active++
      peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, 5))
      active--
      return new Response(null, { status: String(input).includes('bad') ? 404 : 200 })
    }) as typeof fetch
    const urls = Array.from({ length: 10 }, (_, i) => `https://a.com/${i === 3 ? 'bad' : i}`)
    const out = await checkDestinations(urls, 3, { fetchImpl: impl })
    expect(out).toHaveLength(10)
    expect(out[3].status).toBe('broken')
    expect(out.filter((r) => r.status === 'ok')).toHaveLength(9)
    expect(peak).toBeLessThanOrEqual(3)
    expect(peak).toBeGreaterThan(1)
  })

  it('handles an empty list', async () => {
    expect(await checkDestinations([])).toEqual([])
  })

  it('skips the URLs it has no time left for, without calling them', async () => {
    // A fake clock: each check moves it on by 20 s.
    let clock = 0
    const called: string[] = []
    const impl = (async (input: RequestInfo | URL) => {
      called.push(String(input))
      clock += 20_000
      return new Response(null, { status: 200 })
    }) as typeof fetch
    const urls = ['https://a.com/0', 'https://a.com/1', 'https://a.com/2', 'https://a.com/3']
    const out = await checkDestinations(urls, 1, { fetchImpl: impl, budgetMs: 45_000, now: () => clock })
    // 0 starts at 0 s, 1 at 20 s, 2 at 40 s (5 s left, a shortened check that
    // still answers), 3 at 60 s: over budget.
    expect(out.map((r) => r.status)).toEqual(['ok', 'ok', 'ok', 'skipped'])
    expect(out[3]).toEqual({ status: 'skipped', ms: 0 })
    expect(called).toEqual(['https://a.com/0', 'https://a.com/1', 'https://a.com/2'])
  })

  it('does not start a check with less than a second of budget left', async () => {
    let clock = 0
    const impl = (async () => {
      clock += 44_500
      return new Response(null, { status: 200 })
    }) as typeof fetch
    const out = await checkDestinations(['https://a.com/', 'https://b.com/'], 1, {
      fetchImpl: impl,
      budgetMs: 45_000,
      now: () => clock,
    })
    expect(out.map((r) => r.status)).toEqual(['ok', 'skipped'])
  })

  it('reports a shortened check that runs out of budget as skipped, not as no answer', async () => {
    const impl = ((_: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })) as unknown as typeof fetch
    const started = Date.now()
    const out = await checkDestinations(['https://a.com/', 'https://b.com/'], 1, {
      fetchImpl: impl,
      timeoutMs: 5000,
      budgetMs: 1050,
    })
    expect(Date.now() - started).toBeLessThan(3000)
    expect(out.map((r) => r.status)).toEqual(['skipped', 'skipped'])
  })

  it('still reports a full-length check that gets no answer as a timeout', async () => {
    const impl = ((_: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })) as unknown as typeof fetch
    const out = await checkDestinations(['https://a.com/'], 1, { fetchImpl: impl, timeoutMs: 20, budgetMs: 60_000 })
    expect(out[0].status).toBe('timeout')
  })

  it('checks everything when no budget is given', async () => {
    const f = fakeFetch({ 'HEAD https://a.com/': { status: 200 }, 'HEAD https://b.com/': { status: 200 } })
    const out = await checkDestinations(['https://a.com/', 'https://b.com/'], 1, { fetchImpl: f.impl })
    expect(out.map((r) => r.status)).toEqual(['ok', 'ok'])
  })
})

describe('checkDestination DNS check', () => {
  it('blocks a name that resolves to 127.0.0.1 without calling fetch', async () => {
    const f = fakeFetch({})
    const dns = fakeResolver({ 'loop.example.com': ['127.0.0.1'] })
    const r = await checkDestination('http://loop.example.com:9001/next', { fetchImpl: f.impl, lookupImpl: dns.impl })
    expect(r).toMatchObject({ status: 'blocked', finalUrl: 'http://loop.example.com:9001/next' })
    expect(f.calls).toHaveLength(0)
  })

  it('blocks a name that resolves to ::1', async () => {
    const f = fakeFetch({})
    const dns = fakeResolver({ 'loop6.example.com': ['::1'] })
    const r = await checkDestination('https://loop6.example.com/', { fetchImpl: f.impl, lookupImpl: dns.impl })
    expect(r.status).toBe('blocked')
    expect(f.calls).toHaveLength(0)
  })

  it('blocks a name that resolves to a private IPv4-mapped IPv6 address', async () => {
    const f = fakeFetch({})
    const dns = fakeResolver({ 'mapped.example.com': ['::ffff:10.0.0.1'] })
    const r = await checkDestination('https://mapped.example.com/', { fetchImpl: f.impl, lookupImpl: dns.impl })
    expect(r.status).toBe('blocked')
  })

  it('blocks a name with one public and one private address', async () => {
    const f = fakeFetch({})
    const dns = fakeResolver({ 'mixed.example.com': ['93.184.216.34', '10.0.0.7'] })
    const r = await checkDestination('https://mixed.example.com/', { fetchImpl: f.impl, lookupImpl: dns.impl })
    expect(r.status).toBe('blocked')
    expect(f.calls).toHaveLength(0)
  })

  it('allows a name that resolves only to public addresses', async () => {
    const f = fakeFetch({ 'HEAD https://pub.example.com/': { status: 200 } })
    const dns = fakeResolver({ 'pub.example.com': ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'] })
    const r = await checkDestination('https://pub.example.com/', { fetchImpl: f.impl, lookupImpl: dns.impl })
    expect(r).toMatchObject({ status: 'ok', httpStatus: 200 })
    expect(dns.hosts).toEqual(['pub.example.com'])
  })

  it('does not look up an IP literal', async () => {
    const f = fakeFetch({ 'HEAD http://93.184.216.34/': { status: 200 }, 'HEAD http://[2606:2800:220:1::1]/': { status: 200 } })
    const dns = fakeResolver({})
    expect((await checkDestination('http://93.184.216.34/', { fetchImpl: f.impl, lookupImpl: dns.impl })).status).toBe('ok')
    expect((await checkDestination('http://[2606:2800:220:1::1]/', { fetchImpl: f.impl, lookupImpl: dns.impl })).status).toBe('ok')
    expect(dns.hosts).toEqual([])
  })

  it('blocks a redirect hop to a name that resolves to a private address', async () => {
    const f = fakeFetch({ 'HEAD https://a.com/': { status: 302, location: 'http://rebind.example.net/admin' } })
    const dns = fakeResolver({
      'a.com': ['93.184.216.34'],
      'rebind.example.net': ['169.254.169.254'],
    })
    const r = await checkDestination('https://a.com/', { fetchImpl: f.impl, lookupImpl: dns.impl })
    expect(r).toMatchObject({ status: 'blocked', finalUrl: 'http://rebind.example.net/admin' })
    expect(f.calls).toHaveLength(1)
    expect(dns.hosts).toEqual(['a.com', 'rebind.example.net'])
  })

  it('gives error, not a throw, when the resolver fails', async () => {
    const f = fakeFetch({})
    const dns = fakeResolver({ 'gone.example.com': Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) })
    const r = await checkDestination('https://gone.example.com/', { fetchImpl: f.impl, lookupImpl: dns.impl })
    expect(r).toMatchObject({ status: 'error', finalUrl: 'https://gone.example.com/' })
    expect(f.calls).toHaveLength(0)
  })

  it('gives error when the resolver returns no addresses', async () => {
    const f = fakeFetch({})
    const dns = fakeResolver({ 'empty.example.com': [] })
    const r = await checkDestination('https://empty.example.com/', { fetchImpl: f.impl, lookupImpl: dns.impl })
    expect(r.status).toBe('error')
  })

  it('times out when the resolver never answers, within the check time limit', async () => {
    const f = fakeFetch({})
    const slow: ResolveHost = () => new Promise(() => {})
    const started = Date.now()
    const r = await checkDestination('https://slow.example.com/', { fetchImpl: f.impl, lookupImpl: slow, timeoutMs: 20 })
    expect(r.status).toBe('timeout')
    expect(Date.now() - started).toBeLessThan(2000)
    expect(f.calls).toHaveLength(0)
  })

  it('reports a batch URL whose name resolves inside as blocked and still checks the rest', async () => {
    const f = fakeFetch({ 'HEAD https://ok.example.com/': { status: 200 } })
    const dns = fakeResolver({ 'ok.example.com': ['93.184.216.34'], 'in.example.com': ['127.0.0.1'] })
    const out = await checkDestinations(['https://in.example.com/', 'https://ok.example.com/'], 2, {
      fetchImpl: f.impl,
      lookupImpl: dns.impl,
    })
    expect(out.map((r) => r.status)).toEqual(['blocked', 'ok'])
  })
})
