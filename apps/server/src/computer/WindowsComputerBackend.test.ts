import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { parseKeyCombo, type KeyCombo } from "./ComputerBackend.ts";
import {
  makeWindowsComputerBackend,
  makeWindowsHost,
  windowsErrorDetail,
  windowsKeyRequest,
  type WindowsHost,
} from "./WindowsComputerBackend.ts";

const combo = (text: string) => parseKeyCombo(text) as KeyCombo;

const env = { SystemRoot: String.raw`C:\Windows`, PATH: "x" };

/** A stand-in PowerShell: replies "ok <op>", answers "hang" only before the next reply, exits on "die", and "locked" fails. */
function fakePowerShell() {
  const spawns: Array<{ command: string; args: ReadonlyArray<string> }> = [];
  const lines: string[] = [];
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      const { command: path, args } = command as unknown as {
        command: string;
        args: ReadonlyArray<string>;
      };
      spawns.push({ command: path, args });
      const out = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      let late = false;
      const reply = (line: string) =>
        Effect.gen(function* () {
          lines.push(line);
          const { op } = JSON.parse(Buffer.from(line, "base64").toString("utf8"));
          if (op === "die") return yield* Queue.end(out);
          if (op === "hang") return void (late = true);
          if (late) yield* Queue.offer(out, new TextEncoder().encode("ok hang\r\n"));
          late = false;
          const answer = op === "locked" ? "err The handle is invalid." : `ok ${op}`;
          yield* Queue.offer(out, new TextEncoder().encode(`${answer}\r\n`));
        });
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(spawns.length),
        exitCode: Effect.never,
        exitStatus: Effect.never,
        isRunning: Effect.succeed(true),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach((chunk: Uint8Array) =>
          Effect.forEach(new TextDecoder().decode(chunk).split("\n").filter(Boolean), reply, {
            discard: true,
          }),
        ),
        stdout: Stream.fromQueue(out),
        stderr: Stream.encodeText(Stream.make("Add-Type failed")),
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  const decoded = () => lines.map((line) => JSON.parse(Buffer.from(line, "base64").toString()));
  return { spawns, decoded, spawner };
}

const withHost = <A, E>(
  fake: ReturnType<typeof fakePowerShell>,
  use: (host: WindowsHost) => Effect.Effect<A, E>,
) =>
  makeWindowsHost(env).pipe(
    Effect.flatMap(use),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, fake.spawner),
    Effect.scoped,
  );

describe("makeWindowsHost", () => {
  it.effect("keeps one PowerShell for every request and sends agent text only as data", () => {
    const fake = fakePowerShell();
    return withHost(fake, (host) =>
      Effect.gen(function* () {
        expect(yield* host({ op: "type", text: "$(Remove-Item C:\\) é" }, "1 second")).toBe("type");
        expect(yield* host({ op: "geometry" }, "1 second")).toBe("geometry");
        expect(fake.spawns).toHaveLength(1);
        expect(fake.spawns[0]!.command).toBe(
          String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,
        );
        const script = Buffer.from(fake.spawns[0]!.args.at(-1)!, "base64").toString("utf16le");
        expect(script).toContain("SetProcessDPIAware");
        expect(script).toContain("GetSystemMetrics(78)");
        expect(script).not.toContain("Remove-Item");
        expect(fake.decoded()[0]).toEqual({ op: "type", text: "$(Remove-Item C:\\) é" });
      }),
    );
  });

  it.effect("starts a fresh PowerShell after a timeout or a crash", () => {
    const fake = fakePowerShell();
    return withHost(fake, (host) =>
      Effect.gen(function* () {
        const hung = yield* host({ op: "hang" }, "5 seconds").pipe(Effect.flip, Effect.forkChild);
        yield* TestClock.adjust("5 seconds");
        const timedOut = yield* Fiber.join(hung);
        expect(timedOut.reason).toBe("Computer hang timed out on Windows after 5s.");
        expect(yield* host({ op: "cursor" }, "1 second")).toBe("cursor");
        expect(fake.spawns).toHaveLength(2);
        const died = yield* Effect.flip(host({ op: "die" }, "1 second"));
        expect(died.reason).toBe("Windows PowerShell stopped: Add-Type failed");
        expect(yield* host({ op: "cursor" }, "1 second")).toBe("cursor");
        expect(fake.spawns).toHaveLength(3);
      }),
    );
  });

  it.effect("does not hand an interrupted request's late reply to the next request", () => {
    const fake = fakePowerShell();
    return withHost(fake, (host) =>
      Effect.gen(function* () {
        const hung = yield* host({ op: "hang" }, "1 minute").pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(hung);
        expect(yield* host({ op: "cursor" }, "1 second")).toBe("cursor");
        expect(fake.spawns).toHaveLength(2);
      }),
    );
  });

  it.effect("ends an idle PowerShell and starts it again on the next request", () => {
    const fake = fakePowerShell();
    return withHost(fake, (host) =>
      Effect.gen(function* () {
        yield* host({ op: "geometry" }, "1 second");
        yield* TestClock.adjust(Duration.minutes(1));
        yield* host({ op: "geometry" }, "1 second");
        yield* TestClock.adjust(Duration.minutes(1));
        yield* host({ op: "geometry" }, "1 second");
        expect(fake.spawns).toHaveLength(1);
        yield* TestClock.adjust(Duration.minutes(2));
        yield* host({ op: "geometry" }, "1 second");
        expect(fake.spawns).toHaveLength(2);
      }),
    );
  });
});

const fakeHost = (reply: string) => {
  const requests: Array<{ readonly op: string }> = [];
  const host: WindowsHost = (request) => {
    requests.push(request);
    return Effect.succeed(reply);
  };
  return { requests, host };
};

describe("windowsKeyRequest", () => {
  it("sends characters through the keyboard layout and modifiers as virtual keys", () => {
    expect(windowsKeyRequest(combo("ctrl+s"))).toEqual({
      op: "key",
      mods: [17],
      vk: 0,
      char: "s",
      extended: false,
    });
    expect(windowsKeyRequest(combo("ctrl++")).char).toBe("+");
  });

  it("maps named and function keys, marking the extended ones", () => {
    expect(windowsKeyRequest(combo("shift+cmd+left"))).toMatchObject({
      mods: [16, 91],
      vk: 0x25,
      char: "",
      extended: true,
    });
    expect(windowsKeyRequest(combo("alt+f4"))).toMatchObject({ vk: 0x73, extended: false });
    expect(windowsKeyRequest(combo("enter"))).toMatchObject({ vk: 13, mods: [] });
    expect(windowsKeyRequest(combo("shift"))).toMatchObject({ vk: 16, char: "" });
  });
});

describe("makeWindowsComputerBackend", () => {
  it.effect("sends typed requests to the host", () =>
    Effect.gen(function* () {
      const { requests, host } = fakeHost("");
      const backend = makeWindowsComputerBackend(host);
      yield* backend.click({ x: 10, y: 20 }, "right", true);
      yield* backend.scroll({ x: 1, y: 2 }, 0, -3);
      expect(requests).toEqual([
        { op: "click", x: 10, y: 20, button: 3, double: true },
        { op: "scroll", x: 1, y: 2, dx: 0, dy: -3 },
      ]);
    }),
  );

  it.effect("reads geometry and cursor pairs", () =>
    Effect.gen(function* () {
      const backend = makeWindowsComputerBackend(fakeHost("2560 1440").host);
      expect(yield* backend.geometry).toEqual({ width: 2560, height: 1440 });
      expect(yield* backend.cursor).toEqual({ x: 2560, y: 1440 });
    }),
  );

  it.effect("decodes the base64 JPEG the script prints", () =>
    Effect.gen(function* () {
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
      const backend = makeWindowsComputerBackend(fakeHost(jpeg.toString("base64")).host);
      const shot = yield* backend.screenshot(
        { width: 3200, height: 1800 },
        { width: 1568, height: 882 },
      );
      expect([...shot.bytes]).toEqual([...jpeg]);
      expect(shot).toMatchObject({ mimeType: "image/jpeg", width: 1568, height: 882 });
    }),
  );
});

describe("Windows host replies", () => {
  it.effect("explains a locked or missing desktop", () =>
    withHost(fakePowerShell(), (host) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(host({ op: "locked" }, "1 second"));
        expect(error.reason).toContain("no unlocked desktop");
      }),
    ),
  );
});

describe("windowsErrorDetail", () => {
  it("drops the CLIXML progress record PowerShell prepends to stderr", () => {
    const progress =
      '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><Obj S="progress" RefId="0"><TN RefId="0"><T>System.Management.Automation.PSCustomObject</T></TN><MS><I64 N="SourceId">1</I64><PR N="Record"><AV>Preparando módulos para primeiro uso.</AV></PR></MS></Obj></Objs>';
    expect(windowsErrorDetail(`${progress}Não é possível converter "abc".\r\n`)).toBe(
      'Não é possível converter "abc".',
    );
    expect(windowsErrorDetail(progress)).toBe("no output");
    expect(windowsErrorDetail("plain error")).toBe("plain error");
  });
});
