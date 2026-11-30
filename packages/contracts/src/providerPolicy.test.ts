import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { ProviderInteractionMode } from "./providerPolicy.ts";

const decode = Schema.decodeUnknownSync(ProviderInteractionMode);
const encode = Schema.encodeSync(ProviderInteractionMode);

describe("ProviderInteractionMode", () => {
  it("reads the removed Design mode as default", () => {
    expect(decode("design")).toBe("default");
    expect(decode("plan")).toBe("plan");
    expect(encode("default")).toBe("default");
  });
});
