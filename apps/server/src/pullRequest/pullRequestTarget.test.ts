import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { PullRequestTargetIncompleteError, resolveTarget } from "./pullRequestTarget.ts";

const project = (
  repositoryIdentity: OrchestrationProjectShell["repositoryIdentity"],
): OrchestrationProjectShell => ({
  id: ProjectId.make("project-1"),
  title: "Project",
  workspaceRoot: "/workspace/project",
  defaultModelSelection: null,
  scripts: [],
  repositoryIdentity,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
});

const github = project({
  canonicalKey: "github.com/t3tools/t3code",
  locator: {
    source: "git-remote",
    remoteName: "origin",
    remoteUrl: "git@github.com:T3Tools/T3Code.git",
  },
  provider: SourceControlProviderKind.make("github"),
  displayName: "T3Tools/T3Code",
  owner: "T3Tools",
  name: "T3Code",
});

describe("resolveTarget", () => {
  it.effect("names the project's own repository when only a number is given", () =>
    Effect.gen(function* () {
      const target = yield* resolveTarget({ number: 3 }, github);
      expect(target).toMatchObject({
        host: "github.com",
        repository: "t3tools/t3code",
        number: 3,
        url: "https://github.com/t3tools/t3code/pull/3",
      });
    }),
  );

  it.effect("keeps an explicit repository over the project's", () =>
    Effect.gen(function* () {
      const target = yield* resolveTarget({ repository: "other/repo", number: 4 }, github);
      expect(target).toMatchObject({ repository: "other/repo", number: 4 });
    }),
  );

  it.effect("still asks for repository and number when the project has no repository", () =>
    Effect.gen(function* () {
      const error = yield* resolveTarget({ number: 3 }, project(null)).pipe(Effect.flip);
      expect(error).toBeInstanceOf(PullRequestTargetIncompleteError);
    }),
  );
});
