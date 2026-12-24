import type { WasteReceiptRules } from "@t3tools/contracts/settings";

import type { ThreadStructureTurnItem } from "../state/models.ts";

import { commandDisplayText, commandProgramName } from "./commandLabel.ts";

/** Where one turn spent tokens for nothing, and why. */
export type WasteFinding =
  | { readonly kind: "repeated-read"; readonly target: string; readonly count: number }
  | {
      readonly kind: "large-output";
      readonly target: string;
      readonly bytes: number;
      readonly filtered: boolean;
    }
  | { readonly kind: "heavy-model-subagent"; readonly model: string; readonly subagent: string }
  | { readonly kind: "heavy-model-search"; readonly model: string; readonly tools: number };

const READ_TOOLS = new Set(["read", "read_file", "readfile", "view"]);
const SEARCH_TOOLS = new Set(["grep", "glob", "ls", "search", "find", "list_dir"]);
const SUBAGENT_TOOLS = new Set(["agent", "task"]);
const EDIT_TOOLS = new Set(["edit", "write", "multiedit", "notebookedit"]);
const READ_PROGRAMS = new Set(["cat", "head", "tail", "sed", "nl", "bat", "less"]);
const SEARCH_PROGRAMS = new Set(["rg", "grep", "find", "fd", "ls", "tree", "wc"]);
// A pipe into one of these, or a quiet flag, already trims what the model reads.
const OUTPUT_FILTER = /\|\s*(?:head|tail|rg|grep|wc|jq|cut|sort|uniq)\b|\s(?:-q|--quiet)\b/u;

function inputField(input: unknown, keys: ReadonlyArray<string>): unknown {
  if (typeof input !== "object" || input === null) return undefined;
  for (const key of keys) {
    const value = (input as Record<string, unknown>)[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function inputString(input: unknown, keys: ReadonlyArray<string>): string | undefined {
  const value = inputField(input, keys);
  return typeof value === "string" ? value : undefined;
}

function toolName(item: Extract<ThreadStructureTurnItem, { type: "dynamic_tool" }>): string {
  return (item.toolName ?? "").toLowerCase();
}

function editedPath(item: ThreadStructureTurnItem): string | undefined {
  if (item.type === "file_change") return item.fileName;
  if (item.type === "dynamic_tool" && EDIT_TOOLS.has(toolName(item))) {
    return inputString(item.input, ["file_path", "path", "filePath", "notebook_path"]);
  }
  return undefined;
}

// Providers report the edited file relative to the workspace and the read path absolute, or vice versa.
function samePath(a: string, b: string): boolean {
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

function readKey(
  item: ThreadStructureTurnItem,
): { key: string; target: string; file: string | null } | null {
  if (item.type === "dynamic_tool" && READ_TOOLS.has(toolName(item))) {
    const path = inputString(item.input, ["file_path", "path", "filePath"]);
    if (path === undefined) return null;
    const range = [inputField(item.input, ["offset"]), inputField(item.input, ["limit"])];
    return { key: `read:${path}:${range.join(":")}`, target: path, file: path };
  }
  if (item.type === "command_execution") {
    const program = commandProgramName(item.input);
    if (program === null || !READ_PROGRAMS.has(program)) return null;
    const command = commandDisplayText(item.input).trim();
    return { key: `command:${command}`, target: command, file: null };
  }
  return null;
}

function isReadOrSearch(item: ThreadStructureTurnItem): boolean {
  switch (item.type) {
    case "file_search":
    case "web_search":
      return true;
    case "dynamic_tool": {
      const name = toolName(item);
      return READ_TOOLS.has(name) || SEARCH_TOOLS.has(name);
    }
    case "command_execution": {
      const program = commandProgramName(item.input);
      return program !== null && (READ_PROGRAMS.has(program) || SEARCH_PROGRAMS.has(program));
    }
    default:
      return false;
  }
}

function isToolCall(item: ThreadStructureTurnItem): boolean {
  return (
    item.type === "dynamic_tool" ||
    item.type === "command_execution" ||
    item.type === "file_search" ||
    item.type === "web_search" ||
    item.type === "file_change" ||
    item.type === "subagent"
  );
}

function largeOutput(item: ThreadStructureTurnItem, minBytes: number): WasteFinding | null {
  if (item.type !== "command_execution" && item.type !== "dynamic_tool") return null;
  const bytes = item.outputBytes ?? 0;
  if (bytes < minBytes) return null;
  if (item.type === "command_execution") {
    const command = commandDisplayText(item.input).trim();
    return { kind: "large-output", target: command, bytes, filtered: OUTPUT_FILTER.test(command) };
  }
  // Images cost what the provider charges per picture, not their encoded size.
  if (item.viewedImagePath !== undefined || item.outputHasImage === true) return null;
  const path = inputString(item.input, ["file_path", "path", "filePath"]);
  const ranged = inputField(item.input, ["offset", "limit", "head_limit"]) !== undefined;
  return {
    kind: "large-output",
    target: path === undefined ? (item.toolName ?? "tool") : `${item.toolName ?? "tool"} ${path}`,
    bytes,
    filtered: ranged,
  };
}

/** Identical findings collapse into one line, so this also serves as a stable list key. */
export function wasteFindingKey(finding: WasteFinding): string {
  return JSON.stringify(finding);
}

function heavyModel(model: string | null | undefined, rules: WasteReceiptRules): boolean {
  if (!model) return false;
  const lower = model.toLowerCase();
  return rules.heavyModels.some((fragment) => lower.includes(fragment.toLowerCase()));
}

/**
 * Flags one turn's tool calls that spent tokens without need: the same file and range read again,
 * large output read whole, and a costly model doing only reads and searches.
 */
export function deriveWasteReceipt(input: {
  readonly items: ReadonlyArray<ThreadStructureTurnItem>;
  readonly model: string | null;
  readonly rules: WasteReceiptRules;
}): ReadonlyArray<WasteFinding> {
  const { items, model, rules } = input;
  if (!rules.enabled) return [];

  const findings: WasteFinding[] = [];
  // A read after an edit is fresh, so an edit restarts the count and keeps the worst streak.
  const reads = new Map<
    string,
    { target: string; file: string | null; count: number; worst: number }
  >();
  const searchSubagents = new Set(rules.searchSubagents.map((name) => name.toLowerCase()));
  let tools = 0;
  let searchOnly = true;

  for (const item of items) {
    const edited = editedPath(item);
    if (edited !== undefined) {
      for (const entry of reads.values()) {
        if (entry.file !== null && samePath(entry.file, edited)) {
          entry.worst = Math.max(entry.worst, entry.count);
          entry.count = 0;
        }
      }
    }
    if (!isToolCall(item)) continue;
    tools += 1;
    if (!isReadOrSearch(item)) searchOnly = false;

    const read = readKey(item);
    if (read !== null) {
      const entry = reads.get(read.key) ?? {
        target: read.target,
        file: read.file,
        count: 0,
        worst: 0,
      };
      entry.count += 1;
      reads.set(read.key, entry);
    }

    const output = largeOutput(item, rules.largeOutputKb * 1024);
    if (output !== null) findings.push(output);

    if (item.type === "dynamic_tool" && SUBAGENT_TOOLS.has(toolName(item))) {
      const subagent = inputString(item.input, ["subagent_type", "subagentType"]);
      const subagentModel = inputString(item.input, ["model"]) ?? model;
      if (
        subagent !== undefined &&
        searchSubagents.has(subagent.toLowerCase()) &&
        heavyModel(subagentModel, rules)
      ) {
        findings.push({ kind: "heavy-model-subagent", model: subagentModel ?? "", subagent });
      }
    }
  }

  for (const { target, count: last, worst } of reads.values()) {
    const count = Math.max(worst, last);
    if (count >= rules.repeatedReads) findings.push({ kind: "repeated-read", target, count });
  }
  if (searchOnly && tools >= rules.searchOnlyTools && heavyModel(model, rules)) {
    findings.push({ kind: "heavy-model-search", model: model ?? "", tools });
  }
  return [...new Map(findings.map((finding) => [wasteFindingKey(finding), finding])).values()];
}
