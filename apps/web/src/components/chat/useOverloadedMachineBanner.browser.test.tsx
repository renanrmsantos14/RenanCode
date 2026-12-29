import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { CALM_HOST_PRESSURE, type HostPressure } from "@t3tools/contracts/resourceTelemetry";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ComposerBannerStack } from "./ComposerBannerStack";
import { useOverloadedMachineBanner } from "./useOverloadedMachineBanner";

const state = vi.hoisted(() => ({
  pressure: undefined as HostPressure | undefined,
  configAtom: Symbol("configAtom"),
}));
vi.mock("../../state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/server")>();
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: () => state.configAtom },
  };
});
vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  return {
    ...actual,
    useAtomValue: (atom: unknown, ...rest: ReadonlyArray<unknown>) =>
      atom === state.configAtom
        ? { hostPressure: state.pressure }
        : (actual.useAtomValue as (...args: ReadonlyArray<unknown>) => unknown)(atom, ...rest),
  };
});

const environmentId = EnvironmentId.make("cups");

function Harness(props: { readonly offered?: boolean; readonly onSend: () => void }) {
  const item = useOverloadedMachineBanner({
    environmentId,
    offered: props.offered ?? true,
    onSendToClaudeCloud: props.onSend,
  });
  return <ComposerBannerStack items={item ? [item] : []} />;
}

describe("useOverloadedMachineBanner", () => {
  it("offers Claude cloud when the machine is severely overloaded", async () => {
    state.pressure = { ...CALM_HOST_PRESSURE, memory: "severe" };
    const onSend = vi.fn();
    await using screen = await render(<Harness onSend={onSend} />);
    expect(screen.container.textContent).toContain("This machine is overloaded");
    await userEvent.click(page.getByRole("button", { name: "Send to Claude cloud" }));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("stays hidden when pressure is only elevated", async () => {
    state.pressure = { ...CALM_HOST_PRESSURE, memory: "elevated" };
    await using screen = await render(<Harness onSend={vi.fn()} />);
    expect(screen.container.textContent).toBe("");
  });

  it("stays hidden when the draft does not offer it", async () => {
    state.pressure = { ...CALM_HOST_PRESSURE, disk: "severe" };
    await using screen = await render(<Harness offered={false} onSend={vi.fn()} />);
    expect(screen.container.textContent).toBe("");
  });
});
