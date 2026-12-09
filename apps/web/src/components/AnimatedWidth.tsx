import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

export function AnimatedWidth({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  const contentRef = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState<{ readonly width: number | null; readonly isGrowing: boolean }>({
    width: null,
    isGrowing: false,
  });
  const { width, isGrowing } = size;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the content element's width before paint to animate width
  useLayoutEffect(() => {
    const element = contentRef.current;
    if (!element) return;
    return observeResize(element, (entries) => {
      const nextWidth = Math.ceil(entries.at(-1)?.contentRect.width ?? 0);
      if (nextWidth > 0) {
        setSize((current) =>
          current.width === nextWidth
            ? current
            : {
                width: nextWidth,
                isGrowing: current.width === null || nextWidth > current.width,
              },
        );
      }
    });
  }, []);

  return (
    <span
      data-slot="animated-width"
      data-growing={isGrowing ? "" : undefined}
      className={cn(
        "inline-block overflow-hidden transition-[width] duration-(--duration-exit) ease-(--ease-out-quint) data-growing:duration-(--duration-base) motion-reduce:transition-none",
        className,
      )}
      style={width === null ? undefined : { width }}
    >
      <span ref={contentRef} className="block w-max whitespace-nowrap">
        {children}
      </span>
    </span>
  );
}
