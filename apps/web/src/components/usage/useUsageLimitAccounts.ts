import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import {
  collectLimitAccounts,
  limitAccountsBesideClaude,
  selectClaudeUsageAccounts,
} from "@t3tools/shared/usageLimits";

import { useNowMinute } from "../../hooks/useNowMinute";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";

/** The environment's Claude accounts and every other provider's limit accounts, as of this minute. */
export function useUsageLimitAccounts(environmentId: EnvironmentId) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const presentation = useAtomValue(environmentPresentations.presentationsWithProvidersAtom).get(
    environmentId,
  );
  const claudeAccounts = selectClaudeUsageAccounts({
    providers: config?.providers ?? [],
    sources: config?.usageLimitSources,
    now,
  });
  const otherAccounts = limitAccountsBesideClaude(
    collectLimitAccounts(presentation ? new Map([[environmentId, presentation]]) : new Map()),
  );
  return { now, claudeAccounts, otherAccounts };
}
