import { describe, expect, it } from "vite-plus/test";

import { isSystemBrowserFile, resolveMarkdownFileClickAction } from "./MarkdownFileLink.logic";

const click = (overrides: Partial<Parameters<typeof resolveMarkdownFileClickAction>[0]>) =>
  resolveMarkdownFileClickAction({
    modifierPressed: false,
    canOpenInSystemBrowser: false,
    canOpenInEditor: true,
    useBrowserPrimaryAction: false,
    ...overrides,
  });

describe("resolveMarkdownFileClickAction", () => {
  it("opens browser-renderable files in the system browser on a plain click", () => {
    expect(click({ canOpenInSystemBrowser: true })).toBe("system-browser");
  });

  it("opens browser-renderable files in the integrated viewer with Ctrl/Cmd", () => {
    expect(click({ canOpenInSystemBrowser: true, modifierPressed: true })).toBe("preview");
    expect(
      click({ canOpenInSystemBrowser: true, modifierPressed: true, useBrowserPrimaryAction: true }),
    ).toBe("browser");
  });

  it("keeps the integrated viewer and Ctrl/Cmd editor for other files", () => {
    expect(click({})).toBe("preview");
    expect(click({ modifierPressed: true })).toBe("editor");
    expect(click({ modifierPressed: true, canOpenInEditor: false })).toBe("preview");
  });
});

describe("isSystemBrowserFile", () => {
  it("matches html, pdf and images but not code", () => {
    expect(isSystemBrowserFile("/home/r/relatorios/validacao.HTML")).toBe(true);
    expect(isSystemBrowserFile("/tmp/a.pdf")).toBe(true);
    expect(isSystemBrowserFile("/tmp/a.jpeg")).toBe(true);
    expect(isSystemBrowserFile("/tmp/a.ts")).toBe(false);
    expect(isSystemBrowserFile("/tmp/README.md")).toBe(false);
  });
});
