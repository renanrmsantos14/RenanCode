import { describe, expect, it } from "@effect/vitest";

import { CLIENT_NAME_ARGUMENT_PREFIX, readClientNameArgument } from "./clientName.ts";

describe("readClientNameArgument", () => {
  it.each([
    [[`${CLIENT_NAME_ARGUMENT_PREFIX}Studio-Mac.local`], "Studio-Mac"],
    [["--other", `${CLIENT_NAME_ARGUMENT_PREFIX}DESKTOP-42`], "DESKTOP-42"],
    [[`${CLIENT_NAME_ARGUMENT_PREFIX}`], undefined],
    [["--other"], undefined],
    [undefined, undefined],
  ])("reads %j", (argv, expected) => {
    expect(readClientNameArgument(argv)).toBe(expected);
  });
});
