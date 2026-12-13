import { sanitizeNextAction } from "./textGenerationUtils.ts";
import { describe, expect, it } from "vite-plus/test";

import { sanitizeThreadTitle } from "./textGenerationUtils.ts";

describe("sanitizeNextAction", () => {
  it.each([
    { raw: '  "Run the tests"  ', expected: "Run the tests" },
    { raw: "Apply the fix\nthen push", expected: "Apply the fix" },
    { raw: "Rode   os\ttestes", expected: "Rode os testes" },
    { raw: "   ", expected: "" },
    { raw: "x".repeat(250), expected: "x".repeat(200) },
  ])("normalizes $raw", ({ raw, expected }) => {
    expect(sanitizeNextAction(raw)).toBe(expected);
  });
});

describe("sanitizeThreadTitle", () => {
  it.each([{ raw: '"Fix login redirect"', expected: "Fix login redirect" }])(
    "unwraps only a quote pair around the whole title: $raw",
    ({ raw, expected }) => {
      expect(sanitizeThreadTitle(raw)).toBe(expected);
    },
  );

  it("does not split a flag at the truncation point", () => {
    const prefix = "a".repeat(115);
    expect(sanitizeThreadTitle(`${prefix}🇺🇸 and more words`)).toBe(`${prefix}...`);
  });
});
