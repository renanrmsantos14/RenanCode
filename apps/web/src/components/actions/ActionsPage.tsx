import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { isElectron } from "~/env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { useProjects } from "../../state/entities";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ActionsListScreen } from "./ActionsListScreen";
import { ActionsRunView } from "./ActionsRunView";
import {
  parsePositiveId,
  parseRepositoryKey,
  repositoryKey,
  type ActionsFilterStatus,
} from "./actionsRun.logic";

export interface ActionsSearch {
  readonly env?: string | undefined;
  readonly project?: string | undefined;
  readonly status?: ActionsFilterStatus | undefined;
  readonly branch?: string | undefined;
  /** The id of the workflow the list is narrowed to. */
  readonly workflow?: string | undefined;
  /** `host/owner/name` of the open run. */
  readonly repo?: string | undefined;
  readonly run?: string | undefined;
  readonly job?: string | undefined;
}

export function ActionsPage() {
  const search = useSearch({ from: "/_chat/actions" });
  const navigate = useNavigate();
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const { environments } = useEnvironments();
  const projects = useProjects();
  const connected = environments.filter((environment) =>
    connectedIds.includes(environment.environmentId),
  );
  const asked = search.env === undefined ? null : EnvironmentId.make(search.env);
  const environmentId =
    connected.find((environment) => environment.environmentId === asked)?.environmentId ??
    connected.find((environment) => environment.environmentId === primaryEnvironmentId)
      ?.environmentId ??
    connected[0]?.environmentId ??
    null;
  const environmentProjects = projects.filter(
    (project) => project.environmentId === environmentId && project.repositoryIdentity != null,
  );
  const filters = {
    ...(search.env === undefined ? {} : { env: search.env }),
    ...(search.project === undefined ? {} : { project: search.project }),
    ...(search.status === undefined ? {} : { status: search.status }),
    ...(search.branch === undefined ? {} : { branch: search.branch }),
    ...(search.workflow === undefined ? {} : { workflow: search.workflow }),
  };
  const setFilters = (next: ActionsSearch) =>
    void navigate({ to: "/actions", search: next, replace: true });
  const repo = parseRepositoryKey(search.repo);
  const runId = parsePositiveId(search.run);
  const jobId = parsePositiveId(search.job);
  const detailOpen = repo !== null && runId !== null;

  return (
    <SidebarInset
      {...workspaceAreaProps("actions", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="route-enter flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Runs breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Runs</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {connected.length > 1 && environmentId !== null ? (
            <Select
              value={environmentId}
              onValueChange={(value) => {
                if (value !== null) setFilters({ env: value });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto max-w-72"
                aria-label={gt({ context: "a T3 Code server to pick" })`Environment`}
              >
                <SelectValue>
                  {connected.find((environment) => environment.environmentId === environmentId)
                    ?.label ?? environmentId}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {connected.map((environment) => (
                  <SelectItem key={environment.environmentId} value={environment.environmentId}>
                    {environment.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
        </WorkspacePageHeader>
        {environmentId === null ? (
          <p className="p-6 text-muted-foreground text-sm">
            <T>Connect an environment to see its GitHub Actions runs.</T>
          </p>
        ) : detailOpen ? (
          <ActionsRunView
            key={`${environmentId}:${search.repo}:${runId}`}
            environmentId={environmentId}
            host={repo.host}
            repository={repo.repository}
            runId={runId}
            jobId={jobId}
            onSelectJob={(next) =>
              void navigate({
                to: "/actions",
                search: {
                  ...filters,
                  repo: search.repo,
                  run: search.run,
                  ...(next === null ? {} : { job: String(next) }),
                },
                replace: true,
              })
            }
            onBack={() => setFilters(filters)}
          />
        ) : (
          <ActionsListScreen
            environmentId={environmentId}
            projects={environmentProjects}
            filters={filters}
            setFilters={(next) => setFilters(next)}
            onOpenRun={(run) =>
              void navigate({
                to: "/actions",
                search: { ...filters, repo: repositoryKey(run), run: String(run.id) },
              })
            }
          />
        )}
      </div>
    </SidebarInset>
  );
}
