import { deriveWorkflowAgentCounts } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type { LegendListRef } from "@legendapp/list/react";
import {
  deriveRunlessWorkStartedAt,
  deriveThreadActivityRun,
  deriveThreadStructureRuntime,
} from "@t3tools/client-runtime/state/thread-execution";
import { createQuestionHistoryProjector } from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { HtmlVariantReference } from "@t3tools/shared/htmlRender";
import { useRef, useState, type ReactNode } from "react";

import { useIncrementalTimelineEntries } from "~/hooks/useIncrementalTimelineEntries";
import { useStableCallback } from "~/hooks/useStableCallback";
import { SideThreadsOpenContext } from "~/hooks/useSideThreadTrigger";
import { useTheme } from "~/hooks/useTheme";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import {
  lockSelectionDuringTimelineDrag,
  TIMELINE_SELECTION_DRAG_LOCK_CLASS,
} from "~/lib/timelineSelectionDragLock";
import { deriveActiveWorkStartedAt, derivePhase } from "~/session-logic";
import type { ChatFileAttachment } from "~/types";

import type { ExpandedImagePreview } from "./ExpandedImagePreview";
import { MessagesTimeline, type MessagesTimelineHistoryControls } from "./MessagesTimeline";
import { ScrollToEndButton } from "./TimelineOverlays";
import type { TimelineRow, TurnItemSource } from "./timelineRowContext";
import { useTimelineFollow } from "./useTimelineFollow";
import { MockupViewer } from "./review/MockupViewer";
import { ReviewViewer } from "./review/ReviewViewer";
import { ReviewSheetHandle, reviewChatColumnClassName } from "./review/reviewLayout";
import { useMockupViewer } from "./review/useMockupViewer";
import { MediaReviewContext, useReviewMode, useThreadOpenMedia } from "./review/useReviewMode";

// The timeline needs an environment id to key its rows. No environment answers to this one, so a
// row that would ask the thread's environment for something gets nothing.
const NO_ENVIRONMENT_ID = EnvironmentId.make("guest");
const NO_TURN_DIFFS: ReadonlyArray<never> = [];
const NO_OPTIMISTIC_MESSAGES: ReadonlyArray<never> = [];
const ignore = () => {};

/**
 * A thread's own timeline, built from its projection alone and read-only: every action that would
 * reach the thread's environment (fork, revert, reply, diffs, files, other threads, shell,
 * approvals) is left out, so its control does not render. The guest page and a linked
 * environment's thread both show a thread this way.
 */
export function ReadOnlyThreadTimeline(props: {
  /** Keys the list. It holds no ":" so the timeline finds no environment thread behind it. */
  readonly threadKey: string;
  readonly projection: OrchestrationV2ThreadProjection;
  /** The projection is a kept copy that a stream still has to bring up to date. */
  readonly syncing?: boolean;
  /** The last read failed, so activity the projection still shows may be over. */
  readonly stale?: boolean;
  readonly historyControls: MessagesTimelineHistoryControls | undefined;
  /** Where expanded rows read an item's detail. */
  readonly turnItemSource: TurnItemSource;
  /** Preview URLs for the messages' attachments, keyed by attachment id. */
  readonly attachmentUrls: (
    items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  ) => ReadonlyMap<string, string>;
  /** Where a click goes when the timeline has no review of its own. */
  readonly onImageExpand?: (preview: ExpandedImagePreview) => void;
  /** Opts into review mode for the thread's images; without it a click goes to `onImageExpand`. */
  readonly review?: {
    /** Serves the host's workspace files, for images the markdown names by path. */
    readonly hostImageUrl: ((path: string) => string) | null;
    /** What the collapsed bottom sheet shows, so a pending question stays visible. */
    readonly peekLabel: string | null;
  };
  readonly onFileOpen: (file: ChatFileAttachment) => void;
  readonly renderHtmlRender: (row: Extract<TimelineRow, { kind: "html-render" }>) => ReactNode;
  readonly renderHtmlVariant?: (
    row: Extract<TimelineRow, { kind: "html-variants" }>,
    index: number,
    minHeight: number,
  ) => ReactNode;
  /** Opts into the live mockup viewer: draws one option of a block as a page filling its box. */
  readonly renderHtmlVariantStage?: (
    itemId: string,
    variant: HtmlVariantReference,
    index: number,
  ) => ReactNode;
  readonly renderFooter?: (items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>) => ReactNode;
  /** What stands below the timeline, where the composer would. */
  readonly children: (controls: { readonly scrollToEnd: () => void }) => ReactNode;
}) {
  const { threadKey, projection } = props;
  const listRef = useRef<LegendListRef | null>(null);
  const composerSlotRef = useRef<HTMLDivElement | null>(null);
  const ownerWindow = useOwnerWindow();
  const { resolvedTheme } = useTheme();
  // The rest is what ChatView derives from the same projection.
  const [projectQuestionHistory] = useState(() => createQuestionHistoryProjector());
  const items = projectQuestionHistory(projection);
  const entries = useIncrementalTimelineEntries(threadKey, {
    visibleTurnItems: items,
    optimisticMessages: NO_OPTIMISTIC_MESSAGES,
    attachmentUrlById: props.attachmentUrls(items),
    attempts: projection.attempts,
    nodes: projection.nodes,
    plans: projection.plans,
  });
  const activityRun = deriveThreadActivityRun(projection);
  const runtime = deriveThreadStructureRuntime(projection);
  const runlessWorkStartedAt = deriveRunlessWorkStartedAt(projection);
  const isWorking =
    !props.stale && (derivePhase(runtime) === "running" || runlessWorkStartedAt !== null);
  const workStartedAt =
    deriveActiveWorkStartedAt(activityRun, runtime, null) ?? runlessWorkStartedAt;
  const runningRunId = runtime?.activeRunId ?? null;
  const follow = useTimelineFollow({
    legendListRef: listRef,
    composerTimelineInset: 0,
    routeThreadKey: threadKey,
    activeThreadKey: threadKey,
    // Not a server thread: new turns follow the end instead of anchoring near the top.
    isServerThread: false,
    detailLoaded: false,
    conversationRows: [],
    workRows: [],
    threadStatus: "live",
    activeActivityRun: activityRun,
    activeRunningTurnId: runningRunId,
    timelineEntries: entries,
    timelineAnchorMessageId: null,
    setTimelineAnchor: ignore,
  });
  const scrollToEnd = useStableCallback(() => follow.scrollToEnd(true));
  const reviewSource = { cwd: undefined, hostImageUrl: props.review?.hostImageUrl ?? null };
  const reviewMode = useReviewMode(threadKey);
  const review = props.review ? reviewMode : { ...reviewMode, active: false };
  const mockupViewer = useMockupViewer({ scope: null });
  const openHtmlVariants = useStableCallback(mockupViewer.open);
  const viewerChat = review.active ? review : mockupViewer;
  const openMedia = useThreadOpenMedia({
    scope: threadKey,
    entries,
    source: reviewSource,
  });
  const openImage = useStableCallback((preview: ExpandedImagePreview) => {
    if (!props.review) return props.onImageExpand?.(preview);
    openMedia(preview);
  });
  const content = (
    <div className="flex min-h-0 flex-1">
      {review.active ? (
        <ReviewViewer
          review={review}
          scope={threadKey}
          entries={entries}
          source={{ ...reviewSource, threadRef: null }}
        />
      ) : null}
      {mockupViewer.active && props.renderHtmlVariantStage ? (
        <MockupViewer
          viewer={mockupViewer}
          covered={review.active}
          renderPage={(variant, index) =>
            props.renderHtmlVariantStage?.(mockupViewer.rowId ?? "", variant, index)
          }
        />
      ) : null}
      <div
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1 flex-col",
          reviewChatColumnClassName(viewerChat),
        )}
      >
        <ReviewSheetHandle review={viewerChat} peekLabel={props.review?.peekLabel ?? null} />
        <div
          className="relative min-h-0 flex-1"
          onPointerDownCapture={(event) => {
            if (!event.isPrimary || event.button !== 0) return;
            lockSelectionDuringTimelineDrag(composerSlotRef.current, ownerWindow);
          }}
        >
          <SideThreadsOpenContext value={false}>
            <MessagesTimeline
              listRef={listRef}
              timelineEntries={entries}
              isWorking={isWorking}
              syncing={props.syncing === true}
              stale={props.stale === true}
              activeTurnStartedAt={workStartedAt}
              latestRun={activityRun}
              runningRunId={runningRunId}
              turnDiffSummaries={NO_TURN_DIFFS}
              runs={projection.runs}
              workflowAgents={deriveWorkflowAgentCounts(projection.subagents)}
              routeThreadKey={threadKey}
              onOpenThread={ignore}
              supportsConversationRollback={false}
              onRevertToTurnCount={ignore}
              isRevertingCheckpoint={false}
              onImageExpand={openImage}
              onFileOpen={props.onFileOpen}
              onFileDownload={props.onFileOpen}
              renderHtmlRender={props.renderHtmlRender}
              renderHtmlVariant={props.renderHtmlVariant}
              onOpenHtmlVariants={
                props.renderHtmlVariantStage && !review.active ? openHtmlVariants : undefined
              }
              turnItemSource={props.turnItemSource}
              historyControls={props.historyControls}
              activeThreadEnvironmentId={NO_ENVIRONMENT_ID}
              markdownCwd={undefined}
              resolvedTheme={resolvedTheme}
              timestampFormat="locale"
              workspaceRoot={undefined}
              anchorMessageId={null}
              onAnchorReady={ignore}
              onAnchorSizeChanged={ignore}
              contentInsetEndAdjustment={0}
              emptyPlaceholderInset={0}
              liveFollowEnabled={follow.timelineLiveFollowEnabled}
              onIsAtEndChange={follow.onIsAtEndChangeStable}
              onViewportAttach={follow.attachTimelineViewport}
              onFooterGrow={follow.onTimelineFooterGrowStable}
              footer={props.renderFooter?.(items) ?? null}
            />
          </SideThreadsOpenContext>
          {follow.showScrollToBottom ? (
            <ScrollToEndButton summary={null} bottom={4} onScrollToEnd={scrollToEnd} />
          ) : null}
        </div>
        <div ref={composerSlotRef} className={cn("contents", TIMELINE_SELECTION_DRAG_LOCK_CLASS)}>
          {props.children({ scrollToEnd })}
        </div>
      </div>
    </div>
  );
  return props.review ? (
    <MediaReviewContext value={openMedia}>{content}</MediaReviewContext>
  ) : (
    content
  );
}
