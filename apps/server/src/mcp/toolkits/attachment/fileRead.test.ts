import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { type FileReadRoots, readFile, resolveReadableFile, sliceLines } from "./fileRead.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-file-read-" }));
  const dir = (...parts: ReadonlyArray<string>) => path.join(base, ...parts);
  const write = Effect.fnUntraced(function* (file: string, content: string | Uint8Array) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* typeof content === "string"
      ? fs.writeFileString(file, content)
      : fs.writeFile(file, content);
    return file;
  });
  const project = dir("project");
  const roots: FileReadRoots = {
    roots: [dir("state", "attachments")],
    scratchpadRoot: dir("claude-1000"),
    stateDir: dir("state"),
    attachmentsDir: dir("state", "attachments"),
    isKnownWorkspace: (real) => Effect.succeed(real.startsWith(`${project}${path.sep}`)),
  };
  const resolve = (requested: string) => resolveReadableFile(requested, dir("home"), roots);
  const refusal = (requested: string) =>
    resolve(requested).pipe(
      Effect.flip,
      Effect.map((error) => error.code),
    );
  return { fs, path, dir, write, roots, resolve, refusal };
});

describe("resolveReadableFile", () => {
  it.effect("reads files in attachments, projects, and Claude scratchpads", () =>
    Effect.gen(function* () {
      const { dir, write, resolve } = yield* setup;
      for (const file of [
        dir("state", "attachments", "shot.png"),
        dir("project", "src", "index.ts"),
        dir("claude-1000", "proj", "session", "scratchpad", "out.png"),
      ]) {
        yield* write(file, "x");
        assert.strictEqual((yield* resolve(file)).real, file);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses files outside every root", () =>
    Effect.gen(function* () {
      const { dir, write, refusal } = yield* setup;
      const outside = yield* write(dir("elsewhere", "notes.txt"), "x");
      const claudeTask = yield* write(dir("claude-1000", "proj", "session", "tasks", "t.out"), "x");
      const nested = yield* write(
        dir("claude-1000", "proj", "session", "tasks", "scratchpad", "t.out"),
        "x",
      );
      assert.strictEqual(yield* refusal(outside), "capability_denied");
      assert.strictEqual(yield* refusal(claudeTask), "capability_denied");
      assert.strictEqual(yield* refusal(nested), "capability_denied");
      assert.strictEqual(yield* refusal(dir("elsewhere", "missing.txt")), "capability_denied");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("resolves `..` before checking the root", () =>
    Effect.gen(function* () {
      const { dir, write, refusal } = yield* setup;
      yield* write(dir("elsewhere", "notes.txt"), "x");
      yield* write(dir("project", "keep"), "x");
      assert.strictEqual(
        yield* refusal(`${dir("project")}/../elsewhere/notes.txt`),
        "capability_denied",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("checks where a symlink points, not where it sits", () =>
    Effect.gen(function* () {
      const { fs, dir, write, resolve, refusal } = yield* setup;
      const outside = yield* write(dir("elsewhere", "secret.txt"), "x");
      const inside = yield* write(dir("project", "real.txt"), "x");
      yield* fs.symlink(outside, dir("project", "link.txt"));
      yield* fs.symlink(dir("elsewhere"), dir("project", "linked-dir"));
      yield* fs.symlink(inside, dir("elsewhere", "to-project.txt"));
      assert.strictEqual(yield* refusal(dir("project", "link.txt")), "capability_denied");
      assert.strictEqual(
        yield* refusal(dir("project", "linked-dir", "secret.txt")),
        "capability_denied",
      );
      assert.strictEqual((yield* resolve(dir("elsewhere", "to-project.txt"))).real, inside);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses credentials and env files inside a root", () =>
    Effect.gen(function* () {
      const { dir, write, refusal } = yield* setup;
      for (const name of [
        [".ssh", "config"],
        [".env"],
        [".env.local"],
        ["prod.env"],
        ["id_ed25519"],
        ["id_rsa.pub"],
        ["server.pem"],
        [".npmrc"],
        ["credentials.json"],
        [".aws", "credentials"],
        [".git", "config"],
        [".envrc"],
        [".dev.vars"],
        [".config", "gh", "hosts.yml"],
      ]) {
        const file = yield* write(dir("project", ...name), "x");
        assert.strictEqual(yield* refusal(file), "capability_denied", name.join("/"));
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses T3's own state outside attachments, even inside a project", () =>
    Effect.gen(function* () {
      const { dir, write, roots } = yield* setup;
      const database = yield* write(dir("state", "statev2.sqlite"), "x");
      const result = yield* resolveReadableFile(database, dir("home"), {
        ...roots,
        isKnownWorkspace: () => Effect.succeed(true),
      }).pipe(Effect.flip);
      assert.strictEqual(result.code, "capability_denied");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("expands `~` and refuses relative paths, folders, and missing files", () =>
    Effect.gen(function* () {
      const { fs, dir, write, roots, refusal } = yield* setup;
      const file = yield* write(dir("project", "a.txt"), "x");
      yield* fs.makeDirectory(dir("home"), { recursive: true });
      yield* fs.symlink(dir("project"), dir("home", "code"));
      const resolved = yield* resolveReadableFile("~/code/a.txt", dir("home"), roots);
      assert.strictEqual(resolved.real, file);
      assert.strictEqual(yield* refusal("project/a.txt"), "invalid_request");
      assert.strictEqual(yield* refusal(dir("project", "missing.txt")), "invalid_request");
      yield* fs.makeDirectory(dir("project", "folder"));
      assert.strictEqual(yield* refusal(dir("project", "folder")), "invalid_request");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses files over 20 MB", () =>
    Effect.gen(function* () {
      const { fs, dir, write, refusal } = yield* setup;
      const file = yield* write(dir("project", "big.bin"), "");
      yield* fs.truncate(file, 20 * 1024 * 1024 + 1);
      assert.strictEqual(yield* refusal(file), "invalid_request");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("readFile", () => {
  it.effect(
    "returns images as base64 by their bytes, text by lines, and other files as metadata",
    () =>
      Effect.gen(function* () {
        const { dir, write, roots } = yield* setup;
        const read = (file: string, offset?: number, limit?: number) =>
          readFile({ path: file, offset, limit }, dir("home"), roots);
        const image = yield* read(yield* write(dir("project", "shot.png"), PNG));
        assert.strictEqual(image.kind, "image");
        assert.deepStrictEqual("image" in image ? image.image : undefined, {
          mimeType: "image/png",
          data: Buffer.from(PNG).toString("base64"),
        });

        const text = yield* read(yield* write(dir("project", "a.md"), "one\ntwo\nthree\n"), 2, 1);
        assert.strictEqual(text.kind, "text");
        if (text.kind !== "text") return;
        assert.strictEqual(text.text, "two");
        assert.deepStrictEqual([text.startLine, text.endLine, text.totalLines], [2, 2, 3]);
        assert.isTrue(text.truncated);

        const binary = yield* read(
          yield* write(dir("project", "a.zip"), new Uint8Array([0, 1, 2])),
        );
        assert.strictEqual(binary.kind, "binary");
        assert.strictEqual(binary.sizeBytes, 3);
        assert.isFalse("text" in binary);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("sliceLines", () => {
  it("counts blank lines it shows", () => {
    assert.deepStrictEqual(sliceLines("\n", 1, 10), {
      text: "",
      startLine: 1,
      endLine: 1,
      totalLines: 1,
      truncated: false,
    });
    assert.strictEqual(sliceLines("a\n\nb", 2, 1).endLine, 2);
  });

  it("reports the whole file as untruncated", () => {
    assert.deepStrictEqual(sliceLines("a\r\nb\n", 1, 10), {
      text: "a\nb",
      startLine: 1,
      endLine: 2,
      totalLines: 2,
      truncated: false,
    });
  });
});
