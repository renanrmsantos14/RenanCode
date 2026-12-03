import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it } from "vite-plus/test";
import type { ComposerThreadDraftState } from "../../composerDraftStore";
import { formatInlineContextReference } from "../../lib/composerContextReferences";
import { threadContextReference } from "../../lib/composerContextRecords";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import {
  approvalRedirectNotice,
  composerDraftContentChanged,
  everyMachineOverloadedWarning,
  keptMachineReason,
  loadBalancingSendWarning,
  machineChoiceReason,
  multipleModelSendBlock,
  placementReason,
  placementRecordLabel,
  preparingStageLabel,
  referencedThreadContexts,
  resolveTaskPlacement,
  signalPromise,
  startedOnToastTitle,
} from "./composerSend.logic";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const localThread = threadContextRecord(scopeThreadRef(local, ThreadId.make("a")), "Local");
const remoteThread = threadContextRecord(scopeThreadRef(remote, ThreadId.make("b")), "Remote");

it("detects draft edits during upload preparation without treating upload metadata as an edit", () => {
  const image = {
    type: "image" as const,
    id: "image",
    name: "a.png",
    mimeType: "image/png",
    sizeBytes: 1,
    previewUrl: "blob:image",
    file: new File(["before"], "a.png", { type: "image/png" }),
  };
  const draft: ComposerThreadDraftState = {
    prompt: "before",
    images: [image],
    files: [
      {
        type: "file",
        id: "file",
        name: "a.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1,
        file: null,
      },
    ],
    nonPersistedImageIds: [],
    persistedAttachments: [],
    terminalContexts: [],
    previewAnnotations: [],
    reviewComments: [],
    threadContexts: [],
    environmentContexts: [],
    replyTo: null,
    modelSelectionByProvider: {},
    activeProvider: null,
    runtimeMode: null,
    interactionMode: null,
  };
  expect(
    composerDraftContentChanged(draft, {
      ...draft,
      files: [{ ...draft.files[0]!, uploadedAttachmentId: "upload", uploadEnvironmentId: local }],
    }),
  ).toBe(false);
  expect(composerDraftContentChanged(draft, { ...draft, prompt: "after" })).toBe(true);
  expect(composerDraftContentChanged(draft, { ...draft, files: [] })).toBe(true);
  expect(composerDraftContentChanged(draft, { ...draft, threadContexts: [localThread] })).toBe(
    true,
  );
  expect(composerDraftContentChanged(draft, { ...draft, images: [{ ...image }] })).toBe(false);
  expect(
    composerDraftContentChanged(draft, {
      ...draft,
      images: [{ ...image, file: new File(["after"], "a.png", { type: "image/png" }) }],
    }),
  ).toBe(true);
});

describe("referencedThreadContexts", () => {
  it("keeps only the attached threads the prompt still links", () => {
    const prompt = `see ${formatInlineContextReference(threadContextReference(remoteThread))}`;
    expect(
      referencedThreadContexts({ prompt, threadContexts: [localThread, remoteThread] }),
    ).toEqual([remoteThread]);
  });
});

describe("everyMachineOverloadedWarning", () => {
  it("explains why the task needed a machine when the classifier said so", () => {
    expect(everyMachineOverloadedWarning("The task needs the local dev server")).toEqual({
      title: "Every machine is overloaded",
      description: "The task needs the local dev server",
    });
    expect(everyMachineOverloadedWarning(null)).toEqual({ title: "Every machine is overloaded" });
  });
});

describe("loadBalancingSendWarning", () => {
  it("asks the user to wait while resource checks run", () => {
    expect(
      loadBalancingSendWarning({
        pending: true,
        threadContexts: [localThread, remoteThread],
        candidateEnvironmentIds: [],
      }).title,
    ).toBe("Checking machine resources");
  });

  it("blames the attached threads when no machine can read all of them", () => {
    expect(
      loadBalancingSendWarning({
        pending: false,
        threadContexts: [localThread, remoteThread],
        candidateEnvironmentIds: [local, remote],
      }).description,
    ).toMatch(/No machine can read every attached thread/);
  });

  it("blames resources when one machine can read every attached thread", () => {
    expect(
      loadBalancingSendWarning({
        pending: false,
        threadContexts: [localThread],
        candidateEnvironmentIds: [remote, local],
      }).description,
    ).toMatch(/No eligible machine has available resources/);
  });
});

describe("multipleModelSendBlock", () => {
  const ready = {
    selectionCount: 2,
    serverSupportsWorktreeBootstrap: true,
    isLocalDraftThread: true,
    isGitRepo: true,
    branch: "main",
  };

  it("lets a new Git draft with a branch and models start", () => {
    expect(multipleModelSendBlock(ready)).toBeNull();
  });

  it("asks for a server update before checking the draft", () => {
    expect(
      multipleModelSendBlock({
        ...ready,
        serverSupportsWorktreeBootstrap: false,
        isGitRepo: false,
      }),
    ).toBe("server-outdated");
  });

  it.each([
    { isLocalDraftThread: false },
    { isGitRepo: false },
    { branch: null },
    { selectionCount: 0 },
  ])("needs a new Git thread with a branch and models (%o)", (override) => {
    expect(multipleModelSendBlock({ ...ready, ...override })).toBe("needs-new-git-thread");
  });
});

describe("approvalRedirectNotice", () => {
  const settled = {
    draftChanged: false,
    declined: true,
    approvalResponding: false,
    approvalArrived: false,
  };

  it("says the decline went through when the draft changed after it", () => {
    expect(approvalRedirectNotice({ ...settled, draftChanged: true })).toBe(
      "Approval declined. Your message changed, so it wasn't sent.",
    );
    expect(approvalRedirectNotice({ ...settled, draftChanged: true, declined: false })).toBe(
      "Your message changed, so it wasn't sent.",
    );
  });

  it("explains an approval already being answered", () => {
    expect(
      approvalRedirectNotice({ ...settled, declined: false, approvalResponding: true }),
    ).toMatch(/already being answered/);
  });

  it("explains an approval that arrived during the decline", () => {
    expect(approvalRedirectNotice({ ...settled, approvalArrived: true })).toMatch(
      /Another approval arrived/,
    );
  });

  it("stays quiet when the decline failed or the user left the thread", () => {
    expect(approvalRedirectNotice({ ...settled, declined: false })).toBeNull();
    expect(approvalRedirectNotice(settled)).toBeNull();
  });
});

describe("automatic send stages", () => {
  const cloudPlacement = {
    placement: "cloud",
    reason: "Long refactor",
    pushRequired: true,
  } as const;
  const localPlacement = {
    placement: "local",
    reason: "Needs the checkout",
    pushRequired: false,
  } as const;

  it("labels each stage and the machine behind the start", () => {
    expect(preparingStageLabel({ stage: "machine", target: null }, null)).toBe("Choosing machine…");
    expect(preparingStageLabel({ stage: "deciding", target: null }, null)).toBe(
      "Deciding: this machine or cloud…",
    );
    expect(preparingStageLabel({ stage: "starting", target: "cloud" }, "Desk")).toBe(
      "Starting in the cloud…",
    );
    expect(preparingStageLabel({ stage: "starting", target: "machine" }, "Desk")).toBe(
      "Starting on Desk…",
    );
    expect(preparingStageLabel({ stage: "starting", target: "machine" }, null)).toBe(
      "Starting on this machine…",
    );
  });

  it("labels where a session ran, including a cloud that did not start", () => {
    expect(placementRecordLabel({ placement: "cloud", cloudFailed: false }, "Desk")).toBe(
      "Running in the cloud",
    );
    expect(placementRecordLabel({ placement: "machine", cloudFailed: false }, "Desk")).toBe(
      "Running on Desk",
    );
    expect(placementRecordLabel({ placement: "machine", cloudFailed: true }, "Desk")).toBe(
      "Cloud did not start; running on Desk",
    );
  });

  it("names the machine or the cloud in the started toast", () => {
    expect(startedOnToastTitle("machine", "Desk")).toBe("Started on Desk");
    expect(startedOnToastTitle("cloud", "Desk")).toBe("Started on Claude cloud");
  });

  it("explains the machine choice", () => {
    expect(machineChoiceReason({ eligibleCount: 1 })).toBe("only one machine available");
    expect(machineChoiceReason({ eligibleCount: 3 })).toBe("least busy of 3");
    expect(keptMachineReason()).toBe("kept the machine picked at send");
  });

  it("lets a forced cloud start beat the classifier", () => {
    expect(resolveTaskPlacement({ forcedToCloud: true, classified: localPlacement })).toEqual({
      target: "cloud",
      forced: true,
      pushBranch: false,
    });
    expect(resolveTaskPlacement({ forcedToCloud: false, classified: cloudPlacement })).toEqual({
      target: "cloud",
      forced: false,
      pushBranch: true,
    });
    expect(resolveTaskPlacement({ forcedToCloud: false, classified: localPlacement })).toEqual({
      target: "machine",
    });
    expect(resolveTaskPlacement({ forcedToCloud: false, classified: null })).toEqual({
      target: "machine",
    });
  });

  it("keeps the reason that belongs to where the session started", () => {
    const base = { forced: false, classified: cloudPlacement, machineReason: "least busy of 2" };
    expect(placementReason({ ...base, target: "cloud", cloudFailed: false })).toBe("Long refactor");
    expect(
      placementReason({ ...base, target: "cloud", forced: true, cloudFailed: false }),
    ).toBeNull();
    expect(placementReason({ ...base, target: "machine", cloudFailed: false })).toBe(
      "least busy of 2",
    );
    expect(placementReason({ ...base, target: "machine", cloudFailed: true })).toBeNull();
  });

  it("resolves a signal promise only once it aborts", async () => {
    const controller = new AbortController();
    let settled = false;
    const pending = signalPromise(controller.signal).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    controller.abort();
    await pending;
    expect(settled).toBe(true);
    await signalPromise(controller.signal);
  });
});
