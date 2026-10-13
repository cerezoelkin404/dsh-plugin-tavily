/**
 * Local snapshot store — the slot renderer reads card state through
 * getSnapshot/subscribe, and the card writes with set().
 *
 * Inlined rather than required from `@deepseek-ai/dsh-client-store`: the slot
 * renderer's hook seat only needs the getSnapshot/subscribe pair, and a
 * third-party client bundle that requires a specifier outside the shell's
 * module table fails at load.
 */

/** Writable snapshot source the slot inject face binds as a card hook. */
export interface SnapshotStore<T> {
  getSnapshot(): T
  subscribe(fn: () => void): () => void
  set(next: T): void
}

/** Create a store; notifications are synchronous so controlled inputs echo same-tick. */
export function createSnapshotStore<T>(init: T): SnapshotStore<T> {
  let state = init
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => state,
    subscribe: (fn) => {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    set: (next) => {
      if (Object.is(state, next)) return
      state = next
      for (const fn of listeners) fn()
    },
  }
}
