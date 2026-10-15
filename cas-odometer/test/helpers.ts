/** Deterministic timers for scheduler tests: nothing fires unless the test calls `fn()`. */
export interface FakeTimer {
  ms: number;
  fn: () => void;
  cleared: boolean;
}

export function fakeTimers() {
  const all: FakeTimer[] = [];
  return {
    all,
    setTimer: (fn: () => void, ms: number): unknown => {
      const t: FakeTimer = { ms, fn, cleared: false };
      all.push(t);
      return t;
    },
    clearTimer: (h: unknown): void => {
      (h as FakeTimer).cleared = true;
    },
    /** Timers that are armed and have not been cleared. */
    active: (): FakeTimer[] => all.filter((t) => !t.cleared),
  };
}
