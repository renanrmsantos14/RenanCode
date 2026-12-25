import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import {
  buildActionsLogRows,
  parseActionsLog,
  type ActionsLogGroup,
  type ActionsLogLevel,
  type ActionsLogLine,
} from "@t3tools/client-runtime/actions-log";
import type { ActionsStep, ActionsStepLog } from "@t3tools/contracts/actions";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { EmptyState } from "../../components/ui/EmptyState";
import { cn } from "../../lib/cn";
import { useNowMinuteMs } from "../../lib/clock";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { actionsEnvironment } from "../../state/actions";
import { useEnvironmentQuery } from "../../state/query";
import { ActionsStatusIcon } from "./ActionsStatusIcon";
import { actionsDurationMs, actionsStatusLabel } from "./actionsRun.logic";

export type ActionsJobParams = {
  readonly environmentId: string;
  readonly host: string;
  readonly repository: string;
  readonly runId: number;
  readonly jobId: number;
};

type Item =
  | {
      readonly key: string;
      readonly type: "step";
      readonly step: ActionsStep;
      readonly open: boolean;
    }
  | {
      readonly key: string;
      readonly type: "line";
      readonly step: number;
      readonly line: ActionsLogLine;
      readonly grouped: boolean;
    }
  | {
      readonly key: string;
      readonly type: "group";
      readonly step: number;
      readonly group: ActionsLogGroup;
      readonly open: boolean;
    }
  | { readonly key: string; readonly type: "note"; readonly text: string; readonly busy: boolean };

const LINE_TEXT: Record<ActionsLogLevel, string> = {
  plain: "text-foreground",
  error: "text-danger-foreground",
  warning: "text-warning-foreground",
  notice: "text-primary",
  command: "text-primary",
  debug: "text-foreground-muted",
};

function StepHeader(props: {
  readonly step: ActionsStep;
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  const { step } = props;
  const m = useMessages();
  const nowMs = useNowMinuteMs();
  const duration = actionsDurationMs(step.startedAt, step.completedAt, step.status, nowMs);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.open }}
      accessibilityLabel={`${step.name}, ${actionsStatusLabel(step.status, m)}`}
      className="min-h-11 flex-row items-center gap-3 border-b border-border-subtle bg-screen px-5 py-2 active:bg-subtle"
      onPress={props.onToggle}
    >
      <ActionsStatusIcon status={step.status} size={18} />
      <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={2}>
        {step.name}
      </Text>
      {duration === null ? null : (
        <Text className="text-xs text-foreground-muted">{formatSecondsDuration(duration, m)}</Text>
      )}
      <SymbolView
        name={props.open ? "chevron.down" : "chevron.right"}
        size={11}
        tintColorClassName="accent-icon-muted"
      />
    </Pressable>
  );
}

function LineNumber(props: { readonly value: number }) {
  return (
    <Text className="w-9 select-none text-right font-mono text-xs text-foreground-tertiary">
      {props.value}
    </Text>
  );
}

function LogLine(props: { readonly line: ActionsLogLine; readonly grouped: boolean }) {
  const { line } = props;
  return (
    <View
      className={cn(
        "flex-row gap-3 px-3 py-px",
        line.level === "error" && "bg-danger/10",
        line.level === "warning" && "bg-warning/10",
      )}
    >
      <LineNumber value={line.number} />
      <Text
        selectable
        className={cn(
          "min-w-0 flex-1 font-mono text-xs",
          LINE_TEXT[line.level],
          props.grouped && "pl-3",
        )}
      >
        {line.text}
      </Text>
    </View>
  );
}

function GroupHeader(props: {
  readonly group: ActionsLogGroup;
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.open }}
      onPress={props.onToggle}
    >
      <View className="flex-row gap-3 px-3 py-px">
        <LineNumber value={props.group.number} />
        <SymbolView
          name={props.open ? "chevron.down" : "chevron.right"}
          size={10}
          tintColorClassName="accent-icon-muted"
        />
        <Text className="min-w-0 flex-1 font-mono text-xs font-t3-bold text-foreground">
          {props.group.title}
        </Text>
      </View>
    </Pressable>
  );
}

/** The open steps' logs, one atom per job and set of open steps so renders reuse it. */
const openStepLogsAtom = Atom.family((key: string) => {
  const [environmentId, host, repository, jobId, openKey] = JSON.parse(key) as [
    EnvironmentId,
    string,
    string,
    number,
    string,
  ];
  return Atom.make((get) => {
    const byStep: Record<string, AsyncResult.AsyncResult<ActionsStepLog, unknown>> = {};
    for (const number of openKey === "" ? [] : openKey.split(",")) {
      byStep[number] = get(
        actionsEnvironment.stepLog({
          environmentId,
          input: { host, repository, jobId, stepNumber: Number(number) },
        }),
      );
    }
    return byStep;
  });
});

/** One job: its steps as an accordion, each opening its own log with line numbers. */
export function ActionsJobRouteScreen({ route }: StaticScreenProps<ActionsJobParams>) {
  const { host, repository, runId, jobId } = route.params;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const query = useEnvironmentQuery(
    actionsEnvironment.runDetail({ environmentId, input: { host, repository, runId } }),
  );
  const job = query.data?.jobs.find((candidate) => candidate.id === jobId);
  // A failed step opens by itself; the person's own taps win over that.
  const [toggled, setToggled] = useState<Readonly<Record<number, boolean>>>({});
  const [groupToggled, setGroupToggled] = useState<Readonly<Record<string, boolean>>>({});
  const openKey = (job?.steps ?? [])
    .filter((step) => toggled[step.number] ?? step.status === "failure")
    .map((step) => step.number)
    .join(",");
  const isOpen = (step: ActionsStep) => toggled[step.number] ?? step.status === "failure";
  const logs = useAtomValue(
    openStepLogsAtom(JSON.stringify([environmentId, host, repository, jobId, openKey])),
  );
  const nowMs = useNowMinuteMs();

  const back = () => {
    if (navigation.canGoBack()) navigation.goBack();
  };
  if (job === undefined) {
    return (
      <View className="flex-1 bg-screen">
        <AppBar title={gt({ context: "noun, page title for one job" })`Job`} onBack={back} />
        <EmptyState
          variant="plain"
          title={
            query.data === null
              ? query.error === null
                ? gt`Loading the job…`
                : gt`Could not load the job`
              : gt`Job not found`
          }
          detail={query.error ?? gt`It may belong to a newer attempt of this run.`}
        />
      </View>
    );
  }
  const items: Item[] = [];
  for (const step of job.steps) {
    const open = isOpen(step);
    items.push({ key: `step:${step.number}`, type: "step", step, open });
    if (!open) continue;
    const result = logs[String(step.number)];
    const log = result === undefined ? undefined : Option.getOrUndefined(AsyncResult.value(result));
    const noteKey = `note:${step.number}`;
    if (result?._tag === "Failure") {
      items.push({ key: noteKey, type: "note", text: gt`Could not load this log.`, busy: false });
    } else if (log === undefined) {
      items.push({ key: noteKey, type: "note", text: "", busy: true });
    } else if (log.state === "pending") {
      items.push({
        key: noteKey,
        type: "note",
        text: gt`The log is available when the job finishes.`,
        busy: false,
      });
    } else {
      if (log.truncated)
        items.push({
          key: `${noteKey}:cut`,
          type: "note",
          text: gt`Only the last lines are shown.`,
          busy: false,
        });
      const parse = parseActionsLog(log.lines);
      const problemGroups = new Set(
        parse.lines
          .filter((line) => line.level === "error" || line.level === "warning")
          .map((line) => line.group),
      );
      const groupOpen = (group: ActionsLogGroup) =>
        groupToggled[`${step.number}:${group.index}`] ?? problemGroups.has(group.index);
      let hiddenGroup: number | null = null;
      for (const row of buildActionsLogRows(parse)) {
        if (row.kind === "group") {
          const open = groupOpen(row.group);
          hiddenGroup = open ? null : row.group.index;
          items.push({
            key: `group:${step.number}:${row.group.index}`,
            type: "group",
            step: step.number,
            group: row.group,
            open,
          });
          continue;
        }
        const line = parse.lines[row.lineIndex];
        if (line === undefined || (line.group !== null && line.group === hiddenGroup)) continue;
        items.push({
          key: `line:${step.number}:${line.number}`,
          type: "line",
          step: step.number,
          line,
          grouped: line.group !== null,
        });
      }
      if (parse.lines.length === 0 && parse.groups.length === 0)
        items.push({
          key: `${noteKey}:empty`,
          type: "note",
          text: gt`This step wrote no log.`,
          busy: false,
        });
    }
  }
  const duration = actionsDurationMs(job.startedAt, job.completedAt, job.status, nowMs);
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={job.name}
        subtitle={`${actionsStatusLabel(job.status, m)}${duration === null ? "" : ` · ${formatSecondsDuration(duration, m)}`}`}
        onBack={back}
        refresh={{ accessibilityLabel: gt`Refresh job`, onPress: query.refresh }}
      />
      <LegendList
        data={items}
        keyExtractor={(item) => item.key}
        estimatedItemSize={24}
        recycleItems
        renderScrollComponent={Platform.OS === "ios" ? NativeScrollView : undefined}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingBottom: 48 }}
        extraData={`${openKey}|${JSON.stringify(groupToggled)}`}
        renderItem={({ item }) =>
          item.type === "step" ? (
            <StepHeader
              step={item.step}
              open={item.open}
              onToggle={() =>
                setToggled((previous) => ({ ...previous, [item.step.number]: !item.open }))
              }
            />
          ) : item.type === "line" ? (
            <LogLine line={item.line} grouped={item.grouped} />
          ) : item.type === "group" ? (
            <GroupHeader
              group={item.group}
              open={item.open}
              onToggle={() => {
                const key = `${item.step}:${item.group.index}`;
                setGroupToggled((previous) => ({ ...previous, [key]: !item.open }));
              }}
            />
          ) : item.busy ? (
            <View className="items-center py-3">
              <AppActivityIndicator colorClassName="accent-icon" />
            </View>
          ) : (
            <Text className="px-5 py-3 text-xs text-foreground-muted">{item.text}</Text>
          )
        }
      />
    </View>
  );
}
