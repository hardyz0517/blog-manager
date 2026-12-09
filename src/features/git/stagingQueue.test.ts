import { describe, expect, it, vi } from 'vitest'
import { createStagingQueue } from './stagingQueue'

const intent = (path: string, staged = true) => ({ path, paths: [path], staged })

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(complete => { resolve = complete })
  return { promise, resolve }
}

describe('staging queue', () => {
  it('batches new paths and refreshes a file with both staged and working changes', async () => {
    const write = vi.fn(async () => {})
    const queue = createStagingQueue(write)
    queue.enqueueBatch([
      { intent: intent('新增内容.md'), initiallyStaged: false },
      { intent: { ...intent('mixed.md'), refreshIndex: true }, initiallyStaged: true },
      { intent: { path: 'new.md', paths: ['new.md', 'old.md'], staged: true }, initiallyStaged: false },
    ])
    await queue.reconcile(async () => undefined, () => {})
    expect(write).toHaveBeenCalledExactlyOnceWith(['新增内容.md', 'mixed.md', 'new.md', 'old.md'], true)
  })

  it('accepts immediate clicks and batches writes while preserving the latest intent', async () => {
    const first = deferred<void>()
    const write = vi.fn<(paths: string[], staged: boolean) => Promise<void>>()
      .mockImplementationOnce(() => first.promise).mockResolvedValue(undefined)
    const queue = createStagingQueue(write)
    const read = vi.fn(async () => 'verified')
    const apply = vi.fn()

    expect(queue.enqueue(intent('first.md'), false).get('first.md')).toBe(true)
    const reconcile = queue.reconcile(read, apply)
    await Promise.resolve()
    expect(write).toHaveBeenCalledExactlyOnceWith(['first.md'], true)
    queue.enqueue(intent('second.md'), false)
    queue.enqueue(intent('third.md'), false)
    queue.enqueue(intent('second.md', false), false)
    queue.enqueue(intent('reverted.md'), false)
    queue.enqueue(intent('reverted.md', false), false)
    const checked = queue.enqueue(intent('second.md'), false)
    expect(checked.get('second.md')).toBe(true)
    expect(read).not.toHaveBeenCalled()

    first.resolve()
    await reconcile
    expect(write.mock.calls).toEqual([[['first.md'], true], [['third.md', 'second.md'], true]])
    expect(read).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledExactlyOnceWith('verified')
  })

  it('discards status read before a newer click and serializes a reversal', async () => {
    const firstRead = deferred<string>()
    const reading = deferred<void>()
    const write = vi.fn<(paths: string[], staged: boolean) => Promise<void>>().mockResolvedValue(undefined)
    const read = vi.fn(async () => 'fresh')
      .mockImplementationOnce(() => { reading.resolve(); return firstRead.promise })
    const apply = vi.fn()
    const queue = createStagingQueue(write)

    queue.enqueue(intent('image.png'), false)
    const reconcile = queue.reconcile(read, apply)
    await reading.promise
    expect(queue.enqueue(intent('image.png', false), false).get('image.png')).toBe(false)
    firstRead.resolve('obsolete')
    await reconcile

    expect(write.mock.calls).toEqual([[['image.png'], true], [['image.png'], false]])
    expect(apply).toHaveBeenCalledExactlyOnceWith('fresh')
  })

  it('replaces a reversal queued behind a write in the opposite direction', async () => {
    const first = deferred<void>()
    const second = deferred<void>()
    const secondStarted = deferred<void>()
    const write = vi.fn<(paths: string[], staged: boolean) => Promise<void>>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => { secondStarted.resolve(); return second.promise })
      .mockResolvedValue(undefined)
    const queue = createStagingQueue(write)

    queue.enqueue(intent('first.md'), false)
    const reconcile = queue.reconcile(async () => null, () => {})
    await Promise.resolve()
    queue.enqueue(intent('staged.md', false), true)
    queue.enqueue(intent('new.md'), false)
    first.resolve()
    await secondStarted.promise
    queue.enqueue(intent('new.md', false), false)
    second.resolve()
    await reconcile

    expect(write.mock.calls).toEqual([[['first.md'], true], [['staged.md'], false]])
  })

  it('reconciles actual state after a failed write and includes both rename paths', async () => {
    const failure = new Error('index is locked')
    const write = vi.fn().mockRejectedValueOnce(failure)
    const queue = createStagingQueue(write)
    const apply = vi.fn()
    queue.enqueue({ path: 'new.md', paths: ['new.md', 'old.md'], staged: false }, true)

    await expect(queue.reconcile(async () => 'unchanged', apply)).rejects.toThrow(failure.message)
    expect(write).toHaveBeenCalledExactlyOnceWith(['new.md', 'old.md'], false)
    expect(apply).toHaveBeenCalledExactlyOnceWith('unchanged')
    expect([...queue.touched]).toEqual(['new.md', 'old.md'])
  })
})
