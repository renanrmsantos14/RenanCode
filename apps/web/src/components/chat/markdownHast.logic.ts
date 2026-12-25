import { chatMarkdownImageSource } from "@t3tools/shared/markdownHast";
import { pageScreenshotUrl } from "@t3tools/shared/preview";
import type { Element, Nodes } from "hast";
export function plainHastText(node: unknown): string | null {
  if (!node || typeof node !== "object" || !("children" in node) || !Array.isArray(node.children)) {
    return null;
  }
  const parts = node.children.map((child) => {
    if (
      child &&
      typeof child === "object" &&
      "type" in child &&
      child.type === "text" &&
      "value" in child &&
      typeof child.value === "string"
    ) {
      return child.value;
    }
    return null;
  });
  return parts.every((part) => part !== null) ? parts.join("") : null;
}

export function hastPlainTextDeep(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  if ("type" in node && node.type === "text" && "value" in node && typeof node.value === "string") {
    return node.value;
  }
  if (!("children" in node) || !Array.isArray(node.children)) return "";
  return node.children.map(hastPlainTextDeep).join("");
}

export function hastHasText(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  if (
    "type" in node &&
    node.type === "text" &&
    "value" in node &&
    typeof node.value === "string" &&
    node.value.trim().length > 0
  ) {
    return true;
  }
  return "children" in node && Array.isArray(node.children) && node.children.some(hastHasText);
}

/** Whether a link is the saved screenshot of the local page it opens. */
export function isPageScreenshotLink(node: Element | undefined, href: string): boolean {
  const only = node?.children.length === 1 ? node.children[0] : undefined;
  return (
    only?.type === "element" &&
    only.tagName === "img" &&
    pageScreenshotUrl(chatMarkdownImageSource(only.properties)?.classifiedSrc ?? "") === href
  );
}

/** Every link target in `node`. */
export function hastUrls(node: Nodes): string[] {
  if (node.type !== "element" && node.type !== "root") return [];
  const href = node.type === "element" ? node.properties.href : undefined;
  const nested = node.children.flatMap(hastUrls);
  return typeof href === "string" ? [href, ...nested] : nested;
}
