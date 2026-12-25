import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { hostPreviewMimeTypeFromExtension } from "@t3tools/shared/filePreview";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { isWithinRoot } from "../../../workspace/KnownWorkspaces.ts";

const FILE_READ_MAX_BYTES = 20 * 1024 * 1024;
/** Claude rejects images whose base64 tops 5 MB, and providers replay images on later turns. */
const FILE_READ_MAX_IMAGE_BASE64_BYTES = 5 * 1024 * 1024;
const FILE_READ_DEFAULT_LINES = 2000;
const FILE_READ_MAX_TEXT_CHARS = 200_000;

const SECRET_DIRECTORIES = new Set([
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  ".kube",
  ".docker",
  ".password-store",
  ".git",
]);
const SECRET_FILE_NAMES = new Set([
  ".netrc",
  ".envrc",
  ".dev.vars",
  ".credentials.json",
  "auth.json",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  "credentials",
  "credentials.json",
  "secrets.json",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
]);
const SECRET_EXTENSIONS = new Set([".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"]);

export interface FileReadRoots {
  /** Symlink-resolved roots any file inside may be read from. */
  readonly roots: ReadonlyArray<string>;
  /** Claude Code's per-user temp root; only its `scratchpad` folders are readable. */
  readonly scratchpadRoot: string | undefined;
  /** T3's own state, refused even when a project contains it. */
  readonly stateDir: string;
  readonly attachmentsDir: string;
  /** Takes a symlink-resolved path: projects, tracked folders and worktrees. */
  readonly isKnownWorkspace: (realPath: string) => Effect.Effect<boolean>;
}

/** Why a symlink-resolved path holds credentials or keys, or undefined. */
function secretPathReason(path: Path.Path, realPath: string): string | undefined {
  const segments = realPath.split(path.sep).filter((segment) => segment !== "");
  const name = segments.at(-1)?.toLowerCase() ?? "";
  const folders = segments.slice(0, -1).map((segment) => segment.toLowerCase());
  if (
    folders.some((segment) => SECRET_DIRECTORIES.has(segment)) ||
    folders.some((segment, index) => segment === ".config" && folders[index + 1] === "gh")
  ) {
    return "That folder holds keys or credentials.";
  }
  if (name === ".env" || name.startsWith(".env.") || name.endsWith(".env")) {
    return "Environment files can hold secrets.";
  }
  if (
    SECRET_FILE_NAMES.has(name) ||
    /^id_(rsa|dsa|ecdsa|ed25519)/.test(name) ||
    SECRET_EXTENSIONS.has(path.extname(name))
  ) {
    return "That file holds keys or credentials.";
  }
  return undefined;
}

function isScratchpadPath(path: Path.Path, realPath: string, root: string | undefined) {
  if (root === undefined || !isWithinRoot(path, realPath, root)) return false;
  // <root>/<project>/<session>/scratchpad/...
  const segments = path.relative(root, realPath).split(path.sep);
  return segments.length > 3 && segments[2] === "scratchpad";
}

/** Whether a symlink-resolved file is inside a readable root and holds no secrets. */
const checkReadablePath = Effect.fn("FileRead.checkReadablePath")(function* (
  realPath: string,
  roots: FileReadRoots,
) {
  const path = yield* Path.Path;
  const secret = secretPathReason(path, realPath);
  if (secret !== undefined) return yield* failure("capability_denied", secret);
  if (
    isWithinRoot(path, realPath, roots.stateDir) &&
    !isWithinRoot(path, realPath, roots.attachmentsDir)
  ) {
    return yield* failure("capability_denied", "That file belongs to T3 Code's own state.");
  }
  const allowed =
    roots.roots.some((root) => isWithinRoot(path, realPath, root)) ||
    isScratchpadPath(path, realPath, roots.scratchpadRoot) ||
    (yield* roots.isKnownWorkspace(realPath));
  if (!allowed) {
    return yield* failure(
      "capability_denied",
      "Only files in T3 attachments, T3 worktrees, Claude scratchpads, or registered projects can be read.",
    );
  }
});

/** Resolves `~`, `..` and symlinks, then checks the real file against the roots. */
export const resolveReadableFile = Effect.fn("FileRead.resolveReadableFile")(function* (
  requested: string,
  home: string,
  roots: FileReadRoots,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const expanded = expandHomePath(requested.trim(), home);
  if (!path.isAbsolute(expanded)) {
    return yield* failure("invalid_request", "Pass an absolute path or one starting with `~/`.");
  }
  const real = yield* fileSystem.realPath(expanded).pipe(
    // Refuse outside the roots first, so a missing file reveals nothing about other folders.
    Effect.catch(() =>
      checkReadablePath(path.resolve(expanded), roots).pipe(
        Effect.andThen(Effect.fail(failure("invalid_request", "That file does not exist."))),
      ),
    ),
  );
  yield* checkReadablePath(real, roots);
  const info = yield* fileSystem
    .stat(real)
    .pipe(Effect.mapError(() => failure("invalid_request", "That file cannot be read.")));
  if (info.type !== "File") return yield* failure("invalid_request", "Only a file can be read.");
  const sizeBytes = Number(info.size);
  if (sizeBytes > FILE_READ_MAX_BYTES) {
    return yield* failure("invalid_request", "That file is larger than 20 MB.");
  }
  return { real, sizeBytes };
});

export const readFile = Effect.fn("FileRead.readFile")(function* (
  input: {
    readonly path: string;
    readonly offset?: number | undefined;
    readonly limit?: number | undefined;
  },
  home: string,
  roots: FileReadRoots,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { real, sizeBytes } = yield* resolveReadableFile(input.path, home, roots);
  const bytes = yield* fileSystem
    .readFile(real)
    .pipe(Effect.mapError(() => failure("invalid_request", "That file cannot be read.")));
  const name = path.basename(real);
  const base = { path: real, name, sizeBytes };
  const imageMimeType = imageMimeTypeFromBytes(bytes);
  if (imageMimeType !== null) {
    if (Math.ceil(sizeBytes / 3) * 4 > FILE_READ_MAX_IMAGE_BASE64_BYTES) {
      return {
        ...base,
        kind: "image" as const,
        mimeType: imageMimeType,
        note: "The image is larger than 3.75 MB, so it is not inlined.",
      };
    }
    return {
      ...base,
      kind: "image" as const,
      mimeType: imageMimeType,
      image: { mimeType: imageMimeType, data: Buffer.from(bytes).toString("base64") },
    };
  }
  const text = decodeText(bytes);
  const mimeType = hostPreviewMimeTypeFromExtension(path.extname(name));
  if (text === undefined) {
    return {
      ...base,
      kind: "binary" as const,
      ...(mimeType === null ? {} : { mimeType }),
    };
  }
  return {
    ...base,
    kind: "text" as const,
    mimeType: mimeType ?? "text/plain",
    ...sliceLines(text, input.offset ?? 1, input.limit ?? FILE_READ_DEFAULT_LINES),
  };
});

function decodeText(bytes: Uint8Array): string | undefined {
  if (bytes.subarray(0, 8192).includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export function sliceLines(text: string, offset: number, limit: number) {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  const start = Math.max(1, offset);
  const window = lines.slice(start - 1, start - 1 + limit);
  let selected = window.join("\n");
  const truncated = selected.length > FILE_READ_MAX_TEXT_CHARS;
  if (truncated) selected = selected.slice(0, FILE_READ_MAX_TEXT_CHARS);
  const shown = truncated ? selected.split("\n").length : window.length;
  return {
    text: selected,
    startLine: start,
    endLine: start + shown - 1,
    totalLines: lines.length,
    truncated: truncated || start - 1 + shown < lines.length,
  };
}

function failure(code: "invalid_request" | "capability_denied", message: string) {
  return new OrchestratorMcpFailure({ code, message });
}
