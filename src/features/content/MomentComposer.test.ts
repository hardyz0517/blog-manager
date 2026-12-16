import { describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { readMomentPhoto } from '../../services/api'
import { movePhoto } from './MomentComposer'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

describe('Moments photos', () => {
  it('moves photos in both directions and leaves invalid drops unchanged', () => {
    const photos = ['a', 'b', 'c', 'd'].map(source => ({ source, revision: source, url: source, failed: false }))
    const order = (source: string, destination: string) => movePhoto(photos, source, destination).map(photo => photo.source)
    expect(order('a', 'c')).toEqual(['b', 'c', 'a', 'd'])
    expect(order('d', 'b')).toEqual(['a', 'd', 'b', 'c'])
    expect(movePhoto(photos, 'a', 'outside')).toBe(photos)
    expect(photos.map(photo => photo.source)).toEqual(['a', 'b', 'c', 'd'])
  })

  it.each(['binary', 'fallback'])('reads the %s IPC preview without the digest bytes', async transport => {
    const revision = 'a'.repeat(64)
    const source = 'C:/Photos/图像.PNG'
    const payload = new Uint8Array(67)
    payload.set(new TextEncoder().encode(revision))
    payload.set([1, 10, 255], 64)
    vi.mocked(invoke).mockResolvedValueOnce(transport === 'binary' ? payload.buffer : Array.from(payload))
    const preview = await readMomentPhoto(source)
    expect(invoke).toHaveBeenCalledWith('moment_photo_preview', { source })
    expect(preview.revision).toBe(revision)
    expect(preview.image.type).toBe('image/png')
    expect(Array.from(new Uint8Array(await preview.image.arrayBuffer()))).toEqual([1, 10, 255])
  })
})
