import { afterEach, describe, expect, it, vi } from 'vitest'
import { RANGE_DAYS, dayKey, parseTimeRange, rangeWindow, zeroFillDays } from '@/lib/analytics'

// analytics.ts also holds the RPC helpers, which import the request-scoped
// Supabase client. These specs only cover the pure range helpers.
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(),
  getAuthenticatedUser: vi.fn(),
}))

const DAY = 24 * 60 * 60 * 1000
// 14:30 UTC, which is 20:00 in India: late enough in the day that a rolling
// `now - N days` start would show up as a partial first bucket.
const NOW = new Date('2026-10-19T14:30:00.000Z')

const total = (rows: { clicks: number }[]) => rows.reduce((sum, row) => sum + row.clicks, 0)

describe('parseTimeRange', () => {
  it('accepts the current range values', () => {
    for (const range of ['7d', '30d', '90d', 'all'] as const) {
      expect(parseTimeRange(range)).toBe(range)
    }
  })

  it('maps the legacy Analytics values, so old bookmarks keep their range', () => {
    expect(parseTimeRange('7')).toBe('7d')
    expect(parseTimeRange('30')).toBe('30d')
    expect(parseTimeRange('90')).toBe('90d')
  })

  it('falls back to 30 days for a missing or unknown value', () => {
    const garbage = [
      undefined,
      null,
      '',
      '14',
      '14d',
      '365',
      '30days',
      'ALL',
      '7D',
      ' 7d',
      '7d ',
      'constructor',
      'toString',
      '__proto__',
      'hasOwnProperty',
    ]
    for (const param of garbage) {
      expect(parseTimeRange(param)).toBe('30d')
    }
  })
})

describe('rangeWindow', () => {
  it('covers exactly N whole UTC days, ending today', () => {
    expect(rangeWindow('7d', NOW)).toEqual({
      since: new Date('2026-10-13T00:00:00.000Z'),
      priorSince: new Date('2026-10-06T00:00:00.000Z'),
      days: 7,
    })
    expect(rangeWindow('30d', NOW)).toEqual({
      since: new Date('2026-09-20T00:00:00.000Z'),
      priorSince: new Date('2026-08-21T00:00:00.000Z'),
      days: 30,
    })
    expect(rangeWindow('90d', NOW)).toEqual({
      since: new Date('2026-07-22T00:00:00.000Z'),
      priorSince: new Date('2026-04-23T00:00:00.000Z'),
      days: 90,
    })
  })

  it('puts the prior window right before the current one, at the same length', () => {
    for (const range of ['7d', '30d', '90d'] as const) {
      // A bounded range types its window as non-null, so no `!` is needed here.
      const { since, priorSince, days } = rangeWindow(range, NOW)
      expect(days).toBe(RANGE_DAYS[range])
      expect(since.getTime() - priorSince.getTime()).toBe(RANGE_DAYS[range] * DAY)
      // Today is the last whole day of the current window.
      expect(Date.UTC(2026, 9, 19) - since.getTime()).toBe((RANGE_DAYS[range] - 1) * DAY)
    }
  })

  it('keeps the same window from the first to the last moment of the day', () => {
    const expected = rangeWindow('7d', NOW)
    expect(rangeWindow('7d', new Date('2026-10-19T00:00:00.000Z'))).toEqual(expected)
    expect(rangeWindow('7d', new Date('2026-10-19T23:59:59.999Z'))).toEqual(expected)
    expect(rangeWindow('7d', new Date('2026-10-20T00:00:00.000Z')).since).toEqual(
      new Date('2026-10-14T00:00:00.000Z')
    )
  })

  it('has no bounds for all time', () => {
    expect(rangeWindow('all', NOW)).toEqual({ since: null, priorSince: null, days: null })
  })

  it('defaults now to the current time', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(NOW)
      expect(rangeWindow('30d')).toEqual(rangeWindow('30d', NOW))
    } finally {
      vi.useRealTimers()
    }
  })

  it('lists the day count of each bounded range', () => {
    expect(RANGE_DAYS).toEqual({ '7d': 7, '30d': 30, '90d': 90 })
  })
})

describe('day boundaries are UTC whatever the server time zone', () => {
  const originalTz = process.env.TZ

  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ
    else process.env.TZ = originalTz
  })

  it('in India, where the local date is already the next day', () => {
    process.env.TZ = 'Asia/Kolkata'
    // 01:30 on 20 October in India. Checking the local date first proves the
    // zone switch took effect, so this case cannot pass by accident.
    const now = new Date('2026-10-19T20:00:00.000Z')
    expect(now.getDate()).toBe(20)
    expect(rangeWindow('7d', now).since).toEqual(new Date('2026-10-13T00:00:00.000Z'))
    expect(dayKey(now)).toBe('2026-10-19')
  })

  it('in Los Angeles, where the local date is still the day before', () => {
    process.env.TZ = 'America/Los_Angeles'
    // 20:00 on 18 October in Los Angeles.
    const now = new Date('2026-10-19T03:00:00.000Z')
    expect(now.getDate()).toBe(18)
    expect(rangeWindow('7d', now).since).toEqual(new Date('2026-10-13T00:00:00.000Z'))
    expect(dayKey(now)).toBe('2026-10-19')
  })
})

describe('dayKey', () => {
  it('labels a moment with its UTC calendar day', () => {
    expect(dayKey(new Date('2026-10-19T00:00:00.000Z'))).toBe('2026-10-19')
    expect(dayKey(new Date('2026-10-19T23:59:59.999Z'))).toBe('2026-10-19')
  })
})

describe('zeroFillDays', () => {
  const week = rangeWindow('7d', NOW)

  it('gives one bucket per day: 7 for 7d, 30 for 30d', () => {
    const seven = zeroFillDays([], week.since, week.days)
    expect(seven).toHaveLength(7)
    expect(seven[0].date).toBe('2026-10-13')
    expect(seven[6].date).toBe('2026-10-19')

    const month = rangeWindow('30d', NOW)
    const thirty = zeroFillDays([], month.since, month.days)
    expect(thirty).toHaveLength(30)
    expect(thirty[0].date).toBe('2026-09-20')
    expect(thirty[29].date).toBe('2026-10-19')
    expect(total(thirty)).toBe(0)
  })

  it('fills the days between clicks with zeros', () => {
    const rows = [
      { date: '2026-10-14', clicks: 5 },
      { date: '2026-10-17', clicks: 3 },
    ]
    expect(zeroFillDays(rows, week.since, week.days)).toEqual([
      { date: '2026-10-13', clicks: 0 },
      { date: '2026-10-14', clicks: 5 },
      { date: '2026-10-15', clicks: 0 },
      { date: '2026-10-16', clicks: 0 },
      { date: '2026-10-17', clicks: 3 },
      { date: '2026-10-18', clicks: 0 },
      { date: '2026-10-19', clicks: 0 },
    ])
  })

  it('drops rows outside the window and keeps every click inside it', () => {
    const rows = [
      { date: '2026-10-12', clicks: 9 },
      { date: '2026-10-13', clicks: 1 },
      { date: '2026-10-19', clicks: 2 },
      { date: '2026-10-20', clicks: 4 },
    ]
    const filled = zeroFillDays(rows, week.since, week.days)
    expect(filled).toHaveLength(7)
    expect(filled.map((row) => row.date)).not.toContain('2026-10-12')
    expect(filled.map((row) => row.date)).not.toContain('2026-10-20')
    expect(total(filled)).toBe(3)
  })

  it('reads a timestamp by its date and adds up rows on the same day', () => {
    const rows = [
      { date: '2026-10-15T00:00:00+00:00', clicks: 4 },
      { date: '2026-10-15', clicks: 1 },
    ]
    expect(zeroFillDays(rows, week.since, week.days)[2]).toEqual({ date: '2026-10-15', clicks: 5 })
  })

  it('starts on the day that holds since, even when since is mid-day', () => {
    const days = zeroFillDays([], new Date('2026-10-13T15:00:00.000Z'), 3)
    expect(days.map((row) => row.date)).toEqual(['2026-10-13', '2026-10-14', '2026-10-15'])
  })

  it('crosses month, year and leap-day boundaries', () => {
    const newYear = rangeWindow('7d', new Date('2027-01-03T10:00:00.000Z'))
    expect(zeroFillDays([], newYear.since, newYear.days).map((row) => row.date)).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ])

    const leap = rangeWindow('7d', new Date('2028-03-02T10:00:00.000Z'))
    expect(zeroFillDays([], leap.since, leap.days).map((row) => row.date)).toEqual([
      '2028-02-25',
      '2028-02-26',
      '2028-02-27',
      '2028-02-28',
      '2028-02-29',
      '2028-03-01',
      '2028-03-02',
    ])
  })

  describe('with no window (all time)', () => {
    const all = rangeWindow('all', NOW)

    it('runs from the first to the last day that has clicks', () => {
      const rows = [
        { date: '2026-10-04', clicks: 1 },
        { date: '2026-10-01', clicks: 2 },
      ]
      expect(zeroFillDays(rows, all.since, all.days)).toEqual([
        { date: '2026-10-01', clicks: 2 },
        { date: '2026-10-02', clicks: 0 },
        { date: '2026-10-03', clicks: 0 },
        { date: '2026-10-04', clicks: 1 },
      ])
    })

    it('gives a single point for a single day', () => {
      expect(zeroFillDays([{ date: '2026-10-01', clicks: 2 }], all.since, all.days)).toEqual([
        { date: '2026-10-01', clicks: 2 },
      ])
    })

    it('is empty when there are no clicks', () => {
      expect(zeroFillDays([], all.since, all.days)).toEqual([])
    })
  })
})
