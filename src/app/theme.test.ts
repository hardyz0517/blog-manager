import { describe, expect, it } from 'vitest'
import { resolveTheme, windowTheme } from './theme'

describe('system theme preference', () => {
  it('uses the system light scheme without overriding the window theme', () => {
    expect(resolveTheme('system', false)).toBe('light')
    expect(windowTheme('system')).toBeNull()
  })

  it('follows changes to the system color scheme', () => {
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })

  it('keeps an explicit preference for both the page and the window', () => {
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(windowTheme('dark')).toBe('dark')
  })
})
