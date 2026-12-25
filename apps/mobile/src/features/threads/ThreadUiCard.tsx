import { useAtomValue } from "@effect/atom-react";
import type { UiCardState } from "@t3tools/client-runtime/work-log/thread-feed";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isUiCardAnswer,
  readUiCardAnswer,
  uiCardAnswerText,
  uiCardLabels,
  uiCardPicks,
  uiCardResponseComplete,
  uiCardResponseParts,
  type UiCard,
  type UiCardField,
  type UiCardResponse,
} from "@t3tools/shared/uiCard";
import * as Haptics from "expo-haptics";
import { part, plural, useGT } from "gt-react-native";
import { createContext, use, useRef, useState } from "react";
import { Pressable, View, type TextInputInstance } from "react-native";
import Animated from "react-native-reanimated";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import { PressScale } from "../../components/ui/PressScale";
import { cn } from "../../lib/cn";
import { MOTION_ENTER, MOTION_POP_IN } from "../../lib/motion";
import { environmentThreadDetails } from "../../state/threads";
import { ChoiceMark } from "./ChoiceMark";

/** Read through context: the list does not render a mounted row again for new callbacks. */
export const UiCardContext = createContext<{
  readonly states: ReadonlyMap<string, UiCardState>;
  /** Resolves false when the answer was not sent. Absent while nothing can be answered. */
  readonly onAnswer?: ((text: string) => Promise<boolean>) | undefined;
  readonly onToggleDetails?: (cardId: string) => void;
  /** The focused field, or null once it loses focus. */
  readonly onInputFocusChange?: (input: TextInputInstance | null) => void;
}>({ states: new Map() });

type Submit = (response: UiCardResponse) => void;

// Rows unmount off screen, and a rejected answer reopens its card with what was entered.
const pickDrafts = new Map<string, ReadonlyArray<number>>();
const formDrafts = new Map<string, ReadonlyArray<string>>();
const CONFIRMATION_MS = 1000;

export function ThreadUiCard({
  card,
  threadRef,
}: {
  readonly card: UiCard;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const { states, onAnswer } = use(UiCardContext);
  const queuedRuns = useAtomValue(
    environmentThreadDetails.queueWorkflowAtom(threadRef),
  )?.queuedRuns;
  const [phase, setPhase] = useState<"idle" | "confirming" | { sending: UiCardResponse }>("idle");
  const [failed, setFailed] = useState(false);
  const sendingRef = useRef(false);
  const state = states.get(card.id);
  // A queued answer stays out of the feed until its turn starts.
  const queued =
    state?.status === "answered"
      ? undefined
      : queuedRuns?.find(({ text }) => isUiCardAnswer(text, card.id));
  const status = queued ? "answered" : (state?.status ?? "open");
  const response = queued ? readUiCardAnswer(card, queued.text) : state?.response;
  const disabled = status !== "open" || phase !== "idle" || onAnswer === undefined;

  const submit: Submit = (response) => {
    if (disabled || sendingRef.current || !uiCardResponseComplete(card, response)) return;
    sendingRef.current = true;
    setPhase({ sending: response });
    setFailed(false);
    void Haptics.selectionAsync().catch(() => undefined);
    void onAnswer(uiCardAnswerText(card, response))
      .catch(() => false)
      .then((accepted) => {
        sendingRef.current = false;
        setFailed(!accepted);
        setPhase(accepted ? "confirming" : "idle");
        if (accepted) setTimeout(() => setPhase("idle"), CONFIRMATION_MS);
      });
  };

  if (phase === "confirming") return <UiCardConfirmation />;
  if (response && phase === "idle") return <UiCardSummary card={card} response={response} />;

  return (
    <View
      className={cn(
        "mb-3 gap-3 rounded-2xl border border-border bg-card p-4",
        status !== "open" && "opacity-60",
      )}
    >
      <View className="flex-row items-start gap-3">
        <View className="min-w-0 flex-1 gap-1">
          <Text accessibilityRole="header" className="font-t3-bold text-base text-foreground">
            {card.title}
          </Text>
          {card.description === undefined ? null : (
            <Text className="text-sm text-foreground-muted">{card.description}</Text>
          )}
        </View>
        {status === "open" ? null : (
          <View className="flex-row items-center gap-1 rounded-full bg-subtle px-2 py-0.5">
            {status === "answered" ? (
              <SymbolView
                name="checkmark"
                size={11}
                tintColorClassName="accent-foreground-muted"
                type="monochrome"
              />
            ) : null}
            <Text className="text-xs text-foreground-muted">
              {status === "answered" ? gt`Answered` : gt`Expired`}
            </Text>
          </View>
        )}
      </View>
      <UiCardBody
        card={card}
        disabled={disabled}
        sending={typeof phase === "object" ? phase.sending : undefined}
        submit={submit}
      />
      {failed ? (
        <Text accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
          {gt`Couldn't send your answer`}
        </Text>
      ) : null}
    </View>
  );
}

function UiCardConfirmation() {
  const gt = useGT();
  return (
    <Animated.View
      entering={MOTION_ENTER}
      accessibilityLiveRegion="polite"
      className="mb-3 flex-row items-center gap-3 rounded-2xl border border-border bg-card p-4"
    >
      <Animated.View entering={MOTION_POP_IN}>
        <AnsweredMark />
      </Animated.View>
      <Text className="font-t3-medium text-sm text-foreground">{gt`Answer sent`}</Text>
    </Animated.View>
  );
}

function AnsweredMark() {
  return (
    <SymbolView
      name="checkmark"
      size={16}
      tintColorClassName="accent-green-500"
      type="monochrome"
    />
  );
}

function UiCardSummary({
  card,
  response,
}: {
  readonly card: UiCard;
  readonly response: UiCardResponse;
}) {
  const gt = useGT();
  const { onToggleDetails } = use(UiCardContext);
  const [expanded, setExpanded] = useState(false);
  const cancelled = response.kind === "cancel";
  const answer = cancelled
    ? gt`Cancelled`
    : uiCardResponseParts(card, response).join(card.kind === "form" ? " · " : ", ") || gt`None`;
  return (
    <View className="mb-3 gap-3 rounded-2xl border border-border bg-card p-4">
      <View className="flex-row items-center gap-3">
        <AnsweredMark />
        <View className="min-w-0 flex-1">
          <Text numberOfLines={1} className="text-xs text-foreground-muted">
            {card.title}
          </Text>
          <Text numberOfLines={1} className="font-t3-medium text-sm text-foreground">
            {answer}
          </Text>
        </View>
        {cancelled ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            className="min-h-11 justify-center"
            hitSlop={8}
            onPress={() => {
              onToggleDetails?.(card.id);
              setExpanded(!expanded);
            }}
          >
            <Text className="font-t3-medium text-sm text-primary">
              {expanded ? gt`Hide details` : gt`Show details`}
            </Text>
          </Pressable>
        )}
      </View>
      {expanded ? <UiCardDetails card={card} response={response} /> : null}
    </View>
  );
}

function UiCardDetails({
  card,
  response,
}: {
  readonly card: UiCard;
  readonly response: UiCardResponse;
}) {
  const gt = useGT();
  const picks = uiCardPicks(response);
  return (
    <Animated.View entering={MOTION_ENTER} className="gap-2 border-t border-border pt-3">
      <Text className="font-t3-medium text-sm text-foreground">{card.title}</Text>
      {card.description === undefined ? null : (
        <Text className="text-sm text-foreground-muted">{card.description}</Text>
      )}
      {uiCardLabels(card).map((label, index) => {
        if (response.kind === "form") {
          return (
            <View key={label} className="gap-0.5">
              <Text className="text-xs text-foreground-muted">{label}</Text>
              <Text className="text-sm text-foreground">{response.values[index] || gt`None`}</Text>
            </View>
          );
        }
        const picked = picks.includes(index);
        return (
          <View
            key={label}
            accessible
            accessibilityState={{ selected: picked }}
            className="flex-row items-start gap-2"
          >
            <View className="w-4 pt-0.5">{picked ? <AnsweredMark /> : null}</View>
            <Text
              className={cn(
                "min-w-0 flex-1 text-sm",
                picked ? "font-t3-medium text-foreground" : "text-foreground-muted",
              )}
            >
              {label}
            </Text>
          </View>
        );
      })}
    </Animated.View>
  );
}

interface UiCardBodyProps<Card extends UiCard = UiCard> {
  readonly card: Card;
  readonly disabled: boolean;
  /** The response on its way, so its own button says so. */
  readonly sending: UiCardResponse | undefined;
  readonly submit: Submit;
}

function UiCardBody(props: UiCardBodyProps) {
  const { card, disabled, sending, submit } = props;
  const gt = useGT();
  switch (card.kind) {
    case "actions":
      return (
        <View className="flex-row flex-wrap gap-2">
          {card.actions.map((action, index) => (
            <CardButton
              key={action.label}
              label={
                sending?.kind === "actions" && sending.action === index
                  ? gt`Sending…`
                  : action.label
              }
              primary={action.primary === true}
              disabled={disabled}
              onPress={() => submit({ kind: "actions", action: index })}
            />
          ))}
        </View>
      );
    case "choice":
    case "checklist":
      return <UiCardPicker {...props} card={card} />;
    case "form":
      return <UiCardForm {...props} card={card} />;
  }
}

function CardButton(props: {
  readonly label: string;
  readonly primary: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      className={cn(
        "min-h-11 items-center justify-center rounded-full border px-4 py-2",
        props.primary ? "border-primary bg-primary" : "border-border bg-input",
        props.disabled && "opacity-50",
      )}
      onPress={props.onPress}
    >
      <Text
        className={cn(
          "text-center font-t3-medium text-sm",
          props.primary ? "text-primary-foreground" : "text-foreground",
        )}
      >
        {props.label}
      </Text>
    </PressScale>
  );
}

function UiCardPicker(props: UiCardBodyProps<Extract<UiCard, { kind: "choice" | "checklist" }>>) {
  const { card, disabled, sending, submit } = props;
  const gt = useGT();
  const entries: ReadonlyArray<{
    readonly label: string;
    readonly description?: string | undefined;
    readonly checked?: boolean | undefined;
  }> = card.kind === "choice" ? card.options : card.items;
  const multi = card.kind === "checklist" || card.multiSelect === true;
  const [selected, setSelected] = useState<ReadonlyArray<number>>(
    () =>
      pickDrafts.get(card.id) ?? entries.flatMap((entry, index) => (entry.checked ? [index] : [])),
  );
  const toggle = (index: number) => {
    const next = !multi
      ? [index]
      : selected.includes(index)
        ? selected.filter((entry) => entry !== index)
        : [...selected, index];
    pickDrafts.set(card.id, next);
    setSelected(next);
    void Haptics.selectionAsync().catch(() => undefined);
  };
  const response: UiCardResponse =
    card.kind === "choice"
      ? { kind: "choice", selected }
      : { kind: "checklist", checked: selected };
  const count = selected.length;
  return (
    <View className="gap-3">
      <View className="gap-2" accessibilityRole={multi ? undefined : "radiogroup"}>
        {entries.map((entry, index) => {
          const checked = selected.includes(index);
          return (
            <PressScale
              key={entry.label}
              accessibilityRole={multi ? "checkbox" : "radio"}
              accessibilityState={{ checked, disabled }}
              disabled={disabled}
              className={cn(
                "min-h-12 w-full flex-row items-center gap-3 rounded-2xl border px-3.5 py-3",
                checked ? "border-primary bg-primary/10" : "border-border bg-input",
              )}
              onPress={() => toggle(index)}
            >
              <ChoiceMark multi={multi} selected={checked} />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="font-t3-medium text-sm text-foreground">{entry.label}</Text>
                {entry.description === undefined ? null : (
                  <Text className="text-sm text-foreground-muted">{entry.description}</Text>
                )}
              </View>
            </PressScale>
          );
        })}
      </View>
      <CardButton
        primary
        disabled={disabled || !uiCardResponseComplete(card, response)}
        label={
          sending
            ? gt`Sending…`
            : card.kind === "checklist"
              ? gt`${plural(
                  { count },
                  {
                    one: part`Send ${{ count }} item`,
                    other: part`Send ${{ count }} items`,
                  },
                )}`
              : gt`Send`
        }
        onPress={() => submit(response)}
      />
    </View>
  );
}

function UiCardForm(props: UiCardBodyProps<Extract<UiCard, { kind: "form" }>>) {
  const { card, disabled, sending, submit } = props;
  const gt = useGT();
  const [values, setValues] = useState<ReadonlyArray<string>>(
    () => formDrafts.get(card.id) ?? card.fields.map((field) => field.initial ?? ""),
  );
  const setValue = (index: number, value: string) => {
    const next = values.map((entry, at) => (at === index ? value : entry));
    formDrafts.set(card.id, next);
    setValues(next);
  };
  const response: UiCardResponse = { kind: "form", values };
  return (
    <View className="gap-3">
      {card.fields.map((field, index) => (
        <View key={field.label} className="gap-1.5">
          <Text className="font-t3-medium text-xs text-foreground-secondary">
            {field.required ? `${field.label} *` : field.label}
          </Text>
          {field.type === "select" ? (
            <UiCardSelect
              field={field}
              disabled={disabled}
              value={values[index] ?? ""}
              onChange={(value) => setValue(index, value)}
            />
          ) : (
            <UiCardTextField
              field={field}
              disabled={disabled}
              value={values[index] ?? ""}
              onChange={(value) => setValue(index, value)}
            />
          )}
        </View>
      ))}
      <View className="flex-row flex-wrap gap-2">
        <CardButton
          primary
          label={sending?.kind === "form" ? gt`Sending…` : gt`Send`}
          disabled={disabled || !uiCardResponseComplete(card, response)}
          onPress={() => submit(response)}
        />
        <CardButton
          primary={false}
          label={sending?.kind === "cancel" ? gt`Sending…` : gt`Cancel`}
          disabled={disabled}
          onPress={() => submit({ kind: "cancel" })}
        />
      </View>
    </View>
  );
}

interface FieldProps {
  readonly field: UiCardField;
  readonly disabled: boolean;
  readonly value: string;
  readonly onChange: (value: string) => void;
}

function UiCardTextField({ field, disabled, value, onChange }: FieldProps) {
  const { onInputFocusChange } = use(UiCardContext);
  const input = useRef<TextInputInstance>(null);
  return (
    <AppTextInput
      ref={input}
      accessibilityLabel={field.label}
      editable={!disabled}
      keyboardType={
        field.type === "number"
          ? "decimal-pad"
          : field.type === "date"
            ? "numbers-and-punctuation"
            : "default"
      }
      // oxlint-disable-next-line t3code/no-untranslated-copy -- the literal format the agent reads
      placeholder={field.type === "date" ? "YYYY-MM-DD" : undefined}
      value={value}
      onBlur={() => onInputFocusChange?.(null)}
      onFocus={() => onInputFocusChange?.(input.current)}
      // A comma is the decimal key of many keyboards; the card reads numbers with a dot.
      onChangeText={(text) => onChange(field.type === "number" ? text.replace(",", ".") : text)}
    />
  );
}

function UiCardSelect({ field, disabled, value, onChange }: FieldProps) {
  const options = field.options ?? [];
  const trigger = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={value === "" ? field.label : `${field.label}, ${value}`}
      disabled={disabled}
      className="min-h-13.5 flex-row items-center gap-3 rounded-2xl border border-input-border bg-input px-3.5 py-3"
    >
      <Text className="min-w-0 flex-1 text-base text-foreground">{value}</Text>
      <SymbolView
        name="chevron.down"
        size={13}
        tintColorClassName="accent-icon-subtle"
        type="monochrome"
      />
    </Pressable>
  );
  if (disabled) return trigger;
  return (
    <Menu
      actions={options.map((option) => ({ id: option, title: option }))}
      onPressAction={({ nativeEvent }) => {
        void Haptics.selectionAsync().catch(() => undefined);
        onChange(nativeEvent.event);
      }}
    >
      {trigger}
    </Menu>
  );
}
