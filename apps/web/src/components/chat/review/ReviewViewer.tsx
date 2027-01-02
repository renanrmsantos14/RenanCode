import { T, useGT } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  FilmIcon,
  ImageIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  PencilIcon,
  TextIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";

import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useAssetUrlRefresh, useAssetUrlState } from "../../../assets/assetUrls";
import { isCommandPaletteOpen } from "../../../commandPaletteBus";
import { isContextMenuOpen } from "../../../contextMenuFallback";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { isEditableFocused } from "../../../lib/editableFocus";
import { observeResize } from "../../../lib/observeResize";
import { cn } from "../../../lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../../../workspaceTitlebar";
import { MediaActions, type MediaActionSource } from "../../media/MediaActions";
import { OpenMediaLink } from "../../media/OpenMediaLink";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import {
  ExpandedMediaFailure,
  ExpandedVideo,
  expandedMediaMimeType,
  type ExpandedMediaAsset,
} from "../ExpandedMedia";
import { buildAttachmentVideoAsset, renewExpandedImageSrc } from "../ExpandedImagePreview";
import { resolveExternalWebLinkHost } from "../externalLinkContextMenu";
import {
  SnapShotAccessibilityData,
  SnapShotContentsButton,
  SnapShotCopyButton,
  snapShotAccessibilityDetails,
} from "../SnapShotAttachmentDetails";
import {
  ImageAnnotationOverlay,
  type EditedImage,
  type ImageAnnotationStatus,
} from "../ImageAnnotationOverlay";
import { ZoomableImage, type ZoomableImageHandle } from "../ZoomableImage";
import {
  reviewItemTarget,
  type ReviewGalleryEntry,
  type ReviewItem,
  type ReviewSourceContext,
} from "./reviewGallery";
import { useReviewGallery, type ReviewMode } from "./useReviewMode";
import { ARROW_OWNER_SELECTOR, DIALOG_SELECTOR } from "./viewerKeys";

export interface ReviewImageSource extends ReviewSourceContext {
  readonly threadRef: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  } | null;
}

const THUMBNAIL_WINDOW = 4;

/** Where the environment serves the item, when it has no usable direct source. */
function reviewItemAsset(item: ReviewItem, source: ReviewImageSource): ExpandedMediaAsset | null {
  if (item.actionsSource?.asset) return item.actionsSource.asset;
  const { threadRef } = source;
  if (!threadRef) return null;
  if (item.videoAttachment) {
    return buildAttachmentVideoAsset(threadRef.environmentId, item.videoAttachment);
  }
  const target = reviewItemTarget(item, source);
  if (target?._tag !== "workspace") return null;
  return {
    environmentId: threadRef.environmentId,
    resource: {
      _tag: "media-file",
      threadId: threadRef.threadId,
      path: target.path,
      ...(target.relative ? { hostOnly: true as const } : {}),
    },
  };
}

function useReviewImageUrl(
  image: ReviewItem,
  source: ReviewImageSource,
): { readonly url: string | null; readonly failed: boolean } {
  const target = reviewItemTarget(image, source);
  const asset = target?._tag === "direct" ? null : reviewItemAsset(image, source);
  const state = useAssetUrlState(asset?.environmentId ?? null, asset?.resource ?? null);
  if (target?._tag === "direct") return { url: target.src, failed: false };
  if (asset === null) return { url: null, failed: true };
  return state._tag === "Success"
    ? { url: state.url, failed: false }
    : { url: null, failed: state._tag === "Failure" };
}

type StageSize = { readonly width: number; readonly height: number };

/** Closes on a press that starts and ends on the element itself; a drag across it does not. */
function useEmptyAreaPress(onPress: (() => void) | null) {
  const pressRef = useRef(false);
  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      pressRef.current = event.target === event.currentTarget;
    },
    // A press released on a child still clicks this element, their common ancestor.
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      if (event.target !== event.currentTarget) pressRef.current = false;
    },
    onClick: (event: MouseEvent<HTMLElement>) => {
      if (pressRef.current && event.target === event.currentTarget) onPress?.();
      pressRef.current = false;
    },
  };
}

interface ReviewEdit {
  readonly editing: boolean;
  readonly status: ImageAnnotationStatus;
  readonly onToggle: () => void;
  readonly onStatusChange: (status: ImageAnnotationStatus) => void;
  readonly onSaved: (edited: EditedImage) => void;
  readonly onExit: () => void;
  /** The shown image failed to load, so it cannot be drawn on. */
  readonly unavailable: boolean;
  readonly onUnavailable: () => void;
}

function useStageSize() {
  const [size, setSize] = useState<StageSize | null>(null);
  const attach = (element: HTMLDivElement) => {
    return observeResize(element, ([entry]) => {
      if (!entry) return;
      const width = Math.floor(entry.contentRect.width);
      const height = Math.floor(entry.contentRect.height);
      setSize((current) =>
        current?.width === width && current.height === height ? current : { width, height },
      );
    });
  };
  return [size, attach] as const;
}

function ReviewStageImage({
  item,
  source,
  size,
  zoomRef,
  contents,
  edit,
}: {
  readonly item: ReviewItem;
  readonly source: ReviewImageSource;
  readonly size: StageSize;
  readonly zoomRef: RefObject<ZoomableImageHandle | null>;
  /** The screenshot's text, shown in place of the image. */
  readonly contents: ReturnType<typeof snapShotAccessibilityDetails>;
  readonly edit: ReviewEdit;
}) {
  const gt = useGT();
  const { url: signedUrl, failed } = useReviewImageUrl(item, source);
  const [renewed, setRenewed] = useState<{ from: string; url: string } | null>(null);
  const url = renewed !== null && renewed.from === signedUrl ? renewed.url : signedUrl;
  const asset = item.actionsSource?.asset;
  const refreshAssetUrl = useAssetUrlRefresh(asset?.environmentId ?? null, asset?.resource ?? null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (contents) {
    return (
      <SnapShotAccessibilityData
        details={contents}
        className="h-[min(var(--media-height),40rem)] w-[min(var(--media-width),42rem)] rounded-lg border border-border/70 bg-background p-4 text-xs leading-5 text-foreground shadow-2xl"
      />
    );
  }
  if (failed || (url !== null && failedUrl === url)) {
    const original =
      item.originalUrl && resolveExternalWebLinkHost(item.originalUrl) !== null
        ? item.originalUrl
        : null;
    return (
      <ExpandedMediaFailure>
        <p>
          {original
            ? gt`This image could not be loaded.`
            : gt`Image unavailable. The file may have been moved or deleted.`}
        </p>
        {original ? <OpenMediaLink originalUrl={original} /> : null}
      </ExpandedMediaFailure>
    );
  }
  if (url === null) return <p className="text-sm text-white/60">{gt`Loading image...`}</p>;
  return (
    <ZoomableImage
      ref={zoomRef}
      key={url}
      src={url}
      name={item.name}
      mimeType={expandedMediaMimeType({ ...item, src: url })}
      bounds={size}
      onError={() => {
        edit.onUnavailable();
        // A gallery signs every image when it opens, so one reached later may have expired.
        const renewal =
          url === signedUrl
            ? renewExpandedImageSrc(
                {
                  src: url,
                  ...(item.srcFragment ? { srcFragment: item.srcFragment } : {}),
                  ...(item.actionsSource ? { actionsSource: item.actionsSource } : {}),
                },
                refreshAssetUrl,
              )
            : Promise.resolve(null);
        void renewal.then((src) => (src ? setRenewed({ from: url, url: src }) : setFailedUrl(url)));
      }}
      overlay={
        edit.editing && item.edit ? (
          <ImageAnnotationOverlay
            target={item.edit}
            onStatusChange={edit.onStatusChange}
            onSaved={edit.onSaved}
            onExit={edit.onExit}
          />
        ) : undefined
      }
    />
  );
}

function ReviewStage({
  item,
  source,
  zoomRef,
  edit,
  editButtonRef,
  onClose,
  children,
}: {
  readonly item: ReviewItem;
  readonly source: ReviewImageSource;
  readonly zoomRef: RefObject<ZoomableImageHandle | null>;
  readonly edit: ReviewEdit;
  readonly editButtonRef: Ref<HTMLButtonElement>;
  readonly onClose: () => void;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const emptyAreaPress = useEmptyAreaPress(edit.editing ? null : onClose);
  const [size, attachStage] = useStageSize();
  const [showContents, setShowContents] = useState(false);
  const target = reviewItemTarget(item, source);
  const directSrc = target?._tag === "direct" ? target.src : null;
  const asset = reviewItemAsset(item, source);
  const actions = item.actionsSource ?? {
    kind: item.kind,
    name: item.name,
    src: directSrc,
    ...(asset ? { asset } : {}),
  };
  const openFile = actions.onOpenFile;
  const actionsSource: MediaActionSource = openFile
    ? {
        ...actions,
        onOpenFile: () => {
          openFile();
          onClose();
        },
      }
    : actions;
  const details = item.source ? snapShotAccessibilityDetails(item.source) : undefined;
  const contentsLabel = showContents
    ? gt`Show screenshot`
    : details?.format === "json"
      ? gt`Show accessibility JSON`
      : gt`Show extracted text`;

  return (
    <>
      <div
        ref={attachStage}
        className="relative flex min-h-0 flex-1 items-center justify-center px-12 pb-2 max-md:px-2"
        style={
          size
            ? ({
                "--media-width": `${size.width}px`,
                "--media-height": `${size.height}px`,
              } as React.CSSProperties)
            : undefined
        }
        {...emptyAreaPress}
      >
        {size === null ? null : (
          <MediaActions source={actionsSource} showTooltip={false}>
            <div className="relative isolate flex max-h-full max-w-full flex-col items-center">
              {item.kind === "video" ? (
                <ExpandedVideo
                  name={item.name}
                  src={directSrc}
                  asset={asset}
                  srcFragment={item.srcFragment}
                  originalUrl={item.originalUrl}
                  autoPlay={item.autoPlay}
                />
              ) : (
                <ReviewStageImage
                  item={item}
                  source={source}
                  size={size}
                  zoomRef={zoomRef}
                  contents={showContents ? details : undefined}
                  edit={edit}
                />
              )}
            </div>
          </MediaActions>
        )}
        {children}
      </div>
      {item.source || (item.edit && item.kind === "image") ? (
        <div className="flex shrink-0 items-center justify-center gap-1.5 pb-2">
          {!item.source ? null : details ? (
            <SharedTooltipTrigger
              render={
                <Button
                  aria-label={contentsLabel}
                  aria-pressed={showContents}
                  disabled={edit.editing}
                  onClick={() => setShowContents((shown) => !shown)}
                  size="icon-micro"
                  variant="overlay"
                />
              }
              label={contentsLabel}
            >
              {showContents ? (
                <ImageIcon className="size-3" aria-hidden="true" />
              ) : (
                <TextIcon className="size-3" aria-hidden="true" />
              )}
            </SharedTooltipTrigger>
          ) : (
            <SnapShotContentsButton source={item.source} side="top" />
          )}
          {item.edit && item.kind === "image" ? (
            <SharedTooltipTrigger
              render={
                <Button
                  ref={editButtonRef}
                  aria-label={gt`Draw on image`}
                  aria-pressed={edit.editing}
                  disabled={showContents || edit.unavailable || edit.status.saving}
                  onClick={edit.onToggle}
                  size="icon-micro"
                  variant={edit.editing ? "default" : "overlay"}
                />
              }
              label={gt`Draw on image`}
            >
              <PencilIcon className="size-3" aria-hidden="true" />
            </SharedTooltipTrigger>
          ) : null}
          {item.onCopySnapshot ? (
            <div className="-my-1.5">
              <SnapShotCopyButton onCopy={item.onCopySnapshot} />
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function ReviewPreload({
  image,
  source,
}: {
  readonly image: ReviewItem;
  readonly source: ReviewImageSource;
}) {
  const { url } = useReviewImageUrl(image, source);
  return url === null ? null : <img src={url} alt="" decoding="async" hidden />;
}

function ReviewThumbnailImage({
  image,
  source,
}: {
  readonly image: ReviewItem;
  readonly source: ReviewImageSource;
}) {
  const { url } = useReviewImageUrl(image, source);
  return url === null ? null : (
    <img
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      className="size-full object-cover"
    />
  );
}

function ReviewThumbnail({
  image,
  source,
  current,
  position,
  total,
  disabled,
  onSelect,
}: {
  readonly image: ReviewItem;
  readonly source: ReviewImageSource;
  readonly current: boolean;
  readonly position: number;
  readonly total: number;
  readonly disabled: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={gt`Show media ${{ position }} of ${{ total }}`}
      aria-current={current ? "true" : undefined}
      onClick={onSelect}
      className={cn(
        "flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-white/10 ring-2 ring-offset-0 outline-none focus-visible:ring-white",
        current ? "ring-white" : "opacity-60 ring-transparent hover:opacity-100",
      )}
    >
      {image.kind === "video" ? (
        <FilmIcon className="size-5 text-white/80" aria-hidden="true" />
      ) : (
        <ReviewThumbnailImage image={image} source={source} />
      )}
    </button>
  );
}

/** The image side of review mode: it fills the area the chat column leaves free. */
export function ReviewViewer({
  review,
  scope,
  entries,
  source,
  standalone = false,
  onFocusLost,
}: {
  readonly review: ReviewMode;
  readonly scope: string | null;
  readonly entries: ReadonlyArray<ReviewGalleryEntry>;
  readonly source: ReviewImageSource;
  /** No chat beside the viewer, so no button to show or hide it. */
  readonly standalone?: boolean;
  /** Takes focus back when whatever opened review has left the page. */
  readonly onFocusLost?: () => void;
}) {
  const gt = useGT();
  const gallery = useReviewGallery({ scope, entries, source });
  const { images, index } = gallery;
  // Saved drawings replace the shown bytes; `from` ties each to the source it was drawn on.
  const [editedImages, setEditedImages] = useState<
    Readonly<Record<string, EditedImage & { readonly from: string | null }>>
  >({});
  const shown = images[index];
  const edited = shown ? editedImages[shown.key] : undefined;
  const image =
    shown && edited && edited.from === shown.src
      ? {
          ...shown,
          src: edited.src,
          name: edited.file.name,
          mimeType: edited.file.type,
          ...(shown.edit
            ? {
                edit: {
                  ...shown.edit,
                  file: edited.file,
                  name: edited.file.name,
                  mimeType: edited.file.type,
                },
              }
            : {}),
        }
      : shown;
  const total = images.length;
  const zoomRef = useRef<ZoomableImageHandle>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editStatus, setEditStatus] = useState<ImageAnnotationStatus>({
    dirty: false,
    saving: false,
  });
  const [unavailableKey, setUnavailableKey] = useState<string | null>(null);
  const editing = image !== undefined && editingKey === image.key && image.edit !== undefined;
  const exitEdit = () => {
    setEditingKey(null);
    setEditStatus({ dirty: false, saving: false });
    editButtonRef.current?.focus({ preventScroll: true });
  };
  const cancelEdit = () => {
    if (!editStatus.saving) exitEdit();
  };
  const edit: ReviewEdit = {
    editing,
    status: editStatus,
    onToggle: () => {
      if (editing) {
        cancelEdit();
        return;
      }
      zoomRef.current?.rememberPan();
      setEditingKey(image?.key ?? null);
    },
    onStatusChange: setEditStatus,
    onSaved: (saved) => {
      if (!shown) return;
      setEditedImages((current) => ({ ...current, [shown.key]: { ...saved, from: shown.src } }));
      exitEdit();
    },
    onExit: exitEdit,
    unavailable: image !== undefined && unavailableKey === image.key,
    onUnavailable: () => {
      setUnavailableKey(image?.key ?? null);
      setEditingKey(null);
      setEditStatus({ dirty: false, saving: false });
    },
  };
  // An unsaved drawing holds the review on its image; a clean one ends on leaving.
  const navigationLocked = editing && editStatus.dirty;
  const thumbnailsPress = useEmptyAreaPress(editing ? null : review.close);
  const navigate = (move: () => void) => {
    if (navigationLocked) return;
    if (editing) exitEdit();
    move();
  };
  const onKeyDown = useStableCallback((event: KeyboardEvent) => {
    if (event.defaultPrevented || isContextMenuOpen() || isCommandPaletteOpen()) return;
    // A dialog over the review owns Escape and the arrow keys.
    if (event.target instanceof Element && event.target.closest(DIALOG_SELECTOR)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (editing) cancelEdit();
      else review.close();
      return;
    }
    if (event.target instanceof HTMLVideoElement) return;
    if (document.activeElement instanceof HTMLIFrameElement) return;
    if (isEditableFocused()) return;
    if (event.target instanceof Element && event.target.closest(ARROW_OWNER_SELECTOR)) return;
    if (!editing && zoomRef.current?.pan(event.key)) {
      event.preventDefault();
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    navigate(() => gallery.step(event.key === "ArrowLeft" ? -1 : 1));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- document key listener for Esc and the arrow keys while review mode is open
  useEffect(() => {
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onKeyDown]);
  const missing = image === undefined;
  const closeReview = review.close;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ends the shared review store once its item is gone, instead of an empty viewer with no Close
  useEffect(() => {
    if (missing) closeReview();
  }, [missing, closeReview]);
  const attachSection = (section: HTMLElement) => {
    const opener = document.activeElement;
    section.querySelector<HTMLButtonElement>("[data-review-close]")?.focus();
    return () => {
      const focused = document.activeElement;
      const lost = focused === null || focused === document.body || section.contains(focused);
      if (!lost) return;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
      else onFocusLost?.();
    };
  };

  if (!image) return null;
  const before = images[index - 1];
  const after = images[index + 1];
  const thumbStart = Math.max(0, index - THUMBNAIL_WINDOW);
  const thumbnails = images.slice(thumbStart, index + THUMBNAIL_WINDOW + 1);
  const ChatToggleIcon = review.chatHidden ? PanelRightOpenIcon : PanelRightCloseIcon;
  const chatToggleLabel = review.chatHidden ? gt`Show chat` : gt`Hide chat`;

  return (
    <section
      ref={attachSection}
      aria-label={gt`Media review`}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-black text-white"
    >
      <div
        className={cn(
          "drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 px-3",
          COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          (standalone || review.chatHidden || review.narrow) &&
            "wco:pr-(--workspace-native-controls-inset)",
        )}
      >
        <Button
          type="button"
          size="sm"
          variant="media-close"
          aria-label={editing ? gt`Cancel drawing` : gt`Close media review`}
          data-review-close=""
          onClick={editing ? cancelEdit : review.close}
        >
          <XIcon aria-hidden="true" />
          {editing ? gt`Cancel drawing` : <T>Close</T>}
        </Button>
        <p className="min-w-0 flex-1 truncate text-center text-xs text-white/80">
          <span aria-live="polite" aria-atomic="true">
            {image.name}
          </span>
          <span className="ml-2 tabular-nums text-white/60">{`${index + 1} / ${total}`}</span>
        </p>
        {review.narrow || standalone ? null : (
          <Button
            type="button"
            size="icon-sm"
            variant="media-close"
            aria-label={chatToggleLabel}
            aria-pressed={review.chatHidden}
            onClick={review.toggleChat}
          >
            <ChatToggleIcon aria-hidden="true" />
          </Button>
        )}
      </div>
      <ReviewStage
        key={image.key}
        item={image}
        source={source}
        zoomRef={zoomRef}
        edit={edit}
        editButtonRef={editButtonRef}
        onClose={review.close}
      >
        {total > 1 ? (
          <>
            <Button
              type="button"
              size="icon"
              variant="media-navigation"
              className="left-1"
              aria-label={gt`Previous media`}
              disabled={navigationLocked}
              onClick={() => navigate(() => gallery.step(-1))}
            >
              <ChevronLeftIcon className="size-5" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="media-navigation"
              className="right-1"
              aria-label={gt`Next media`}
              disabled={navigationLocked}
              onClick={() => navigate(() => gallery.step(1))}
            >
              <ChevronRightIcon className="size-5" />
            </Button>
          </>
        ) : null}
      </ReviewStage>
      {before?.kind === "image" ? <ReviewPreload image={before} source={source} /> : null}
      {after?.kind === "image" ? <ReviewPreload image={after} source={source} /> : null}
      {total > 1 ? (
        <div
          className="flex shrink-0 justify-center gap-1.5 overflow-x-auto px-3 pb-3 max-md:pb-20"
          {...thumbnailsPress}
        >
          {thumbnails.map((thumbnail, offset) => (
            <ReviewThumbnail
              key={thumbnail.key}
              image={thumbnail}
              source={source}
              current={thumbStart + offset === index}
              position={thumbStart + offset + 1}
              total={total}
              disabled={navigationLocked}
              onSelect={() => navigate(() => gallery.goTo(thumbStart + offset))}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}
