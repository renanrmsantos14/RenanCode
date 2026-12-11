import { cn } from "../../lib/utils";

/** Corner marker for a rail item. It sits beside the button, whose overflow would clip it. */
export function RailDot({ className }: { readonly className: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute top-0.5 right-0.5 size-2.5 rounded-full border-2 border-sidebar",
        className,
      )}
    />
  );
}
