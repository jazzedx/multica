/**
 * Exports what the board currently renders as one standalone HTML document.
 *
 * The page's own DOM subtree is cloned as-is — no second HTML template is
 * built — and the app's stylesheets are embedded next to it, so the file
 * opens offline and looks like the board the reader just saw. Only elements
 * explicitly marked `data-export-ignore` (the controls that trigger the
 * export or change the range) are dropped from the clone.
 */

export const EXPORT_IGNORE_ATTRIBUTE = "data-export-ignore";

/** Every CSS rule the document can read, in cascade order. */
export function collectDocumentStyles(doc: Document): string {
  const parts: string[] = [];
  for (const sheet of Array.from(doc.styleSheets ?? [])) {
    let rules: CSSRuleList | null = null;
    try {
      rules = sheet.cssRules;
    } catch {
      // A cross-origin stylesheet cannot be read; skip it instead of failing
      // the whole export.
      continue;
    }
    if (!rules) continue;
    for (const rule of Array.from(rules)) {
      parts.push(rule.cssText);
    }
  }
  return parts.join("\n");
}

function tagOf(node: Element): string {
  return node.tagName.toUpperCase();
}

function syncFormState(source: Element, target: Element): void {
  const tag = tagOf(source);
  if (tag === "INPUT") {
    const from = source as HTMLInputElement;
    const to = target as HTMLInputElement;
    if (from.type === "checkbox" || from.type === "radio") {
      if (from.checked) to.setAttribute("checked", "");
      else to.removeAttribute("checked");
    } else {
      to.setAttribute("value", from.value);
    }
  } else if (tag === "TEXTAREA") {
    (target as HTMLTextAreaElement).textContent = (source as HTMLTextAreaElement).value;
  } else if (tag === "SELECT") {
    const from = source as HTMLSelectElement;
    const to = target as HTMLSelectElement;
    const sourceOptions = Array.from(from.options);
    Array.from(to.options).forEach((option, index) => {
      const original = sourceOptions[index];
      if (original?.selected) option.setAttribute("selected", "");
      else option.removeAttribute("selected");
    });
  }
  const sourceChildren = source.children;
  const targetChildren = target.children;
  const count = Math.min(sourceChildren.length, targetChildren.length);
  for (let index = 0; index < count; index++) {
    const child = sourceChildren[index];
    const cloned = targetChildren[index];
    if (child && cloned) syncFormState(child, cloned);
  }
}

/** Clones a rendered node, carrying live form values into static markup. */
export function cloneForExport(root: HTMLElement): HTMLElement {
  const clone = root.cloneNode(true) as HTMLElement;
  // Copy live state before dropping ignored nodes, so the trees still line up
  // child by child.
  syncFormState(root, clone);
  const ignored = clone.matches(`[${EXPORT_IGNORE_ATTRIBUTE}]`)
    ? [clone, ...Array.from(clone.querySelectorAll(`[${EXPORT_IGNORE_ATTRIBUTE}]`))]
    : Array.from(clone.querySelectorAll(`[${EXPORT_IGNORE_ATTRIBUTE}]`));
  for (const node of ignored) node.remove();
  for (const node of Array.from(clone.querySelectorAll("script"))) {
    node.remove();
  }
  return clone;
}

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function attributeRecord(element: Element | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!element) return out;
  for (const attr of Array.from(element.attributes)) {
    if (attr.name.startsWith("on")) continue;
    out[attr.name] = attr.value;
  }
  return out;
}

function serializeAttributes(attributes: Record<string, string> | undefined): string {
  if (!attributes) return "";
  return Object.entries(attributes)
    .filter(([name]) => !name.startsWith("on"))
    .map(([name, value]) => ` ${name}="${escapeAttr(value)}"`)
    .join("");
}

const PAGE_CSS = [
  "html, body { margin: 0; }",
  "body { padding: 24px; background: var(--background, #fff); color: var(--foreground, #111); }",
  "@media print { body { padding: 0; } }",
].join("\n");

export interface StandaloneHtmlInput {
  title: string;
  css: string;
  bodyHtml: string;
  htmlAttributes?: Record<string, string>;
  bodyAttributes?: Record<string, string>;
}

/** Wraps the cloned markup and the document's styles in one HTML file. */
export function buildStandaloneHtml(input: StandaloneHtmlInput): string {
  return [
    "<!doctype html>",
    `<html${serializeAttributes(input.htmlAttributes)}>`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeText(input.title)}</title>`,
    `<style>\n${input.css}\n</style>`,
    `<style>\n${PAGE_CSS}\n</style>`,
    "</head>",
    `<body${serializeAttributes(input.bodyAttributes)}>`,
    input.bodyHtml,
    "</body>",
    "</html>",
  ].join("\n");
}

/** Builds the export document for a rendered subtree. */
export function buildElementExportHtml(root: HTMLElement, title: string): string {
  const doc = root.ownerDocument;
  const clone = cloneForExport(root);
  return buildStandaloneHtml({
    title,
    css: collectDocumentStyles(doc),
    bodyHtml: clone.outerHTML,
    htmlAttributes: attributeRecord(doc?.documentElement ?? null),
    bodyAttributes: attributeRecord(doc?.body ?? null),
  });
}

function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\s]+/g, "-").slice(0, 80);
}

export function exportHtmlFileName(parts: readonly string[]): string {
  return safeFileName(parts.filter(Boolean).join("-")) + ".html";
}

/** Downloads an HTML string through a temporary object URL. */
export function downloadHtml(html: string, fileName: string): void {
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  try {
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
}
