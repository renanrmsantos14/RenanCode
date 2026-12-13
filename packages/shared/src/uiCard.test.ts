import { describe, expect, it } from "vite-plus/test";

import {
  isUiCardAnswer,
  readUiCard,
  readUiCardAnswer,
  uiCardAnswerTag,
  uiCardAnswerText,
  uiCardResponseComplete,
  withoutUiCardAnswerTag,
} from "./uiCard.ts";

const card = (value: unknown) => {
  const parsed = readUiCard(value);
  if (parsed === undefined) throw new Error("invalid card fixture");
  return parsed;
};

const actions = card({
  id: "k3f9x2ab",
  kind: "actions",
  title: "PR #370 is ready",
  actions: [{ label: "Merge", primary: true }, { label: "Wait" }],
});

const regions = card({
  id: "ch01ce12",
  kind: "choice",
  title: "Regions?",
  options: [{ label: "North" }, { label: "South" }, { label: "East" }],
  multiSelect: true,
});

const form = card({
  id: "f0rm1234",
  kind: "form",
  title: "Trip",
  fields: [
    { label: "City", type: "text", required: true },
    { label: "Seats", type: "number" },
    { label: "Car", type: "select", options: ["Sedan", "Van"] },
  ],
});

describe("readUiCard", () => {
  it("rejects a card whose list breaks a limit instead of trimming it", () => {
    expect(
      readUiCard({ id: "abcdef12", kind: "choice", title: "Pick", options: [{ label: "Only" }] }),
    ).toBe(undefined);
    expect(
      readUiCard({
        id: "abcdef12",
        kind: "form",
        title: "F",
        fields: [{ label: "X", type: "select", options: ["a"] }],
      }),
    ).toBe(undefined);
    expect(readUiCard({ id: "abcdef12", kind: "slider", title: "S" })).toBe(undefined);
    expect(
      readUiCard({
        id: "abcdef12",
        kind: "choice",
        title: "Pick",
        options: [{ label: "Yes" }, { label: "Yes" }],
      }),
    ).toBe(undefined);
    expect(readUiCard({ id: "no", kind: "actions", title: "A", actions: [{ label: "Go" }] })).toBe(
      undefined,
    );
  });
});

const checklist = card({
  id: "check123",
  kind: "checklist",
  title: "Before deploy",
  items: [{ label: "Tests" }, { label: "Docs" }],
});

describe("uiCardAnswerText", () => {
  it("writes one line with the tag for single-line answers", () => {
    expect(uiCardAnswerText(actions, { kind: "actions", action: 0 })).toBe(
      "Merge · PR #370 is ready [card:k3f9x2ab]",
    );
  });

  it("lists picks once, in card order, and names cancel and empty checklists", () => {
    const choice = card({
      id: "ch01ce12",
      kind: "choice",
      title: "Region",
      options: [{ label: "North" }, { label: "South" }, { label: "East" }],
      multiSelect: true,
    });
    expect(uiCardAnswerText(choice, { kind: "choice", selected: [2, 0, 2] })).toBe(
      "North, East · Region [card:ch01ce12]",
    );
    expect(uiCardAnswerText(checklist, { kind: "checklist", checked: [1] })).toBe(
      "Before deploy\n- Docs\n[card:check123]",
    );
    expect(uiCardAnswerText(checklist, { kind: "checklist", checked: [] })).toBe(
      "Before deploy: none [card:check123]",
    );
    expect(uiCardAnswerText(actions, { kind: "cancel" })).toBe(
      "Cancel · PR #370 is ready [card:k3f9x2ab]",
    );
  });

  it("writes Field: value lines and puts the tag on its own line", () => {
    expect(uiCardAnswerText(form, { kind: "form", values: ["Rio  de\nJaneiro", "", "Van"] })).toBe(
      "Trip\nCity: Rio de Janeiro\nSeats: none\nCar: Van\n[card:f0rm1234]",
    );
  });
});

describe("isUiCardAnswer", () => {
  it("accepts only a message that ends with the card's tag", () => {
    expect(isUiCardAnswer("Merge · PR #370 is ready [card:k3f9x2ab]", "k3f9x2ab")).toBe(true);
    expect(isUiCardAnswer("Trip\nCity: Rio\n[card:f0rm1234]\n", "f0rm1234")).toBe(true);
    expect(isUiCardAnswer("about [card:k3f9x2ab] earlier", "k3f9x2ab")).toBe(false);
    expect(isUiCardAnswer("Merge [card:k3f9x2ab]", "other123")).toBe(false);
  });

  it("hides only the closing tag from what people read", () => {
    expect(withoutUiCardAnswerTag("Deploy\n- Docs\n[card:k3f9x2ab]")).toBe("Deploy\n- Docs");
    expect(withoutUiCardAnswerTag("about [card:k3f9x2ab] earlier")).toBe(
      "about [card:k3f9x2ab] earlier",
    );
  });
});

describe("readUiCardAnswer", () => {
  it.each([
    [actions, { kind: "actions", action: 0 }],
    [regions, { kind: "choice", selected: [0, 2] }],
    [checklist, { kind: "checklist", checked: [] }],
    [checklist, { kind: "checklist", checked: [1] }],
    [form, { kind: "form", values: ["Rio: centro", "", "Van"] }],
    [form, { kind: "cancel" }],
  ] as const)("reads back what uiCardAnswerText wrote", (card, response) => {
    expect(readUiCardAnswer(card, uiCardAnswerText(card, response))).toEqual(response);
  });

  it("does not guess at an edited answer", () => {
    expect(readUiCardAnswer(actions, `Merge, but wait for CI ${uiCardAnswerTag(actions.id)}`)).toBe(
      undefined,
    );
  });
});

describe("uiCardResponseComplete", () => {
  it("needs required fields and numeric number fields", () => {
    expect(uiCardResponseComplete(form, { kind: "form", values: ["", "", ""] })).toBe(false);
    expect(uiCardResponseComplete(form, { kind: "form", values: ["Rio", "two", ""] })).toBe(false);
    expect(uiCardResponseComplete(form, { kind: "form", values: ["Rio", "2", ""] })).toBe(true);
  });
});
