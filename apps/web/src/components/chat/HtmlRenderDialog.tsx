import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  HTML_RENDER_COLUMN_WIDTH,
  htmlRenderFitHeight,
  type HtmlRenderReference,
} from "@t3tools/shared/htmlRender";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon, FileCodeIcon, XIcon } from "lucide-react";
import { use, useRef, useState } from "react";

import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { observeResize } from "~/lib/observeResize";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { textDirection } from "~/textDirection";

import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { HtmlZoomControls } from "./HtmlZoomControls";
import { MediaReviewContext } from "./review/useReviewMode";

export function HtmlRenderDialog(props: {
  readonly onAskInSideChat?: ((text: string) => boolean) | undefined;
  readonly onCite?:
    | ((text: string, sourceAnchor?: AssistantCitationSourceAnchor) => boolean)
    | undefined;
  readonly src: string;
  readonly htmlRender: HtmlRenderReference;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onComplete?: () => void;
  readonly onClose: () => void;
  readonly onOpenInNewTab?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { title } = props.htmlRender;
  const [zoom, setZoom] = useState(1);
  const { document } = useOwnerWindow();
  const [opener] = useState(() => document.activeElement);
  const popupRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLIFrameElement>(null);
  // Safari types at the text cursor, not at the focus, so a cursor left in the message box would
  // take the keys pressed here. It goes back on close, unless something else was selected since.
  const holdPopup = (popup: HTMLDivElement) => {
    popupRef.current = popup;
    const selection = document.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    selection?.removeAllRanges();
    return () => {
      if (range && selection?.rangeCount === 0) selection.addRange(range);
    };
  };
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  // A callback ref, since the popup can mount after this component's first commit.
  const measureBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      // Rounded like clientWidth, so the two writes agree at fractional widths.
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
  };
  const [contentHeight, setContentHeight] = useState<number>();
  const openMedia = use(MediaReviewContext);
  // Zoom divides the page's layout width, so the page reflows to fill the card
  // at every level, and the frame is as tall as the page so only the card scrolls.
  const height = htmlRenderFitHeight(props.htmlRender, width / zoom, contentHeight);
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return;
        if (
          details.reason === "escape-key" &&
          (details.event.metaKey ||
            details.event.ctrlKey ||
            details.event.altKey ||
            details.event.shiftKey)
        ) {
          details.cancel();
          return;
        }
        props.onClose();
      }}
    >
      <DialogPopup
        variant="media"
        showCloseButton={false}
        bottomStickOnMobile={false}
        className="row-start-1"
        ref={holdPopup}
        initialFocus={popupRef}
      >
        <DialogTitle className="sr-only">{gt`Expanded ${{ title }} preview`}</DialogTitle>
        {/* 1144px is the widest the server measures a page; pages are written for the reply column and stretch badly beyond it. */}
        <div className="flex w-[min(92vw,1176px)] flex-col overflow-hidden rounded-lg bg-background shadow-2xl ring-1 ring-border/70">
          <div className="flex h-11 shrink-0 items-center gap-2 border-b ps-3 pe-1.5">
            <FileCodeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span
              className="min-w-0 flex-1 truncate font-medium text-sm"
              dir={textDirection(title)}
            >
              {title}
            </span>
            <HtmlZoomControls zoom={zoom} onZoomChange={setZoom} />
            {props.onOpenInNewTab ? (
              <>
                <div aria-hidden className="mx-1 h-4 w-px bg-border" />
                <Button size="xs" variant="ghost-muted" onClick={props.onOpenInNewTab}>
                  <ExternalLinkIcon />
                  <T>New tab</T>
                </Button>
              </>
            ) : null}
            <Button
              aria-label={gt`Close`}
              size="icon-xs"
              variant="ghost-muted"
              onClick={props.onClose}
            >
              <XIcon />
            </Button>
          </div>
          {/* Keep the measured width fixed when a page reflows just enough to toggle the scrollbar. */}
          <div className="max-h-[min(86vh,calc(100vh-160px))] scrollbar-gutter-stable overflow-y-auto overscroll-contain p-4">
            <div ref={measureBox}>
              <div className="relative" style={{ zoom, height }}>
                <MediaReviewContext
                  value={(preview, options) => {
                    props.onClose();
                    openMedia(preview, options);
                  }}
                >
                  <HtmlRenderDocument
                    key={props.src}
                    frameRef={previewRef}
                    src={props.src}
                    title={title}
                    threadRef={props.threadRef}
                    className="block size-full outline-none"
                    awaitingHeight={contentHeight === undefined}
                    onContentHeight={(height) => {
                      setContentHeight(height);
                      // Focus given to a frame before its page arrives stays with the blank document
                      // the page replaces, so the popup holds it until the first height. A fast page
                      // sends that while focus is still where it was before the popup opened.
                      const active = document.activeElement;
                      if (
                        contentHeight === undefined &&
                        (active === popupRef.current ||
                          active === opener ||
                          active === document.body)
                      )
                        previewRef.current?.focus({ preventScroll: true });
                    }}
                    {...(props.onComplete ? { onComplete: props.onComplete } : {})}
                    onCite={props.onCite}
                    onAskInSideChat={props.onAskInSideChat}
                    onSelectionHandled={props.onClose}
                    onUnhandledEscape={props.onClose}
                  />
                </MediaReviewContext>
              </div>
            </div>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
