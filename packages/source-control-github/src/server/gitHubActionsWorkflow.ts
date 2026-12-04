import type { ActionsGraphState, ActionsStatus } from "@t3tools/contracts";
import { parse as parseYaml } from "yaml";

/** GitHub reports `status` and, once completed, `conclusion`; clients see one literal. */
export function normalizeActionsStatus(
  status: string | null | undefined,
  conclusion: string | null | undefined,
): ActionsStatus {
  switch (status) {
    case "in_progress":
      return "in_progress";
    case "waiting":
      return "waiting";
    case "queued":
    case "requested":
    case "pending":
      return "queued";
    case "completed":
      break;
    default:
      return "neutral";
  }
  switch (conclusion) {
    case "success":
      return "success";
    case "failure":
    case "timed_out":
    case "startup_failure":
      return "failure";
    case "cancelled":
      return "cancelled";
    case "skipped":
      return "skipped";
    default:
      return "neutral";
  }
}

export interface WorkflowJobInput {
  readonly id: number;
  readonly name: string;
}

export interface WorkflowJobPlacement {
  readonly id: number;
  readonly key: string | null;
  readonly matrixGroup: string | null;
  readonly needs: ReadonlyArray<string>;
}

interface JobDefinition {
  readonly key: string;
  readonly name: string | null;
  readonly needs: ReadonlyArray<string>;
  readonly isMatrix: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const EXPRESSION = /\$\{\{.*?\}\}/g;

const needsOf = (value: unknown): ReadonlyArray<string> =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === "string")
      : [];

function readDefinitions(yamlText: string): ReadonlyArray<JobDefinition> | null {
  let document: unknown;
  try {
    document = parseYaml(yamlText);
  } catch {
    return null;
  }
  if (!isRecord(document) || !isRecord(document.jobs)) return null;
  return Object.entries(document.jobs).map(([key, value]) => {
    const job = isRecord(value) ? value : {};
    return {
      key,
      name: typeof job.name === "string" ? job.name : null,
      needs: needsOf(job.needs),
      isMatrix: isRecord(job.strategy) && job.strategy.matrix !== undefined,
    };
  });
}

/** A name with `${{ }}` expressions matches any text in their place. */
function nameMatcher(name: string): RegExp {
  const parts = name.split(EXPRESSION).map(escapeRegExp);
  return new RegExp(`^${parts.join(".+")}$`);
}

// A matrix instance is `Name (a, b)` or `Name 1/2`; a reusable workflow's job is `Name / inner`.
const instanceSuffix = "(?: \\(.+\\)| \\d+\\/\\d+| \\/ .+)";

function findDefinition(
  definitions: ReadonlyArray<JobDefinition>,
  jobName: string,
): JobDefinition | undefined {
  const literal = definitions.find(
    (definition) => definition.name === jobName && !jobName.includes("${{"),
  );
  if (literal !== undefined) return literal;
  const byKey = definitions.find((definition) => definition.key === jobName);
  if (byKey !== undefined) return byKey;
  let templated: { readonly definition: JobDefinition; readonly length: number } | undefined;
  for (const definition of definitions) {
    if (definition.name === null || !definition.name.includes("${{")) continue;
    const length = definition.name.split(EXPRESSION).join("").trim().length;
    if (length === 0 || !nameMatcher(definition.name).test(jobName)) continue;
    if (templated === undefined || length > templated.length) templated = { definition, length };
  }
  if (templated !== undefined) return templated.definition;
  let best: { readonly definition: JobDefinition; readonly length: number } | undefined;
  for (const definition of definitions) {
    const labels = [definition.key, definition.name?.split(EXPRESSION)[0]?.trim()].filter(
      (label): label is string => label !== undefined && label.length > 0,
    );
    for (const label of labels) {
      if (
        new RegExp(`^${escapeRegExp(label)}${instanceSuffix}$`).test(jobName) &&
        (best === undefined || label.length > best.length)
      ) {
        best = { definition, length: label.length };
      }
    }
  }
  return best?.definition;
}

/**
 * Casts the API's jobs onto the workflow file's `jobs:` keys, which carry `needs`. The API
 * names a job by its `name`, or its key without one; a matrix adds ` (a, b)`, and a reusable
 * workflow's jobs are prefixed with the caller's. A job that matches nothing keeps a null key.
 * A file that cannot be read leaves the whole graph unresolved.
 */
export function resolveWorkflowGraph(
  yamlText: string,
  jobs: ReadonlyArray<WorkflowJobInput>,
): { readonly graph: ActionsGraphState; readonly jobs: ReadonlyArray<WorkflowJobPlacement> } {
  const definitions = readDefinitions(yamlText);
  if (definitions === null) {
    return {
      graph: "unresolved",
      jobs: jobs.map(({ id }) => ({ id, key: null, matrixGroup: null, needs: [] })),
    };
  }
  return {
    graph: "resolved",
    jobs: jobs.map(({ id, name }) => {
      const definition = findDefinition(definitions, name);
      return definition === undefined
        ? { id, key: null, matrixGroup: null, needs: [] }
        : {
            id,
            key: definition.key,
            matrixGroup: definition.isMatrix ? definition.key : null,
            needs: definition.needs,
          };
    }),
  };
}
