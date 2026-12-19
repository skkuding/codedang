// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Guards patches/next@15.5.28.patch, the backport of vercel/next.js#96161.
// Without it, Next.js keeps the ID of every edge timer that already ran, and
// each clearTimeout in middleware copies the whole list.
interface ResourceManager {
  add: (args: unknown[]) => number
  remove: (id: number) => void
  removeAll: () => void
  size: number
}

describe.each([
  ['CommonJS', 'next/dist/server/web/sandbox/resource-managers'],
  ['ESM', 'next/dist/esm/server/web/sandbox/resource-managers']
])('Next.js edge sandbox timers (%s build)', (_, modulePath) => {
  let timeouts: ResourceManager
  let intervals: ResourceManager

  // removeAll clears every timer the manager still tracks.
  const idsClearedByRemoveAll = (manager: ResourceManager) => {
    const clear = vi.spyOn(globalThis, 'clearTimeout')
    manager.removeAll()
    const ids = clear.mock.calls.map(([id]) => id)
    clear.mockRestore()
    return ids
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    const managers = await import(modulePath)
    timeouts = managers.timeoutsManager
    intervals = managers.intervalsManager
  })

  afterEach(() => {
    timeouts.removeAll()
    intervals.removeAll()
    vi.useRealTimers()
  })

  it('releases timeouts that ran', () => {
    const callback = vi.fn()
    for (let i = 0; i < 3; i++) {
      timeouts.add([callback, 0])
    }

    vi.runAllTimers()

    expect(callback).toHaveBeenCalledTimes(3)
    expect(idsClearedByRemoveAll(timeouts)).toEqual([])
  })

  it('releases a timeout whose callback throws', () => {
    timeouts.add([
      () => {
        throw new Error('boom')
      },
      0
    ])

    expect(() => vi.runAllTimers()).toThrow('boom')
    expect(idsClearedByRemoveAll(timeouts)).toEqual([])
  })

  it('cancels and releases a timeout on remove', () => {
    const removed = vi.fn()
    const kept = vi.fn()
    const id = timeouts.add([removed, 10])
    timeouts.add([kept, 10])

    timeouts.remove(id)
    expect(timeouts.size).toBe(1)

    vi.runAllTimers()
    expect(removed).not.toHaveBeenCalled()
    expect(kept).toHaveBeenCalledOnce()
    expect(timeouts.size).toBe(0)
  })

  it('cancels and releases every timeout on removeAll', () => {
    const callback = vi.fn()
    const ids = [timeouts.add([callback, 10]), timeouts.add([callback, 10])]
    expect(timeouts.size).toBe(2)

    expect(idsClearedByRemoveAll(timeouts)).toEqual(ids)
    expect(timeouts.size).toBe(0)

    vi.runAllTimers()
    expect(callback).not.toHaveBeenCalled()
  })

  it('keeps an interval until it is removed', () => {
    const callback = vi.fn()
    const id = intervals.add([callback, 10])

    vi.advanceTimersByTime(30)
    expect(callback).toHaveBeenCalledTimes(3)
    expect(intervals.size).toBe(1)

    intervals.remove(id)
    vi.advanceTimersByTime(30)
    expect(callback).toHaveBeenCalledTimes(3)
    expect(intervals.size).toBe(0)
  })

  it('passes arguments and the global `this` to the callback', () => {
    const callback = vi.fn()
    const argument = () => 'value'
    timeouts.add([callback, 0, argument, 'b'])

    vi.runAllTimers()

    expect(callback).toHaveBeenCalledExactlyOnceWith(argument, 'b')
    expect(callback.mock.contexts).toEqual([globalThis])
  })
})
