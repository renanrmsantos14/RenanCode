import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon, CircleDashedIcon, CircleDotIcon } from "lucide-react";
import { memo, useEffect, useEffectEvent, useState } from "react";
import { cn } from "~/lib/utils";
import { useThreadCheckpointSummaries } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { reviewEnvironment } from "../../state/review";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  parseProjectSpec,
  parseSpecScenarios,
  specProgress,
  specTitle,
  sumProgress,
  threadSpecPath,
  type ProjectSpec,
  type SpecProgress,
  type SpecScenario,
  type SpecScenarioState,
} from "./specCoverage.logic";

const MAX_SPECS = 50;
const REFETCH_MIN_INTERVAL_MS = 3_000;
const PROJECT_FILE = "docs/projeto.md";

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

// Kept per workspace and spec so reopening a thread shows the last answer while the re-read runs.
const snapshotCache = new Map<string, SpecSnapshot | null>();

function useSpecSnapshot(
  environmentId: EnvironmentId,
  cwd: string | null,
  turnsSpec: string | null,
  revision: string,
): SpecSnapshot | null {
  const readFile = useAtomQueryRunner(projectEnvironment.readFile, {
    reportFailure: false,
    reportDefect: false,
    refresh: true,
  });
  const readBranchDiff = useAtomQueryRunner(reviewEnvironment.diffPreview, {
    reportFailure: false,
    reportDefect: false,
    refresh: true,
  });
  const key = cwd === null ? null : `${environmentId}\u0000${cwd}\u0000${turnsSpec ?? ""}`;
  const [loaded, setLoaded] = useState<{ key: string; snapshot: SpecSnapshot | null } | null>(null);
  const load = useEffectEvent(async (isCurrent: () => boolean) => {
    if (key === null || cwd === null) return;
    let readFailed = false;
    const read = async (relativePath: string) => {
      const result = await readFile({
        environmentId,
        input: { cwd, relativePath, allowMissing: true },
      });
      if (result._tag !== "Success") readFailed = true;
      return result._tag === "Success" && result.value.exists !== false
        ? result.value.contents
        : null;
    };
    // Turns record their files only when they end, so a first turn still running has none.
    const readBranchSpec = async () => {
      const result = await readBranchDiff({
        environmentId,
        input: { cwd, metadataOnly: true },
      });
      if (result._tag !== "Success") {
        readFailed = true;
        return null;
      }
      return threadSpecPath(
        result.value.sources.flatMap((source) =>
          (source.files ?? []).map((file) => ({ files: [file] })),
        ),
      );
    };
    const threadSpec = turnsSpec ?? (await readBranchSpec());
    const projectMarkdown = await read(PROJECT_FILE);
    const project = projectMarkdown === null ? null : parseProjectSpec(projectMarkdown);
    const specPaths = [
      ...new Set([
        ...(threadSpec === null ? [] : [threadSpec]),
        ...(project?.modules.flatMap((module) => (module.specPath ? [module.specPath] : [])) ?? []),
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
    if (!isCurrent()) return;
    // A dropped connection is not a missing spec, so the last answer stays.
    if (readFailed && snapshotCache.get(key)) return;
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
    const total = sumProgress(
      modules.flatMap((module) => (module.progress ? [module.progress] : [])),
    );
    const snapshot = total.total > 0 ? { modules, project, total } : null;
    snapshotCache.set(key, snapshot);
    setLoaded({ key, snapshot });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the workspace's spec files over RPC when the thread changes, a turn ends, HEAD moves, the popover opens or the window regains focus (no polling)
  useEffect(() => {
    if (key === null) return;
    let lastRun = 0;
    let latestRun = 0;
    let active = true;
    const run = () => {
      const now = Date.now();
      if (now - lastRun < REFETCH_MIN_INTERVAL_MS) return;
      lastRun = now;
      latestRun += 1;
      const runId = latestRun;
      void load(() => active && runId === latestRun).catch(() => undefined);
    };
    run();
    const onVisible = () => {
      if (document.visibilityState === "visible") run();
    };
    window.addEventListener("focus", run);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      window.removeEventListener("focus", run);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A finished turn, a new HEAD or opening the popover re-reads the same spec.
  }, [key, revision]);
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

const OPEN_ORDER: ReadonlyArray<SpecScenarioState> = [
  "em andamento",
  "falhou",
  "não provado",
  "passou (local)",
  "pendente",
];
const DONE_STATE: SpecScenarioState = "passou";
const SUMMARY_ORDER: ReadonlyArray<SpecScenarioState> = [DONE_STATE, ...OPEN_ORDER];

function stateTone(state: SpecScenarioState): string {
  if (state === "passou") return "text-success-foreground";
  if (state === "falhou") return "text-destructive-foreground";
  if (state === "em andamento") return "text-warning-foreground";
  return "text-muted-foreground";
}

function proofText(proof: string): string | null {
  return EMPTY_PROOF.test(proof) ? null : proof.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
}

// Specs quote commands and field names in backticks; shown raw they bury the sentence.
function InlineText({ text }: { text: string }) {
  return text.split(/`([^`]+)`/).map((part, index) =>
    index % 2 === 1 ? (
      <code
        // oxlint-disable-next-line react/no-array-index-key -- the split of a fixed string never reorders
        key={index}
        className="bg-muted rounded box-decoration-clone px-1 py-px font-mono"
      >
        {part}
      </code>
    ) : (
      part
    ),
  );
}

function ScenarioRow({ scenario, done }: { scenario: SpecScenario; done?: boolean }) {
  const proof = proofText(scenario.proof);
  const retired = scenario.state === "retirado";
  return (
    <li className="flex gap-2.5 px-1 py-2 text-sm leading-snug">
      <span className="text-muted-foreground min-w-4 shrink-0 text-right tabular-nums">
        {scenario.id}
      </span>
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <div
          className={cn("text-pretty", done && "text-muted-foreground", retired && "line-through")}
        >
          <InlineText text={scenario.text} />
        </div>
        {proof ? (
          <div className="text-muted-foreground mt-0.5 text-xs">
            <InlineText text={proof} />
          </div>
        ) : null}
      </div>
    </li>
  );
}

const GROUP_HEADER = "flex w-full items-center gap-1.5 px-1 py-1 text-xs font-medium";

function StateLabel({ state, count }: { state: SpecScenarioState; count: number }) {
  return (
    <>
      <span aria-hidden className={cn("size-1.5 rounded-full bg-current", stateTone(state))} />
      <span className={cn("inline-block first-letter:uppercase", stateTone(state))}>{state}</span>
      <span className="text-muted-foreground font-normal tabular-nums">{count}</span>
    </>
  );
}

const SCENARIO_LIST = "divide-border/60 flex flex-col divide-y";

function ModuleScenarios({
  scenarios,
  nested,
}: {
  scenarios: ReadonlyArray<SpecScenario>;
  nested: boolean;
}) {
  const gt = useGT();
  const [showDone, setShowDone] = useState(false);
  const done = scenarios.filter(
    (scenario) => scenario.state === DONE_STATE || scenario.state === "retirado",
  );
  const passed = done.filter((scenario) => scenario.state === DONE_STATE).length;
  return (
    <div className={cn("flex flex-col gap-2", nested && "mb-2 ml-6")}>
      {OPEN_ORDER.map((state) => {
        const group = scenarios.filter((scenario) => scenario.state === state);
        return group.length === 0 ? null : (
          <section key={state}>
            <h4 className={GROUP_HEADER}>
              <StateLabel state={state} count={group.length} />
            </h4>
            <ol className={SCENARIO_LIST}>
              {group.map((scenario) => (
                <ScenarioRow key={`${scenario.id}:${scenario.text}`} scenario={scenario} />
              ))}
            </ol>
          </section>
        );
      })}
      {done.length > 0 ? (
        <section>
          <button
            type="button"
            aria-expanded={showDone}
            className={cn(GROUP_HEADER, "hover:bg-accent rounded-md")}
            onClick={() => setShowDone((current) => !current)}
          >
            <StateLabel state={DONE_STATE} count={passed} />
            <span className="text-muted-foreground ml-auto font-normal">
              {showDone ? gt`Hide` : gt`Show`}
            </span>
          </button>
          {showDone ? (
            <ol className={SCENARIO_LIST}>
              {done.map((scenario) => (
                <ScenarioRow key={`${scenario.id}:${scenario.text}`} scenario={scenario} done />
              ))}
            </ol>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function SpecTree({ snapshot }: { snapshot: SpecSnapshot }) {
  const gt = useGT();
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  // One spec needs no tree: its name is the title and its scenarios are the body.
  const [first] = snapshot.modules;
  const single = snapshot.modules.length === 1 && first?.scenarios ? first : null;
  const relevant =
    snapshot.modules.find((module) =>
      module.scenarios?.some((scenario) => scenario.state === "em andamento"),
    ) ??
    snapshot.modules.find(
      (module) => module.progress !== null && module.progress.passed < module.progress.total,
    );
  const isOpen = (key: string) => (key === relevant?.key) !== toggled.has(key);
  const missing = snapshot.project?.requirementsWithoutScenario ?? 0;
  const counts = new Map<SpecScenarioState, number>();
  for (const scenario of snapshot.modules.flatMap((module) => module.scenarios ?? [])) {
    counts.set(scenario.state, (counts.get(scenario.state) ?? 0) + 1);
  }
  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-col gap-1">
        <div className="flex items-start justify-between gap-3 font-medium">
          <span className="line-clamp-2 min-w-0 text-pretty">
            {single
              ? single.name
              : gt`Spec ${{ done: snapshot.total.passed }}/${{ total: snapshot.total.total }}`}
          </span>
          <span className="flex h-5 shrink-0 items-center gap-2">
            <ProgressBar progress={snapshot.total} />
            {single ? (
              <span className="text-muted-foreground text-xs font-normal tabular-nums">
                {snapshot.total.passed}/{snapshot.total.total}
              </span>
            ) : null}
          </span>
        </div>
        {single ? null : (
          <div className="flex flex-wrap gap-x-3 text-xs tabular-nums">
            {SUMMARY_ORDER.flatMap((state) => {
              const count = counts.get(state);
              return count
                ? [<span key={state} className={stateTone(state)}>{`${count} ${state}`}</span>]
                : [];
            })}
          </div>
        )}
        {missing > 0 ? (
          <div className="text-warning-foreground text-xs">
            {gt`${{ count: missing }} requirements without a scenario`}
          </div>
        ) : null}
      </div>
      {single?.scenarios ? (
        <div className="-mr-2 max-h-[min(32rem,70vh)] overflow-y-auto pr-2">
          <ModuleScenarios scenarios={single.scenarios} nested={false} />
        </div>
      ) : (
        <ul className="-mr-2 flex max-h-[min(32rem,70vh)] flex-col overflow-y-auto pr-2">
          {snapshot.modules.map((module) => {
            const open = module.scenarios !== null && isOpen(module.key);
            return (
              <li key={module.key}>
                <button
                  type="button"
                  disabled={module.scenarios === null}
                  aria-expanded={module.scenarios === null ? undefined : open}
                  className="hover:bg-accent flex w-full items-start gap-2 rounded-md px-1 py-1.5 text-left disabled:hover:bg-transparent"
                  onClick={() =>
                    setToggled((current) => {
                      const next = new Set(current);
                      if (!next.delete(module.key)) next.add(module.key);
                      return next;
                    })
                  }
                >
                  <span className="flex h-5 shrink-0 items-center gap-2">
                    <ChevronRightIcon
                      aria-hidden
                      className={cn(
                        "text-muted-foreground size-3 shrink-0",
                        module.scenarios === null && "invisible",
                        open && "rotate-90",
                      )}
                    />
                    <ModuleStatusIcon progress={module.progress} />
                  </span>
                  <span className="line-clamp-2 min-w-0 flex-1 text-pretty">{module.name}</span>
                  <span className="flex h-5 shrink-0 items-center gap-2">
                    <ProgressBar progress={module.progress ?? { passed: 0, total: 0 }} />
                    <span className="text-muted-foreground w-9 text-right text-xs tabular-nums">
                      {module.progress
                        ? `${module.progress.passed}/${module.progress.total}`
                        : "0/0"}
                    </span>
                  </span>
                </button>
                {open && module.scenarios ? (
                  <ModuleScenarios scenarios={module.scenarios} nested />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export const SpecCoverageChip = memo(function SpecCoverageChip({
  threadRef,
  cwd,
  headSha,
}: {
  threadRef: ScopedThreadRef;
  cwd: string | null;
  headSha: string | null;
}) {
  const gt = useGT();
  const turns = useThreadCheckpointSummaries(threadRef);
  const [openCount, setOpenCount] = useState(0);
  const snapshot = useSpecSnapshot(
    threadRef.environmentId,
    cwd,
    threadSpecPath(turns),
    `${turns.at(-1)?.checkpointRef ?? ""}:${headSha ?? ""}:${openCount}`,
  );
  if (snapshot === null) return null;
  const label = gt`Spec ${{ done: snapshot.total.passed }}/${{ total: snapshot.total.total }}`;
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) setOpenCount((count) => count + 1);
      }}
    >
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
      <PopoverPopup
        align="start"
        width="xl"
        // A mouse open would paint a focus ring on the first group nobody asked for.
        initialFocus={(openType) => openType === "keyboard"}
      >
        <SpecTree snapshot={snapshot} />
      </PopoverPopup>
    </Popover>
  );
});
