import type { ActionsRepositoryErrorKind } from "@t3tools/contracts/actions";
import { msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

const ERROR_MESSAGES = {
  forbidden: msg("GitHub denied access to Actions for this repository."),
  rate_limited: msg("The GitHub API limit was reached. Try again in a few minutes."),
  not_found: msg("This repository or its runs were not found on GitHub."),
  conflict: msg("GitHub refused because of the run's current state."),
  unknown: msg("Could not read the runs of this repository."),
} as const satisfies Record<ActionsRepositoryErrorKind, string>;

export const actionsRepositoryErrorLabel = (
  kind: ActionsRepositoryErrorKind,
  resolve: MessageResolver,
) => resolve(ERROR_MESSAGES[kind]);
