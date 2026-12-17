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

export function parseSpecScenarios(markdown: string): SpecScenario[] {
  const scenarios: SpecScenario[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const cells = splitRow(line);
    if (!cells || cells.length < 3) continue;
    const [id = "", text = "", rawState = "", proof = ""] = cells;
    const state = STATE_BY_KEY.get(normalizeKey(rawState));
    if (!state || id.length === 0 || /^[-: ]+$/.test(id)) continue;
    scenarios.push({ id, text, state, proof });
  }
  return scenarios;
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
