import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { createFileRoute } from "@tanstack/react-router";

import { ActionsPage, type ActionsSearch } from "../components/actions/ActionsPage";
import { isActionsFilterStatus } from "../components/actions/actionsRun.logic";

const sliceParam = (value: unknown) => {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string") return undefined;
  const sliced = text.slice(0, splitsSurrogatePair(text, 200) ? 199 : 200);
  return sliced.trim() ? sliced : undefined;
};

export const Route = createFileRoute("/_chat/actions")({
  validateSearch: (raw: Record<string, unknown>): ActionsSearch => ({
    env: sliceParam(raw.env),
    project: sliceParam(raw.project),
    status: isActionsFilterStatus(raw.status) ? raw.status : undefined,
    branch: sliceParam(raw.branch),
    workflow: sliceParam(raw.workflow),
    repo: sliceParam(raw.repo),
    run: sliceParam(raw.run),
    job: sliceParam(raw.job),
  }),
  component: ActionsPage,
});
