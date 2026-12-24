import { useAtomValue } from "@effect/atom-react";
import {
  isUiCardAnswer,
  readUiCardAnswer,
  uiCardAnswerText,
  uiCardLabels,
  uiCardPicks,
  uiCardResponseComplete,
  uiCardResponseParts,
  type UiCard,
  type UiCardResponse,
} from "@t3tools/shared/uiCard";
import * as Atom from "effect/reactivity/Atom";
import { plural, part, useGT } from "gt-react";
import {
  CheckIcon,
  CircleDotIcon,
  ListChecksIcon,
  MousePointerClickIcon,
  TextCursorInputIcon,
} from "lucide-react";
import { Fragment, use, useState, type KeyboardEvent } from "react";

import { cn } from "~/lib/utils";
import { environmentThreadDetails } from "~/state/threads";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CheckboxMark } from "../ui/checkbox";
import { Input } from "../ui/input";
import { RadioMark } from "../ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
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

const EMPTY_QUEUE_ATOM = Atom.make(null);
const CONFIRMATION_MS = 1000;

export function UiCardTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "ui-card" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const card = row.uiCard;
  const [phase, setPhase] = useState<"idle" | "sending" | "confirming" | "confirmed">("idle");
  const [sending, setSending] = useState<UiCardResponse>();
  const [failure, setFailure] = useState<string>();
  const queue = useAtomValue(
    ctx.threadRef === null
      ? EMPTY_QUEUE_ATOM
      : environmentThreadDetails.queueWorkflowAtom(ctx.threadRef),
  );
  // A queued answer stays out of the timeline until its turn starts.
  const queued =
    row.status === "answered"
      ? undefined
      : queue?.queuedRuns.find(({ text }) => isUiCardAnswer(text, card.id));
  const status = queued ? "answered" : row.status;
  const response = queued ? readUiCardAnswer(card, queued.text) : row.response;
  const send = ctx.canOperateThread ? ctx.onSendAppMessage : undefined;
  const busy = phase === "sending" || phase === "confirming";
  const disabled = status !== "open" || busy || send === undefined;

  const submit: Submit = (response) => {
    if (disabled || send === undefined || !uiCardResponseComplete(card, response)) return;
    setPhase("sending");
    setSending(response);
    setFailure(undefined);
    send(uiCardAnswerText(card, response)).then(
      () => {
        setPhase("confirming");
        setTimeout(() => setPhase("confirmed"), CONFIRMATION_MS);
      },
      (error: unknown) => {
        setPhase("idle");
        const reason = error instanceof Error ? error.message : "";
        setFailure([gt`Couldn't send your answer`, reason].filter(Boolean).join(" · "));
      },
    );
  };

  if (phase === "confirming") return <UiCardConfirmation />;
  if (response && !busy) {
    return (
      <UiCardSummary
        card={card}
        response={response}
        rowId={row.id}
        justConfirmed={phase === "confirmed"}
      />
    );
  }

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
        <UiCardBody
          card={card}
          disabled={disabled}
          sending={phase === "sending" ? sending : undefined}
          submit={submit}
        />
        {failure !== undefined && (
          <p role="alert" className="text-destructive text-sm">
            {failure}
          </p>
        )}
      </section>
    </div>
  );
}

function UiCardConfirmation() {
  const gt = useGT();
  return (
    <div className="min-w-0 px-1">
      <div
        role="status"
        className="disclosure-enter flex items-center gap-2.5 rounded-2xl border bg-card px-4 py-3"
      >
        <SentMark />
        <span className="font-medium text-sm text-success-foreground">{gt`Answer sent`}</span>
      </div>
    </div>
  );
}

function SentMark() {
  return (
    <span
      aria-hidden
      className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-success/16 text-success-foreground motion-safe:animate-icon-pop"
    >
      <CheckIcon className="size-3.5" />
    </span>
  );
}

function UiCardSummary(props: {
  card: UiCard;
  response: UiCardResponse;
  rowId: string;
  justConfirmed: boolean;
}) {
  const { card, response, rowId, justConfirmed } = props;
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const cancelled = response.kind === "cancel";
  const answer = cancelled
    ? gt`Cancelled`
    : uiCardResponseParts(card, response).join(card.kind === "form" ? " · " : ", ") || gt`None`;
  return (
    <div className="min-w-0 px-1">
      <section
        className={cn(
          "flex min-w-0 flex-col rounded-2xl border bg-card px-4 py-3",
          justConfirmed && "disclosure-enter",
        )}
      >
        <header className="flex min-w-0 items-center gap-2.5">
          <span aria-hidden className="flex shrink-0 text-success-foreground">
            <CheckIcon className="size-4" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <h3 className="truncate text-muted-foreground text-xs">{card.title}</h3>
            <p className="truncate font-medium text-foreground text-sm">{answer}</p>
          </div>
          {!cancelled && (
            <Button
              aria-expanded={expanded}
              size="xs"
              variant="ghost"
              onClick={() => {
                ctx.onToggleWorkEntry(rowId);
                setExpanded(!expanded);
              }}
            >
              {expanded ? gt`Hide details` : gt`Show details`}
            </Button>
          )}
        </header>
        {expanded && <UiCardDetails card={card} response={response} />}
      </section>
    </div>
  );
}

function UiCardDetails({ card, response }: { card: UiCard; response: UiCardResponse }) {
  const gt = useGT();
  const labels = uiCardLabels(card);
  const picks = uiCardPicks(response);
  return (
    <div className="disclosure-enter mt-3 flex min-w-0 flex-col gap-2 border-t pt-3 text-sm">
      <p className="font-medium text-foreground">{card.title}</p>
      {card.description !== undefined && (
        <p className="text-muted-foreground">{card.description}</p>
      )}
      {response.kind === "form" ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          {labels.map((label, index) => (
            <Fragment key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="wrap-anywhere text-foreground">
                {response.values[index] || gt`None`}
              </dd>
            </Fragment>
          ))}
        </dl>
      ) : (
        <ul className="flex flex-col gap-1">
          {labels.map((label, index) => {
            const picked = picks.includes(index);
            return (
              <li
                key={label}
                aria-current={picked || undefined}
                className={cn(
                  "flex items-start gap-2",
                  picked ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                <CheckIcon
                  aria-hidden
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    picked ? "text-success-foreground" : "invisible",
                  )}
                />
                {label}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

interface UiCardBodyProps<Card extends UiCard = UiCard> {
  card: Card;
  disabled: boolean;
  /** The response on its way, so its own button says so. */
  sending: UiCardResponse | undefined;
  submit: Submit;
}

function UiCardBody(props: UiCardBodyProps) {
  const { card, disabled, sending, submit } = props;
  const gt = useGT();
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
              {sending?.kind === "actions" && sending.action === index
                ? gt`Sending…`
                : action.label}
            </Button>
          ))}
        </div>
      );
    case "choice":
    case "checklist":
      return <UiCardPicker {...props} card={card} />;
    case "form":
      return <UiCardForm {...props} card={card} />;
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

function UiCardPicker(props: UiCardBodyProps<Extract<UiCard, { kind: "choice" | "checklist" }>>) {
  const { card, disabled, sending, submit } = props;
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
        {sending
          ? gt`Sending…`
          : card.kind === "checklist"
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

function UiCardForm(props: UiCardBodyProps<Extract<UiCard, { kind: "form" }>>) {
  const { card, disabled, sending, submit } = props;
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
          {sending?.kind === "form" ? gt`Sending…` : gt`Send`}
        </Button>
        <Button
          disabled={disabled}
          size="sm"
          type="button"
          variant="ghost"
          onClick={() => submit({ kind: "cancel" })}
        >
          {sending?.kind === "cancel" ? gt`Sending…` : gt`Cancel`}
        </Button>
      </div>
    </form>
  );
}
