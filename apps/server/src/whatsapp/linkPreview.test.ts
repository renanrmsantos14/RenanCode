import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as WhatsAppLinkPreview from "./linkPreview.ts";

it("finds up to three distinct links without trailing punctuation", () => {
  expect(
    WhatsAppLinkPreview.linksIn(
      "veja https://a.example/x. e (https://b.example/wiki/T_(x)) https://a.example/x https://c.example https://d.example",
    ),
  ).toEqual(["https://a.example/x", "https://b.example/wiki/T_(x)", "https://c.example"]);
});

it("keeps a page's title and visible text, not its scripts or styles", () => {
  const page = WhatsAppLinkPreview.readableHtml(
    `<html><head><title>Pre&ccedil;o &amp; prazo</title><style>p{}</style>
     <meta name="description" content="Resumo"></head>
     <body><script>alert("x")</script><p>Primeiro&nbsp;item</p><div>Segundo <b>item</b></div></body></html>`,
  );
  expect(page.title).toBe("Preço & prazo");
  expect(page.text).toBe("Resumo\nPrimeiro item\nSegundo item");
});

it.effect("reads public pages and refuses private addresses, even after a redirect", () =>
  Effect.gen(function* () {
    yield* HttpRouter.serve(
      Layer.mergeAll(
        HttpRouter.add(
          "GET",
          "/page",
          HttpServerResponse.text("<title>Cardápio</title><p>Almoço às 12h</p>", {
            contentType: "text/html; charset=utf-8",
          }),
        ),
        HttpRouter.add("GET", "/moved", HttpServerResponse.redirect("/page")),
        HttpRouter.add("GET", "/private", HttpServerResponse.redirect("http://localhost/page")),
        HttpRouter.add(
          "GET",
          "/image",
          HttpServerResponse.text("binary", { contentType: "image/png" }),
        ),
      ),
      { disableListenLog: true, disableLogger: true },
    ).pipe(Layer.build);
    const origin = HttpServer.formatAddress((yield* HttpServer.HttpServer).address);
    const previews = yield* WhatsAppLinkPreview.make(["127.0.0.1"]);

    const text = yield* previews.withPreviews(`olha ${origin}/moved e ${origin}/private`);
    expect(text).toBe(
      [
        `olha ${origin}/moved e ${origin}/private`,
        `[Link: ${origin}/moved]\nCardápio\nAlmoço às 12h`,
        `[Link ${origin}/private could not be read.]`,
      ].join("\n\n"),
    );
    expect(yield* previews.withPreviews("http://10.0.0.1/admin")).toContain(
      "[Link http://10.0.0.1/admin could not be read.]",
    );
    expect(yield* previews.withPreviews(`${origin}/image`)).toContain("could not be read");
    expect(yield* previews.withPreviews("sem links")).toBe("sem links");
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);
