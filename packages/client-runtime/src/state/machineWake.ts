import {
  AuthAccessReadScope,
  type AuthSessionState,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatWholeSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Stream from "effect/Stream";

import {
  connectionStatusTitle,
  type EnvironmentConnectionPresentation,
  type EnvironmentPresentation,
} from "../connection/presentation.ts";
import { offersLinkedEnvironments } from "../linkRequest.ts";
import { thrownErrorMessage } from "../errors/index.ts";
import type { createPeerLinkEnvironmentAtoms } from "./peerLinks.ts";
import type { AtomCommand } from "./runtime.ts";

/** A machine resuming from sleep answers within seconds; one booting takes a minute or two. */
const RECONNECT_AFTER_WAKE_MS = [8_000, 20_000, 45_000, 75_000, 105_000] as const;
const WAKE_TIMEOUT_MS = 120_000;

type WakeAttempt =
  | { readonly phase: "sending" }
  /** The packet is out, which does not prove the machine woke: only its connection does. */
  | { readonly phase: "waking"; readonly startedAt: number }
  | { readonly phase: "unanswered" }
  | { readonly phase: "failed"; readonly error: unknown };

/** "unavailable" is a machine that may be asleep, with no connected one able to wake it. */
export type MachineWakeStatus =
  | { readonly phase: "hidden" | "offered" | "unavailable" }
  | WakeAttempt;

const HIDDEN: MachineWakeStatus = { phase: "hidden" };
const OFFERED: MachineWakeStatus = { phase: "offered" };
const UNAVAILABLE: MachineWakeStatus = { phase: "unavailable" };

/** Whether a machine that is asleep would look like this; a first connection attempt is not yet. */
const mayBeAsleep = (connection: EnvironmentConnectionPresentation | null): boolean =>
  connection !== null &&
  (connection.phase === "offline" ||
    connection.phase === "error" ||
    connection.phase === "reconnecting") &&
  connection.awaitingApproval !== true &&
  connection.signInMissing !== true;

/** Turning on a sleeping machine through a connected one linked to it on the same network. */
export function createMachineWakeAtoms<R, E, SE, RE>(input: {
  readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>;
  readonly connectionAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentConnectionPresentation | null>;
  readonly sessionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, SE>>;
  readonly peerLinks: Pick<
    ReturnType<typeof createPeerLinkEnvironmentAtoms<R, E>>,
    "list" | "wake"
  >;
  readonly retryNow: AtomCommand<EnvironmentId, void, RE>;
}) {
  /**
   * The connected environment that can wake this one, null when none can, or "unknown" while one may
   * still turn up. Reads links only while watched, since listing them asks every linked machine
   * whether it answers.
   */
  const lookupAtom = Atom.family((targetId: EnvironmentId) =>
    Atom.make((get): EnvironmentId | "unknown" | null => {
      let unknown = false;
      for (const [hostId, host] of get(input.presentationsAtom)) {
        if (hostId === targetId) continue;
        const { phase } = host.connection;
        unknown ||= phase === "connecting" || (phase === "connected" && host.serverConfig === null);
        if (phase !== "connected" || !offersLinkedEnvironments(host.serverConfig)) continue;
        const sessionResult = get(input.sessionStateAtom(hostId));
        unknown ||= !AsyncResult.isSuccess(sessionResult);
        const session = AsyncResult.getOrElse(sessionResult, () => null);
        if (
          session === null ||
          !sessionGrantsScope(session, AuthAccessReadScope) ||
          !get(input.peerLinks.wake.permissionAtom(hostId))
        ) {
          continue;
        }
        const linksResult = get(input.peerLinks.list({ environmentId: hostId, input: {} }));
        unknown ||= !AsyncResult.isSuccess(linksResult);
        const links = AsyncResult.getOrElse(linksResult, () => null);
        if (links?.links.some((link) => link.environmentId === targetId && link.canWake === true)) {
          return hostId;
        }
      }
      return unknown ? "unknown" : null;
    }).pipe(Atom.withLabel(`machine-wake:lookup:${targetId}`)),
  );
  const routeAtom = Atom.family((targetId: EnvironmentId) =>
    Atom.make((get): EnvironmentId | null => {
      const found = get(lookupAtom(targetId));
      return found === "unknown" ? null : found;
    }).pipe(Atom.withLabel(`machine-wake:route:${targetId}`)),
  );

  // Kept alive so leaving the screen and coming back still shows the wake under way.
  const attemptAtom = Atom.family((targetId: EnvironmentId) =>
    Atom.make<WakeAttempt | null>(null).pipe(
      Atom.keepAlive,
      Atom.withLabel(`machine-wake:attempt:${targetId}`),
    ),
  );

  const statusAtom = Atom.family((targetId: EnvironmentId) =>
    Atom.make((get): MachineWakeStatus => {
      const connection = get(input.connectionAtom(targetId));
      if (connection === null || connection.phase === "connected") return HIDDEN;
      const attempt = get(attemptAtom(targetId));
      if (attempt?.phase === "sending" || attempt?.phase === "waking") return attempt;
      if (!mayBeAsleep(connection)) return HIDDEN;
      const found = get(lookupAtom(targetId));
      // "offline" is this device without a network, which says nothing about the machine.
      if (found === null && connection.phase !== "offline") return UNAVAILABLE;
      if (found === null || found === "unknown") return HIDDEN;
      return attempt ?? OFFERED;
    }).pipe(Atom.withLabel(`machine-wake:status:${targetId}`)),
  );

  /** Keeps an attempt's outcome until the machine connects or another attempt takes its place. */
  const clearOnceConnected = Effect.fn("MachineWake.clearOnceConnected")(function* (
    registry: AtomRegistry.AtomRegistry,
    targetId: EnvironmentId,
    attempt: WakeAttempt,
  ) {
    const attempts = attemptAtom(targetId);
    const settled = AtomRegistry.toStream(registry, input.connectionAtom(targetId)).pipe(
      Stream.filter((connection) => connection === null || connection.phase === "connected"),
      Stream.runHead,
      Effect.tap(() => Effect.sync(() => registry.set(attempts, null))),
    );
    const replaced = AtomRegistry.toStream(registry, attempts).pipe(
      Stream.filter((current) => current !== attempt && current?.phase !== "unanswered"),
      Stream.runHead,
    );
    yield* Effect.raceAllFirst([settled, replaced]);
  });

  /** Asks to reconnect until the machine answers, since its reconnect backoff can be minutes long. */
  const follow = Effect.fn("MachineWake.follow")(function* (
    registry: AtomRegistry.AtomRegistry,
    targetId: EnvironmentId,
    attempt: WakeAttempt,
  ) {
    const attempts = attemptAtom(targetId);
    const retry = Effect.gen(function* () {
      // Measured on the clock: a phone that locks pauses the timers, not the wake.
      const startedAt = yield* Clock.currentTimeMillis;
      const until = (delay: number) =>
        Clock.currentTimeMillis.pipe(Effect.map((now) => startedAt + delay - now));
      for (const delay of RECONNECT_AFTER_WAKE_MS) {
        const wait = yield* until(delay);
        if (wait <= 0) continue;
        yield* Effect.sleep(wait);
        yield* input.retryNow.run(registry, targetId).pipe(Effect.ignore, Effect.forkChild);
      }
      yield* Effect.sleep(Math.max(0, yield* until(WAKE_TIMEOUT_MS)));
      if (registry.get(attempts) === attempt) registry.set(attempts, { phase: "unanswered" });
      // A machine that answers late still clears the notice.
      return yield* Effect.never;
    });
    yield* Effect.raceAllFirst([clearOnceConnected(registry, targetId, attempt), retry]);
  });

  /** Resolves once the packet is sent, or `false` when nothing can send it or one is under way. */
  const wake: AtomCommand<
    EnvironmentId,
    boolean,
    Effect.Error<ReturnType<typeof input.peerLinks.wake.run>>
  > = {
    label: "machine-wake",
    run: Effect.fn("MachineWake.wake")(function* (registry, targetId) {
      const attempts = attemptAtom(targetId);
      const route = registry.get(routeAtom(targetId));
      const current = registry.get(attempts)?.phase;
      if (route === null || current === "sending" || current === "waking") return false;
      registry.set(attempts, { phase: "sending" });
      yield* input.peerLinks.wake
        .run(registry, { environmentId: route, input: { environmentId: targetId } })
        .pipe(
          // Also on a defect, which would otherwise leave the machine "sending" for good.
          Effect.onError((cause) => {
            if (Cause.hasInterruptsOnly(cause)) {
              return Effect.sync(() => registry.set(attempts, null));
            }
            const failed: WakeAttempt = { phase: "failed", error: Cause.squash(cause) };
            registry.set(attempts, failed);
            return clearOnceConnected(registry, targetId, failed).pipe(
              Effect.forkDetach,
              Effect.asVoid,
            );
          }),
        );
      const attempt: WakeAttempt = {
        phase: "waking",
        startedAt: yield* Clock.currentTimeMillis,
      };
      registry.set(attempts, attempt);
      yield* follow(registry, targetId, attempt).pipe(Effect.forkDetach);
      return true;
    }),
  };

  return { routeAtom, statusAtom, wake };
}

/** What a machine's row says about its wake, or null when there is nothing to add to its status. */
export function machineWakeText(
  status: MachineWakeStatus,
  now: number,
  resolve: M = mSource,
): string | null {
  switch (status.phase) {
    case "hidden":
    case "offered":
    case "unavailable":
      return null;
    case "sending":
      return resolve(msg("Sending the wake signal…"));
    case "waking":
      return resolve(
        msg`Turning on… ${{ elapsed: formatWholeSecondsDuration(now - status.startedAt, resolve) }} (up to 2 min)`,
      );
    case "unanswered":
      return resolve(msg("No answer after 2 minutes"));
    case "failed":
      return (
        thrownErrorMessage(status.error, resolve) ?? resolve(msg("The wake packet was not sent."))
      );
  }
}

/** The wake button's label while it can be pressed, or null when the row has none. */
export function machineWakeAction(status: MachineWakeStatus, resolve: M = mSource): string | null {
  switch (status.phase) {
    case "offered":
      return resolve(msg({ context: "button, starts a computer that is asleep" })`Turn on`);
    case "unanswered":
    case "failed":
      return resolve(msg("Try again"));
    default:
      return null;
  }
}

/** Whether a machine was asked to turn on and may still answer. */
export const isMachineWaking = (status: MachineWakeStatus): boolean =>
  status.phase === "sending" || status.phase === "waking";

export interface MachineRowStatus {
  readonly tone: "connected" | "waking" | "attention" | "idle";
  readonly text: string;
}

/** A machine's state in a list to pick one from: short, and why it cannot be turned on, if so. */
export function machineRowStatus(
  connection: EnvironmentConnectionPresentation | null,
  wake: MachineWakeStatus,
  now: number,
  resolve: M = mSource,
): MachineRowStatus {
  const wakeText = machineWakeText(wake, now, resolve);
  if (wakeText !== null) {
    return { tone: isMachineWaking(wake) ? "waking" : "attention", text: wakeText };
  }
  // Reconnecting reads the same between attempts, so the row does not change every few seconds.
  if (
    connection === null ||
    connection.phase === "offline" ||
    (connection.phase === "reconnecting" && mayBeAsleep(connection))
  ) {
    return {
      tone: "idle",
      text:
        wake.phase === "unavailable"
          ? resolve(msg("Not connected, can't be turned on from here"))
          : resolve(msg("Not connected")),
    };
  }
  const text = connectionStatusTitle(connection, resolve);
  switch (connection.phase) {
    case "connected":
      return { tone: "connected", text };
    case "available":
    case "connecting":
      return { tone: "idle", text };
    default:
      return { tone: "attention", text };
  }
}
