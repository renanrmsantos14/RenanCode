import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { CommandId, ThreadId } from "@t3tools/contracts";
import { expect } from "e2e";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

const uuid = Effect.flatMap(SecureRandom.SecureRandom, (random) => random.uuidV4());

/** Nests a thread under a parent the way `t3_thread_launch` with `forParent` does. */
const nestUnder = Effect.fn("scenario.nestUnder")(
  function* (origin: string, threadId: string, parentThreadId: string) {
    const client = yield* rpcClient(T3_HOME, origin);
    yield* client["orchestration.dispatchCommand"]({
      type: "thread.lineage.set",
      commandId: CommandId.make(yield* uuid),
      threadId: ThreadId.make(threadId),
      parentThreadId: ThreadId.make(parentThreadId),
      subsession: true,
    });
  },
  Effect.scoped,
  Effect.provide(NodeCrypto.layer),
);

test(
  "Subsessions nest under their parent in the sidebar",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const sidebarRow = (title: string) =>
      browser.locator('[data-testid^="sidebar-row-"]').filter({ hasText: title }).first();
    const project = await t3.project("demo");
    const mother = await t3.thread({ project, title: "Mother", messages: ["first"] });
    const child = await t3.thread({ project, title: "Child", messages: ["first"] });
    const launched = await t3.thread({ project, title: "Launched", messages: ["first"] });
    await runPromise(nestUnder(app.baseUrl ?? "", child.threadId, mother.threadId));
    await runPromise(nestUnder(app.baseUrl ?? "", launched.threadId, mother.threadId));

    // 1. The mother carries the arrow; opened, it lists both children under "Subsessions".
    await t3.open(mother);
    await screen
      .getByRole("button", "Thread actions for Mother", { exact: true })
      .waitFor({ timeout: 60_000 });
    const toggle = screen.getByRole("button", "Show subsessions");
    await expect(toggle).toBeVisible();
    await expect(sidebarRow("Launched")).not.toBeVisible();
    await expect(sidebarRow("Child")).not.toBeVisible();
    await app.screenshot("1-collapsed");
    await toggle.tap();
    const group = screen.getByRole("list", "Subsessions");
    await expect(group).toBeVisible();
    await expect(group.getByText("Child", { exact: true })).toBeVisible();
    await expect(group.getByText("Launched", { exact: true })).toBeVisible();
    await app.screenshot("1-expanded");

    // 2. Clicking a subsession and coming back keeps the arrow open; a route to a child opens it too.
    await group.getByText("Launched", { exact: true }).tap();
    await screen.getByRole("button", "Thread actions for Launched").waitFor();
    await sidebarRow("Mother").tap();
    await screen.getByRole("button", "Thread actions for Mother", { exact: true }).waitFor();
    await expect(screen.getByRole("button", "Hide subsessions")).toBeVisible();
    await app.screenshot("2-back-on-parent");
    await screen.getByRole("button", "Hide subsessions").tap();
    await expect(sidebarRow("Launched")).not.toBeVisible();
    await t3.open(launched);
    await screen.getByRole("button", "Thread actions for Launched").waitFor({ timeout: 60_000 });
    await expect(screen.getByRole("button", "Hide subsessions")).toBeVisible();
    await expect(group.getByText("Launched", { exact: true })).toBeVisible();
    await app.screenshot("2-route-opens-parent");

    // 3. Detach from parent sends the launched thread back to the root.
    await screen.getByRole("button", "Thread actions for Launched").tap();
    await screen.getByRole("menuitem", "Detach from parent").tap();
    await expect(group.getByText("Launched", { exact: true })).not.toBeVisible();
    await expect(sidebarRow("Launched")).toBeVisible();
    await expect(screen.getByRole("button", "Show subsessions")).toBeVisible();
    await expect(sidebarRow("Child")).not.toBeVisible();
    await app.screenshot("3-detached");

    // 4. Archiving the mother takes the remaining child along; unarchiving brings it back nested.
    await sidebarRow("Mother").tap();
    await screen.getByRole("button", "Thread actions for Mother", { exact: true }).tap();
    await screen.getByRole("menuitem", "Archive thread").tap();
    await expect(sidebarRow("Mother")).not.toBeVisible();
    await expect(sidebarRow("Child")).not.toBeVisible();
    await expect(sidebarRow("Launched")).toBeVisible();
    await app.screenshot("4-archived");
    await t3.open("/settings/archived");
    await expect(screen.getByRole("button", "Unarchive Child")).toBeVisible();
    await app.screenshot("4-archived-list");
    await screen.getByRole("button", "Unarchive Mother", { exact: true }).tap();
    await expect(screen.getByRole("button", "Unarchive Child")).not.toBeVisible();
    await t3.open(mother);
    await screen.getByRole("button", "Show subsessions").tap();
    await expect(group.getByText("Child", { exact: true })).toBeVisible();
    await app.screenshot("4-unarchived-nested");
  },
);
