import {
  uiCardAnswerText,
  uiCardResponseComplete,
  type UiCard,
  type UiCardResponse,
} from "@t3tools/shared/uiCard";
import { plural, part, useGT } from "gt-react";
import {
  CheckIcon,
  CircleDotIcon,
  ListChecksIcon,
  MousePointerClickIcon,
  TextCursorInputIcon,
} from "lucide-react";
import { use, useState, type KeyboardEvent } from "react";

import { cn } from "~/lib/utils";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CheckboxMark } from "../ui/checkbox";
import { Input } from "../ui/input";
import { RadioMark } from "../ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { TimelineRowCtx, type TimelineRow } from "./timelineRowContext";

const KIND_ICONS = {
  actions: MousePointerClickIcon,
  choice: CircleDotIcon,
  checklist: ListChecksIcon,
  form: TextCursorInputIcon,
};

const ARROW_STEPS: Record<string, number | undefined> = {
  ArrowDown: 1,
  ArrowRight: 1,
  ArrowUp: -1,
  ArrowLeft: -1,
};

type Submit = (response: UiCardResponse) => void;

// A queued answer stays out of the timeline until its turn starts; this outlives a row remount.
const sentCardIds = new Set<string>();

export function UiCardTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "ui-card" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const card = row.uiCard;
  const [phase, setPhase] = useState<"idle" | "sending" | "sent">(() =>
    sentCardIds.has(card.id) ? "sent" : "idle",
  );
  const status = row.status === "open" && phase === "sent" ? "answered" : row.status;
  const send = ctx.canOperateThread ? ctx.onSendAppMessage : undefined;
  const disabled = status !== "open" || phase === "sending" || send === undefined;

  const submit: Submit = (response) => {
    if (disabled || send === undefined || !uiCardResponseComplete(card, response)) return;
    setPhase("sending");
    send(uiCardAnswerText(card, response)).then(
      () => {
        sentCardIds.add(card.id);
        setPhase("sent");
      },
      (error: unknown) => {
        setPhase("idle");
        toastManager.add({
          type: "error",
          title: gt`Couldn't send your answer`,
          ...(error instanceof Error ? { description: error.message } : {}),
        });
      },
    );
  };

  const Icon = KIND_ICONS[card.kind];
  return (
    <div className={cn("min-w-0 px-1", status === "open" && "stagger-rise-children")}>
      <section
        aria-disabled={disabled || undefined}
        className={cn(
          "@container flex min-w-0 flex-col gap-3 rounded-2xl border bg-linear-to-b from-card to-muted/40 p-4 shadow-sm transition-opacity",
          status !== "open" && "opacity-60",
        )}
      >
        <header className="flex min-w-0 items-start gap-2.5">
          <span
            aria-hidden
            className="mt-px flex size-[22px] shrink-0 items-center justify-center rounded-md bg-primary/16 text-primary"
          >
            <Icon className="size-3.5" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h3 className="font-semibold text-foreground text-sm leading-5.5">{card.title}</h3>
            {card.description === undefined ? null : (
              <p className="text-muted-foreground text-sm">{card.description}</p>
            )}
          </div>
          {status === "answered" && (
            <Badge size="sm" variant="success">
              <CheckIcon />
              {gt`Answered`}
            </Badge>
          )}
          {status === "expired" && (
            <Badge size="sm" variant="outline">
              {gt`Expired`}
            </Badge>
          )}
        </header>
        <UiCardBody card={card} disabled={disabled} submit={submit} />
      </section>
    </div>
  );
}

function UiCardBody(props: { card: UiCard; disabled: boolean; submit: Submit }) {
  const { card, disabled, submit } = props;
  switch (card.kind) {
    case "actions":
      return (
        <div className="flex flex-wrap gap-2">
          {card.actions.map((action, index) => (
            <Button
              key={action.label}
              disabled={disabled}
              size="sm"
              variant={action.primary ? "default" : "outline"}
              onClick={() => submit({ kind: "actions", action: index })}
            >
              {action.label}
            </Button>
          ))}
        </div>
      );
    case "choice":
    case "checklist":
      return <UiCardPicker card={card} disabled={disabled} submit={submit} />;
    case "form":
      return <UiCardForm card={card} disabled={disabled} submit={submit} />;
  }
}

function UiCardOptionRow(props: {
  selected: boolean;
  disabled: boolean;
  multi: boolean;
  tabIndex: number;
  label: string;
  description?: string | undefined;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role={props.multi ? "checkbox" : "radio"}
      aria-checked={props.selected}
      disabled={props.disabled}
      tabIndex={props.tabIndex}
      onClick={props.onToggle}
      className={cn(
        "flex min-w-0 items-start gap-2.5 rounded-lg border px-3 py-2 text-left outline-none transition-[border-color,background-color] duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset enabled:hover:bg-accent/50 disabled:cursor-default",
        props.selected && "border-primary bg-primary/8 enabled:hover:bg-primary/12",
      )}
    >
      <span className="mt-0.5 flex shrink-0">
        {props.multi ? (
          <CheckboxMark checked={props.selected} />
        ) : (
          <RadioMark checked={props.selected} />
        )}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-foreground text-sm">{props.label}</span>
        {props.description === undefined ? null : (
          <span className="text-muted-foreground text-xs">{props.description}</span>
        )}
      </span>
    </button>
  );
}

function UiCardPicker(props: {
  card: Extract<UiCard, { kind: "choice" | "checklist" }>;
  disabled: boolean;
  submit: Submit;
}) {
  const { card, disabled, submit } = props;
  const gt = useGT();
  const entries: ReadonlyArray<{
    label: string;
    description?: string | undefined;
    checked?: boolean | undefined;
  }> = card.kind === "choice" ? card.options : card.items;
  const multi = card.kind === "checklist" || card.multiSelect === true;
  const [selected, setSelected] = useState<ReadonlyArray<number>>(() =>
    entries.flatMap((entry, index) => (entry.checked ? [index] : [])),
  );
  const toggle = (index: number) =>
    setSelected((current) =>
      !multi
        ? [index]
        : current.includes(index)
          ? current.filter((entry) => entry !== index)
          : [...current, index],
    );
  const moveSelection = (event: KeyboardEvent<HTMLElement>) => {
    const step = ARROW_STEPS[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = ((selected[0] ?? 0) + step + entries.length) % entries.length;
    setSelected([next]);
    event.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")[next]?.focus();
  };
  const response: UiCardResponse =
    card.kind === "choice"
      ? { kind: "choice", selected }
      : { kind: "checklist", checked: selected };
  const count = selected.length;
  return (
    <div className="flex flex-col gap-3">
      <div
        role={multi ? "group" : "radiogroup"}
        className="flex flex-col gap-1.5"
        onKeyDown={multi ? undefined : moveSelection}
      >
        {entries.map((entry, index) => (
          <UiCardOptionRow
            key={entry.label}
            selected={selected.includes(index)}
            disabled={disabled}
            multi={multi}
            tabIndex={multi || index === (selected[0] ?? 0) ? 0 : -1}
            label={entry.label}
            description={entry.description}
            onToggle={() => toggle(index)}
          />
        ))}
      </div>
      <Button
        className="self-start"
        disabled={disabled || !uiCardResponseComplete(card, response)}
        size="sm"
        onClick={() => submit(response)}
      >
        {card.kind === "checklist"
          ? gt`${plural(
              { count },
              {
                one: part`Send ${{ count }} item`,
                other: part`Send ${{ count }} items`,
              },
            )}`
          : gt`Send`}
      </Button>
    </div>
  );
}

function UiCardForm(props: {
  card: Extract<UiCard, { kind: "form" }>;
  disabled: boolean;
  submit: Submit;
}) {
  const { card, disabled, submit } = props;
  const gt = useGT();
  const [values, setValues] = useState<ReadonlyArray<string>>(() =>
    card.fields.map((field) => field.initial ?? ""),
  );
  const setValue = (index: number, value: string) =>
    setValues((current) => current.map((entry, at) => (at === index ? value : entry)));
  const response: UiCardResponse = { kind: "form", values };
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit(response);
      }}
    >
      <div className="grid grid-cols-1 gap-3 @sm:grid-cols-2">
        {card.fields.map((field, index) => (
          <label key={field.label} className="flex min-w-0 flex-col gap-1.5">
            <span className="font-medium text-foreground text-xs">
              {field.label}
              {field.required ? (
                <span aria-hidden className="text-muted-foreground">
                  {" *"}
                </span>
              ) : null}
            </span>
            {field.type === "select" ? (
              <Select
                disabled={disabled}
                value={values[index] || null}
                onValueChange={(value) => setValue(index, value ?? "")}
              >
                <SelectTrigger aria-label={field.label} className="min-w-0" size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {(field.options ?? []).map((option) => (
                    <SelectItem key={option} value={option}>
                      {option}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : (
              <Input
                disabled={disabled}
                nativeInput={field.type === "date"}
                required={field.required}
                size="sm"
                type={field.type}
                value={values[index] ?? ""}
                onChange={(event) => setValue(index, event.target.value)}
              />
            )}
          </label>
        ))}
      </div>
      <div className="flex gap-2">
        <Button
          disabled={disabled || !uiCardResponseComplete(card, response)}
          size="sm"
          type="submit"
        >
          {gt`Send`}
        </Button>
        <Button
          disabled={disabled}
          size="sm"
          type="button"
          variant="ghost"
          onClick={() => submit({ kind: "cancel" })}
        >
          {gt`Cancel`}
        </Button>
      </div>
    </form>
  );
}
