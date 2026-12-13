import { describe, expect, it } from 'vitest'
import { csvEscape } from '@/lib/csv'

describe('csvEscape', () => {
  it('leaves a plain value alone', () => {
    expect(csvEscape('abc123')).toBe('abc123')
    expect(csvEscape('https://tws.bio/abc')).toBe('https://tws.bio/abc')
    expect(csvEscape('')).toBe('')
  })

  it('quotes a value with a comma, quote or newline, and doubles the quotes', () => {
    expect(csvEscape('a,b')).toBe('"a,b"')
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""')
    expect(csvEscape('a\nb')).toBe('"a\nb"')
    expect(csvEscape('a\r\nb')).toBe('"a\r\nb"')
  })

  it.each(['=', '+', '-', '@'])('prefixes a single quote when a cell starts with %s', (lead) => {
    expect(csvEscape(`${lead}a1`)).toBe(`'${lead}a1`)
  })

  it('prefixes a single quote when a cell starts with TAB or CR', () => {
    expect(csvEscape('\tx')).toBe("'\tx")
    // The CR forces quoting after the prefix.
    expect(csvEscape('\rx')).toBe('"\'\rx"')
  })

  it('neutralises first, then quotes', () => {
    expect(csvEscape('=SUM(A1,A2)')).toBe('"\'=SUM(A1,A2)"')
    expect(csvEscape('-1,"x"')).toBe('"\'-1,""x"""')
  })

  it('does not prefix a hyphen or sign that is not first', () => {
    expect(csvEscape('a-b')).toBe('a-b')
    expect(csvEscape('x=1')).toBe('x=1')
    expect(csvEscape('2026-10-20T10:00:00Z')).toBe('2026-10-20T10:00:00Z')
  })
})
