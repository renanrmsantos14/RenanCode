import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  deriveWasteReceipt,
  wasteFindingKey,
  type WasteFinding,
} from "@t3tools/client-runtime/work-log/waste-receipt";
import { T, Var, useGT, plural, part } from "gt-react";
import { ChevronRightIcon, ReceiptTextIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { formatBytes } from "~/lib/formatBytes";
import { readRunWasteInput } from "../../state/entities";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";

/** Collapsed line under a finished response naming where the run spent tokens for nothing. */
export function WasteReceipt({ threadRef, runId }: { threadRef: ScopedThreadRef; runId: RunId }) {
  const gt = useGT();
  const rules = useEnvironmentSettings(
    threadRef.environmentId,
    (settings) => settings.wasteReceipt,
  );
  const input = readRunWasteInput(threadRef, runId);
  const findings = input === null ? [] : deriveWasteReceipt({ ...input, rules });
  if (findings.length === 0) return null;

  return (
    <div className="mt-1 text-xs text-muted-foreground">
      <Collapsible>
        <CollapsibleTrigger className="flex items-center gap-1.5 rounded-sm py-0.5 hover:text-foreground">
          <ReceiptTextIcon aria-hidden className="size-3" />
          <span>
            {gt`${plural({ count: findings.length }, { "=1": "Waste receipt: 1 finding", other: part`Waste receipt: ${{ count: findings.length }} findings` })}`}
          </span>
          <ChevronRightIcon
            aria-hidden
            className="size-3 transition-transform motion-reduce:transition-none [[data-panel-open]_&]:rotate-90"
          />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <ul className="mt-1 flex flex-col gap-1.5 border-l border-border/70 pl-3">
            {findings.map((finding) => (
              <li key={wasteFindingKey(finding)} className="min-w-0">
                <WasteFindingLine finding={finding} />
              </li>
            ))}
          </ul>
          <p className="mt-1.5 pl-3 text-2xs text-muted-foreground/70">
            <T>
              Thresholds live under <code className="font-mono">wasteReceipt</code> in the server
              settings.json and apply without a rebuild.
            </T>
          </p>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

function Target({ children }: { children: string }) {
  return <code className="break-all font-mono text-foreground/80">{children}</code>;
}

function WasteFindingLine({ finding }: { finding: WasteFinding }) {
  switch (finding.kind) {
    case "repeated-read":
      return (
        <>
          <T>
            Read{" "}
            <Var>
              <Target>{finding.target}</Target>
            </Var>{" "}
            <Var>{finding.count}</Var> times
          </T>
          <Why>
            <T>Same file and range each time; the first read was already in context.</T>
          </Why>
        </>
      );
    case "large-output":
      return (
        <>
          <T>
            <Var>{formatBytes(finding.bytes)}</Var> of output from{" "}
            <Var>
              <Target>{finding.target}</Target>
            </Var>
          </T>
          <Why>
            {finding.filtered ? (
              <T>Large even after filtering; narrow the filter or the range.</T>
            ) : (
              <T>Read whole; pipe it through head, tail or rg, or read a range.</T>
            )}
          </Why>
        </>
      );
    case "heavy-model-subagent":
      return (
        <>
          <T>
            <Var>
              <Target>{finding.model}</Target>
            </Var>{" "}
            ran the <Var>{finding.subagent}</Var> search subagent
          </T>
          <Why>
            <T>Searching does not need the heaviest model; a small one such as Haiku does it.</T>
          </Why>
        </>
      );
    case "heavy-model-search":
      return (
        <>
          <T>
            <Var>
              <Target>{finding.model}</Target>
            </Var>{" "}
            only read and searched (<Var>{finding.tools}</Var> calls)
          </T>
          <Why>
            <T>A lookup-only turn fits a smaller model or a search subagent.</T>
          </Why>
        </>
      );
  }
}

function Why({ children }: { children: ReactNode }) {
  return <span className="block text-muted-foreground/80">{children}</span>;
}
