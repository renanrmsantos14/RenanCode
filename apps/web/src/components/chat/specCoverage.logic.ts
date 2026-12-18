export type SpecScenarioState =
  | "pendente"
  | "em andamento"
  | "passou"
  | "passou (local)"
  | "falhou"
  | "não provado"
  | "retirado";

export interface SpecScenario {
  readonly id: string;
  readonly text: string;
  readonly state: SpecScenarioState;
  readonly proof: string;
}

export interface SpecProgress {
  readonly passed: number;
  readonly total: number;
}

export interface ProjectModule {
  readonly name: string;
  /** Workspace-relative path of the module's spec, or null when it has none yet. */
  readonly specPath: string | null;
}

export interface ProjectSpec {
  readonly modules: ReadonlyArray<ProjectModule>;
  readonly requirementsWithoutScenario: number;
}

const STATE_BY_KEY: ReadonlyMap<string, SpecScenarioState> = new Map(
  (
    [
      "pendente",
      "em andamento",
      "passou",
      "passou (local)",
      "falhou",
      "não provado",
      "retirado",
    ] as const
  ).map((state) => [normalizeKey(state), state]),
);

function normalizeKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[`*_]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function splitRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|")) return null;
  const cells = trimmed
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replace(/\\\|/g, "|").trim());
  return cells;
}

const SCENARIO_ID = /^[a-z]{0,3}\d+[a-z]?$/i;
const SCENARIO_ITEM = /^(?:[-*]\s+)?([a-z]{0,3}\d+[a-z]?)[.):]\s+(.*\S)/i;
const WRAPPED_LINE = /^\s+(?=\S)(?![-*+]\s|\d+[.)]\s)/;

/**
 * Reads the scenario table with an `Estado` column. Specs written before that template list their
 * scenarios under a "Cenários" heading with no state, so nothing there is proven yet.
 */
export function parseSpecScenarios(markdown: string): SpecScenario[] {
  const tracked: SpecScenario[] = [];
  const untracked: SpecScenario[] = [];
  let sectionLevel = 0;
  let header: string[] | null = null;
  let openItem: { id: string; text: string; state: "não provado"; proof: string } | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1]?.length ?? 0;
      if (sectionLevel === 0 || level <= sectionLevel) {
        sectionLevel = /^cenarios\b/.test(normalizeKey(heading[2] ?? "")) ? level : 0;
      }
    }
    const cells = splitRow(line);
    if (!cells) {
      header = null;
      if (openItem && WRAPPED_LINE.test(line)) {
        openItem.text += ` ${line.trim()}`;
        continue;
      }
      const item = sectionLevel > 0 ? SCENARIO_ITEM.exec(line) : null;
      openItem = item ? { id: item[1]!, text: item[2]!, state: "não provado", proof: "" } : null;
      if (openItem) untracked.push(openItem);
      continue;
    }
    openItem = null;
    header ??= cells.map(normalizeKey);
    if (cells.length < 2) continue;
    const stateAt = Math.max(2, header.indexOf("estado"));
    const id = cells[0] ?? "";
    const proof = cells[stateAt + 1] ?? "";
    const state = STATE_BY_KEY.get(normalizeKey(cells[stateAt] ?? ""));
    if (state && id.length > 0 && !/^[-: ]+$/.test(id)) {
      const text = cells.slice(1, stateAt).filter(Boolean).join(" → ");
      tracked.push({ id, text, state, proof });
    } else if (sectionLevel > 0 && !header.includes("estado") && SCENARIO_ID.test(id)) {
      untracked.push({
        id,
        text: cells.slice(1).filter(Boolean).join(" → "),
        state: "não provado",
        proof: "",
      });
    }
  }
  return tracked.length > 0 ? tracked : untracked;
}

/**
 * The spec a thread works on: the feature folder most of its changes touched. A turn that merges
 * the base branch also touches other features, which is why one touch is not enough to win.
 */
export function threadSpecPath(
  changes: ReadonlyArray<{ readonly files: ReadonlyArray<{ readonly path: string }> }>,
): string | null {
  const changesByFeature = new Map<string, number>();
  let best: string | null = null;
  for (const change of changes) {
    const features = new Set(
      change.files.flatMap((file) => /^docs\/features\/([^/]+)\//.exec(file.path)?.[1] ?? []),
    );
    for (const feature of features) {
      const count = (changesByFeature.get(feature) ?? 0) + 1;
      changesByFeature.set(feature, count);
      if (best === null || count > (changesByFeature.get(best) ?? 0)) best = feature;
    }
  }
  return best === null ? null : `docs/features/${best}/spec.md`;
}

/** Coverage is `passou` over every scenario not `retirado`; `passou (local)` does not count. */
export function specProgress(scenarios: ReadonlyArray<SpecScenario>): SpecProgress {
  let passed = 0;
  let total = 0;
  for (const scenario of scenarios) {
    if (scenario.state === "retirado") continue;
    total += 1;
    if (scenario.state === "passou") passed += 1;
  }
  return { passed, total };
}

export function sumProgress(items: ReadonlyArray<SpecProgress>): SpecProgress {
  return items.reduce(
    (sum, item) => ({ passed: sum.passed + item.passed, total: sum.total + item.total }),
    { passed: 0, total: 0 },
  );
}

export function specTitle(markdown: string, fallback: string): string {
  const heading = /^#\s+(?:Spec\s*[·\-:]\s*)?(.+)$/im.exec(markdown)?.[1]?.trim();
  return heading && heading.length > 0 ? heading : fallback;
}

function resolveDocsPath(target: string): string | null {
  const path = target.trim().replace(/^\.\//, "");
  if (!/\.md$/i.test(path) || path.includes("..") || path.startsWith("/")) return null;
  return path.startsWith("docs/") ? path : `docs/${path}`;
}

export function parseProjectSpec(markdown: string): ProjectSpec {
  const modules: ProjectModule[] = [];
  let requirementsWithoutScenario = 0;
  let inRequirements = false;
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      inRequirements = /^requisitos/.test(normalizeKey(heading[1] ?? ""));
      continue;
    }
    if (inRequirements) {
      const item = /^\s*[-*]\s+(.*\S)/.exec(line)?.[1];
      if (item && !/^<.*>$/.test(item)) requirementsWithoutScenario += 1;
      continue;
    }
    const cells = splitRow(line);
    if (!cells || cells.length < 3) continue;
    const [index = "", name = "", spec = ""] = cells;
    if (!/^\d+$/.test(index) || name.length === 0) continue;
    const link = /\]\(([^)\s]+)\)/.exec(spec)?.[1];
    modules.push({ name, specPath: link ? resolveDocsPath(link) : null });
  }
  return { modules, requirementsWithoutScenario };
}
