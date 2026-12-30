import type { OrchestrationV2LocalSessionPlatform } from "@t3tools/contracts/orchestrationV2";

export const LOCAL_SESSION_FENCE = "t3-local-session";
export const LOCAL_SESSION_RESULT_PREFIX = "t3-local-session-result";

export interface LocalSessionRequestBlock {
  /** The block's `title`: one short sentence naming the work, shown as the card's heading. */
  readonly summary?: string;
  readonly task: string;
  readonly reason: string;
  readonly model?: string;
  readonly platform?: OrchestrationV2LocalSessionPlatform;
  /** The name of the one machine that may run it, whatever its system. */
  readonly machine?: string;
}

const FENCE_PATTERN = new RegExp(
  `(?:^|\\n)[ \\t]*\`\`\`${LOCAL_SESSION_FENCE}[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n[ \\t]*\`\`\``,
  "gu",
);
const OPEN_FENCE_PATTERN = new RegExp(
  `(?:^|\\n)[ \\t]*\`\`\`${LOCAL_SESSION_FENCE}[ \\t]*(?:\\r?\\n(?![\\s\\S]*\\n[ \\t]*\`\`\`)[\\s\\S]*)?$`,
  "u",
);
export const LOCAL_SESSION_RESULT_PATTERN = new RegExp(
  `^${LOCAL_SESSION_RESULT_PREFIX}[ \\t]+(\\S+)`,
  "u",
);

const nonEmptyString = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

const PLATFORM_ALIASES: Readonly<Record<string, OrchestrationV2LocalSessionPlatform>> = {
  windows: "windows",
  win: "windows",
  darwin: "darwin",
  mac: "darwin",
  macos: "darwin",
  osx: "darwin",
  linux: "linux",
};

/** The OS a block names, `null` when it names none, `undefined` when it names an unknown one. */
const requestedPlatform = (value: unknown) => {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const name = value.trim().toLowerCase();
  return Object.hasOwn(PLATFORM_ALIASES, name) ? PLATFORM_ALIASES[name] : undefined;
};

function parseBlockBody(body: string): LocalSessionRequestBlock | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const task = nonEmptyString(record.task);
  const reason = nonEmptyString(record.reason);
  if (task === undefined || reason === undefined) return undefined;
  const machine = nonEmptyString(record.machine);
  // The machine's name settles the system, so its platform is not even read.
  const platform = machine === undefined ? requestedPlatform(record.platform) : null;
  if (platform === undefined) return undefined;
  const model = nonEmptyString(record.model);
  const summary = nonEmptyString(record.title);
  return {
    ...(summary === undefined ? {} : { summary }),
    task,
    reason,
    ...(model === undefined ? {} : { model }),
    ...(platform === null ? {} : { platform }),
    ...(machine === undefined ? {} : { machine }),
  };
}

/** Whether a request that may name one machine can go to the machine with this label. */
export const localSessionMachineMatches = (machine: string | undefined, label: string) =>
  machine === undefined || machine.toLowerCase() === label.trim().toLowerCase();

/** The first valid ```t3-local-session block in an assistant message; anything malformed is no request. */
export function parseLocalSessionRequest(text: string): LocalSessionRequestBlock | undefined {
  for (const match of text.matchAll(FENCE_PATTERN)) {
    const block = parseBlockBody(match[1] ?? "");
    if (block !== undefined) return block;
  }
  return undefined;
}

/**
 * An assistant message without the request blocks its card already shows. A malformed block makes
 * no card, so it stays readable; one still streaming is held back until it proves malformed.
 */
export function withoutLocalSessionRequest(text: string, streaming = false): string {
  if (!text.includes(`\`\`\`${LOCAL_SESSION_FENCE}`)) return text;
  const stripped = text.replace(FENCE_PATTERN, (block, body: string) =>
    parseBlockBody(body) === undefined ? block : "",
  );
  const shown = streaming ? stripped.replace(OPEN_FENCE_PATTERN, "") : stripped;
  return shown === text ? text : shown.trimEnd();
}

/**
 * What a `t3-local-session-result <id> ...` message is to a reader: a status its card already
 * shows, or the local session's answer.
 */
export function readLocalSessionReply(
  text: string,
): { readonly kind: "status" } | { readonly kind: "result"; readonly text: string } | undefined {
  const trimmed = text.trimStart();
  const match = LOCAL_SESSION_RESULT_PATTERN.exec(trimmed);
  if (match === null) return undefined;
  const newline = trimmed.indexOf("\n");
  const firstLine = newline === -1 ? trimmed : trimmed.slice(0, newline);
  const body = newline === -1 ? "" : trimmed.slice(newline + 1).trim();
  return firstLine.slice(match[0].length).trim() !== "" || body === ""
    ? { kind: "status" }
    : { kind: "result", text: body };
}
