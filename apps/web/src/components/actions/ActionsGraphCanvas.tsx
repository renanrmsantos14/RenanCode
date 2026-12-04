import type { ActionsGraphState } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useGT, useMessages } from "gt-react";
import { MaximizeIcon, MinusIcon, PlusIcon } from "lucide-react";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { ACTIONS_TONE_CLASS, ActionsStatusIcon } from "./ActionsStatusIcon";
import { NODE_SIZE, type ActionsGraphLayout, type ActionsGraphNode } from "./actionsGraph.logic";
import { actionsJobsDurationMs, actionsStatusLabel, actionsStatusTone } from "./actionsRun.logic";

const MIN_SCALE = 0.25;
const MAX_SCALE = 2;
const ZOOM_STEP = 1.2;
const GRID_BACKGROUND = {
  backgroundImage: "radial-gradient(var(--color-border) 1px, transparent 1px)",
  backgroundSize: "20px 20px",
};

interface View {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

const clampScale = (scale: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

function fitView(layout: ActionsGraphLayout, element: HTMLElement): View {
  const { width, height } = element.getBoundingClientRect();
  if (width === 0 || height === 0 || layout.width === 0) return { x: 0, y: 0, scale: 1 };
  const scale = clampScale(Math.min(1, width / layout.width, height / layout.height));
  return {
    scale,
    x: (width - layout.width * scale) / 2,
    y: (height - layout.height * scale) / 2,
  };
}

export function ActionsGraphCanvas({
  layout,
  graph,
  selectedNodeId,
  nowMs,
  onSelectNode,
}: {
  readonly layout: ActionsGraphLayout;
  readonly graph: ActionsGraphState;
  readonly selectedNodeId: string | null;
  readonly nowMs: number;
  readonly onSelectNode: (node: ActionsGraphNode) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
  const container = useRef<HTMLDivElement | null>(null);
  const fitted = useRef(false);
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  // A ref callback because React registers `wheel` as passive, and zooming must cancel the page's.
  const attach = (element: HTMLDivElement | null) => {
    container.current = element;
    if (element === null) return;
    if (!fitted.current) {
      fitted.current = true;
      setView(fitView(layout, element));
    }
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      setView((current) => {
        const scale = clampScale(current.scale * Math.exp(-event.deltaY * 0.01));
        const ratio = scale / current.scale;
        return { scale, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio };
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  };

  const zoomBy = (factor: number) => {
    const element = container.current;
    if (element === null) return;
    const rect = element.getBoundingClientRect();
    const px = rect.width / 2;
    const py = rect.height / 2;
    setView((current) => {
      const scale = clampScale(current.scale * factor);
      const ratio = scale / current.scale;
      return { scale, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio };
    });
  };
  const fit = () => {
    if (container.current !== null) setView(fitView(layout, container.current));
  };

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (start === null || start.pointerId !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
  };
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const selectedEdgeIds = new Set(
    layout.edges
      .filter((edge) => edge.from === selectedNodeId || edge.to === selectedNodeId)
      .map((edge) => edge.id),
  );

  return (
    <div
      ref={attach}
      role="group"
      aria-label={gt`Run graph`}
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      className="relative min-h-0 min-w-0 flex-1 cursor-grab touch-none overflow-hidden active:cursor-grabbing"
      style={GRID_BACKGROUND}
    >
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{
          width: layout.width,
          height: layout.height,
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
        }}
      >
        <svg
          aria-hidden
          data-testid="actions-graph-edges"
          width={layout.width}
          height={layout.height}
          className="pointer-events-none absolute top-0 left-0 overflow-visible"
        >
          {layout.edges.map((edge) => (
            <path
              key={edge.id}
              d={edge.path}
              fill="none"
              strokeWidth={selectedEdgeIds.has(edge.id) ? 2 : 1.5}
              className={
                selectedEdgeIds.has(edge.id) ? "stroke-primary" : "stroke-muted-foreground/40"
              }
            />
          ))}
        </svg>
        {layout.nodes.map((node) => {
          const duration = actionsJobsDurationMs(node.jobs, nowMs);
          const matrix = node.matrix;
          return (
            <div
              key={node.id}
              className="absolute"
              style={{ left: node.x, top: node.y, width: NODE_SIZE }}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                aria-label={`${node.label}, ${actionsStatusLabel(node.status, resolve)}`}
                aria-pressed={node.id === selectedNodeId}
                onClick={() => onSelectNode(node)}
                className={cn(
                  "relative flex cursor-pointer items-center justify-center rounded-2xl border bg-card shadow-xs/5 transition-colors hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  node.id === selectedNodeId && "border-primary ring-2 ring-inset ring-primary/40",
                )}
                style={{ width: NODE_SIZE, height: NODE_SIZE }}
              >
                <ActionsStatusIcon status={node.status} className="size-6" />
                {matrix === null ? null : (
                  <span
                    className={cn(
                      "absolute -top-2 -right-2 rounded-full border bg-background px-1.5 py-px font-medium text-2xs tabular-nums",
                      ACTIONS_TONE_CLASS[actionsStatusTone(node.status)],
                    )}
                  >
                    {matrix.failed > 0 ? matrix.failed : `${matrix.done}/${matrix.total}`}
                  </span>
                )}
              </button>
              <div className="pointer-events-none mt-1 -mx-8 flex w-[120px] flex-col items-center text-center">
                <span className="max-w-full truncate text-xs">{node.label}</span>
                {duration === null ? null : (
                  <span className="text-muted-foreground text-2xs tabular-nums">
                    {formatDuration(duration, resolve)}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <div
        className="absolute right-3 bottom-3 flex items-center gap-1 rounded-lg border bg-background p-1 shadow-xs/5"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Zoom out`}
          onClick={() => zoomBy(1 / ZOOM_STEP)}
        >
          <MinusIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Zoom in`}
          onClick={() => zoomBy(ZOOM_STEP)}
        >
          <PlusIcon />
        </Button>
        <Button variant="ghost" size="xs" onClick={fit}>
          <MaximizeIcon />
          {gt`Fit`}
        </Button>
      </div>
      {graph === "unresolved" ? (
        <p className="pointer-events-none absolute top-3 left-3 max-w-xs rounded-md border bg-background px-2 py-1 text-muted-foreground text-xs">
          {gt`Dependencies between jobs could not be read, so jobs are ordered by start time.`}
        </p>
      ) : null}
    </div>
  );
}
