import type { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import type { VariantProps } from "class-variance-authority";
import * as React from "react";

import { cn } from "~/lib/utils";
import { Toggle as ToggleComponent, type toggleVariants } from "~/components/ui/toggle";

const ToggleGroupContext = React.createContext<VariantProps<typeof toggleVariants>>({
  size: "default",
  variant: "default",
});

// Highlight slides between items via CSS anchor positioning; without support (or anchor-scope) the pressed item keeps its own background.
const SLIDING_INDICATOR =
  "relative supports-[anchor-scope:--a]:[anchor-scope:--seg-active] supports-[anchor-scope:--a]:*:data-pressed:[anchor-name:--seg-active] supports-[anchor-scope:--a]:*:data-pressed:bg-transparent! supports-[anchor-scope:--a]:*:data-pressed:shadow-none! supports-[anchor-scope:--a]:before:pointer-events-none supports-[anchor-scope:--a]:before:absolute supports-[anchor-scope:--a]:before:rounded-md supports-[anchor-scope:--a]:before:bg-background supports-[anchor-scope:--a]:before:shadow-xs/10 dark:supports-[anchor-scope:--a]:before:bg-input/72 supports-[anchor-scope:--a]:before:[position-anchor:--seg-active] supports-[anchor-scope:--a]:before:top-[anchor(top)] supports-[anchor-scope:--a]:before:left-[anchor(left)] supports-[anchor-scope:--a]:before:w-[anchor-size(width)] supports-[anchor-scope:--a]:before:h-[anchor-size(height)] supports-[anchor-scope:--a]:before:opacity-0 supports-[anchor-scope:--a]:has-data-pressed:before:opacity-100 supports-[anchor-scope:--a]:motion-safe:before:transition-[top,left,width,height] supports-[anchor-scope:--a]:before:duration-(--duration-base) supports-[anchor-scope:--a]:before:ease-spring";

function ToggleGroup({
  className,
  variant = "segmented",
  size: sizeProp,
  orientation = "horizontal",
  multiple,
  children,
  ...props
}: ToggleGroupPrimitive.Props & VariantProps<typeof toggleVariants>) {
  const size =
    sizeProp === undefined ? (variant === "segmented" ? "segmented" : "default") : sizeProp;
  const value = { size, variant };
  return (
    <ToggleGroupPrimitive
      className={cn(
        "flex w-fit *:focus-visible:z-10 dark:*:[[data-slot=separator]:has(+[data-slot=toggle]:hover)]:before:bg-input/64 dark:*:[[data-slot=separator]:has(+[data-slot=toggle][data-pressed])]:before:bg-input dark:*:[[data-slot=toggle]:hover+[data-slot=separator]]:before:bg-input/64 dark:*:[[data-slot=toggle][data-pressed]+[data-slot=separator]]:before:bg-input",
        orientation === "horizontal"
          ? "*:pointer-coarse:after:min-w-auto"
          : "*:pointer-coarse:after:min-h-auto",
        variant === "segmented"
          ? "gap-0.5 rounded-lg bg-input/40 p-0.5"
          : variant === "default"
            ? "gap-0.5"
            : orientation === "horizontal"
              ? "*:not-first:not-data-[slot=separator]:before:-start-[0.5px] *:not-last:not-data-[slot=separator]:before:-end-[0.5px] *:not-first:rounded-s-none *:not-last:rounded-e-none *:not-first:border-s-0 *:not-last:border-e-0 *:not-first:before:rounded-s-none *:not-last:before:rounded-e-none"
              : "*:not-first:not-data-[slot=separator]:before:-top-[0.5px] *:not-last:not-data-[slot=separator]:before:-bottom-[0.5px] flex-col *:not-first:rounded-t-none *:not-last:rounded-b-none *:not-first:border-t-0 *:not-last:border-b-0 *:not-first:before:rounded-t-none *:not-last:before:rounded-b-none *:data-[slot=toggle]:not-last:before:hidden dark:*:last:before:hidden dark:*:first:before:block",
        variant === "segmented" && !multiple && orientation === "horizontal" && SLIDING_INDICATOR,
        className,
      )}
      data-size={size}
      data-slot="toggle-group"
      data-variant={variant}
      multiple={multiple}
      orientation={orientation}
      {...props}
    >
      <ToggleGroupContext value={value}>{children}</ToggleGroupContext>
    </ToggleGroupPrimitive>
  );
}

function Toggle({
  className,
  children,
  variant,
  size,
  ...props
}: TogglePrimitive.Props & VariantProps<typeof toggleVariants>) {
  const context = React.use(ToggleGroupContext);

  const resolvedVariant = variant ?? context.variant;
  const resolvedSize = size ?? context.size;

  return (
    <ToggleComponent
      className={className}
      data-size={resolvedSize}
      data-variant={resolvedVariant}
      size={resolvedSize}
      variant={resolvedVariant}
      {...props}
    >
      {children}
    </ToggleComponent>
  );
}

export { ToggleGroup, Toggle, Toggle as ToggleGroupItem };
