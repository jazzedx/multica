import { describe, expect, it } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { ComposioToolkitLogo, composioToolkitLogoUrl } from "./composio-toolkit-logo";

describe("ComposioToolkitLogo", () => {
  it("builds Composio logo URLs from toolkit slugs", () => {
    expect(composioToolkitLogoUrl(" GitHub ")).toBe("https://logos.composio.dev/api/github");
    expect(composioToolkitLogoUrl("vercel", "dark")).toBe(
      "https://logos.composio.dev/api/vercel?theme=dark",
    );
  });

  it("uses backend logo for light mode and Composio dark logo for dark mode", () => {
    const { container } = render(
      <ComposioToolkitLogo
        slug="slack"
        name="Slack"
        fallbackLogo="https://cdn.example/slack.svg"
      />,
    );

    const images = Array.from(container.querySelectorAll("img"));
    expect(images).toHaveLength(2);
    expect(images[0]?.getAttribute("src")).toBe("https://cdn.example/slack.svg");
    expect(images[1]?.getAttribute("src")).toBe(
      "https://logos.composio.dev/api/slack?theme=dark",
    );
  });

  it("keeps the dark logo when the hidden light logo fails", () => {
    const { container } = render(<ComposioToolkitLogo slug="notion" name="Notion" />);

    const light = container.querySelector("img.dark\\:hidden");
    expect(light?.getAttribute("src")).toBe("https://logos.composio.dev/api/notion");

    fireEvent.error(light!);

    const dark = Array.from(container.querySelectorAll("img")).find((img) =>
      img.className.includes("dark:block"),
    );
    expect(dark?.getAttribute("src")).toBe(
      "https://logos.composio.dev/api/notion?theme=dark",
    );
  });

  it("renders the official DingTalk mark instead of the Composio placeholder", () => {
    const { container } = render(<ComposioToolkitLogo slug="dingtalk" name="DingTalk" />);

    expect(container.querySelectorAll("img")).toHaveLength(0);
    expect(container.querySelector('[data-testid="dingtalk-mark"]')).toBeTruthy();
  });

  it("renders the official MasterGo mark instead of the Composio placeholder", () => {
    const { container } = render(<ComposioToolkitLogo slug="mastergo" name="MasterGo" />);

    expect(container.querySelectorAll("img")).toHaveLength(0);
    expect(container.querySelector('[data-testid="mastergo-mark"]')).toBeTruthy();
  });

  it("renders the official Ones and Confluence marks", () => {
    const ones = render(<ComposioToolkitLogo slug="ones" name="Ones" />);
    expect(ones.container.querySelectorAll("img")).toHaveLength(0);
    expect(ones.container.querySelector('[data-testid="ones-mark"]')).toBeTruthy();

    const confluence = render(<ComposioToolkitLogo slug="confluence" name="Confluence" />);
    expect(confluence.container.querySelectorAll("img")).toHaveLength(0);
    expect(confluence.container.querySelector('[data-testid="confluence-mark"]')).toBeTruthy();
  });

  it("renders the vendor marks for the native site apps", () => {
    for (const [slug, name, testId] of [
      ["rbt", "RBT", "review-board-mark"],
      ["sonarqube", "SonarQube", "sonarqube-mark"],
      ["nexus", "Nexus", "nexus-mark"],
      ["devops", "DevOps", "devops-mark"],
    ] as const) {
      const { container, unmount } = render(<ComposioToolkitLogo slug={slug} name={name} />);
      expect(container.querySelector(`[data-testid="${testId}"]`)).toBeTruthy();
      for (const img of Array.from(container.querySelectorAll("img"))) {
        expect(img.getAttribute("src")).not.toContain("logos.composio.dev");
      }
      unmount();
    }
  });

  it("reuses the high-resolution WeLink asset everywhere without a remote placeholder", () => {
    const { container } = render(<ComposioToolkitLogo slug="welink" name="WeLink" />);
    const images = Array.from(container.querySelectorAll("img"));
    expect(images).toHaveLength(1);
    expect(images[0]?.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
    expect(images[0]?.getAttribute("src")).not.toContain("logos.composio.dev");
  });
});
