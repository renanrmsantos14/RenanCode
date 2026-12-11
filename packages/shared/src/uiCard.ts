import * as Predicate from "effect/Predicate";

export const UI_CARD_TOOL_NAME = "ui_card";
/** The key of a `ui_card` result that clients read, distinct enough to mark the item inline. */
export const UI_CARD_OUTPUT_KEY = "t3UiCard";

export const UI_CARD_KINDS = ["actions", "choice", "checklist", "form"] as const;
export type UiCardKind = (typeof UI_CARD_KINDS)[number];
export const UI_CARD_FIELD_TYPES = ["text", "number", "date", "select"] as const;
export type UiCardFieldType = (typeof UI_CARD_FIELD_TYPES)[number];

export const UI_CARD_MAX_TITLE_LENGTH = 120;
export const UI_CARD_MAX_DESCRIPTION_LENGTH = 300;
export const UI_CARD_MAX_LABEL_LENGTH = 60;
export const UI_CARD_MAX_OPTION_DESCRIPTION_LENGTH = 120;
export const UI_CARD_MAX_VALUE_LENGTH = 200;
export const UI_CARD_MAX_ACTIONS = 4;
export const UI_CARD_MIN_OPTIONS = 2;
export const UI_CARD_MAX_OPTIONS = 8;
export const UI_CARD_MAX_ITEMS = 12;
export const UI_CARD_MAX_FIELDS = 5;
const UI_CARD_ID = /^[a-z0-9]{6,16}$/;

export interface UiCardAction {
  readonly label: string;
  readonly primary?: boolean;
}

export interface UiCardOption {
  readonly label: string;
  readonly description?: string;
}

export interface UiCardItem {
  readonly label: string;
  readonly checked?: boolean;
}

export interface UiCardField {
  readonly label: string;
  readonly type: UiCardFieldType;
  readonly options?: ReadonlyArray<string>;
  readonly required?: boolean;
  readonly initial?: string;
}

interface UiCardBase {
  /** Server-made; ends every answer as {@link uiCardAnswerTag}. */
  readonly id: string;
  readonly title: string;
  readonly description?: string;
}

export type UiCard =
  | (UiCardBase & { readonly kind: "actions"; readonly actions: ReadonlyArray<UiCardAction> })
  | (UiCardBase & {
      readonly kind: "choice";
      readonly options: ReadonlyArray<UiCardOption>;
      readonly multiSelect?: boolean;
    })
  | (UiCardBase & { readonly kind: "checklist"; readonly items: ReadonlyArray<UiCardItem> })
  | (UiCardBase & { readonly kind: "form"; readonly fields: ReadonlyArray<UiCardField> });

/** What the user picked: indexes into the card's list, or one value per form field. */
export type UiCardResponse =
  | { readonly kind: "actions"; readonly action: number }
  | { readonly kind: "choice"; readonly selected: ReadonlyArray<number> }
  | { readonly kind: "checklist"; readonly checked: ReadonlyArray<number> }
  | { readonly kind: "form"; readonly values: ReadonlyArray<string> }
  | { readonly kind: "cancel" };

const text = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() !== "" && value.length <= max
    ? value.trim()
    : undefined;

// All or nothing, like html_variants: a partial list would answer a different question.
function readList<T>(
  value: unknown,
  min: number,
  max: number,
  read: (entry: unknown) => T | undefined,
): ReadonlyArray<T> | undefined {
  if (!Array.isArray(value) || value.length < min || value.length > max) return undefined;
  const entries: T[] = [];
  for (const entry of value) {
    const parsed = read(entry);
    if (parsed === undefined) return undefined;
    entries.push(parsed);
  }
  return entries;
}

// Answers name picks by label, so two equal labels would make an answer ambiguous.
const distinct = (labels: ReadonlyArray<string>) => new Set(labels).size === labels.length;

function readField(entry: unknown): UiCardField | undefined {
  if (!Predicate.isObject(entry)) return undefined;
  const label = text(entry.label, UI_CARD_MAX_LABEL_LENGTH);
  const type = UI_CARD_FIELD_TYPES.find((candidate) => candidate === entry.type);
  if (label === undefined || type === undefined) return undefined;
  const options =
    type === "select"
      ? readList(entry.options, UI_CARD_MIN_OPTIONS, UI_CARD_MAX_OPTIONS, (option) =>
          text(option, UI_CARD_MAX_LABEL_LENGTH),
        )
      : undefined;
  if (type === "select" && (options === undefined || !distinct(options))) return undefined;
  const rawInitial = text(entry.initial, UI_CARD_MAX_VALUE_LENGTH);
  const initial =
    (options === undefined || options.includes(rawInitial ?? "")) &&
    (type !== "number" || Number.isFinite(Number(rawInitial)))
      ? rawInitial
      : undefined;
  return {
    label,
    type,
    ...(options === undefined ? {} : { options }),
    ...(entry.required === true ? { required: true } : {}),
    ...(initial === undefined ? {} : { initial }),
  };
}

function readLabeled<Extra extends object>(
  entry: unknown,
  extra: (raw: { readonly [key: string]: unknown }) => Extra,
): ({ label: string } & Extra) | undefined {
  if (!Predicate.isObject(entry)) return undefined;
  const label = text(entry.label, UI_CARD_MAX_LABEL_LENGTH);
  return label === undefined ? undefined : { label, ...extra(entry) };
}

export function readUiCard(value: unknown): UiCard | undefined {
  const card = readCard(value);
  return card && distinct(uiCardLabels(card)) ? card : undefined;
}

function readCard(value: unknown): UiCard | undefined {
  if (!Predicate.isObject(value)) return undefined;
  const id = typeof value.id === "string" && UI_CARD_ID.test(value.id) ? value.id : undefined;
  const title = text(value.title, UI_CARD_MAX_TITLE_LENGTH);
  const description = text(value.description, UI_CARD_MAX_DESCRIPTION_LENGTH);
  if (id === undefined || title === undefined) return undefined;
  const base = { id, title, ...(description === undefined ? {} : { description }) };
  switch (value.kind) {
    case "actions": {
      const actions = readList(value.actions, 1, UI_CARD_MAX_ACTIONS, (entry) =>
        readLabeled(entry, (raw) => (raw.primary === true ? { primary: true } : {})),
      );
      return actions && { ...base, kind: "actions", actions };
    }
    case "choice": {
      const options = readList(value.options, UI_CARD_MIN_OPTIONS, UI_CARD_MAX_OPTIONS, (entry) =>
        readLabeled(entry, (raw) => {
          const detail = text(raw.description, UI_CARD_MAX_OPTION_DESCRIPTION_LENGTH);
          return detail === undefined ? {} : { description: detail };
        }),
      );
      return (
        options && {
          ...base,
          kind: "choice",
          options,
          ...(value.multiSelect === true ? { multiSelect: true } : {}),
        }
      );
    }
    case "checklist": {
      const items = readList(value.items, 1, UI_CARD_MAX_ITEMS, (entry) =>
        readLabeled(entry, (raw) => (raw.checked === true ? { checked: true } : {})),
      );
      return items && { ...base, kind: "checklist", items };
    }
    case "form": {
      const fields = readList(value.fields, 1, UI_CARD_MAX_FIELDS, readField);
      return fields && { ...base, kind: "form", fields };
    }
    default:
      return undefined;
  }
}

export const uiCardAnswerTag = (id: string) => `[card:${id}]`;

export function uiCardLabels(card: UiCard): string[] {
  switch (card.kind) {
    case "actions":
      return card.actions.map((entry) => entry.label);
    case "choice":
      return card.options.map((entry) => entry.label);
    case "checklist":
      return card.items.map((entry) => entry.label);
    case "form":
      return card.fields.map((entry) => entry.label);
  }
}

const EMPTY_VALUE = "none";

function answerBody(card: UiCard, response: UiCardResponse): string {
  const labels = uiCardLabels(card);
  const pick = (indexes: ReadonlyArray<number>) =>
    [...new Set(indexes)].sort((a, b) => a - b).flatMap((index) => labels[index] ?? []);
  switch (response.kind) {
    case "cancel":
      return `Cancel · ${card.title}`;
    case "actions":
      return `${labels[response.action] ?? EMPTY_VALUE} · ${card.title}`;
    case "choice": {
      const picked = pick(response.selected);
      return `${picked.length === 0 ? EMPTY_VALUE : picked.join(", ")} · ${card.title}`;
    }
    case "checklist": {
      const picked = pick(response.checked);
      return picked.length === 0
        ? `${card.title}: none`
        : [card.title, ...picked.map((label) => `- ${label}`)].join("\n");
    }
    case "form":
      return [
        card.title,
        ...labels.map((label, index) => {
          const value = (response.values[index] ?? "").replace(/\s+/g, " ").trim();
          return `${label}: ${value === "" ? EMPTY_VALUE : value}`;
        }),
      ].join("\n");
  }
}

/**
 * The user message a click sends. It goes to the agent, so its glue stays English and its words
 * are the card's own labels: `Merge · PR #370 is ready [card:k3f9x2]`, or one `Field: value` line
 * per form field.
 */
export function uiCardAnswerText(card: UiCard, response: UiCardResponse): string {
  const body = answerBody(card, response);
  return `${body}${body.includes("\n") ? "\n" : " "}${uiCardAnswerTag(card.id)}`;
}

export type UiCardStatus = "open" | "answered" | "expired";

// Only a message that ends with the tag answers; a mention in passing doesn't, as in html_variants.
export const isUiCardAnswer = (text: string, id: string) =>
  text.trimEnd().endsWith(uiCardAnswerTag(id));

function possibleResponses(card: UiCard, answer: string): UiCardResponse[] {
  const labels = uiCardLabels(card);
  const lines = answer.split("\n");
  switch (card.kind) {
    case "actions":
      return labels.map((_, action) => ({ kind: "actions", action }));
    case "choice": {
      // At most 2^UI_CARD_MAX_OPTIONS short strings; labels may hold the ", " that joins them.
      const picks = card.multiSelect
        ? Array.from({ length: 2 ** labels.length }, (_, mask) =>
            labels.flatMap((_, index) => (mask & (1 << index) ? [index] : [])),
          )
        : labels.map((_, index) => [index]);
      return picks.map((selected) => ({ kind: "choice", selected }));
    }
    case "checklist":
      return [
        {
          kind: "checklist",
          checked: labels.flatMap((label, index) => (lines.includes(`- ${label}`) ? [index] : [])),
        },
      ];
    case "form": {
      const values = labels.map((label, index) => lines[index + 1]?.slice(label.length + 2) ?? "");
      return [
        { kind: "cancel" },
        { kind: "form", values: values.map((value) => (value === EMPTY_VALUE ? "" : value)) },
      ];
    }
  }
}

// Timelines read every answer again on each streamed chunk.
const lastRead = new WeakMap<UiCard, { answer: string; response: UiCardResponse | undefined }>();

/**
 * What an answer picked, or undefined when its text is not one {@link uiCardAnswerText} makes: the
 * user can edit it while it is queued, and then only the message itself says what they meant.
 */
export function readUiCardAnswer(card: UiCard, text: string): UiCardResponse | undefined {
  const answer = text.trim();
  const last = lastRead.get(card);
  if (last?.answer === answer) return last.response;
  const response = possibleResponses(card, answer).find(
    (candidate) => uiCardAnswerText(card, candidate) === answer,
  );
  lastRead.set(card, { answer, response });
  return response;
}

/** The words of a response, in card order; empty when nothing was picked or filled in. */
export function uiCardResponseParts(card: UiCard, response: UiCardResponse): ReadonlyArray<string> {
  switch (response.kind) {
    case "cancel":
      return [];
    case "form":
      return response.values.filter((value) => value.trim() !== "");
    default: {
      const picked = uiCardPicks(response);
      return uiCardLabels(card).filter((_, index) => picked.includes(index));
    }
  }
}

export function uiCardPicks(response: UiCardResponse): ReadonlyArray<number> {
  switch (response.kind) {
    case "actions":
      return [response.action];
    case "choice":
      return response.selected;
    case "checklist":
      return response.checked;
    default:
      return [];
  }
}

/** What people read: the tag only links the answer to its card. */
export const withoutUiCardAnswerTag = (text: string) =>
  text.replace(/\s*\[card:[0-9a-z]+\]\s*$/, "");

export function uiCardResponseComplete(card: UiCard, response: UiCardResponse): boolean {
  if (response.kind === "choice") return response.selected.length > 0;
  if (response.kind === "form" && card.kind === "form") {
    return card.fields.every((field, index) => {
      const value = (response.values[index] ?? "").trim();
      if (value === "") return field.required !== true;
      return field.type !== "number" || Number.isFinite(Number(value));
    });
  }
  return true;
}
