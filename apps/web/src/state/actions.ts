import { createActionsEnvironmentAtoms } from "@t3tools/client-runtime/state/actions";

import { connectionAtomRuntime } from "../connection/runtime";

export const actionsEnvironment = createActionsEnvironmentAtoms(connectionAtomRuntime);
