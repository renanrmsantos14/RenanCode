import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as McpWebhookTransport from "../mcp/McpWebhookTransport.ts";

// Participants' links are read by the server, so the agent sees the page without fetching it.
const MAX_LINKS = 3;
const FETCH_TIMEOUT = "10 seconds";
const MAX_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 3;
const MAX_TEXT = 4_000;
const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/gi;
const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);
const SKIPPED = new Set("script style noscript template svg iframe object".split(" "));
const BLOCKS = new Set(
  "br p div li ul ol h1 h2 h3 h4 h5 h6 tr table section article header footer blockquote pre".split(
    " ",
  ),
);
// Parsing stops once this much raw text is kept (whitespace included, so well above MAX_TEXT);
// the title and description come earlier, in <head>.
const MAX_PARSED_TEXT = MAX_TEXT * 8;
const ATTRIBUTES = {
  name: /\sname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i,
  property: /\sproperty\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i,
  content: /\scontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i,
};
// HTML's Latin-1 names are U+00A0..U+00FF in order; Portuguese pages still use them for accents.
const LATIN1_ENTITIES =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml";
const ENTITIES: Record<string, string> = {
  ...Object.fromEntries(
    LATIN1_ENTITIES.split(" ").map((name, index) => [name, String.fromCharCode(0xa0 + index)]),
  ),
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  hellip: "…",
  trade: "™",
  euro: "€",
};

const count = (value: string, character: string) => value.split(character).length - 1;

export const linksIn = (text: string): ReadonlyArray<string> => {
  const found = new Set<string>();
  for (const match of text.matchAll(URL_PATTERN)) {
    let link = match[0].replace(/[.,;:!?'"*_~\]}]+$/, "");
    while (link.endsWith(")") && count(link, "(") < count(link, ")")) {
      link = link.slice(0, -1);
    }
    if (URL.canParse(link)) found.add(link);
    if (found.size === MAX_LINKS) break;
  }
  return [...found];
};

const decodeEntities = (value: string) =>
  value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,7});/gi, (entity, code: string) => {
    if (!code.startsWith("#")) return ENTITIES[code] ?? ENTITIES[code.toLowerCase()] ?? entity;
    const point = /^#x/i.test(code)
      ? Number.parseInt(code.slice(2), 16)
      : Number.parseInt(code.slice(1), 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  });

const tidy = (value: string) =>
  decodeEntities(value)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "")
    .join("\n");

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

const attribute = (tag: string, name: keyof typeof ATTRIBUTES) =>
  ATTRIBUTES[name]
    .exec(tag)
    ?.slice(1)
    .find((value) => value !== undefined);

/**
 * The title and visible text of an HTML page. One linear pass instead of regular expressions
 * over the whole body, so a hostile page cannot make it quadratic.
 */
export const readableHtml = (html: string) => {
  let text = "";
  let title = "";
  let description = "";
  let skipping: string | null = null;
  const titleEnd = /<\/title/gi;
  let index = 0;
  while (index < html.length && text.length < MAX_PARSED_TEXT) {
    const open = html.indexOf("<", index);
    if (skipping === null) text += html.slice(index, open === -1 ? html.length : open);
    if (open === -1) break;
    // Inside a script or style, "<!--" is just text and must not swallow the rest of the page.
    if (skipping === null && html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      index = end === -1 ? html.length : end + 3;
      continue;
    }
    const close = html.indexOf(">", open + 1);
    if (close === -1) break;
    index = close + 1;
    const tag = html.slice(open, close);
    const parsed = /^<\s*(\/?)\s*([a-z][\w:-]*)/i.exec(tag.slice(0, 64));
    if (parsed === null) continue;
    const closing = parsed[1] === "/";
    const name = parsed[2]!.toLowerCase();
    const gap = BLOCKS.has(name) ? "\n" : " ";
    if (skipping !== null) {
      if (closing && name === skipping) skipping = null;
      continue;
    }
    if (closing) {
      text += gap;
    } else if (name === "title") {
      titleEnd.lastIndex = index;
      const end = titleEnd.exec(html)?.index ?? -1;
      const value = html.slice(index, end === -1 ? html.length : end);
      if (title === "") title = value;
      index = end === -1 ? html.length : end;
    } else if (name === "meta" && tag.length < 4_096) {
      const key = attribute(tag, "name") ?? attribute(tag, "property");
      const content = attribute(tag, "content") ?? "";
      if (key === "og:title" && title === "") title = content;
      if ((key === "description" || key === "og:description") && description === "") {
        description = content;
      }
    } else if (SKIPPED.has(name) && !tag.endsWith("/")) {
      skipping = name;
    } else {
      text += gap;
    }
  }
  return { title: tidy(title), text: tidy([description, text].join("\n")) };
};

// Without a charset in the header, an HTML page declares it in a <meta> near the top.
const charsetOf = (contentType: string, body: Buffer) => {
  const label =
    /charset\s*=\s*"?([\w-]+)/i.exec(contentType)?.[1] ??
    /<meta[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(body.subarray(0, 1024).toString("latin1"))?.[1] ??
    "utf-8";
  try {
    return new TextDecoder(label);
  } catch {
    return new TextDecoder("utf-8");
  }
};

/**
 * Reads the pages linked in a group message. Every hop, redirects included, goes to a public
 * address only: the check covers IP literals and the client refuses private ones as it connects.
 */
export const make = (allowedHosts: ReadonlyArray<string> = []) =>
  Effect.gen(function* () {
    const guard = McpWebhookTransport.make(allowedHosts);
    // Scoped, so a redirect or refused response whose body is never read frees its socket.
    const client = HttpClient.withScope(
      Context.get(yield* Layer.build(guard.layerClient), HttpClient.HttpClient),
    );

    const read = Effect.fn("WhatsAppLinkPreview.read")(function* (link: string) {
      let url = new URL(link);
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        if (url.protocol !== "http:" && url.protocol !== "https:") break;
        if (url.username !== "" || url.password !== "") break;
        yield* guard.check(url);
        const response = yield* client.execute(
          HttpClientRequest.get(url).pipe(
            HttpClientRequest.setHeaders({
              accept: "text/html,application/xhtml+xml,text/plain;q=0.9",
              "user-agent": "Mozilla/5.0 (compatible; T3CodeLinkPreview/1.0)",
            }),
          ),
        );
        const location = response.headers.location;
        if (response.status >= 300 && response.status < 400 && location !== undefined) {
          if (!URL.canParse(location, url)) break;
          url = new URL(location, url);
          continue;
        }
        if (response.status >= 300) break;
        const contentType = response.headers["content-type"] ?? "";
        const type = contentType.split(";")[0]!.trim().toLowerCase();
        if (!HTML_TYPES.has(type) && type !== "text/plain") break;
        // takeUntil keeps the chunk that crosses the cap; the subarray trims it.
        let received = 0;
        const chunks = yield* response.stream.pipe(
          Stream.takeUntil((chunk) => (received += chunk.length) >= MAX_BYTES),
          Stream.runCollect,
        );
        const bytes = Buffer.concat(chunks).subarray(0, MAX_BYTES);
        const body = charsetOf(contentType, bytes).decode(bytes);
        const page = HTML_TYPES.has(type) ? readableHtml(body) : { title: "", text: tidy(body) };
        if (page.title === "" && page.text === "") break;
        return [`[Link: ${link}]`, clip(page.title, 300), clip(page.text, MAX_TEXT)]
          .filter((part) => part !== "")
          .join("\n");
      }
      return null;
    });

    const withPreviews = Effect.fn("WhatsAppLinkPreview.withPreviews")(function* (text: string) {
      const links = linksIn(text);
      if (links.length === 0) return text;
      const previews = yield* Effect.forEach(
        links,
        (link) =>
          read(link).pipe(
            Effect.scoped,
            Effect.timeout(FETCH_TIMEOUT),
            Effect.orElseSucceed(() => null),
            // A defect here would drop the whole group message, not just this preview.
            Effect.catchDefect(() => Effect.succeed(null)),
            Effect.map((preview) => preview ?? `[Link ${link} could not be read.]`),
          ),
        { concurrency: "unbounded" },
      );
      return [text, ...previews].join("\n\n");
    });

    return { withPreviews };
  });
