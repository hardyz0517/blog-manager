import { describe, expect, it } from 'vitest'
import { absoluteTime, elapsed, firstLine, relativeTime } from './timing'

describe('deployment display', () => {
  it('formats elapsed time from the actual start and skips reversed intervals', () => {
    const start = '2026-12-10T01:20:00Z'
    expect(elapsed(start, Date.parse('2026-12-10T01:20:48Z'))).toBe('48s')
    expect(elapsed(start, Date.parse('2026-12-10T01:21:24Z'))).toBe('1m 24s')
    expect(elapsed(start, Date.parse('2026-12-10T01:19:00Z'))).toBeUndefined()
  })

  it('formats local times with a year only for a different calendar year', () => {
    const now = new Date(2026, 11, 10, 10, 19).getTime()
    const sameYear = new Date(2026, 11, 10, 9, 19).toISOString()
    const previousYear = new Date(2025, 11, 10, 9, 19).toISOString()
    expect(absoluteTime(sameYear, now)).toBe('12/10 09:19')
    expect(absoluteTime(previousYear, now)).toBe('2025/12/10 09:19')
    expect(relativeTime(sameYear, now)).toBe('1 小时前')
    expect(relativeTime(sameYear, now - 55 * 60_000)).toBe('5 分钟前')
  })

  it('uses the subject alone on the commit row', () => {
    expect(firstLine('更新博客内容\r\n\r\n调整部署说明')).toBe('更新博客内容')
    expect(firstLine(null)).toBeUndefined()
  })
})
