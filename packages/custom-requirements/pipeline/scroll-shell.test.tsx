// @vitest-environment node
import { describe, expect, it } from "vitest";
// react-dom is resolved through the workspace's React install; this package
// cannot declare it without a lockfile change, which the project rules forbid.
// eslint-disable-next-line import-x/no-extraneous-dependencies
import { renderToStaticMarkup } from "react-dom/server";
import { PipelineScrollArea } from "./scroll-shell";

/** Classes of the scroll container itself, i.e. the page's root element. */
function scrollContainerClass(html: string): string {
  const match = /^<div class="([^"]*)"/.exec(html);
  if (!match?.[1]) throw new Error(`root element is not a div: ${html}`);
  return match[1];
}

/** Classes of the centred content column inside the scroll container. */
function contentColumnClass(html: string): string {
  const match = /^<div class="[^"]*"><div class="([^"]*)"/.exec(html);
  if (!match?.[1]) throw new Error(`content column missing: ${html}`);
  return match[1];
}

describe("PipelineScrollArea", () => {
  const html = renderToStaticMarkup(
    <PipelineScrollArea>
      <p>内容</p>
    </PipelineScrollArea>,
  );

  it("scrolls the main content area instead of clipping it", () => {
    const root = scrollContainerClass(html);
    expect(root).toContain("overflow-y-auto");
    expect(root).not.toContain("overflow-hidden");
    // The dashboard shell is a column flex parent, so the scroll container has
    // to claim the remaining height rather than grow past it.
    expect(root).toContain("flex-1");
    expect(root).toContain("min-h-0");
  });

  it("keeps the single scrollbar in the content area, not around the form card", () => {
    expect(html.match(/overflow-y-auto/g)).toHaveLength(1);
  });

  it("centres the content column inside the full-width scroll area", () => {
    const column = contentColumnClass(html);
    expect(column).toContain("mx-auto");
    expect(column).toContain("max-w-5xl");
    expect(column).toContain("p-4");
    expect(html).toContain("内容");
  });
});
