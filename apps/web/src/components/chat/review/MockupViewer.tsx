import {
  type HtmlVariantChoice,
  type HtmlVariantReference,
  htmlVariantChoiceTag,
  htmlVariantLetter,
} from "@t3tools/shared/htmlRender";
import { T, useGT } from "gt-react";
import { PanelRightCloseIcon, PanelRightOpenIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { isCommandPaletteOpen } from "../../../commandPaletteBus";
import { isContextMenuOpen } from "../../../contextMenuFallback";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { isEditableFocused } from "../../../lib/editableFocus";
import { observeResize } from "../../../lib/observeResize";
import { cn } from "../../../lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../../../workspaceTitlebar";
import { Button } from "../../ui/button";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import type { MockupViewerControls } from "./useMockupViewer";
import { ARROW_OWNER_SELECTOR, DIALOG_SELECTOR } from "./viewerKeys";

/** Keeps the current option's letter and thumbnail in view in their scrolling strips. */
function keepInView(element: HTMLElement | null) {
  element?.scrollIntoView({ inline: "nearest", block: "nearest" });
}

// Focus leaves the control that opened the viewer, which may sit in a widget that owns the arrows.
function focusOnMount(element: HTMLElement | null) {
  element?.focus({ preventScroll: true });
}

/** The widest a page is written for; the stage stops growing there and centers. */
const STAGE_MAX_WIDTH_PX = 1176;
/** The height an overview card lays its page out at, at the stage width, before shrinking it. */
const OVERVIEW_PAGE_HEIGHT_PX = 760;

const VIEWER_MODES = ["one", "compare", "all"] as const;
type ViewerMode = (typeof VIEWER_MODES)[number];

/**
 * The mockup side of the live viewer: it fills the area the chat column leaves free. One shows a
 * single live page, Compare two live pages side by side, and All every option shrunk and inert.
 */
export function MockupViewer({
  viewer,
  renderPage,
  onChoose,
  covered = false,
}: {
  readonly viewer: MockupViewerControls;
  /** Media review is open in the viewer's place; it stays mounted so its page keeps its state. */
  readonly covered?: boolean;
  /** Draws the open option as a live page that fills its box. */
  readonly renderPage: (variant: HtmlVariantReference, index: number) => ReactNode;
  /** Puts the choice in the composer without sending it, then the viewer closes; unset, it has no choose button. */
  readonly onChoose?: ((choice: HtmlVariantChoice) => boolean) | undefined;
}) {
  const gt = useGT();
  const { variants, index } = viewer;
  const variant = variants[index];
  const [pickedMode, setMode] = useState<ViewerMode>("one");
  // Two side by side do not fit a phone, so Compare falls back to one there.
  const canCompare = !viewer.narrow && variants.length > 1;
  const mode = pickedMode === "compare" && !canCompare ? "one" : pickedMode;
  const [pickedOther, setOther] = useState<number | null>(null);
  const other =
    pickedOther !== null && pickedOther !== index && pickedOther < variants.length
      ? pickedOther
      : (index + 1) % variants.length;
  const stepOther = (direction: -1 | 1) => {
    let next = other;
    do next = (next + direction + variants.length) % variants.length;
    while (next === index);
    setOther(next);
  };
  const choose = (at: number) => {
    const option = variants[at];
    if (!option || !onChoose) return;
    const tag = htmlVariantChoiceTag(at, option.label).trimEnd();
    const inserted = onChoose({
      index: at,
      label: option.label,
      text: `${gt`I chose ${{ choice: tag }}`} `,
    });
    if (inserted) viewer.close();
  };
  const onKeyDown = useStableCallback((event: KeyboardEvent) => {
    // The composer swallows Escape; it still closes the viewer unless a menu in it is open.
    const composerEscape =
      event.key === "Escape" &&
      event.target instanceof Element &&
      event.target.closest(".composer-tiptap") !== null &&
      document.querySelector('[role="listbox"], [role="menu"]') === null;
    if (
      (event.defaultPrevented && !composerEscape) ||
      isContextMenuOpen() ||
      isCommandPaletteOpen()
    ) {
      return;
    }
    // A dialog over the viewer owns Escape and the arrow keys.
    if (event.target instanceof Element && event.target.closest(DIALOG_SELECTOR)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      viewer.close();
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (isEditableFocused() || document.activeElement instanceof HTMLIFrameElement) return;
    if (event.target instanceof Element && event.target.closest(ARROW_OWNER_SELECTOR)) return;
    // The overview shows no single current option, so the arrows have nothing to move.
    if (mode === "all") return;
    event.preventDefault();
    const direction = event.key === "ArrowLeft" ? -1 : 1;
    if (mode === "compare") stepOther(direction);
    else viewer.step(direction);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- document key listener for Esc and the arrow keys while the viewer is open
  useEffect(() => {
    if (covered) return;
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [covered, onKeyDown]);

  if (!variant) return null;
  const letter = htmlVariantLetter(index);
  const ChatToggleIcon = viewer.chatHidden ? PanelRightOpenIcon : PanelRightCloseIcon;
  const chatToggleLabel = viewer.chatHidden ? gt`Show chat` : gt`Hide chat`;

  return (
    <section
      ref={focusOnMount}
      tabIndex={-1}
      aria-label={gt`Mockup viewer`}
      className={cn(
        "relative flex outline-none min-h-0 min-w-0 flex-1 flex-col bg-muted/40 text-foreground",
        covered && "hidden",
      )}
    >
      <div
        className={cn(
          "drag-region flex min-h-(--workspace-topbar-height) shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b bg-background px-3 max-md:py-1",
          COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          (viewer.chatHidden || viewer.narrow) && "wco:pr-(--workspace-native-controls-inset)",
        )}
      >
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={gt`Close mockup viewer`}
          onClick={viewer.close}
        >
          <XIcon aria-hidden="true" />
          <T>Close</T>
        </Button>
        {variants.length > 1 ? (
          <ToggleGroup
            aria-label={gt`View`}
            variant="segmented"
            value={[mode]}
            onValueChange={(next) => {
              const value = VIEWER_MODES.find((candidate) => candidate === next[0]);
              if (value) setMode(value);
            }}
          >
            <Toggle value="one">{gt({ context: "viewer mode, one option at a time" })`One`}</Toggle>
            {canCompare ? (
              <Toggle value="compare">
                {gt({ context: "viewer mode, two options side by side" })`Compare`}
              </Toggle>
            ) : null}
            <Toggle value="all">{gt({ context: "viewer mode, every option at once" })`All`}</Toggle>
          </ToggleGroup>
        ) : null}
        <p className="min-w-0 flex-1 truncate text-center text-xs text-muted-foreground">
          <span aria-live="polite" aria-atomic="true">
            {variant.title}
          </span>
          {mode === "one" ? (
            <span className="ml-2 tabular-nums">{`${letter} · ${variant.label}`}</span>
          ) : (
            <span className="ml-2 tabular-nums">{gt`${{ count: variants.length }} options`}</span>
          )}
        </p>
        {onChoose && mode === "one" ? (
          <Button type="button" size="sm" onClick={() => choose(index)}>
            {gt`Choose ${{ letter }}`}
          </Button>
        ) : null}
        {viewer.narrow ? null : (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={chatToggleLabel}
            aria-pressed={viewer.chatHidden}
            onClick={viewer.toggleChat}
          >
            <ChatToggleIcon aria-hidden="true" />
          </Button>
        )}
      </div>
      {mode === "compare" ? (
        <div className="grid min-h-0 flex-1 grid-cols-2 gap-3 px-4 py-3">
          {[
            { side: "left", at: index, disabled: other, onPick: viewer.goTo },
            { side: "right", at: other, disabled: index, onPick: setOther },
          ].map((pane) => (
            <ComparePane
              key={pane.side}
              variants={variants}
              at={pane.at}
              disabled={pane.disabled}
              onPick={pane.onPick}
              onChoose={onChoose ? () => choose(pane.at) : undefined}
              renderPage={renderPage}
            />
          ))}
        </div>
      ) : mode === "all" ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 max-md:px-2">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-3">
            {variants.map((option, optionIndex) => (
              <div
                key={option.attachmentId}
                className={cn(
                  "group/overview relative flex min-w-0 flex-col overflow-hidden rounded-lg border bg-background ring-2 ring-offset-0 transition-[border-color] has-focus-visible:ring-ring",
                  optionIndex === index
                    ? "ring-primary/60"
                    : "ring-transparent hover:border-foreground/20",
                )}
              >
                <OverviewPage>{renderPage(option, optionIndex)}</OverviewPage>
                <span className="flex min-w-0 items-center gap-2 border-t px-3 py-2 text-xs">
                  <span className="font-semibold">{htmlVariantLetter(optionIndex)}</span>
                  <span className="min-w-0 truncate text-muted-foreground">{option.label}</span>
                </span>
                {/* A sibling over the card, since a button may not contain the page's iframe. */}
                <button
                  type="button"
                  aria-label={gt`Show ${{ variant: option.label }}`}
                  aria-current={optionIndex === index ? "true" : undefined}
                  onClick={() => {
                    viewer.goTo(optionIndex);
                    setMode("one");
                  }}
                  className="absolute inset-0 outline-none"
                />
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1 px-4 py-3 max-md:px-2">
            <div
              key={variant.attachmentId}
              className="mx-auto size-full overflow-hidden rounded-lg border bg-background shadow-sm"
              style={{ maxWidth: STAGE_MAX_WIDTH_PX }}
            >
              {renderPage(variant, index)}
            </div>
          </div>
          <div
            role="group"
            aria-label={gt`Option thumbnails`}
            className="flex shrink-0 gap-1.5 overflow-x-auto px-3 pb-3 max-md:pb-20"
          >
            {variants.map((option, optionIndex) => (
              <button
                key={option.attachmentId}
                type="button"
                aria-label={gt`Show ${{ variant: option.label }}`}
                aria-current={optionIndex === index ? "true" : undefined}
                ref={optionIndex === index ? keepInView : undefined}
                onClick={() => viewer.goTo(optionIndex)}
                className={cn(
                  "flex h-12 w-28 shrink-0 flex-col items-start justify-center rounded-md border bg-background px-2 text-left outline-none ring-2 ring-offset-0 focus-visible:ring-ring",
                  optionIndex === index
                    ? "ring-primary"
                    : "opacity-70 ring-transparent hover:opacity-100",
                )}
              >
                <span className="font-semibold text-sm leading-none">
                  {htmlVariantLetter(optionIndex)}
                </span>
                <span className="mt-1 w-full truncate text-muted-foreground text-xs leading-none">
                  {option.label}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

/** One side of Compare: its own option letters, the live page and a choose button. */
function ComparePane(props: {
  readonly variants: ReadonlyArray<HtmlVariantReference>;
  readonly at: number;
  /** The option the other side shows, so both sides never show the same one. */
  readonly disabled: number;
  readonly onPick: (index: number) => void;
  readonly onChoose: (() => void) | undefined;
  readonly renderPage: (variant: HtmlVariantReference, index: number) => ReactNode;
}) {
  const gt = useGT();
  const variant = props.variants[props.at];
  if (!variant) return null;
  const letter = htmlVariantLetter(props.at);
  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center gap-1">
        <div
          role="group"
          aria-label={gt`Options`}
          className="flex max-w-[60%] shrink-0 gap-1 overflow-x-auto"
        >
          {props.variants.map((option, optionIndex) => (
            <Button
              key={option.attachmentId}
              type="button"
              size="icon-xs"
              variant={optionIndex === props.at ? "default" : "outline"}
              title={option.label}
              aria-label={gt`Show ${{ variant: option.label }}`}
              aria-current={optionIndex === props.at ? "true" : undefined}
              disabled={optionIndex === props.disabled}
              onClick={() => props.onPick(optionIndex)}
            >
              {htmlVariantLetter(optionIndex)}
            </Button>
          ))}
        </div>
        <span className="min-w-0 flex-1 truncate px-1 text-muted-foreground text-xs">
          {variant.label}
        </span>
        {props.onChoose ? (
          <Button type="button" size="xs" variant="outline" onClick={props.onChoose}>
            {gt`Choose ${{ letter }}`}
          </Button>
        ) : null}
      </div>
      <div
        key={variant.attachmentId}
        className="min-h-0 flex-1 overflow-hidden rounded-lg border bg-background shadow-sm"
      >
        {props.renderPage(variant, props.at)}
      </div>
    </div>
  );
}

/** A page laid out at full width, then shrunk to the card and made inert, so All stays a preview. */
function OverviewPage(props: { readonly children: ReactNode }) {
  const [width, setWidth] = useState(0);
  const observeBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
  };
  const scale = width / STAGE_MAX_WIDTH_PX;
  return (
    <div
      ref={observeBox}
      aria-hidden
      className="relative w-full overflow-hidden bg-background"
      style={{ aspectRatio: `${STAGE_MAX_WIDTH_PX} / ${OVERVIEW_PAGE_HEIGHT_PX}` }}
    >
      {width > 0 ? (
        <div
          inert
          className="pointer-events-none absolute start-0 top-0 origin-top-left"
          style={{
            width: STAGE_MAX_WIDTH_PX,
            height: OVERVIEW_PAGE_HEIGHT_PX,
            transform: `scale(${scale})`,
          }}
        >
          {props.children}
        </div>
      ) : null}
    </div>
  );
}
