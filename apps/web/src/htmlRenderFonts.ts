import interLatinUrl from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url";
import { htmlRenderFontsMessage } from "@t3tools/shared/htmlRender";

let interBytes: Promise<ArrayBuffer | null> | undefined;

/** Gives a sandboxed render the app's Inter, which its opaque origin cannot fetch itself. */
export function postHtmlRenderFonts(page: Window | null | undefined) {
  if (!page) return;
  interBytes ??= fetch(interLatinUrl)
    .then((response) => (response.ok ? response.arrayBuffer() : null))
    .catch(() => null)
    .then((data) => {
      if (data === null) interBytes = undefined;
      return data;
    });
  void interBytes.then((data) => {
    if (data === null) return;
    page.postMessage(
      htmlRenderFontsMessage([
        { family: "Inter Variable", data, descriptors: { weight: "100 900", style: "normal" } },
      ]),
      "*",
    );
  });
}
