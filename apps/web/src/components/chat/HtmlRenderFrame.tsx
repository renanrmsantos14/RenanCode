import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  clampHtmlRenderFitHeight,
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_FULLSCREEN_PARAM,
  HTML_RENDER_MAX_FIT_HEIGHT,
  HTML_RENDER_SELECTION_PARAM,
  htmlRenderFileName,
  htmlRenderFitHeight,
  type HtmlRenderReference,
} from "@t3tools/shared/htmlRender";
import { T, useGT, Var } from "gt-react";
import {
  ExternalLinkIcon,
  FileCodeIcon,
  FileWarningIcon,
  Maximize2Icon,
  RotateCwIcon,
} from "lucide-react";
import { type ComponentProps, useEffect, useState } from "react";

import { useAssetUrlRefresh } from "~/assets/assetUrls";
import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";
import { useOpenAssetUrlState } from "~/assets/openAssetUrl";
import { useOpenInNewTab } from "~/browser/useOpenInNewTab";
import { cn } from "~/lib/utils";

import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { readRenderHeights, rememberRenderHeight, renderHeightKey } from "./htmlRenderHeights";
import { HtmlRenderDialog } from "./HtmlRenderDialog";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { observeResize } from "~/lib/observeResize";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const MIN_URL_LIFE_MS = 5 * 60_000;

function previewSrc(url: string, fullscreen: boolean) {
  const src = new URL(url, window.location.href);
  src.searchParams.set(HTML_RENDER_SELECTION_PARAM, "");
  if (fullscreen) src.searchParams.set(HTML_RENDER_FULLSCREEN_PARAM, "");
  return src.href;
}

/** The full-screen page. One that a dropped connection left unfinished loads again afterwards. */
function ExpandedHtmlRender(
  props: Omit<ComponentProps<typeof HtmlRenderDialog>, "onComplete"> & {
    readonly environmentId: EnvironmentId;
    readonly resource: AssetResource;
  },
) {
  const { environmentId, resource, ...dialog } = props;
  const { assetUrl, reconnects } = useOpenAssetUrlState(environmentId, resource);
  const [page, setPage] = useState({ src: props.src, reconnects });
  const [completeSrc, setCompleteSrc] = useState<string | null>(null);
  if (page.reconnects !== reconnects && page.src !== completeSrc && assetUrl._tag === "Success") {
    setPage({ src: previewSrc(assetUrl.url, true), reconnects });
  }
  return (
    <HtmlRenderDialog {...dialog} src={page.src} onComplete={() => setCompleteSrc(page.src)} />
  );
}

export function HtmlRenderFrame(props: {
  readonly onAskInSideChat?: ((text: string) => boolean) | undefined;
  readonly onCite?:
    | ((text: string, sourceAnchor?: AssistantCitationSourceAnchor) => boolean)
    | undefined;
  readonly environmentId: EnvironmentId;
  readonly htmlRender: HtmlRenderReference;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly minHeight?: number;
  readonly onFullscreenChange?: (fullscreen: boolean) => void;
  /** Opens the render full screen elsewhere (the right panel); unset, it opens in a dialog. */
  readonly onOpenFullscreen?: ((htmlRender: HtmlRenderReference) => void) | undefined;
  /** False drops the frame's border and caption, for callers that label the page themselves. */
  readonly caption?: boolean;
}) {
  const gt = useGT();
  const { attachmentId, title } = props.htmlRender;
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  const observeBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
  };
  // Client fonts can exceed the server-measured height and cause nested scrolling.
  const [contentHeight, setContentHeight] = useState<number>();
  const [remembered] = useState(readRenderHeights);
  // Only a page that overflowed its frame counts as fixed width; a fluid page tracks the frame.
  const [fixedWidth, setFixedWidth] = useState<number>();
  const scale = fixedWidth !== undefined && fixedWidth > width + 1 ? width / fixedWidth : 1;
  const innerWidth = width / scale;
  const knownHeight =
    contentHeight ?? remembered.get(renderHeightKey(props.environmentId, attachmentId, width));
  const height = Math.max(
    props.minHeight ?? 0,
    htmlRenderFitHeight(props.htmlRender, innerWidth, knownHeight) * scale,
  );
  const fileName = htmlRenderFileName(title);
  const resource = {
    _tag: "attachment" as const,
    attachmentId,
    fileName,
    mimeType: "text/html",
    disposition: "inline" as const,
  };
  // The frame keeps the first URL it loads, so later mints do not reload the page.
  const [loaded, setLoaded] = useState<{ src: string; expiresAt: number } | null>(null);
  const assetUrl = useLongLivedAssetUrl(loaded === null ? props.environmentId : null, resource);
  if (loaded === null && assetUrl._tag === "Success") {
    setLoaded({ src: assetUrl.url, expiresAt: assetUrl.expiresAt });
  }
  const src = loaded?.src ?? null;
  const failed = loaded === null && assetUrl._tag === "Failure";
  const refresh = useAssetUrlRefresh(props.environmentId, resource);
  const [expandedSrc, setExpandedSrc] = useState<string | null>(null);
  const { onFullscreenChange } = props;
  // Tied to the viewer's lifetime: unmounting while expanded must still release
  // the timeline's follow pin, which a close handler alone never reaches.
  const expanded = expandedSrc !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the parent's fullscreen pin while expanded and releases it on collapse or unmount
  useEffect(() => {
    if (!expanded) return;
    onFullscreenChange?.(true);
    return () => onFullscreenChange?.(false);
  }, [expanded, onFullscreenChange]);

  const freshUrl = async () =>
    loaded !== null && loaded.expiresAt - Date.now() > MIN_URL_LIFE_MS
      ? loaded.src
      : await refresh().catch(() => null);
  const openFullscreen = async () => {
    if (props.onOpenFullscreen) {
      props.onOpenFullscreen(props.htmlRender);
      return;
    }
    const url = await freshUrl();
    if (url === null) {
      toastManager.add({
        type: "error",
        title: gt`Page unavailable`,
        description: gt`Reconnect to the environment and try again.`,
      });
      return;
    }
    setExpandedSrc(previewSrc(url, true));
  };
  const openUrlInNewTab = useOpenInNewTab(props.environmentId);
  const openInNewTab = () => openUrlInNewTab(freshUrl);
  const retry = () => {
    void refresh()
      .then((url) => {
        if (url !== null) setLoaded({ src: url, expiresAt: Date.now() });
      })
      .catch(() => undefined);
  };

  const captioned = props.caption !== false;
  const frame = (
    <div
      ref={observeBox}
      className={cn(
        "group/html-render relative overflow-hidden",
        captioned && "rounded-lg bg-card ring-1 ring-border/70",
      )}
      style={{ height }}
    >
      {src !== null ? (
        <>
          <div
            className="origin-top-left"
            style={
              scale === 1
                ? { height: "100%" }
                : { width: innerWidth, height: height / scale, transform: `scale(${scale})` }
            }
          >
            <HtmlRenderDocument
              src={previewSrc(src, false)}
              title={title}
              threadRef={props.threadRef}
              onAskInSideChat={props.onAskInSideChat}
              onCite={props.onCite}
              className="block size-full"
              containScroll
              awaitingHeight={knownHeight === undefined}
              onContentHeight={(displayHeight, measured) => {
                const contentWidth = measured.width;
                const scaledDown = contentWidth !== undefined && contentWidth > width + 1;
                // A held page asks for more than it gets, so its height would reopen it taller.
                const held =
                  !scaledDown && displayHeight < clampHtmlRenderFitHeight(measured.height);
                // Older published pages only send a height. A fixed-width page is looked up by
                // the frame's width, not by the wider one it lays out at, and remembered at the
                // height it shows scaled down.
                rememberRenderHeight(
                  renderHeightKey(
                    props.environmentId,
                    attachmentId,
                    contentWidth === undefined || scaledDown ? width : contentWidth,
                  ),
                  held
                    ? HTML_RENDER_MAX_FIT_HEIGHT
                    : scaledDown
                      ? (measured.height * width) / contentWidth
                      : measured.height,
                );
                setContentHeight(displayHeight);
                if (contentWidth === undefined) return;
                if (contentWidth > innerWidth + 1) setFixedWidth(contentWidth);
                else if (Math.abs(contentWidth - (fixedWidth ?? -1)) > 1) setFixedWidth(undefined);
              }}
            />
          </div>
          {captioned ? null : (
            <div className="absolute end-2 top-2 flex gap-1 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/html-render:opacity-100 pointer-coarse:opacity-100">
              <SharedTooltipTrigger
                render={
                  <Button
                    aria-label={gt`Open full screen`}
                    size="icon-xs"
                    variant="glass"
                    onClick={() => void openFullscreen()}
                  />
                }
                label={
                  <>
                    <T>Open full screen</T>
                  </>
                }
                side="left"
              >
                <Maximize2Icon className="size-3.5" />
              </SharedTooltipTrigger>
            </div>
          )}
        </>
      ) : failed ? (
        <div className="flex size-full flex-col items-center justify-center gap-2 px-4 text-center text-muted-foreground text-xs">
          <FileWarningIcon aria-hidden className="size-5 text-muted-foreground/70" />
          <p className="font-medium text-foreground text-sm">
            <T>
              Unable to load <Var>{title}</Var>
            </T>
          </p>
          <p>
            <T>The link may have expired or the environment is offline.</T>
          </p>
          <Button size="xs" variant="outline" onClick={retry}>
            <RotateCwIcon />
            <T>Try again</T>
          </Button>
        </div>
      ) : (
        <HtmlRenderSkeleton title={title} />
      )}
    </div>
  );

  return (
    <>
      {captioned ? (
        <figure className="flex min-w-0 flex-col gap-1.5">
          {frame}
          <figcaption className="flex min-w-0 items-center gap-1.5 ps-1 text-muted-foreground text-xs">
            <FileCodeIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{title}</span>
            <Button
              className="shrink-0"
              size="xs"
              variant="ghost-muted"
              disabled={src === null}
              onClick={() => void openInNewTab()}
            >
              <ExternalLinkIcon />
              <T>New tab</T>
            </Button>
            <Button
              className="shrink-0"
              size="xs"
              variant="ghost-muted"
              disabled={src === null}
              onClick={() => void openFullscreen()}
            >
              <Maximize2Icon />
              <T>Full screen</T>
            </Button>
          </figcaption>
        </figure>
      ) : (
        frame
      )}
      {expandedSrc !== null ? (
        <ExpandedHtmlRender
          environmentId={props.environmentId}
          resource={resource}
          src={expandedSrc}
          htmlRender={props.htmlRender}
          threadRef={props.threadRef}
          onAskInSideChat={props.onAskInSideChat}
          onCite={props.onCite}
          onClose={() => setExpandedSrc(null)}
          onOpenInNewTab={() => void openInNewTab()}
        />
      ) : null}
    </>
  );
}

/** Static on purpose: a pulsing placeholder repaints every frame for as long as the page loads. */
function HtmlRenderSkeleton(props: { readonly title: string }) {
  return (
    <div className="flex size-full flex-col gap-3 p-4" role="status">
      <span className="sr-only">
        <T>
          Loading <Var>{props.title}</Var>
        </T>
      </span>
      <div className="h-3 w-1/3 rounded-full bg-muted" />
      <div className="h-2 w-2/3 rounded-full bg-muted/70" />
      <div className="grid min-h-0 flex-1 grid-cols-3 gap-3">
        <div className="rounded-md bg-muted/60" />
        <div className="rounded-md bg-muted/60" />
        <div className="rounded-md bg-muted/60" />
      </div>
    </div>
  );
}
