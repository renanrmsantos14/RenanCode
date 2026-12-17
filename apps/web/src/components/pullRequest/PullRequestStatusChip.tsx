import { resolvePullRequestDetailChecks } from "@t3tools/client-runtime/pull-request-checks";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { selectEnvironmentQueryData } from "@t3tools/client-runtime/state/runtime";
import { AuthSourceControlWriteScope } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { cloneElement, use, useState, type ComponentProps } from "react";

import { usePullRequestChecksRefresh } from "~/hooks/usePullRequestChecksRefresh";
import { cn } from "~/lib/utils";
import { useServerConfigs } from "~/state/entities";
import { pullRequestEnvironment } from "~/state/pullRequests";
import {
  useEnvironmentQueryIsNewer,
  useEnvironmentQueryRefresh,
  useEnvironmentQuerySelector,
} from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useUiStateStore } from "~/uiStateStore";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import {
  allowedPullRequestMergeMethods,
  resolvePullRequestMergeMethod,
  resolveThreadPanelPullRequestAction,
} from "./pullRequestDetail.logic";
import {
  pullRequestChecksStatePresentation,
  pullRequestChecksState,
  resolvePullRequestState,
} from "./pullRequestPresentation";
import {
  mergeNeedsConfirmation,
  pullRequestChipCounts,
  pullRequestChipTone,
  type PullRequestChipTone,
} from "./pullRequestStatusChip.logic";
import { ChecksBody } from "./PullRequestChecksPopover";
import { PullRequestLinkPreview, PullRequestPreviewCloseContext } from "./PullRequestLinkPreview";
import {
  usePullRequestActionRunner,
  usePullRequestDefaultMergeMethodResolver,
} from "./usePullRequestActions";

const DOT_CLASS: Record<Exclude<PullRequestChipTone, "running" | "merged">, string> = {
  passing: "bg-emerald-600 dark:bg-emerald-300/90",
  failing: "bg-destructive",
  closed: "bg-muted-foreground/70",
  idle: "bg-muted-foreground/40",
};

/**
 * A `#N` reference in a reply, shown as a pill that carries the pull request's CI state. It reads
 * the same detail and checks queries as the thread's pull request row, so one request serves every
 * mention of that pull request. Without a detail (an issue number, a failed read) it stays a link.
 */
export function PullRequestStatusChip(props: ComponentProps<typeof PullRequestLinkPreview>) {
  const { link, target } = props;
  const { environmentId, input: reference } = target;
  const gt = useGT();
  const m = useMessages();
  const serverConfigs = useServerConfigs();
  const canWrite = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const detailAtom = pullRequestEnvironment.detail({
    environmentId,
    input: { ...reference, allowStale: false },
  });
  const detailData = useEnvironmentQuerySelector(detailAtom, selectEnvironmentQueryData);
  const detailQuery = useEnvironmentQueryRefresh(detailAtom);
  const supportsChecks =
    serverConfigs.get(environmentId)?.environment.capabilities.pullRequestChecks === true;
  const checksAtom =
    supportsChecks && detailData !== null
      ? pullRequestEnvironment.checks({ environmentId, input: reference })
      : null;
  const checksData = useEnvironmentQuerySelector(checksAtom, selectEnvironmentQueryData);
  const checksQuery = useEnvironmentQueryRefresh(checksAtom);
  const checksAreNewer = useEnvironmentQueryIsNewer(checksAtom, detailAtom);
  const detail = resolvePullRequestDetailChecks(detailData, checksData, checksAreNewer);
  const open = detail?.state === "open";
  usePullRequestChecksRefresh({
    refresh: () => {
      if (!checksQuery.isPending() && !detailQuery.isPending()) checksQuery.refresh();
    },
    enabled: open && checksAtom !== null,
    key: `chat-pr-chip:${environmentId}:${reference.projectId}:${reference.host}:${reference.repository}:${reference.number}`,
    checks: detail?.checks ?? [],
  });

  const terminology = sourceControlClients.get(detail?.provider).changeRequest;
  const { actionPending, perform } = usePullRequestActionRunner({
    environmentId,
    reference,
    headSha: detail?.headSha,
    terminology,
    onSuccess: () => detailQuery.refresh(),
    onFailure: () => detailQuery.refresh(),
  });
  const lastSelectedMergeMethod = useUiStateStore((state) => state.pullRequestMergeMethod);
  const resolveProjectDefaultMergeMethod = usePullRequestDefaultMergeMethodResolver(
    environmentId,
    reference.projectId,
  );
  const [confirmingMerge, setConfirmingMerge] = useState(false);

  if (detail === null) return <PullRequestLinkPreview {...props} />;

  const tone = pullRequestChipTone(detail);
  const checksRollup = pullRequestChecksState(detail.checks);
  const { passed, total } = pullRequestChipCounts(detail.checks);
  const mergeMethod = resolvePullRequestMergeMethod(
    allowedPullRequestMergeMethods(detail),
    null,
    resolveProjectDefaultMergeMethod(),
    lastSelectedMergeMethod,
  );
  const canMerge = canWrite && resolveThreadPanelPullRequestAction(detail) === "merge";
  const merged = resolvePullRequestState({ state: "merged", isDraft: false }, m);
  const toneLabel =
    tone === "merged"
      ? merged.label
      : checksRollup === null
        ? null
        : pullRequestChecksStatePresentation(checksRollup, m).label;

  const indicator =
    tone === "merged" ? (
      <merged.Icon aria-hidden className={cn("size-3 shrink-0", merged.toneClassName)} />
    ) : tone === "running" ? (
      <span aria-hidden className="text-warning-foreground inline-flex shrink-0">
        <Spinner size="xs" />
      </span>
    ) : (
      <span aria-hidden className={cn("size-[7px] shrink-0 rounded-full", DOT_CLASS[tone])} />
    );

  const chipLink = cloneElement(
    link,
    {
      className: cn(
        link.props.className,
        "inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2 py-px align-baseline text-xs font-semibold leading-snug no-underline hover:no-underline",
      ),
    },
    indicator,
    link.props.children,
    tone === "merged" ? <span className="font-medium">{gt`merged`}</span> : null,
    toneLabel === null ? null : <span className="sr-only">{toneLabel}</span>,
  );

  const requestMerge = (closePreview: () => void) => {
    if (mergeNeedsConfirmation(detail.baseBranch)) {
      closePreview();
      setConfirmingMerge(true);
      return;
    }
    void perform("merge", mergeMethod);
  };

  return (
    <>
      <PullRequestLinkPreview
        {...props}
        link={chipLink}
        popup={
          <div className="grid min-w-0 gap-2">
            <p className="min-w-0 text-pretty text-sm font-medium leading-snug">
              {gt`#${{ number: detail.number }} · ${{ title: detail.title }} · ${{ passed }}/${{ total }} checks`}
            </p>
            <ChecksBody checks={detail.checks} threadRef={null} environmentId={environmentId} />
            {canMerge ? (
              <MergeButton pending={actionPending} onRequest={requestMerge}>
                {gt`ok · merge`}
              </MergeButton>
            ) : null}
          </div>
        }
      />
      {canMerge ? (
        <AlertDialog open={confirmingMerge} onOpenChange={setConfirmingMerge}>
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>{gt`Merge into main?`}</AlertDialogTitle>
              <AlertDialogDescription>
                {gt`Merging into main publishes a release. Continue?`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" size="sm" />}>
                <T>Cancel</T>
              </AlertDialogClose>
              <Button
                size="sm"
                disabled={actionPending}
                onClick={() => {
                  setConfirmingMerge(false);
                  void perform("merge", mergeMethod);
                }}
              >
                <T context="verb, merges a pull request">Merge</T>
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      ) : null}
    </>
  );
}

function MergeButton(props: {
  pending: boolean;
  onRequest: (closePreview: () => void) => void;
  children: string;
}) {
  // The preview card stays open under the pointer and would cover the confirm dialog's buttons.
  const closePreview = use(PullRequestPreviewCloseContext);
  return (
    <Button
      size="xs"
      className="justify-self-start"
      disabled={props.pending}
      onClick={() => props.onRequest(closePreview)}
    >
      {props.pending ? <Spinner size="xs" /> : null}
      {props.children}
    </Button>
  );
}
