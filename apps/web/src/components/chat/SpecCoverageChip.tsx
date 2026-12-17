import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon, CircleDashedIcon, CircleDotIcon, XIcon } from "lucide-react";
import { memo, useEffect, useEffectEvent, useState } from "react";
import { cn } from "~/lib/utils";
import { projectEnvironment } from "../../state/projects";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  parseProjectSpec,
  parseSpecScenarios,
  specProgress,
  specTitle,
  sumProgress,
  type ProjectSpec,
  type SpecProgress,
  type SpecScenario,
} from "./specCoverage.logic";

const MAX_SPECS = 50;
const REFETCH_MIN_INTERVAL_MS = 3_000;
const PROJECT_FILE = "docs/projeto.md";
const FEATURES_DIR = "docs/features";

interface SpecModuleView {
  readonly key: string;
  readonly name: string;
  readonly scenarios: ReadonlyArray<SpecScenario> | null;
  readonly progress: SpecProgress | null;
}

interface SpecSnapshot {
  readonly modules: ReadonlyArray<SpecModuleView>;
  readonly project: ProjectSpec | null;
  readonly total: SpecProgress;
}

// Kept per workspace so reopening a thread shows the last answer while the re-read runs.
const snapshotCache = new Map<string, SpecSnapshot | null>();

function useSpecSnapshot(environmentId: EnvironmentId, cwd: string | null): SpecSnapshot | null {
  const readFile = useAtomQueryRunner(projectEnvironment.readFile, {
    reportFailure: false,
    reportDefect: false,
    refresh: true,
  });
  const listEntries = useAtomQueryRunner(projectEnvironment.listEntries, {
    reportFailure: false,
    reportDefect: false,
    refresh: true,
  });
  const key = cwd === null ? null : `${environmentId}\u0000${cwd}`;
  const [loaded, setLoaded] = useState<{ key: string; snapshot: SpecSnapshot | null } | null>(null);
  const load = useEffectEvent(async () => {
    if (key === null || cwd === null) return;
    const read = async (relativePath: string) => {
      const result = await readFile({
        environmentId,
        input: { cwd, relativePath, allowMissing: true },
      });
      return result._tag === "Success" && result.value.exists !== false
        ? result.value.contents
        : null;
    };
    const listed = await listEntries({
      environmentId,
      input: { cwd, directoryPath: FEATURES_DIR },
    });
    const listedSpecs =
      listed._tag === "Success"
        ? listed.value.entries
            .filter((entry) => entry.kind === "directory")
            .map((entry) => `${entry.path}/spec.md`)
        : [];
    const projectMarkdown = await read(PROJECT_FILE);
    const project = projectMarkdown === null ? null : parseProjectSpec(projectMarkdown);
    const specPaths = [
      ...new Set([
        ...(project?.modules.flatMap((module) => (module.specPath ? [module.specPath] : [])) ?? []),
        ...listedSpecs,
      ]),
    ].slice(0, MAX_SPECS);
    const contents = new Map(
      await Promise.all(specPaths.map(async (path) => [path, await read(path)] as const)),
    );
    const viewOf = (path: string, name?: string): SpecModuleView | null => {
      const markdown = contents.get(path);
      if (markdown == null) return null;
      const scenarios = parseSpecScenarios(markdown);
      return {
        key: path,
        name: name ?? specTitle(markdown, path.split("/").at(-2) ?? path),
        scenarios,
        progress: specProgress(scenarios),
      };
    };
    const modules: SpecModuleView[] = [];
    const used = new Set<string>();
    for (const module of project?.modules ?? []) {
      const view = module.specPath ? viewOf(module.specPath, module.name) : null;
      if (module.specPath) used.add(module.specPath);
      modules.push(
        view ?? {
          key: `module:${module.name}`,
          name: module.name,
          scenarios: null,
          progress: null,
        },
      );
    }
    for (const path of specPaths) {
      if (used.has(path)) continue;
      const view = viewOf(path);
      if (view) modules.push(view);
    }
    const hasSpec = modules.some((module) => module.scenarios !== null);
    const snapshot = hasSpec
      ? {
          modules,
          project,
          total: sumProgress(
            modules.flatMap((module) => (module.progress ? [module.progress] : [])),
          ),
        }
      : null;
    snapshotCache.set(key, snapshot);
    setLoaded({ key, snapshot });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the workspace's spec files over RPC when the thread changes and again when the window regains focus (no polling)
  useEffect(() => {
    if (key === null) return;
    let lastRun = 0;
    const run = () => {
      const now = Date.now();
      if (now - lastRun < REFETCH_MIN_INTERVAL_MS) return;
      lastRun = now;
      void load().catch(() => undefined);
    };
    run();
    const onVisible = () => {
      if (document.visibilityState === "visible") run();
    };
    window.addEventListener("focus", run);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", run);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [key]);
  if (key === null) return null;
  return loaded?.key === key ? loaded.snapshot : (snapshotCache.get(key) ?? null);
}

// The spec template writes an em dash for "no proof yet".
const EMPTY_PROOF = /^\s*[\u2014-]?\s*$/;

function ratio({ passed, total }: SpecProgress): number {
  return total === 0 ? 0 : passed / total;
}

function ProgressRing({ progress }: { progress: SpecProgress }) {
  return (
    <span
      aria-hidden
      className="relative inline-block size-3.5 shrink-0 rounded-full"
      style={{
        background: `conic-gradient(var(--color-success) ${ratio(progress) * 360}deg, color-mix(in srgb, currentColor 20%, transparent) 0)`,
      }}
    >
      <span className="absolute inset-[2.5px] rounded-full bg-background" />
    </span>
  );
}

function ProgressBar({ progress }: { progress: SpecProgress }) {
  return (
    <span aria-hidden className="bg-muted h-1 w-14 shrink-0 overflow-hidden rounded-full">
      <span
        className="bg-success block h-full rounded-full"
        style={{ width: `${ratio(progress) * 100}%` }}
      />
    </span>
  );
}

function ModuleStatusIcon({ progress }: { progress: SpecProgress | null }) {
  const className = "size-3.5 shrink-0";
  if (progress === null || progress.passed === 0)
    return <CircleDashedIcon aria-hidden className={cn(className, "text-muted-foreground")} />;
  if (progress.passed === progress.total)
    return <CheckIcon aria-hidden className={cn(className, "text-success-foreground")} />;
  return <CircleDotIcon aria-hidden className={cn(className, "text-warning-foreground")} />;
}

function ScenarioRow({ scenario }: { scenario: SpecScenario }) {
  const { state } = scenario;
  const passed = state === "passou";
  return (
    <li
      className={cn(
        "flex items-baseline gap-2 py-0.5 text-xs",
        state === "retirado" && "text-muted-foreground line-through",
      )}
    >
      <span aria-hidden className="w-3 shrink-0 text-center">
        {passed ? (
          <CheckIcon className="text-success-foreground inline size-3" />
        ) : state === "falhou" ? (
          <XIcon className="text-destructive-foreground inline size-3" />
        ) : (
          <span className="text-muted-foreground">○</span>
        )}
      </span>
      <span className="text-muted-foreground shrink-0 tabular-nums">{scenario.id}</span>
      <span className="min-w-0 flex-1">{scenario.text}</span>
      <span
        className={cn(
          "max-w-40 shrink-0 text-right break-words",
          state === "em andamento"
            ? "text-warning-foreground font-medium"
            : "text-muted-foreground",
        )}
      >
        {passed && !EMPTY_PROOF.test(scenario.proof)
          ? scenario.proof.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
          : state}
      </span>
    </li>
  );
}

function SpecTree({ snapshot }: { snapshot: SpecSnapshot }) {
  const gt = useGT();
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const relevant =
    snapshot.modules.find((module) =>
      module.scenarios?.some((scenario) => scenario.state === "em andamento"),
    ) ??
    snapshot.modules.find(
      (module) => module.progress !== null && module.progress.passed < module.progress.total,
    );
  const isOpen = (key: string) => (key === relevant?.key) !== toggled.has(key);
  const missing = snapshot.project?.requirementsWithoutScenario ?? 0;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <div>
        <div className="flex items-center justify-between gap-2 font-medium">
          <span>{gt`Spec ${{ done: snapshot.total.passed }}/${{ total: snapshot.total.total }}`}</span>
          <ProgressBar progress={snapshot.total} />
        </div>
        <div className="text-muted-foreground text-xs">
          {gt`project spec → modules → acceptance scenarios`}
        </div>
        {missing > 0 ? (
          <div className="text-warning-foreground text-xs">
            {gt`${{ count: missing }} requirements without a scenario`}
          </div>
        ) : null}
      </div>
      <ul className="flex max-h-96 flex-col overflow-y-auto">
        {snapshot.modules.map((module) => {
          const open = module.scenarios !== null && isOpen(module.key);
          return (
            <li key={module.key}>
              <button
                type="button"
                disabled={module.scenarios === null}
                aria-expanded={module.scenarios === null ? undefined : open}
                className="hover:bg-accent flex w-full items-center gap-2 rounded-md px-1 py-1 text-left disabled:hover:bg-transparent"
                onClick={() =>
                  setToggled((current) => {
                    const next = new Set(current);
                    if (!next.delete(module.key)) next.add(module.key);
                    return next;
                  })
                }
              >
                <ChevronRightIcon
                  aria-hidden
                  className={cn(
                    "text-muted-foreground size-3 shrink-0",
                    module.scenarios === null && "invisible",
                    open && "rotate-90",
                  )}
                />
                <ModuleStatusIcon progress={module.progress} />
                <span className="min-w-0 flex-1 truncate">{module.name}</span>
                <ProgressBar progress={module.progress ?? { passed: 0, total: 0 }} />
                <span className="text-muted-foreground w-9 shrink-0 text-right text-xs tabular-nums">
                  {module.progress ? `${module.progress.passed}/${module.progress.total}` : "0/0"}
                </span>
              </button>
              {open && module.scenarios ? (
                <ul className="mb-1 ml-6 flex flex-col border-l pl-2">
                  {module.scenarios.map((scenario) => (
                    <ScenarioRow key={scenario.id} scenario={scenario} />
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export const SpecCoverageChip = memo(function SpecCoverageChip({
  environmentId,
  cwd,
}: {
  environmentId: EnvironmentId;
  cwd: string | null;
}) {
  const gt = useGT();
  const snapshot = useSpecSnapshot(environmentId, cwd);
  if (snapshot === null) return null;
  const label = gt`Spec ${{ done: snapshot.total.passed }}/${{ total: snapshot.total.total }}`;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="text-muted-foreground hover:bg-accent hover:text-foreground inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2 text-xs tabular-nums"
          />
        }
        aria-label={label}
      >
        <ProgressRing progress={snapshot.total} />
        {label}
      </PopoverTrigger>
      <PopoverPopup align="start" width="lg">
        <SpecTree snapshot={snapshot} />
      </PopoverPopup>
    </Popover>
  );
});
