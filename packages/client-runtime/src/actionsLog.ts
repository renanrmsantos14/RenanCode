export type ActionsLogLevel = "plain" | "error" | "warning" | "notice" | "debug" | "command";

export interface ActionsLogLine {
  /** 1-based position in the step's log. */
  readonly number: number;
  readonly text: string;
  readonly level: ActionsLogLevel;
  /** Index into the groups of the parse, for a line inside a `##[group]`; null outside one. */
  readonly group: number | null;
}

export interface ActionsLogGroup {
  readonly index: number;
  readonly title: string;
  /** The header line's number. */
  readonly number: number;
  readonly lineCount: number;
}

export interface ActionsLogParse {
  /** Every line except the `##[group]` headers and `##[endgroup]` markers. */
  readonly lines: ReadonlyArray<ActionsLogLine>;
  readonly groups: ReadonlyArray<ActionsLogGroup>;
}

const PREFIXES = [
  ["##[error]", "error"],
  ["##[warning]", "warning"],
  ["##[notice]", "notice"],
  ["##[debug]", "debug"],
  ["[command]", "command"],
] as const satisfies ReadonlyArray<readonly [string, ActionsLogLevel]>;

const ANSI_ESCAPE = new RegExp(String.raw`\u001b\[[0-9;]*[A-Za-z]`, "g");

/**
 * Splits a step's log lines into display lines and collapsible groups. `##[group]X` opens a
 * group that runs to `##[endgroup]` (or the end); the header and the marker are not lines.
 * Level prefixes are removed from the text.
 */
export function parseActionsLog(rawLines: ReadonlyArray<string>): ActionsLogParse {
  const lines: Array<ActionsLogLine> = [];
  const groups: Array<{ index: number; title: string; number: number; lineCount: number }> = [];
  let open: number | null = null;
  rawLines.forEach((withEscapes, position) => {
    const raw = withEscapes.replace(ANSI_ESCAPE, "");
    const number = position + 1;
    if (raw.startsWith("##[group]")) {
      const index = groups.length;
      groups.push({ index, title: raw.slice("##[group]".length), number, lineCount: 0 });
      open = index;
      return;
    }
    if (raw.startsWith("##[endgroup]")) {
      open = null;
      return;
    }
    let level: ActionsLogLevel = "plain";
    let text = raw;
    for (const [prefix, prefixLevel] of PREFIXES) {
      if (raw.startsWith(prefix)) {
        level = prefixLevel;
        text = raw.slice(prefix.length);
        break;
      }
    }
    lines.push({ number, text, level, group: open });
    if (open !== null) {
      const group = groups[open];
      if (group !== undefined) group.lineCount += 1;
    }
  });
  return { lines, groups };
}

/** Indexes (into `lines`) of the lines containing `query`, case-insensitively. */
export function findActionsLogMatches(
  lines: ReadonlyArray<Pick<ActionsLogLine, "text">>,
  query: string,
): ReadonlyArray<number> {
  const needle = query.toLowerCase();
  if (needle === "") return [];
  return lines.flatMap((line, index) => (line.text.toLowerCase().includes(needle) ? [index] : []));
}

export type ActionsLogRow =
  | { readonly kind: "group"; readonly group: ActionsLogGroup }
  | { readonly kind: "line"; readonly lineIndex: number };

/** Lines and group headers in log order, for rendering. */
export function buildActionsLogRows(parse: ActionsLogParse): ReadonlyArray<ActionsLogRow> {
  const rows: Array<ActionsLogRow> = [];
  let next = 0;
  parse.lines.forEach((line, lineIndex) => {
    for (let group = parse.groups[next]; group !== undefined && group.number < line.number;) {
      rows.push({ kind: "group", group });
      next += 1;
      group = parse.groups[next];
    }
    rows.push({ kind: "line", lineIndex });
  });
  for (const group of parse.groups.slice(next)) rows.push({ kind: "group", group });
  return rows;
}
