import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import type { ProcessRunInput, ProcessRunner, ProcessRunOutput } from "../processRunner.ts";
import { parseKeyCombo, type KeyCombo } from "./ComputerBackend.ts";
import {
  makeWindowsComputerBackend,
  windowsErrorDetail,
  windowsKeyEnv,
} from "./WindowsComputerBackend.ts";

const combo = (text: string) => parseKeyCombo(text) as KeyCombo;

function fakeRunner(stdout: string, code = 0, stderr = "") {
  const calls: ProcessRunInput[] = [];
  const runner: ProcessRunner["Service"] = {
    run: (input) => {
      calls.push(input);
      return Effect.succeed({ stdout, stderr, code, timedOut: false } as ProcessRunOutput);
    },
  };
  return { calls, runner };
}

const env = { SystemRoot: String.raw`C:\Windows`, PATH: "x" };

describe("windowsKeyEnv", () => {
  it("sends characters through the keyboard layout and modifiers as virtual keys", () => {
    expect(windowsKeyEnv(combo("ctrl+s"))).toEqual({
      T3_CU_MODS: "17",
      T3_CU_VK: "0",
      T3_CU_CHAR: "s",
      T3_CU_EXT: "0",
    });
    expect(windowsKeyEnv(combo("ctrl++")).T3_CU_CHAR).toBe("+");
  });

  it("maps named and function keys, marking the extended ones", () => {
    expect(windowsKeyEnv(combo("shift+cmd+left"))).toMatchObject({
      T3_CU_MODS: "16,91",
      T3_CU_VK: String(0x25),
      T3_CU_CHAR: "",
      T3_CU_EXT: "1",
    });
    expect(windowsKeyEnv(combo("alt+f4"))).toMatchObject({
      T3_CU_VK: String(0x73),
      T3_CU_EXT: "0",
    });
    expect(windowsKeyEnv(combo("enter"))).toMatchObject({ T3_CU_VK: "13", T3_CU_MODS: "" });
    expect(windowsKeyEnv(combo("shift"))).toMatchObject({ T3_CU_VK: "16", T3_CU_CHAR: "" });
  });
});

describe("makeWindowsComputerBackend", () => {
  it.effect("runs the fixed script by absolute path and passes inputs only as environment", () =>
    Effect.gen(function* () {
      const { calls, runner } = fakeRunner("");
      const backend = makeWindowsComputerBackend(runner, env);
      yield* backend.type("$(Remove-Item C:\\) é");
      yield* backend.click({ x: 10, y: 20 }, "right", true);
      const [typed, clicked] = calls;
      expect(typed!.command).toBe(
        String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,
      );
      expect(typed!.args).toEqual(clicked!.args);
      const script = Buffer.from(typed!.args.at(-1)!, "base64").toString("utf16le");
      expect(script).toContain("SetProcessDPIAware");
      expect(script).not.toContain("Remove-Item");
      expect(typed!.env).toMatchObject({ T3_CU_OP: "type", T3_CU_TEXT: "$(Remove-Item C:\\) é" });
      expect(clicked!.env).toMatchObject({
        T3_CU_OP: "click",
        T3_CU_X: "10",
        T3_CU_Y: "20",
        T3_CU_BUTTON: "3",
        T3_CU_DOUBLE: "1",
      });
    }),
  );

  it.effect("reads geometry and cursor pairs", () =>
    Effect.gen(function* () {
      const backend = makeWindowsComputerBackend(fakeRunner("2560 1440").runner, env);
      expect(yield* backend.geometry).toEqual({ width: 2560, height: 1440 });
      expect(yield* backend.cursor).toEqual({ x: 2560, y: 1440 });
    }),
  );

  it.effect("decodes the base64 JPEG the script prints", () =>
    Effect.gen(function* () {
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
      const backend = makeWindowsComputerBackend(fakeRunner(jpeg.toString("base64")).runner, env);
      const shot = yield* backend.screenshot(
        { width: 3200, height: 1800 },
        { width: 1568, height: 882 },
      );
      expect([...shot.bytes]).toEqual([...jpeg]);
      expect(shot).toMatchObject({ mimeType: "image/jpeg", width: 1568, height: 882 });
    }),
  );

  it.effect("explains a locked or missing desktop", () =>
    Effect.gen(function* () {
      const backend = makeWindowsComputerBackend(
        fakeRunner("", 1, "The handle is invalid.").runner,
        env,
      );
      const error = yield* Effect.flip(
        backend.screenshot({ width: 10, height: 10 }, { width: 10, height: 10 }),
      );
      expect(error.reason).toContain("no unlocked desktop");
    }),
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
