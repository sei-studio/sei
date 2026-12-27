/**
 * Run one React component's own hooks without a DOM (the repo has no jsdom):
 * state, refs, memo, effects and zustand stores work, child components stay as
 * elements whose props a test reads and calls. For flows that live in a
 * screen's handlers. Test-only.
 */
import React from 'react';

type Internals = { H: unknown };
const INTERNALS = (React as unknown as Record<string, Internals>)
  .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

type Slot = { value?: unknown; deps?: readonly unknown[]; cleanup?: void | (() => void) };

const changed = (a?: readonly unknown[], b?: readonly unknown[]): boolean =>
  !a || !b || a.length !== b.length || a.some((x, i) => !Object.is(x, b[i]));

export interface FlatRender {
  /** Let promises, state updates and effects settle. */
  settle: () => Promise<void>;
  /** Props of the first element of this component type, or null. */
  find: <P>(type: React.FunctionComponent<P>) => P | null;
  /** Props of every element of this component type, in order. */
  findAll: <P>(type: React.FunctionComponent<P>) => P[];
  unmount: () => void;
}

export function flatRender(component: () => React.ReactNode): FlatRender {
  const slots: Slot[] = [];
  let tree: React.ReactNode = null;
  let dirty = true;
  let i = 0;
  const slot = (init: () => Slot): Slot => (slots[i] ??= init()) && slots[i++];
  const pending: Array<() => void> = [];
  const memo = (make: () => unknown, deps?: readonly unknown[]): unknown => {
    const s = slot(() => ({ value: make(), deps }));
    if (changed(s.deps, deps)) Object.assign(s, { value: make(), deps });
    return s.value;
  };
  const effect = (fn: () => void | (() => void), deps?: readonly unknown[]): void => {
    const first = !slots[i];
    const s = slot(() => ({}));
    if (!first && !changed(s.deps, deps)) return;
    s.deps = deps;
    pending.push(() => {
      s.cleanup?.();
      s.cleanup = fn();
    });
  };
  const dispatcher = {
    useState: (init: unknown) => {
      const s = slot(() => ({ value: typeof init === 'function' ? (init as () => unknown)() : init }));
      const set = (next: unknown): void => {
        const v = typeof next === 'function' ? (next as (p: unknown) => unknown)(s.value) : next;
        if (!Object.is(v, s.value)) {
          s.value = v;
          dirty = true;
        }
      };
      return [s.value, set];
    },
    useRef: (init: unknown) => slot(() => ({ value: { current: init } })).value,
    useMemo: memo,
    useCallback: (fn: unknown, deps?: readonly unknown[]) => memo(() => fn, deps),
    useEffect: effect,
    useLayoutEffect: effect,
    useDebugValue: () => undefined,
    useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
  };
  const render = (): void => {
    const prev = INTERNALS.H;
    INTERNALS.H = dispatcher;
    i = 0;
    dirty = false;
    try {
      tree = component();
    } finally {
      INTERNALS.H = prev;
    }
    for (const run of pending.splice(0)) run();
  };
  render();
  return {
    settle: async () => {
      for (let n = 0; n < 30; n++) {
        await new Promise((r) => setTimeout(r, 0));
        // Always once more: a zustand store may have changed under us.
        if (dirty || n % 3 === 0) render();
      }
    },
    find: (type) => {
      const walk = (node: unknown): unknown => {
        if (Array.isArray(node)) {
          for (const n of node) {
            const hit = walk(n);
            if (hit) return hit;
          }
          return null;
        }
        if (!React.isValidElement(node)) return null;
        if (node.type === type) return node.props;
        return walk((node.props as { children?: unknown }).children);
      };
      return walk(tree) as never;
    },
    findAll: (type) => {
      const hits: unknown[] = [];
      const walk = (node: unknown): void => {
        if (Array.isArray(node)) node.forEach(walk);
        else if (React.isValidElement(node)) {
          if (node.type === type) hits.push(node.props);
          else walk((node.props as { children?: unknown }).children);
        }
      };
      walk(tree);
      return hits as never;
    },
    unmount: () => {
      for (const s of slots) s.cleanup?.();
    },
  };
}
