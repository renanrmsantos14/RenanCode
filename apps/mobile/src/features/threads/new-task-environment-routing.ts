export type NewTaskEnvironmentSelection = "automatic" | "claude-cloud" | "machine";

/**
 * Mirrors the web picker: Automatic balances across machines when enabled, or
 * lets the draft's machine route the task to a Claude cloud session.
 */
export function newTaskAutoEnvironmentOffered(input: {
  readonly machineCount: number;
  readonly isScratch: boolean;
  readonly loadBalancingEnabled: boolean;
  readonly taskRoutingOffered: boolean;
}): boolean {
  return (
    (input.machineCount > 1 && !input.isScratch && input.loadBalancingEnabled) ||
    input.taskRoutingOffered
  );
}

/** An untouched draft starts on Automatic whenever it is offered, as on web. */
export function resolveNewTaskEnvironmentSelection(input: {
  readonly stored: NewTaskEnvironmentSelection | null;
  readonly autoOffered: boolean;
  readonly claudeCloudAvailable: boolean;
}): NewTaskEnvironmentSelection {
  if (input.stored === "claude-cloud" && input.claudeCloudAvailable) return "claude-cloud";
  if (input.stored === "machine") return "machine";
  return input.autoOffered ? "automatic" : "machine";
}

export type NewTaskDestination =
  | { readonly kind: "machine" }
  | { readonly kind: "cloud" }
  /** Ask the draft's machine whether this task can run in a Claude cloud session. */
  | { readonly kind: "suggest-placement" }
  | { readonly kind: "blocked"; readonly reason: "attachments" };

/**
 * Cloud sessions take text only, and only a Claude task the user has not steered
 * to an existing worktree may be routed there automatically.
 */
export function resolveNewTaskDestination(input: {
  readonly selection: NewTaskEnvironmentSelection;
  readonly taskRoutingOffered: boolean;
  readonly claudeProviderSelected: boolean;
  readonly hasAttachments: boolean;
  readonly hasThreadContexts: boolean;
  readonly hasExistingWorktree: boolean;
}): NewTaskDestination {
  if (input.selection === "claude-cloud") {
    return input.hasAttachments ? { kind: "blocked", reason: "attachments" } : { kind: "cloud" };
  }
  if (
    input.selection === "automatic" &&
    input.taskRoutingOffered &&
    input.claudeProviderSelected &&
    !input.hasAttachments &&
    !input.hasThreadContexts &&
    !input.hasExistingWorktree
  ) {
    return { kind: "suggest-placement" };
  }
  return { kind: "machine" };
}
