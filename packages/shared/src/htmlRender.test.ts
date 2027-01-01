import { findHtmlVariantChoice } from "./htmlRender.ts";
import { htmlVariantChoiceTag } from "./htmlRender.ts";
import { htmlVariantFollowUpText } from "./htmlRender.ts";
import { htmlVariantSentText } from "./htmlRender.ts";
import { htmlVariantsFrameHeight } from "./htmlRender.ts";
import { matchHtmlVariantOption } from "./htmlRender.ts";
import { readHtmlRenderContentHeight } from "./htmlRender.ts";
import { readHtmlRenderContentWidth } from "./htmlRender.ts";
import { readHtmlVariantReferences } from "./htmlRender.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  htmlRenderFrameHeight,
  htmlRenderFitHeight,
  htmlRenderHeightFollower,
  injectHtmlRenderBootstrap,
  readHtmlRenderImageRequest,
  readHtmlRenderLinkRequest,
} from "./htmlRender.ts";
import { htmlRenderFromToolItem } from "./toolOutput.ts";

const reference = { attachmentId: "thread-abc-123.html", title: "Chart", height: 420 };

describe("htmlRenderFrameHeight", () => {
  const responsive = {
    attachmentId: "a",
    title: "Report",
    height: 600,
    heights: [
      [728, 350],
      [1000, 700],
      [1144, 250],
    ],
  } as const;

  it("preserves tall measurements through tool output while keeping scrolling frames capped", () => {
    const render = htmlRenderFromToolItem({
      toolName: "html_render",
      output: {
        htmlRender: {
          ...reference,
          height: 2000,
          heights: [
            [430, 7212],
            [520, 6156],
            [640, 5100],
            [728, 4572],
          ],
        },
      },
    })!;
    expect(htmlRenderFitHeight(render, 488)).toBe(6156);
    expect(htmlRenderFitHeight(render, 644)).toBe(5100);
    expect(htmlRenderFitHeight(render, 644, 5320)).toBe(5320);
    expect(htmlRenderFrameHeight(render, 488)).toBe(2000);
  });

  it("uses the last measured height at and above the widest sampled width", () => {
    expect(
      [1143, 1144, 1145, 1300].map((width) => htmlRenderFrameHeight(responsive, width)),
    ).toEqual([700, 250, 250, 250]);
  });
});

describe("htmlRenderHeightFollower", () => {
  it("holds a height loop at one width and follows every width change", () => {
    using _now = vi.spyOn(performance, "now").mockReturnValue(0);
    const follow = htmlRenderHeightFollower();
    const applied: number[] = [];
    const report = (height: number, width: number) =>
      follow(height, width, (next) => applied.push(next));

    for (const height of [100, 200, 100, 200, 100, 200, 100]) report(height, 500);
    expect(applied.splice(0)).toEqual([100, 200, 100, 200, 100, 200, 200]);

    for (let resize = 0; resize < 4; resize++) {
      report(120, 600);
      report(100, 500);
    }
    expect(applied).toEqual([120, 100, 120, 100, 120, 100, 120, 100]);
  });
});

describe("injectHtmlRenderBootstrap", () => {
  it("puts the theme ahead of the page's own head content", () => {
    const html =
      "<!doctype html><html><head><style>:root{--background:red}</style></head><body>x</body></html>";
    const injected = injectHtmlRenderBootstrap(html);
    const themeAt = injected.indexOf('<style id="t3-theme">');
    expect(themeAt).toBeGreaterThan(injected.indexOf("<head>"));
    expect(themeAt).toBeLessThan(injected.indexOf(":root{--background:red}"));
    expect(injected).toContain('<meta charset="utf-8">');
    expect(injected).toContain('name="viewport"');
  });

  it("wraps fragments without a head and keeps existing meta tags", () => {
    const fragment =
      '<meta charset="utf-8"><meta data-if="a<b" name="viewport" content="width=device-width"><p>hi</p>';
    const injected = injectHtmlRenderBootstrap(fragment);
    expect(injected.startsWith("<!doctype html><head>")).toBe(true);
    expect(injected.match(/charset/g)).toHaveLength(1);
    expect(injected.match(/name="viewport"/g)).toHaveLength(1);
    expect(injected.endsWith("<p>hi</p>")).toBe(true);
  });

  it.each(["<!-->", "<!--->", "<!-- x --!>"])(
    "finds the head and viewport after the comment %s",
    (comment) => {
      const html = `${comment}<html><head><meta name="viewport" content="width=1"></head><body><!-- --></body></html>`;
      const injected = injectHtmlRenderBootstrap(html);
      expect(injected.indexOf('<meta charset="utf-8">')).toBe(
        html.indexOf("<head>") + "<head>".length,
      );
      expect(injected.match(/name="viewport"/g)).toHaveLength(1);
    },
  );
});

describe("readHtmlRenderLinkRequest", () => {
  it("accepts only http(s) URLs in an MCP Apps ui/open-link request", () => {
    const link = (url: unknown, modifiers = {}) => ({
      jsonrpc: "2.0",
      id: 1,
      method: "ui/open-link",
      params: { url, ...modifiers },
    });
    expect(readHtmlRenderLinkRequest(link("https://example.com/a"))).toEqual({
      id: 1,
      url: "https://example.com/a",
      metaKey: false,
      ctrlKey: false,
    });
    expect(
      readHtmlRenderLinkRequest(link("https://example.com/a", { metaKey: true, ctrlKey: "yes" })),
    ).toEqual({ id: 1, url: "https://example.com/a", metaKey: true, ctrlKey: false });
    expect(readHtmlRenderLinkRequest(link("javascript:alert(1)"))).toBeUndefined();
    expect(readHtmlRenderLinkRequest(link("file:///etc/passwd"))).toBeUndefined();
    expect(
      readHtmlRenderLinkRequest({
        jsonrpc: "2.0",
        method: "ui/open-link",
        params: { url: "https://example.com" },
      }),
    ).toBeUndefined();
    expect(
      readHtmlRenderLinkRequest({ type: "t3-html-render-link", url: "https://example.com" }),
    ).toBeUndefined();
  });
});

describe("readHtmlRenderImageRequest", () => {
  it("accepts http(s) and inline image URLs in an open-image notification", () => {
    const image = (params: unknown) => ({
      jsonrpc: "2.0",
      method: "t3/notifications/open-image",
      params,
    });
    expect(
      readHtmlRenderImageRequest(image({ src: "data:image/png;base64,AA", name: " Chart " })),
    ).toEqual({ images: [{ src: "data:image/png;base64,AA", name: "Chart" }], index: 0 });
    expect(readHtmlRenderImageRequest(image({ src: "https://example.com/a.png" }))).toEqual({
      images: [{ src: "https://example.com/a.png", name: "Image" }],
      index: 0,
    });
    const boundaryImage = readHtmlRenderImageRequest(
      image({ src: "https://example.com/a.png", name: "a".repeat(199) + "😀" }),
    );
    expect(boundaryImage?.images[0]?.name.isWellFormed()).toBe(true);
    expect(boundaryImage?.images[0]?.name).toBe("a".repeat(199));
    const modifiedEmoji = readHtmlRenderImageRequest(
      image({ src: "https://example.com/a.png", name: "a".repeat(197) + "👍🏽" }),
    );
    expect(modifiedEmoji?.images[0]?.name).toBe("a".repeat(197));
    expect(readHtmlRenderImageRequest(image({ src: "javascript:alert(1)" }))).toBeUndefined();
    expect(readHtmlRenderImageRequest(image({ src: "data:text/html,<p>" }))).toBeUndefined();
    expect(readHtmlRenderImageRequest(image({ src: "blob:null/1" }))).toBeUndefined();
  });

  it("opens an image the page rendered from an octet-stream data URL", () => {
    const src = "data:application/octet-stream;base64,/9j/4AAQSkZJRg==";
    expect(
      readHtmlRenderImageRequest({
        jsonrpc: "2.0",
        method: "t3/notifications/open-image",
        params: { src, name: "Photo", images: [{ src, name: "Photo" }], index: 0 },
      }),
    ).toEqual({ images: [{ src, name: "Photo" }], index: 0 });
    for (const generic of ["data:binary/octet-stream;base64,AA", "data:;base64,AA"]) {
      expect(
        readHtmlRenderImageRequest({
          jsonrpc: "2.0",
          method: "t3/notifications/open-image",
          params: { src: generic },
        }),
      ).toEqual({ images: [{ src: generic, name: "Image" }], index: 0 });
    }
  });
});

describe("htmlRenderFromToolItem", () => {
  const result = { htmlRender: reference, message: "Rendered above your reply." };

  it("reads the reference from each provider's result envelope", () => {
    for (const [toolName, output] of [
      ["mcp__t3-code__html_render", [{ type: "text", text: JSON.stringify(result) }]],
      ["t3-code.html_render", { structuredContent: result, content: [] }],
      ["t3-code-thread_1_html_render", JSON.stringify(result)],
      ["html_render", result],
      // OpenCode 2 Code Mode reports a script's nested html_render call as one `execute` item.
      ["execute", JSON.stringify(result)],
      // Antigravity runs the `acp-mcp-call` terminal fallback and wraps its stdout.
      [
        "t3-code.html_render",
        {
          output: `Created At: 2026-11-19T02:54:02Z\nCompleted At: 2026-11-19T02:54:02Z\nCommand exited with code 0.\n\nCommand output:\n${JSON.stringify({ content: [], structuredContent: result, isError: false })}\r\n`,
          exit_code: 0,
        },
      ],
    ] as const) {
      expect(htmlRenderFromToolItem({ toolName, output })).toEqual(reference);
    }
  });
});

describe("readHtmlVariantReferences", () => {
  const page = (id: string, label: string) => ({
    attachmentId: id,
    title: "Home",
    height: 400,
    label,
  });
  it("accepts two to twenty-six labeled pages and trims labels", () => {
    expect(readHtmlVariantReferences([page("a", " Dense "), page("b", "Airy")])).toMatchObject([
      { attachmentId: "a", label: "Dense" },
      { attachmentId: "b", label: "Airy" },
    ]);
  });
  it("accepts five and twenty-six pages", () => {
    const pages = (count: number) =>
      Array.from({ length: count }, (_, index) => page(`id${index}`, `Option ${index}`));
    expect(readHtmlVariantReferences(pages(5))).toHaveLength(5);
    expect(readHtmlVariantReferences(pages(26))).toHaveLength(26);
  });
  it("rejects one page, twenty-seven pages, a bad page, or an empty label", () => {
    expect(readHtmlVariantReferences([page("a", "A")])).toBe(undefined);
    expect(
      readHtmlVariantReferences(Array.from({ length: 27 }, (_, i) => page(`id${i}`, `L${i}`))),
    ).toBe(undefined);
    expect(readHtmlVariantReferences([page("a", "A"), { title: "x" }])).toBe(undefined);
    expect(readHtmlVariantReferences([page("a", "A"), page("b", "  ")])).toBe(undefined);
  });
});

describe("htmlVariantsFrameHeight", () => {
  it("uses the tallest variant so the grid lines up", () => {
    const variants = [
      { attachmentId: "a", title: "x", height: 300, label: "A" },
      { attachmentId: "b", title: "x", height: 520, label: "B" },
    ];
    expect(htmlVariantsFrameHeight(variants, 728)).toBe(520);
  });
});

it("labels follow-ups by letter", () => {
  expect(htmlVariantFollowUpText(1, "Dense cards")).toBe("Continue with variant B (Dense cards): ");
});

describe("findHtmlVariantChoice", () => {
  const variants = [{ label: "Dense" }, { label: "Airy" }, { label: "Bold (v2)" }];
  it("reads a localized choice and its note", () => {
    expect(findHtmlVariantChoice(variants, ["Escolhi B (Airy): mais espaço no topo"])).toEqual({
      index: 1,
      note: "mais espaço no topo",
    });
    expect(
      findHtmlVariantChoice(variants, [`I chose ${htmlVariantChoiceTag(2, "Bold (v2)")}`]),
    ).toEqual({
      index: 2,
      note: "",
    });
  });
  it("reads back a choice sent without a note", () => {
    const text = `Escolhi ${htmlVariantChoiceTag(2, "Bold (v2)")}`;
    const sent = htmlVariantSentText({ index: 2, label: "Bold (v2)", text });
    expect(sent).toBe("Escolhi C (Bold (v2)).");
    expect(findHtmlVariantChoice(variants, [sent])).toEqual({ index: 2, note: "" });
  });
  it("still reads the old English follow-up", () => {
    expect(findHtmlVariantChoice(variants, [htmlVariantFollowUpText(0, "Dense") + "ok"])).toEqual({
      index: 0,
      note: "ok",
    });
  });
  it("uses the first matching message and ignores unrelated or mid-text mentions", () => {
    expect(
      findHtmlVariantChoice(variants, [
        "looks good",
        "A long message that only later mentions B (Airy): nope",
        "line one\nA (Dense): nope",
        "Escolhi A (Dense): first",
        "Escolhi B (Airy): second",
      ]),
    ).toEqual({ index: 0, note: "first" });
    expect(findHtmlVariantChoice(variants, ["XB (Airy): glued"])).toBe(null);
    expect(findHtmlVariantChoice(variants, ["Escolhi B (Other): x"])).toBe(null);
  });
});

describe("readHtmlRenderContentWidth", () => {
  const message = (params: unknown) => ({
    jsonrpc: "2.0",
    method: "ui/notifications/size-changed",
    params,
  });
  it("reads the optional width next to the height", () => {
    expect(readHtmlRenderContentWidth(message({ height: 300, width: 440 }))).toBe(440);
    expect(readHtmlRenderContentHeight(message({ height: 300, width: 440 }))).toBe(300);
    expect(readHtmlRenderContentWidth(message({ height: 300 }))).toBe(undefined);
    expect(readHtmlRenderContentWidth(message({ height: 300, width: "440" }))).toBe(undefined);
  });
});

describe("matchHtmlVariantOption", () => {
  const options = [
    { label: "A Pendência numa linha (Recomendado)" },
    { label: "B Pendentes primeiro" },
    { label: "C Ícones de checklist" },
  ];

  it("matches the option that names the variant's letter", () => {
    expect(matchHtmlVariantOption(options, 0, "Pendência numa linha só")).toBe(0);
    expect(matchHtmlVariantOption([{ label: "Opção B" }, { label: "Opção A" }], 0, "x")).toBe(1);
  });

  it("falls back to the label, ignoring accents and the recommended mark", () => {
    const unlettered = [{ label: "Pendentes primeiro" }, { label: "Icones de checklist" }];
    expect(matchHtmlVariantOption(unlettered, 2, "Ícones de checklist")).toBe(1);
  });

  it("ignores punctuation when two options share a letter", () => {
    const options = [
      { label: "A + botões de regra do C (Recomendado)" },
      { label: "A: cartões no centro" },
      { label: "B: pílula preta" },
      { label: "C: pilha no canto" },
    ];
    expect(matchHtmlVariantOption(options, 0, "Cartões no centro, acima do dock")).toBe(1);
    expect(matchHtmlVariantOption(options, 1, "Pílula preta saindo do dock")).toBe(2);
  });

  it("does not guess when nothing or several options match", () => {
    expect(matchHtmlVariantOption([{ label: "Sim" }, { label: "Não" }], 0, "Compacto")).toBe(-1);
    expect(matchHtmlVariantOption([{ label: "Ana" }, { label: "a nova" }], 0, "Outra")).toBe(-1);
    expect(matchHtmlVariantOption([{ label: "Sim" }, { label: "Não" }], 0, "Simples")).toBe(-1);
    expect(
      matchHtmlVariantOption([{ label: "A fazer agora" }, { label: "Depois" }], 1, "Mais tarde"),
    ).toBe(-1);
    expect(matchHtmlVariantOption([{ label: "Card" }, { label: "Card compacto" }], 3, "Card")).toBe(
      -1,
    );
  });
});
