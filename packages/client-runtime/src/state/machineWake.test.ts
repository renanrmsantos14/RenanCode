import {
  AuthAccessReadScope,
  AuthOrchestrationOperateScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as TestClock from "effect/testing/TestClock";

import type {
  EnvironmentConnectionPhase,
  EnvironmentConnectionPresentation,
  EnvironmentPresentation,
} from "../connection/presentation.ts";
import { createMachineWakeAtoms, machineRowStatus } from "./machineWake.ts";

const HOST = EnvironmentId.make("host");
const TARGET = EnvironmentId.make("target");
const connection = (phase: EnvironmentConnectionPhase): EnvironmentConnectionPresentation => ({
  phase,
  error: null,
  traceId: null,
});

function setup(
  options: {
    readonly canWake?: boolean;
    readonly fails?: boolean | "defect";
    readonly host?: EnvironmentConnectionPhase;
  } = {},
) {
  const registry = AtomRegistry.make();
  const connections = {
    [HOST]: Atom.make(connection(options.host ?? "connected")).pipe(Atom.keepAlive),
    [TARGET]: Atom.make(connection("reconnecting")).pipe(Atom.keepAlive),
  };
  const retries: string[] = [];
  const sent: unknown[] = [];
  const atoms = createMachineWakeAtoms<never, never, never, never>({
    presentationsAtom: Atom.make(
      (get) =>
        new Map(
          [HOST, TARGET].map((id) => [
            id,
            {
              connection: get(connections[id]!),
              serverConfig: { environment: { capabilities: { peerLinks: true } } },
            } as unknown as EnvironmentPresentation,
          ]),
        ),
    ),
    connectionAtom: (id) => connections[id]!,
    sessionStateAtom: () =>
      Atom.make(
        AsyncResult.success({
          authenticated: true,
          scopes: [AuthAccessReadScope, AuthOrchestrationOperateScope],
        } as unknown as AuthSessionState),
      ),
    peerLinks: {
      list: () =>
        Atom.make(
          AsyncResult.success({
            links: [{ environmentId: TARGET, canWake: options.canWake ?? true }],
          }),
        ),
      wake: {
        label: "wake",
        permissionAtom: () => Atom.make(true),
        run: (_: unknown, request: unknown) =>
          Effect.suspend(() => {
            sent.push(request);
            if (options.fails === "defect") return Effect.die(new Error("server defect"));
            return options.fails ? Effect.fail("no packet") : Effect.succeed({ sent: 1 });
          }),
      },
    } as never,
    retryNow: {
      label: "retry",
      run: (_, id) => Effect.sync(() => void retries.push(id)),
    },
  });
  const status = () => registry.get(atoms.statusAtom(TARGET));
  registry.mount(atoms.statusAtom(TARGET));
  return {
    status,
    retries,
    sent,
    wake: atoms.wake.run(registry, TARGET),
    connect: (phase: EnvironmentConnectionPhase) =>
      registry.set(connections[TARGET]!, connection(phase)),
  };
}

it.effect("a woken machine counts as on only once it connects", () =>
  Effect.gen(function* () {
    const machine = setup();
    expect(machine.status().phase).toBe("offered");
    expect(yield* machine.wake).toBe(true);
    expect(machine.sent).toEqual([{ environmentId: HOST, input: { environmentId: TARGET } }]);
    expect(machine.status().phase).toBe("waking");
    expect(yield* machine.wake).toBe(false);
    yield* TestClock.adjust("8 seconds");
    expect(machine.retries).toEqual([TARGET]);
    machine.connect("connected");
    expect(machine.status().phase).toBe("hidden");
    yield* TestClock.adjust("3 minutes");
    expect(machine.retries).toEqual([TARGET]);
    // Asleep again later: a fresh offer, not the old wake's outcome.
    machine.connect("offline");
    expect(machine.status().phase).toBe("offered");
  }),
);

it.effect(
  "a machine that never answers says so, can be tried again, and clears if it is late",
  () =>
    Effect.gen(function* () {
      const machine = setup();
      yield* machine.wake;
      yield* TestClock.adjust("2 minutes");
      expect(machine.status().phase).toBe("unanswered");
      expect(yield* machine.wake).toBe(true);
      expect(machine.status().phase).toBe("waking");
      yield* TestClock.adjust("2 minutes");
      expect(machine.status().phase).toBe("unanswered");
      machine.connect("connected");
      machine.connect("offline");
      yield* TestClock.adjust(0);
      expect(machine.status().phase).toBe("offered");
    }),
);

it.effect("a packet that was not sent is a failure, not a wake under way", () =>
  Effect.gen(function* () {
    const machine = setup({ fails: true });
    yield* Effect.exit(machine.wake);
    expect(machine.status()).toEqual({ phase: "failed", error: "no packet" });
    yield* TestClock.adjust("3 minutes");
    expect(machine.retries).toEqual([]);
    // It comes on some other way: the old failure is not what its next sleep shows.
    machine.connect("connected");
    yield* TestClock.adjust(0);
    machine.connect("offline");
    expect(machine.status().phase).toBe("offered");
  }),
);

it.effect("a wake that dies can be tried again", () =>
  Effect.gen(function* () {
    const machine = setup({ fails: "defect" });
    yield* Effect.exit(machine.wake);
    expect(machine.status().phase).toBe("failed");
    yield* Effect.exit(machine.wake);
    expect(machine.sent).toHaveLength(2);
  }),
);

it("offers nothing for a machine no connected one can wake, or one still on its first attempt", () => {
  const strandedMachine = setup({ canWake: false });
  const stranded = strandedMachine.status();
  expect(stranded.phase).toBe("unavailable");
  // The row says so, and only while the machine really has no connection.
  expect(machineRowStatus(connection("reconnecting"), stranded, 0).text).toContain("can't be");
  expect(machineRowStatus(connection("reconnecting"), { phase: "hidden" }, 0).text).toBe(
    "Not connected",
  );
  // This device has no network, or the other machine is still connecting: nothing is known yet.
  strandedMachine.connect("offline");
  expect(strandedMachine.status().phase).toBe("hidden");
  expect(setup({ host: "connecting" }).status().phase).toBe("hidden");
  const starting = setup();
  starting.connect("connecting");
  expect(starting.status().phase).toBe("hidden");
});
