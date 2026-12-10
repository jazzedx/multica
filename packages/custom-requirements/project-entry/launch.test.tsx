// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
// react-dom is resolved through the workspace's React install; this package
// cannot declare it without a lockfile change, which the project rules forbid.
// eslint-disable-next-line import-x/no-extraneous-dependencies
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@multica/views/navigation", () => ({
  useNavigation: () => ({ push: () => {} }),
}));

import { PipelineLaunchButton } from "./launch";
import { PIPELINE_ENTRY_COPY } from "./copy";

describe("PipelineLaunchButton", () => {
  it("renders the launch entry", () => {
    const html = renderToStaticMarkup(<PipelineLaunchButton state="ready" onLaunch={() => {}} />);
    expect(html).toContain(PIPELINE_ENTRY_COPY.launch);
    expect(html).not.toContain('disabled=""');
  });

  it("disables itself while the project or the existing root is still loading", () => {
    const html = renderToStaticMarkup(<PipelineLaunchButton state="loading" onLaunch={() => {}} />);
    expect(html).toContain('disabled=""');
  });

  it("reports the start in progress and blocks a second click", () => {
    const html = renderToStaticMarkup(<PipelineLaunchButton state="pending" onLaunch={() => {}} />);
    expect(html).toContain(PIPELINE_ENTRY_COPY.launching);
    expect(html).toContain('disabled=""');
  });

  it("shows why the launch failed instead of creating a duplicate root", () => {
    const html = renderToStaticMarkup(
      <PipelineLaunchButton state="error" message="无法确认已有根需求项：network" onLaunch={() => {}} />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("无法确认已有根需求项：network");
  });
});
