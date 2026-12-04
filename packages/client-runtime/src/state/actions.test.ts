import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionsRefreshEvent } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";

import { createRefreshSignal } from "./actions.ts";

const event = (runId: number): ActionsRefreshEvent => ({
  host: "github.com",
  repository: "acme/web",
  runId,
});

describe("createRefreshSignal", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("passes the first event and holds a burst until the window ends", () => {
    const source = Atom.make<ActionsRefreshEvent | undefined>(undefined);
    const signal = createRefreshSignal(source, (candidate) => candidate.runId !== 99);
    const registry = AtomRegistry.make();
    const seen: Array<unknown> = [];
    const unmount = registry.subscribe(signal, (value) => seen.push(value));

    registry.set(source, event(1));
    expect(registry.get(signal)).toEqual(event(1));

    registry.set(source, event(2));
    registry.set(source, event(3));
    registry.set(source, event(99));
    expect(registry.get(signal)).toEqual(event(1));

    vi.advanceTimersByTime(3_000);
    expect(registry.get(signal)).toEqual(event(3));
    expect(seen).toEqual([event(1), event(3)]);

    vi.advanceTimersByTime(10_000);
    expect(seen).toEqual([event(1), event(3)]);
    unmount();
    registry.dispose();
  });
});
