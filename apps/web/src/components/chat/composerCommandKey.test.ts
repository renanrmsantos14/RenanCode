import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";

import { composerTargetKey, DraftId } from "../../composerDraftStore";
import { composerCommandKeyHandler } from "./composerCommandKey";

type HandlerInput = Parameters<typeof composerCommandKeyHandler>[0];

function setup(input: {
  readonly prompt: string;
  readonly suggestion?: string | null;
  readonly composerRichTextEnabled?: boolean;
}) {
  const promptRef = { current: input.prompt };
  const setComposerDraftPrompt = vi.fn<HandlerInput["setComposerDraftPrompt"]>();
  const dismissPromptSuggestion = vi.fn();
  const applyPromptReplacement = vi.fn<HandlerInput["applyPromptReplacement"]>(() => true);
  const submitComposer = vi.fn();
  const handlerInput: HandlerInput = {
    keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: false,
      isWeb: true,
      isDesktop: false,
    }),
    sendShortcut: "enter",
    composerRichTextEnabled: input.composerRichTextEnabled ?? true,
    routeKind: "draft",
    phase: "ready",
    canSteer: true,
    followUpBehavior: "queue",
    isSoftwareKeyboardOpen: false,
    hasSoftwareKeyboard: false,
    isLiteralPendingAnswer: false,
    readPromptHistory: () => ({ entries: [], earlier: null }),
    canRecallPromptHistory: () => false,
    pendingPromptHistoryRef: { current: null },
    promptHistoryPositionRef: { current: null },
    composerDraftTarget: DraftId.make("draft"),
    promptRef,
    composerImagesRef: { current: [] },
    composerFilesRef: { current: [] },
    composerTerminalContextsRef: { current: [] },
    composerPreviewAnnotations: [],
    composerReviewComments: [],
    composerEditorRef: {
      current: {
        focus: vi.fn(),
        focusAt: vi.fn(),
        focusAtEnd: vi.fn(),
        focusWhereLeft: vi.fn(),
        pasteAtCodeBlockEnd: () => false,
        readSelectionRange: () => ({ start: input.prompt.length, end: input.prompt.length }),
        captureAttachmentInsertion: () => undefined,
        waitForComposition: () => undefined,
        requestSelectionRange: vi.fn(),
        requestCitationComment: vi.fn(),
        readSnapshot: () => ({
          value: input.prompt,
          cursor: input.prompt.length,
          expandedCursor: input.prompt.length,
          contextIds: [],
        }),
        isCaretOnVisualEdge: () => false,
      },
    },
    composerMenuItemsRef: { current: [] },
    readActiveComposerMenuItemId: () => null,
    setComposerDraftPrompt,
    setComposerDraftThreadContexts: vi.fn(),
    setComposerDraftEnvironmentContexts: vi.fn(),
    setComposerCursor: vi.fn(),
    setComposerTrigger: vi.fn(),
    clearComposerHighlight: vi.fn(),
    dismissComposerTrigger: vi.fn(),
    nudgeComposerMenuHighlight: vi.fn(),
    onSelectComposerItem: vi.fn(),
    resolveActiveComposerTrigger: () => ({ trigger: null }),
    readComposerSnapshot: () => ({ value: promptRef.current }),
    applyPromptReplacement,
    submitComposer,
    promptSuggestion: input.suggestion ?? null,
    dismissPromptSuggestion,
    steerQueuedMessage: () => false,
  };
  return {
    input: handlerInput,
    handler: composerCommandKeyHandler(handlerInput),
    promptRef,
    applyPromptReplacement,
    dismissPromptSuggestion,
    submitComposer,
  };
}

const key = (name: string, init: KeyboardEventInit = {}) =>
  ({
    key: name,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ctrlKey: false,
    ...init,
  }) as KeyboardEvent;

describe("composerCommandKeyHandler prompt suggestion", () => {
  it("accepts the suggestion on Tab without sending", () => {
    const harness = setup({ prompt: "", suggestion: "Run the tests" });
    expect(harness.handler("Tab", key("Tab"))).toBe(true);
    expect(harness.applyPromptReplacement).toHaveBeenCalledWith(0, 0, "Run the tests");
  });

  it("dismisses the suggestion on Escape", () => {
    const harness = setup({ prompt: "", suggestion: "Run the tests" });
    expect(harness.handler("Escape", key("Escape"))).toBe(true);
    expect(harness.dismissPromptSuggestion).toHaveBeenCalledOnce();
    expect(harness.promptRef.current).toBe("");
  });

  it.each([
    ["no suggestion", "", null],
    ["text in the composer", "draft", "Run the tests"],
  ] as const)("keeps Tab's normal behavior with %s", (_name, prompt, suggestion) => {
    const harness = setup({ prompt, suggestion });
    expect(harness.handler("Tab", key("Tab"))).toBe(false);
    expect(harness.promptRef.current).toBe(prompt);
    expect(harness.dismissPromptSuggestion).not.toHaveBeenCalled();
  });
});

describe.each([false, true])("prompt suggestion keys (rich text: %s)", (richText) => {
  it.each(["Tab", "ArrowRight"])("accepts the suggestion with plain %s", (name) => {
    const harness = setup({
      prompt: "",
      suggestion: "Run the checks",
      composerRichTextEnabled: richText,
    });

    expect(harness.handler(name, key(name))).toBe(true);
    expect(harness.applyPromptReplacement).toHaveBeenCalledWith(0, 0, "Run the checks");
    expect(harness.submitComposer).not.toHaveBeenCalled();
  });

  it("leaves right arrow navigation and composition to the editor", () => {
    const { input, applyPromptReplacement } = setup({
      prompt: "",
      suggestion: "Run the checks",
      composerRichTextEnabled: richText,
    });
    const onKey = composerCommandKeyHandler(input);
    for (const modifier of ["shiftKey", "ctrlKey", "altKey", "metaKey", "isComposing"]) {
      expect(onKey("ArrowRight", { ...key("ArrowRight"), [modifier]: true })).toBe(false);
    }
    expect(onKey("ArrowRight", { ...key("ArrowRight"), keyCode: 229 })).toBe(false);
    expect(input.onSelectComposerItem).not.toHaveBeenCalled();
    expect(applyPromptReplacement).not.toHaveBeenCalled();

    for (const overrides of [
      { promptSuggestion: null },
      { promptRef: { current: "my draft" } },
      {
        resolveActiveComposerTrigger: () => ({
          trigger: { kind: "slash-command" as const, query: "", rangeStart: 0, rangeEnd: 1 },
        }),
      },
    ]) {
      const guarded = composerCommandKeyHandler({ ...input, ...overrides });
      expect(guarded("ArrowRight", key("ArrowRight"))).toBe(false);
    }
    expect(applyPromptReplacement).not.toHaveBeenCalled();
  });
});

it.each([
  ["README.md", true],
  ["README.md an", false],
])("Escape for an @%s search without results is taken: %s", (query, taken) => {
  const { input } = setup({ prompt: `@${query}`, composerRichTextEnabled: true });
  const onKey = composerCommandKeyHandler({
    ...input,
    resolveActiveComposerTrigger: () => ({
      trigger: { kind: "path", query, rangeStart: 0, rangeEnd: query.length + 1 },
    }),
  });
  expect(onKey("Escape", key("Escape"))).toBe(taken);
});
describe("composer menu arrows", () => {
  function setupOpenMenu(overrides: Partial<HandlerInput> = {}) {
    const { input, submitComposer } = setup({ prompt: "/\nSecond paragraph" });
    const nudgeComposerMenuHighlight = vi.fn();
    const onKey = composerCommandKeyHandler({
      ...input,
      ...overrides,
      composerMenuItemsRef: {
        current: [
          {
            id: "model",
            type: "slash-command",
            command: "model",
            label: "/model",
            description: "",
          },
        ],
      },
      resolveActiveComposerTrigger: () => ({
        trigger: { kind: "slash-command", query: "", rangeStart: 0, rangeEnd: 1 },
      }),
      nudgeComposerMenuHighlight,
    });
    return {
      onKey,
      nudgeComposerMenuHighlight,
      onSelectComposerItem: input.onSelectComposerItem,
      submitComposer,
    };
  }

  it.each(["ctrlKey", "metaKey", "altKey"] as const)(
    "leaves %s Tab shortcuts out of menu selection and list indentation",
    (modifier) => {
      const { onKey, onSelectComposerItem } = setupOpenMenu();
      for (const shift of [false, true]) {
        const event = key("Tab", { shiftKey: shift, [modifier]: true });
        expect(onKey("Tab", event)).toBe(false);
        const list = setup({ prompt: "  - item" });
        expect(list.handler("Tab", event)).toBe(false);
        expect(list.applyPromptReplacement).not.toHaveBeenCalled();
      }
      expect(onSelectComposerItem).not.toHaveBeenCalled();
      expect(onKey("Tab", key("Tab"))).toBe(true);
      expect(onSelectComposerItem).toHaveBeenCalledOnce();
    },
  );

  it("moves the highlight on a plain arrow", () => {
    const { onKey, nudgeComposerMenuHighlight } = setupOpenMenu();
    expect(onKey("ArrowDown", key("ArrowDown"))).toBe(true);
    expect(nudgeComposerMenuHighlight).toHaveBeenCalledWith("ArrowDown");
  });

  it.each(["ctrlKey", "altKey", "metaKey"] as const)(
    "leaves a %s arrow to the editor",
    (modifier) => {
      const { onKey, nudgeComposerMenuHighlight } = setupOpenMenu();
      for (const name of ["ArrowDown", "ArrowUp"]) {
        expect(onKey(name, { ...key(name), [modifier]: true })).toBe(false);
      }
      expect(nudgeComposerMenuHighlight).not.toHaveBeenCalled();
    },
  );

  it.each(["ctrlKey", "metaKey"] as const)(
    "sends on a %s Enter instead of picking the item when sending needs the modifier",
    (modifier) => {
      const { onKey, onSelectComposerItem, submitComposer } = setupOpenMenu({
        sendShortcut: "mod-enter",
        routeKind: "server",
      });
      expect(onKey("Enter", key("Enter", { [modifier]: true }))).toBe(true);
      expect(onSelectComposerItem).not.toHaveBeenCalled();
      expect(submitComposer).toHaveBeenCalledWith(undefined, "auto", "foreground");

      expect(onKey("Enter", key("Enter"))).toBe(true);
      expect(onSelectComposerItem).toHaveBeenCalledTimes(1);
    },
  );
});

describe.each([false, true])("composer list keys (rich text: %s)", (richText) => {
  it.each([
    { prompt: "1. item", key: "Enter", shift: true },
    { prompt: "1. item", key: "Tab", shift: false },
    { prompt: "  1. item", key: "Tab", shift: true },
  ])("edits lists only in rich text for $key on $prompt", ({ prompt, key: name, shift }) => {
    const harness = setup({ prompt, composerRichTextEnabled: richText });
    harness.handler(name, key(name, { shiftKey: shift }));
    expect(harness.applyPromptReplacement).toHaveBeenCalledTimes(richText ? 1 : 0);
    expect(harness.submitComposer).not.toHaveBeenCalled();
  });
});

it("keeps ArrowUp in the editor after a recalled prompt changes outside the editor", () => {
  const { input } = setup({ prompt: "Edited prompt" });
  const load = vi.fn(() => Promise.resolve());
  const onKey = composerCommandKeyHandler({
    ...input,
    canRecallPromptHistory: () => true,
    readPromptHistory: () => ({ entries: [], earlier: { cursor: "older", load } }),
    promptHistoryPositionRef: {
      current: {
        targetKey: composerTargetKey(input.composerDraftTarget),
        position: { entryId: "last-loaded-prompt", recalled: "Original prompt" },
      },
    },
  });

  const handled = onKey("ArrowUp", key("ArrowUp"));
  input.pendingPromptHistoryRef.current = null;

  expect(load).not.toHaveBeenCalled();
  expect(handled).toBe(false);
});

it("loads at most one earlier history page per ArrowUp", async () => {
  class FakeElement {
    readonly ownerDocument = { activeElement: this as unknown };
  }
  vi.stubGlobal("HTMLElement", FakeElement);
  try {
    const { input } = setup({ prompt: "", composerRichTextEnabled: true });
    // Agent-started pages: each load reveals no prompt to recall, only a cursor further back.
    const cursors = ["page-1", "page-2", "page-3", "page-4"];
    let loaded = 0;
    const load = vi.fn(async () => {
      loaded += 1;
    });
    let markReadAfterLoad!: () => void;
    // The handler re-reads history once its page has loaded; the rest of the press is synchronous.
    const readAfterLoad = new Promise<void>((resolve) => {
      markReadAfterLoad = resolve;
    });
    const onKey = composerCommandKeyHandler({
      ...input,
      canRecallPromptHistory: () => true,
      readPromptHistory: () => {
        if (loaded > 0) markReadAfterLoad();
        return {
          entries: [],
          earlier: loaded < cursors.length ? { cursor: cursors[loaded]!, load } : null,
        };
      },
    });

    const handled = onKey("ArrowUp", {
      ...key("ArrowUp"),
      target: new FakeElement(),
    } as unknown as KeyboardEvent);
    await readAfterLoad;

    expect(handled).toBe(true);
    expect(input.pendingPromptHistoryRef.current).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
