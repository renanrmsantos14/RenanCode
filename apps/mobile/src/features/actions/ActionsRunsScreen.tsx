import type { ActionsListRunsInput, ActionsRun } from "@t3tools/contracts/actions";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { RelativeTime } from "../../components/RelativeTime";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { actionsRepositoryErrorLabel } from "./actionsErrors";
import { useNowMinuteMs } from "../../lib/clock";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { actionsEnvironment } from "../../state/actions";
import { useEnvironmentQuery } from "../../state/query";
import { ActionsStatusIcon } from "./ActionsStatusIcon";
import {
  actionsListInput,
  actionsRunDurationMs,
  runSubtitle,
  runTitle,
  sortRunsByStart,
} from "./actionsRun.logic";

type Repository = { readonly host: string; readonly repository: string };

function RunRow(props: { readonly run: ActionsRun; readonly onOpen: (run: ActionsRun) => void }) {
  const { run } = props;
  const m = useMessages();
  const duration = actionsRunDurationMs(run, useNowMinuteMs());
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${runTitle(run)}, ${runSubtitle(run)}`}
      className="flex-row gap-3 border-b border-border-subtle px-5 py-3 active:bg-subtle"
      onPress={() => props.onOpen(run)}
    >
      <View className="pt-0.5">
        <ActionsStatusIcon status={run.status} />
      </View>
      <View className="min-w-0 flex-1 gap-1">
        <Text className="font-t3-medium text-base text-foreground" numberOfLines={2}>
          {runTitle(run)}
        </Text>
        <Text className="text-xs text-foreground-muted" numberOfLines={1}>
          {runSubtitle(run)}
        </Text>
        <View className="flex-row items-center gap-2">
          {run.branch === null ? null : (
            <View className="min-w-0 shrink rounded-md bg-subtle-strong px-1.5 py-0.5">
              <Text className="font-mono text-xs text-foreground-secondary" numberOfLines={1}>
                {run.branch}
              </Text>
            </View>
          )}
          <Text className="text-xs text-foreground-muted">
            <RelativeTime timestamp={run.startedAt ?? run.createdAt} />
            {duration === null ? "" : ` · ${formatSecondsDuration(duration, m)}`}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

/** A page of runs, and the next one below it once asked for. */
function RunsPage(props: {
  readonly environmentId: EnvironmentId;
  readonly input: ActionsListRunsInput;
  readonly onOpen: (run: ActionsRun) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [more, setMore] = useState(false);
  const query = useEnvironmentQuery(
    actionsEnvironment.runs({ environmentId: props.environmentId, input: props.input }),
  );
  const data = query.data;
  if (data === null) {
    return query.error === null ? (
      <View className="items-center py-6">
        <AppActivityIndicator colorClassName="accent-icon" />
      </View>
    ) : (
      <Text className="px-5 py-4 text-sm text-danger-foreground">{query.error}</Text>
    );
  }
  const next = data.repositories.filter((repository) => repository.nextPage !== null);
  const nextInput: ActionsListRunsInput = {
    ...props.input,
    repositories: next.map(({ host, repository }) => ({ host, repository })),
    cursors: next.flatMap(({ host, repository, nextPage }) =>
      nextPage === null ? [] : [{ host, repository, page: nextPage }],
    ),
  };
  return (
    <>
      {data.repositories
        .flatMap(({ host, repository, error }) =>
          error === null ? [] : [{ host, repository, error }],
        )
        .map(({ host, repository, error }) => (
          <Text key={`${host}/${repository}`} className="px-5 py-2 text-xs text-warning-foreground">
            {`${repository}: ${actionsRepositoryErrorLabel(error.kind, m)}`}
          </Text>
        ))}
      {sortRunsByStart(data.runs).map((run) => (
        <RunRow key={`${run.host}/${run.repository}/${run.id}`} run={run} onOpen={props.onOpen} />
      ))}
      {next.length === 0 ? null : more ? (
        <RunsPage environmentId={props.environmentId} input={nextInput} onOpen={props.onOpen} />
      ) : (
        <View className="items-center py-4">
          <Button
            label={gt`Load more`}
            accessibilityLabel={gt`Load more runs`}
            onPress={() => setMore(true)}
          />
        </View>
      )}
    </>
  );
}

/** GitHub Actions runs of the projects with a GitHub repository, like the Actions tab of the site. */
export function ActionsRunsScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const { environments, isReady } = useEnvironments();
  const allProjects = useProjects();
  const [pickedEnvironment, setPickedEnvironment] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [workflowId, setWorkflowId] = useState<number | null>(null);
  const connected = environments.filter(
    (environment) => environment.connection.phase === "connected",
  );
  const environment =
    connected.find((candidate) => candidate.environmentId === pickedEnvironment) ?? connected[0];
  const environmentId =
    environment === undefined ? null : EnvironmentId.make(environment.environmentId);
  const projects = allProjects.filter(
    (project) => project.environmentId === environmentId && project.repositoryIdentity != null,
  );
  const project = projects.find((candidate) => candidate.id === projectId);

  // The project's repository is read off its runs, which also tells that it has just one.
  const baseInput = actionsListInput({
    projectId: project?.id ?? null,
    repository: null,
    workflowId: null,
  });
  const base = useEnvironmentQuery(
    environmentId === null || project === undefined
      ? null
      : actionsEnvironment.runs({ environmentId, input: baseInput }),
  );
  const repositories = base.data?.repositories ?? [];
  const repository: Repository | null =
    repositories.length === 1 ? (repositories[0] ?? null) : null;
  const workflows = useEnvironmentQuery(
    environmentId === null || repository === null
      ? null
      : actionsEnvironment.workflows({
          environmentId,
          input: { host: repository.host, repository: repository.repository },
        }),
  );
  const activeWorkflows = (workflows.data ?? []).filter((workflow) => workflow.state === "active");
  const workflow = activeWorkflows.find((candidate) => candidate.id === workflowId);

  const input = actionsListInput({
    projectId: project?.id ?? null,
    repository,
    workflowId: workflow?.id ?? null,
  });
  const firstPage = useEnvironmentQuery(
    environmentId === null ? null : actionsEnvironment.runs({ environmentId, input }),
  );
  const openRun = (run: ActionsRun) => {
    if (environmentId === null) return;
    navigation.navigate("ActionsRun", {
      environmentId,
      host: run.host,
      repository: run.repository,
      runId: run.id,
    });
  };
  const refresh = () => {
    firstPage.refresh();
    base.refresh();
  };
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={gt({ context: "title of the GitHub Actions runs page" })`Runs`}
        onBack={() => {
          if (navigation.canGoBack()) navigation.goBack();
        }}
        refresh={{ accessibilityLabel: gt`Refresh runs`, onPress: refresh }}
      />
      {environmentId === null ? (
        isReady ? (
          <EmptyState
            variant="plain"
            title={gt`No environment connected`}
            detail={gt`Connect an environment to see its GitHub Actions runs.`}
          />
        ) : null
      ) : (
        <ScreenScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ paddingBottom: 48 }}
          refreshControl={
            <RefreshControl
              refreshing={firstPage.isPending && firstPage.data !== null}
              onRefresh={refresh}
            />
          }
        >
          {connected.length > 1 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="gap-2 px-5 pt-3"
            >
              {connected.map((candidate) => (
                <Chip
                  key={candidate.environmentId}
                  label={candidate.label}
                  selected={candidate.environmentId === environmentId}
                  onPress={() => {
                    setPickedEnvironment(candidate.environmentId);
                    setProjectId(null);
                    setWorkflowId(null);
                  }}
                />
              ))}
            </ScrollView>
          ) : null}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerClassName="gap-2 px-5 pt-3"
          >
            <Chip
              label={gt`All projects`}
              selected={project === undefined}
              onPress={() => {
                setProjectId(null);
                setWorkflowId(null);
              }}
            />
            {projects.map((candidate) => (
              <Chip
                key={candidate.id}
                label={candidate.title}
                selected={candidate.id === project?.id}
                onPress={() => {
                  setProjectId(candidate.id);
                  setWorkflowId(null);
                }}
              />
            ))}
          </ScrollView>
          {activeWorkflows.length === 0 ? null : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="gap-2 px-5 pt-2"
            >
              <Chip
                label={gt`All workflows`}
                size="small"
                selected={workflow === undefined}
                onPress={() => setWorkflowId(null)}
              />
              {activeWorkflows.map((candidate) => (
                <Chip
                  key={candidate.id}
                  label={candidate.name}
                  size="small"
                  selected={candidate.id === workflow?.id}
                  onPress={() => setWorkflowId(candidate.id)}
                />
              ))}
            </ScrollView>
          )}
          <View className="mt-3 border-t border-border-subtle">
            {firstPage.data !== null &&
            firstPage.data.runs.length === 0 &&
            !firstPage.data.repositories.some((entry) => entry.error !== null) ? (
              <EmptyState
                variant="plain"
                title={gt`No runs found`}
                detail={gt`GitHub Actions runs of your projects show up here.`}
              />
            ) : (
              <RunsPage
                key={JSON.stringify([environmentId, input])}
                environmentId={environmentId}
                input={input}
                onOpen={openRun}
              />
            )}
          </View>
        </ScreenScrollView>
      )}
    </View>
  );
}
