import { EnvironmentId } from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";

import { isElectron } from "~/env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { useProjects } from "../../state/entities";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ActionsRunList } from "./ActionsRunList";
import { ActionsRunView } from "./ActionsRunView";
import {
  ACTIONS_FILTER_STATUSES,
  actionsListInput,
  actionsStatusLabel,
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
  /** `host/owner/name` of the open run. */
  readonly repo?: string | undefined;
  readonly run?: string | undefined;
  readonly job?: string | undefined;
}

const ALL = "all";

export function ActionsPage() {
  const search = useSearch({ from: "/_chat/actions" });
  const navigate = useNavigate();
  const gt = useGT();
  const resolve = useMessages();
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
  };
  const setFilters = (next: ActionsSearch) =>
    void navigate({ to: "/actions", search: next, replace: true });
  const repo = parseRepositoryKey(search.repo);
  const runId = parsePositiveId(search.run);
  const jobId = parsePositiveId(search.job);
  const detailOpen = repo !== null && runId !== null;

  const commitBranch = (value: string) => {
    const branch = value.trim();
    if ((branch || undefined) === search.branch) return;
    setFilters({ ...filters, branch: branch || undefined });
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("actions", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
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
          <>
            <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
              <Select
                value={search.project ?? ALL}
                onValueChange={(value) => {
                  if (value !== null)
                    setFilters({ ...filters, project: value === ALL ? undefined : value });
                }}
              >
                <SelectTrigger size="sm" className="w-auto max-w-56" aria-label={gt`Project`}>
                  <SelectValue>
                    {environmentProjects.find((project) => project.id === search.project)?.title ??
                      gt`All projects`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={ALL}>
                    <T>All projects</T>
                  </SelectItem>
                  {environmentProjects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Select
                value={search.status ?? ALL}
                onValueChange={(value) => {
                  if (value === ALL) setFilters({ ...filters, status: undefined });
                  else if (ACTIONS_FILTER_STATUSES.some((status) => status === value))
                    setFilters({ ...filters, status: value as ActionsFilterStatus });
                }}
              >
                <SelectTrigger size="sm" className="w-auto max-w-56" aria-label={gt`Status`}>
                  <SelectValue>
                    {search.status === undefined
                      ? gt`All statuses`
                      : actionsStatusLabel(search.status, resolve)}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={ALL}>
                    <T>All statuses</T>
                  </SelectItem>
                  {ACTIONS_FILTER_STATUSES.map((status) => (
                    <SelectItem key={status} value={status}>
                      {actionsStatusLabel(status, resolve)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Input
                key={search.branch ?? ""}
                size="sm"
                className="w-44"
                aria-label={gt`Branch`}
                placeholder={gt`Branch`}
                defaultValue={search.branch ?? ""}
                onBlur={(event) => commitBranch(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") commitBranch(event.currentTarget.value);
                }}
              />
            </div>
            <ActionsRunList
              key={`${environmentId}:${search.project}:${search.status}:${search.branch}`}
              environmentId={environmentId}
              input={actionsListInput({
                projectId: search.project,
                status: search.status,
                branch: search.branch,
              })}
              onOpenRun={(run) =>
                void navigate({
                  to: "/actions",
                  search: { ...filters, repo: repositoryKey(run), run: String(run.id) },
                })
              }
            />
          </>
        )}
      </div>
    </SidebarInset>
  );
}
