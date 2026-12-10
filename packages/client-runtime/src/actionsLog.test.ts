import { describe, expect, it } from "vite-plus/test";

import { buildActionsLogRows, findActionsLogMatches, parseActionsLog } from "./actionsLog.ts";

describe("parseActionsLog", () => {
  it("groups lines between group and endgroup and keeps original numbers", () => {
    const { lines, groups } = parseActionsLog([
      "before",
      "##[group]Run npm test",
      "[command]/usr/bin/npm test",
      "ok",
      "##[endgroup]",
      "after",
    ]);
    expect(groups).toEqual([{ index: 0, title: "Run npm test", number: 2, lineCount: 2 }]);
    expect(lines.map((line) => [line.number, line.group, line.level])).toEqual([
      [1, null, "plain"],
      [3, 0, "command"],
      [4, 0, "plain"],
      [6, null, "plain"],
    ]);
    expect(lines[1]?.text).toBe("/usr/bin/npm test");
  });

  it("strips level prefixes and tolerates an unclosed group", () => {
    const { lines, groups } = parseActionsLog([
      "##[group]a",
      "##[error]boom",
      "##[warning]careful",
      "##[notice]fyi",
      "##[debug]trace",
    ]);
    expect(groups).toHaveLength(1);
    expect(lines.map((line) => [line.level, line.text, line.group])).toEqual([
      ["error", "boom", 0],
      ["warning", "careful", 0],
      ["notice", "fyi", 0],
      ["debug", "trace", 0],
    ]);
  });
});

describe("findActionsLogMatches", () => {
  it("matches case-insensitively and ignores an empty query", () => {
    const lines = [{ text: "Hello" }, { text: "world" }, { text: "HELLO again" }];
    expect(findActionsLogMatches(lines, "hello")).toEqual([0, 2]);
    expect(findActionsLogMatches(lines, "")).toEqual([]);
  });
});

describe("buildActionsLogRows", () => {
  it("puts each group header before its lines, including empty groups", () => {
    const parse = parseActionsLog(["a", "##[group]g", "b", "##[endgroup]", "##[group]empty"]);
    expect(
      buildActionsLogRows(parse).map((row) =>
        row.kind === "group" ? `g${row.group.index}` : `l${row.lineIndex}`,
      ),
    ).toEqual(["l0", "g0", "l1", "g1"]);
  });
});

describe("ANSI escapes", () => {
  it("are removed from the text", () => {
    expect(parseActionsLog(["\u001b[36;1mnpm test\u001b[0m"]).lines[0]?.text).toBe("npm test");
  });
});
