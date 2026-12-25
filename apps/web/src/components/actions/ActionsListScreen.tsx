import type { ActionsRun } from "@t3tools/contracts/actions";
import { ProjectId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, FolderIcon, WorkflowIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { actionsEnvironment } from "../../state/actions";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ActionsRunList } from "./ActionsRunList";
import {
  ACTIONS_FILTER_STATUSES,
  actionsListInput,
  actionsStatusLabel,
  parsePositiveId,
  type ActionsFilterStatus,
} from "./actionsRun.logic";
import { useVisibleEnvironmentQuery } from "./useVisibleEnvironmentQuery";

export interface ActionsListFilters {
  readonly env?: string | undefined;
  readonly project?: string | undefined;
  readonly status?: ActionsFilterStatus | undefined;
  readonly branch?: string | undefined;
  /** The workflow id, as a string. */
  readonly workflow?: string | undefined;
}

const ALL = "all";

function SidebarItem({
  current,
  onClick,
  icon,
  children,
}: {
  readonly current: boolean;
  readonly onClick: () => void;
  readonly icon: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        aria-current={current ? "true" : undefined}
        onClick={onClick}
        className={cn(
          "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          current && "bg-accent font-medium",
        )}
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{children}</span>
      </button>
    </li>
  );
}

/** GitHub's Actions page: workflows on the left, the filtered runs on the right. */
export function ActionsListScreen({
  environmentId,
  projects,
  filters,
  setFilters,
  onOpenRun,
}: {
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly filters: ActionsListFilters;
  readonly setFilters: (next: ActionsListFilters) => void;
  readonly onOpenRun: (run: ActionsRun) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const project = projects.find((candidate) => candidate.id === filters.project) ?? null;
  const workflowId = parsePositiveId(filters.workflow);
  // The workflows are those of the project's repository, which the runs answer names.
  const discovery = useVisibleEnvironmentQuery(
    project === null
      ? null
      : actionsEnvironment.runs({
          environmentId,
          input: { perPage: 1, projectIds: [ProjectId.make(project.id)] },
        }),
  );
  const repository = discovery.data?.repositories.find((entry) => entry.error === null) ?? null;
  const workflows = useVisibleEnvironmentQuery(
    repository === null
      ? null
      : actionsEnvironment.workflows({
          environmentId,
          input: { host: repository.host, repository: repository.repository },
        }),
  );
  // Without a project, or once discovery has answered, the list runs (unfiltered if no repository).
  const workflowReady =
    workflowId === null ||
    project === null ||
    repository !== null ||
    discovery.data !== null ||
    discovery.error !== null;
  const commitBranch = (value: string) => {
    const branch = value.trim();
    if ((branch || undefined) === filters.branch) return;
    setFilters({ ...filters, branch: branch || undefined });
  };

  return (
    <div className="flex min-h-0 flex-1">
      <nav
        aria-label={gt`Workflows`}
        className="hidden w-60 shrink-0 flex-col gap-1 overflow-y-auto border-r p-3 md:flex"
      >
        {project === null ? (
          <>
            <h2 className="px-2 pb-1 font-medium text-muted-foreground text-xs">
              <T>Projects</T>
            </h2>
            <ul className="flex flex-col gap-0.5">
              {projects.map((entry) => (
                <SidebarItem
                  key={entry.id}
                  current={false}
                  icon={<FolderIcon aria-hidden className="size-4 shrink-0" />}
                  onClick={() => setFilters({ ...filters, project: entry.id, workflow: undefined })}
                >
                  {entry.title}
                </SidebarItem>
              ))}
            </ul>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setFilters({ ...filters, project: undefined, workflow: undefined })}
              className="mb-1 flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-muted-foreground text-xs hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <ArrowLeftIcon aria-hidden className="size-3.5" />
              <span className="truncate">{project.title}</span>
            </button>
            <h2 className="px-2 pb-1 font-medium text-sm">
              <T>Actions</T>
            </h2>
            <ul className="flex flex-col gap-0.5">
              <SidebarItem
                current={workflowId === null}
                icon={<WorkflowIcon aria-hidden className="size-4 shrink-0" />}
                onClick={() => setFilters({ ...filters, workflow: undefined })}
              >
                <T>All workflows</T>
              </SidebarItem>
              {(workflows.data ?? []).map((workflow) => (
                <SidebarItem
                  key={workflow.id}
                  current={workflow.id === workflowId}
                  icon={<span aria-hidden className="size-4 shrink-0" />}
                  onClick={() => setFilters({ ...filters, workflow: String(workflow.id) })}
                >
                  {workflow.name}
                </SidebarItem>
              ))}
            </ul>
          </>
        )}
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
          <Select
            value={filters.project ?? ALL}
            onValueChange={(value) => {
              if (value !== null)
                setFilters({
                  ...filters,
                  project: value === ALL ? undefined : value,
                  workflow: undefined,
                });
            }}
          >
            <SelectTrigger size="sm" className="w-auto max-w-56" aria-label={gt`Project`}>
              <SelectValue>{project?.title ?? gt`All projects`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={ALL}>
                <T>All projects</T>
              </SelectItem>
              {projects.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {entry.title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Select
            value={filters.status ?? ALL}
            onValueChange={(value) => {
              if (value === ALL) setFilters({ ...filters, status: undefined });
              else if (ACTIONS_FILTER_STATUSES.some((status) => status === value))
                setFilters({ ...filters, status: value as ActionsFilterStatus });
            }}
          >
            <SelectTrigger size="sm" className="w-auto max-w-56" aria-label={gt`Status`}>
              <SelectValue>
                {filters.status === undefined
                  ? gt`All statuses`
                  : actionsStatusLabel(filters.status, resolve)}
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
            key={filters.branch ?? ""}
            size="sm"
            className="w-44"
            aria-label={gt`Branch`}
            placeholder={gt`Branch`}
            defaultValue={filters.branch ?? ""}
            onBlur={(event) => commitBranch(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") commitBranch(event.currentTarget.value);
            }}
          />
        </div>
        {workflowReady ? (
          <ActionsRunList
            key={`${environmentId}:${filters.project}:${filters.status}:${filters.branch}:${filters.workflow}`}
            environmentId={environmentId}
            input={actionsListInput({
              projectId: filters.project,
              status: filters.status,
              branch: filters.branch,
              ...(workflowId === null || repository === null
                ? {}
                : {
                    workflow: {
                      id: workflowId,
                      host: repository.host,
                      repository: repository.repository,
                    },
                  }),
            })}
            onOpenRun={onOpenRun}
          />
        ) : (
          <p className="p-6 text-muted-foreground text-sm">
            <T>Loading runs…</T>
          </p>
        )}
      </div>
    </div>
  );
}
