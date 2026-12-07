import { createClaudeCloudEnvironmentAtoms } from "@t3tools/client-runtime/state/claudeCloud";

import { connectionAtomRuntime } from "../connection/runtime.ts";

export const claudeCloudEnvironment = createClaudeCloudEnvironmentAtoms(connectionAtomRuntime);
