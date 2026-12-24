import { useAtomValue } from "@effect/atom-react";
import { isActionsStatusActive } from "@t3tools/client-runtime/state/actions";
import type { ActionsAnnotation, ActionsJob, ActionsRerunInput } from "@t3tools/contracts/actions";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Alert, Pressable, View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { useNowMinuteMs } from "../../lib/clock";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { actionsEnvironment } from "../../state/actions";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { ActionsStatusIcon } from "./ActionsStatusIcon";
import {
  actionsDurationMs,
  actionsRunDurationMs,
  actionsStatusLabel,
  runSubtitle,
  runTitle,
} from "./actionsRun.logic";

export type ActionsRunParams = {
  readonly environmentId: string;
  readonly host: string;
  readonly repository: string;
  readonly runId: number;
};

function Annotation(props: {
  readonly annotation: ActionsAnnotation;
  readonly onOpenJob: () => void;
}) {
  const { annotation } = props;
  const gt = useGT();
  const location =
    annotation.path === null
      ? null
      : annotation.startLine === null
        ? annotation.path
        : `${annotation.path}:${annotation.startLine}`;
  const level =
    annotation.level === "failure"
      ? gt`Error`
      : annotation.level === "warning"
        ? gt({ context: "annotation level" })`Warning`
        : gt({ context: "annotation level" })`Notice`;
  return (
    <Pressable
      accessibilityRole="button"
      className="gap-1 border-b border-border-subtle px-5 py-3 active:bg-subtle"
      onPress={props.onOpenJob}
    >
      <View className="flex-row items-center gap-2">
        <SymbolView
          name={annotation.level === "notice" ? "info.circle" : "exclamationmark.triangle"}
          size={15}
          tintColorClassName={
            annotation.level === "failure"
              ? "accent-danger-foreground"
              : annotation.level === "warning"
                ? "accent-warning-foreground"
                : "accent-icon-muted"
          }
        />
        <Text className="font-t3-medium text-xs text-foreground-muted">{level}</Text>
        <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
          {annotation.jobName}
        </Text>
      </View>
      {annotation.title === null ? null : (
        <Text className="font-t3-medium text-sm text-foreground">{annotation.title}</Text>
      )}
      <Text selectable className="text-sm text-foreground">
        {annotation.message}
      </Text>
      {location === null ? null : (
        <Text selectable className="font-mono text-xs text-foreground-muted">
          {location}
        </Text>
      )}
    </Pressable>
  );
}

function JobRow(props: { readonly job: ActionsJob; readonly onOpen: () => void }) {
  const { job } = props;
  const m = useMessages();
  const duration = actionsDurationMs(job.startedAt, job.completedAt, job.status, useNowMinuteMs());
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${job.name}, ${actionsStatusLabel(job.status, m)}`}
      className="min-h-12 flex-row items-center gap-3 border-b border-border-subtle px-5 py-2.5 active:bg-subtle"
      onPress={props.onOpen}
    >
      <ActionsStatusIcon status={job.status} />
      <Text className="min-w-0 flex-1 text-base text-foreground" numberOfLines={2}>
        {job.name}
      </Text>
      {duration === null ? null : (
        <Text className="text-xs text-foreground-muted">{formatSecondsDuration(duration, m)}</Text>
      )}
      <SymbolView name="chevron.right" size={11} tintColorClassName="accent-icon-muted" />
    </Pressable>
  );
}

function SectionTitle(props: { readonly children: string }) {
  return (
    <Text className="px-5 pb-1 pt-5 font-t3-medium text-xs uppercase text-foreground-muted">
      {props.children}
    </Text>
  );
}

/** One run as the GitHub Summary page: who started it and how it ended, its annotations, its jobs. */
export function ActionsRunRouteScreen({ route }: StaticScreenProps<ActionsRunParams>) {
  const { host, repository, runId } = route.params;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const [busy, setBusy] = useState(false);
  const rerun = useAtomCommand(actionsEnvironment.rerun);
  const cancel = useAtomCommand(actionsEnvironment.cancel);
  const canRerun = useAtomValue(actionsEnvironment.rerun.permissionAtom(environmentId));
  const canCancel = useAtomValue(actionsEnvironment.cancel.permissionAtom(environmentId));
  const nowMs = useNowMinuteMs();
  const query = useEnvironmentQuery(
    actionsEnvironment.runDetail({ environmentId, input: { host, repository, runId } }),
  );
  const detail = query.data;
  const openJob = (jobId: number) =>
    navigation.navigate("ActionsJob", { environmentId, host, repository, runId, jobId });
  const back = () => {
    if (navigation.canGoBack()) navigation.goBack();
  };
  if (detail === null) {
    return (
      <View className="flex-1 bg-screen">
        <AppBar title={gt({ context: "noun, page title for one run" })`Run`} onBack={back} />
        <EmptyState
          variant="plain"
          title={query.error === null ? gt`Loading the run…` : gt`Could not load the run`}
          detail={query.error ?? gt`One moment.`}
        />
      </View>
    );
  }
  const { run, jobs, annotations } = detail;
  const active = isActionsStatusActive(run.status);
  const duration = actionsRunDurationMs(run, nowMs);
  const rerunBase = { host, repository, runId };
  const send = async (action: () => Promise<{ readonly _tag: string }>) => {
    if (busy) return;
    setBusy(true);
    const result = await action();
    setBusy(false);
    if (result._tag !== "Failure") query.refresh();
  };
  const startRerun = (mode: ActionsRerunInput["mode"]) =>
    void send(() => rerun({ environmentId, input: { ...rerunBase, mode } }));
  const confirmCancel = () =>
    Alert.alert(gt`Cancel this run?`, undefined, [
      { text: gt`Keep running`, style: "cancel" },
      {
        text: gt`Cancel run`,
        style: "destructive",
        onPress: () => void send(() => cancel({ environmentId, input: rerunBase })),
      },
    ]);
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={`${run.workflowName} #${run.runNumber}`}
        onBack={back}
        refresh={{ accessibilityLabel: gt`Refresh run`, onPress: query.refresh }}
        actions={
          run.url === null
            ? []
            : [
                {
                  accessibilityLabel: gt`Open on GitHub`,
                  icon: "arrow.up.right",
                  onPress: () => void tryOpenExternalUrl(run.url ?? ""),
                },
              ]
        }
      />
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingBottom: 48 }}
        refreshControl={<RefreshControl refreshing={query.isPending} onRefresh={query.refresh} />}
      >
        <View className="gap-2 px-5 pb-2 pt-4">
          <View className="flex-row items-start gap-3">
            <View className="pt-0.5">
              <ActionsStatusIcon status={run.status} size={24} />
            </View>
            <Text className="min-w-0 flex-1 font-t3-bold text-lg text-foreground">
              {runTitle(run)}
            </Text>
          </View>
          <Text selectable className="text-sm text-foreground-muted">
            {runSubtitle(run)}
          </Text>
          <Text className="text-sm text-foreground-muted">
            {actionsStatusLabel(run.status, m)}
            {` · `}
            <RelativeTime timestamp={run.startedAt ?? run.createdAt} />
            {duration === null ? "" : ` · ${formatSecondsDuration(duration, m)}`}
            {run.branch === null ? "" : ` · ${run.branch}`}
          </Text>
          <Text selectable className="text-xs text-foreground-muted">
            {repository}
          </Text>
          <View className="flex-row flex-wrap gap-2 pt-2">
            {canRerun && !active && jobs.some((job) => job.status === "failure") ? (
              <Button
                tone="secondary"
                size="compact"
                icon="arrow.clockwise"
                label={gt`Rerun failed`}
                disabled={busy}
                onPress={() => startRerun("failed")}
              />
            ) : null}
            {canRerun && !active ? (
              <Button
                tone="secondary"
                size="compact"
                icon="arrow.clockwise"
                label={gt`Rerun all`}
                disabled={busy}
                onPress={() => startRerun("all")}
              />
            ) : null}
            {canCancel && active ? (
              <Button
                tone="danger"
                size="compact"
                label={gt`Cancel run`}
                disabled={busy}
                onPress={confirmCancel}
              />
            ) : null}
          </View>
        </View>
        {annotations.length === 0 ? null : (
          <>
            <SectionTitle>{gt`Annotations`}</SectionTitle>
            <View className="border-t border-border-subtle">
              {annotations.map((annotation) => (
                <Annotation
                  key={`${annotation.jobId}:${annotation.path}:${annotation.startLine}:${annotation.message}`}
                  annotation={annotation}
                  onOpenJob={() => openJob(annotation.jobId)}
                />
              ))}
            </View>
          </>
        )}
        <SectionTitle>{gt`Jobs`}</SectionTitle>
        <View className="border-t border-border-subtle">
          {jobs.length === 0 ? (
            <Text className="px-5 py-4 text-sm text-foreground-muted">{gt`No jobs yet.`}</Text>
          ) : (
            jobs.map((job) => <JobRow key={job.id} job={job} onOpen={() => openJob(job.id)} />)
          )}
        </View>
      </ScreenScrollView>
    </View>
  );
}
