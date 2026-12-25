import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PullRequestPollingReason } from "@t3tools/contracts/pullRequest";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import { useGT } from "gt-react";
import { RadioIcon, TimerIcon } from "lucide-react";

import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQueryData } from "~/state/query";
import { environmentThreadDetails } from "~/state/threads";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

// The desktop title bar drags the window and takes the pointer from anything that is not a control.
const INDICATOR_CLASS = "flex shrink-0 [-webkit-app-region:no-drag]";

function useThreadRepository(threadRef: ScopedThreadRef) {
  return useAtomValue(environmentThreadDetails.quietThreadAtom(threadRef), (thread) => {
    const link = visibleThreadPullRequests(thread?.projection.thread.pullRequests ?? [])[0];
    return link === undefined ? null : `${link.host}\n${link.repository}`;
  });
}

export function PullRequestDeliveryIndicator({
  threadRef,
}: {
  readonly threadRef: ScopedThreadRef;
}) {
  const repository = useThreadRepository(threadRef);
  const [host, name] = repository?.split("\n") ?? [];
  const delivery = useEnvironmentQueryData(
    host === undefined || name === undefined
      ? null
      : pullRequestEnvironment.delivery({
          environmentId: threadRef.environmentId,
          input: { host, repository: name },
        }),
  );
  const gt = useGT();
  if (delivery === null) return null;

  if (delivery.mode === "webhook") {
    const label = gt`Live: GitHub notifies this machine about this PR`;
    return (
      <SharedTooltipTrigger
        label={label}
        side="bottom"
        render={<span role="img" aria-label={label} className={INDICATOR_CLASS} />}
      >
        <RadioIcon aria-hidden className="size-3.5 text-muted-foreground/70" />
      </SharedTooltipTrigger>
    );
  }

  const reasons: Record<PullRequestPollingReason, string> = {
    "connect-off": gt`T3 Connect is off, so GitHub can't reach this machine.`,
    policy: gt`Webhooks are turned off for this machine.`,
    "unsupported-host": gt`This host doesn't send webhooks to T3 Code.`,
    "not-watched": gt`No one is watching this PR yet.`,
    failed: gt`Couldn't set up the GitHub webhook for this repository.`,
  };
  const label = gt`Polling: checking GitHub every few minutes. ${{ reason: reasons[delivery.reason] }}`;
  return (
    <SharedTooltipTrigger
      label={label}
      side="bottom"
      render={<span role="img" aria-label={label} className={INDICATOR_CLASS} />}
    >
      <TimerIcon aria-hidden className="size-3.5 text-warning" />
    </SharedTooltipTrigger>
  );
}
