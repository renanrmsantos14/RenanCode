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
  /** IDs of the requirements this scenario proves, upper-cased; empty in specs without REQs. */
  readonly requirements: ReadonlyArray<string>;
}

export interface SpecRequirement {
  readonly id: string;
  readonly text: string;
  readonly scenarios: ReadonlyArray<SpecScenario>;
  /**
   * `passou` once every scenario of it that was not retired passed, `retirado` when all of them
   * were retired (it leaves the total). One with no scenario stays `pendente`.
   */
  readonly state: SpecScenarioState;
}

export interface SpecCoverage {
  readonly scenarios: ReadonlyArray<SpecScenario>;
  /** Empty when the spec predates REQs; each scenario then counts as one requirement. */
  readonly requirements: ReadonlyArray<SpecRequirement>;
  /** Scenarios of a spec with REQs that point at no known requirement; they count for nothing. */
  readonly unlinked: ReadonlyArray<SpecScenario>;
  readonly progress: SpecProgress;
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
const REQUIREMENT_ID = /^[a-z]{0,3}-?\d+[a-z]?$/i;
const REQUIREMENT_COLUMN = /^(?:reqs?|requisitos?)$/;
const WRAPPED_LINE = /^\s+(?=\S)(?![-*+]\s|\d+[.)]\s)/;

function requirementId(value: string): string | null {
  const id = value.replace(/[`*_]/g, "").trim();
  return REQUIREMENT_ID.test(id) ? id.toUpperCase() : null;
}

/** Tells, line by line, whether the text is inside a section whose heading matches `title`. */
function sectionTracker(title: RegExp): (line: string) => boolean {
  let sectionLevel = 0;
  return (line) => {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const level = heading?.[1]?.length ?? 0;
    if (heading && (sectionLevel === 0 || level <= sectionLevel)) {
      const name = normalizeKey(heading[2] ?? "").replace(/^[\d.]+\)?\s+/, "");
      sectionLevel = title.test(name) ? level : 0;
    }
    return sectionLevel > 0;
  };
}

/**
 * Reads the scenario table with an `Estado` column. Specs written before that template list their
 * scenarios under a "Cenários" heading with no state, so nothing there is proven yet.
 */
export function parseSpecScenarios(markdown: string): SpecScenario[] {
  const tracked: SpecScenario[] = [];
  const untracked: SpecScenario[] = [];
  const inSection = sectionTracker(/^cenarios\b/);
  let columns: { header: string[]; stateAt: number; requirementAt: number } | null = null;
  let openItem: (SpecScenario & { text: string }) | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const scenarioSection = inSection(line);
    const cells = splitRow(line);
    if (!cells) {
      columns = null;
      if (openItem && WRAPPED_LINE.test(line)) {
        openItem.text += ` ${line.trim()}`;
        continue;
      }
      const item = scenarioSection ? SCENARIO_ITEM.exec(line) : null;
      openItem = item
        ? { id: item[1]!, text: item[2]!, state: "não provado", proof: "", requirements: [] }
        : null;
      if (openItem) untracked.push(openItem);
      continue;
    }
    openItem = null;
    if (!columns) {
      const header = cells.map(normalizeKey);
      const stateAt = Math.max(2, header.indexOf("estado"));
      const requirementAt = header.findIndex(
        (key, index) => index > 0 && index !== stateAt && REQUIREMENT_COLUMN.test(key),
      );
      columns = { header, stateAt, requirementAt };
    }
    if (cells.length < 2) continue;
    const { header, stateAt, requirementAt } = columns;
    const id = cells[0] ?? "";
    const proof = cells[requirementAt === stateAt + 1 ? stateAt + 2 : stateAt + 1] ?? "";
    const state = STATE_BY_KEY.get(normalizeKey(cells[stateAt] ?? ""));
    if (state && id.length > 0 && !/^[-: ]+$/.test(id)) {
      const text = cells
        .slice(1, stateAt)
        .filter((cell, index) => cell.length > 0 && index + 1 !== requirementAt)
        .join(" → ");
      const requirements = (cells[requirementAt] ?? "")
        .split(/[,;/+\s]+/)
        .flatMap((reference) => requirementId(reference) ?? []);
      tracked.push({ id, text, state, proof, requirements });
    } else if (scenarioSection && !header.includes("estado") && SCENARIO_ID.test(id)) {
      untracked.push({
        id,
        text: cells.slice(1).filter(Boolean).join(" → "),
        state: "não provado",
        proof: "",
        requirements: [],
      });
    }
  }
  return tracked.length > 0 ? tracked : untracked;
}

function parseSpecRequirements(markdown: string): Array<Pick<SpecRequirement, "id" | "text">> {
  const requirements = new Map<string, string>();
  const inSection = sectionTracker(/^(?:requisitos|reqs)\b/);
  // A "Cenários" heading nested under the requirements one holds scenarios, not REQs.
  let inScenarios = sectionTracker(/^cenarios\b/);
  for (const line of markdown.split(/\r?\n/)) {
    if (!inSection(line)) {
      inScenarios = sectionTracker(/^cenarios\b/);
      continue;
    }
    const cells = inScenarios(line) ? null : splitRow(line);
    const id = requirementId(cells?.[0] ?? "");
    if (!cells || !id || requirements.has(id)) continue;
    requirements.set(id, cells.slice(1).filter(Boolean).join(" → "));
  }
  return Array.from(requirements, ([id, text]) => ({ id, text }));
}

function requirementState(scenarios: ReadonlyArray<SpecScenario>): SpecScenarioState {
  const states = new Set(scenarios.map((scenario) => scenario.state));
  const retired = states.delete("retirado");
  if (states.size === 0) return retired ? "retirado" : "pendente";
  if (states.size === 1 && states.has("passou")) return "passou";
  if (states.has("falhou")) return "falhou";
  if (states.has("em andamento") || states.has("passou") || states.has("passou (local)")) {
    return "em andamento";
  }
  return states.has("não provado") ? "não provado" : "pendente";
}

/**
 * Coverage counts requirements (what the client asked for), not scenarios: a requirement is met
 * once every scenario that proves it passed, and one nobody wrote a scenario for stays open.
 * A spec whose scenarios point at no listed requirement predates REQs and counts scenarios.
 */
export function specCoverage(markdown: string): SpecCoverage {
  const scenarios = parseSpecScenarios(markdown);
  const listed = parseSpecRequirements(markdown);
  const known = new Set(listed.map((requirement) => requirement.id));
  const linked = (scenario: SpecScenario) => scenario.requirements.some((id) => known.has(id));
  if (listed.length === 0 || (scenarios.length > 0 && !scenarios.some(linked))) {
    return { scenarios, requirements: [], unlinked: [], progress: specProgress(scenarios) };
  }
  const requirements = listed.map((requirement): SpecRequirement => {
    const own = scenarios.filter((scenario) => scenario.requirements.includes(requirement.id));
    return { ...requirement, scenarios: own, state: requirementState(own) };
  });
  return {
    scenarios,
    requirements,
    unlinked: scenarios.filter((scenario) => scenario.state !== "retirado" && !linked(scenario)),
    progress: specProgress(requirements),
  };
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
export function specProgress(
  items: ReadonlyArray<{ readonly state: SpecScenarioState }>,
): SpecProgress {
  let passed = 0;
  let total = 0;
  for (const item of items) {
    if (item.state === "retirado") continue;
    total += 1;
    if (item.state === "passou") passed += 1;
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
