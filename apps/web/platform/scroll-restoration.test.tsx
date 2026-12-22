// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  useRestoredScrollEntry,
  useRestoredScrollOffset,
  useRestoredViewState,
  useViewStateWriter,
} from "@multica/views/platform";
import { WebScrollRestorationProvider } from "./scroll-restoration";

const router = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => router.pathname }));
afterEach(() => { router.pathname = "/"; });

function ScopeProbe() {
  const write = useViewStateWriter();
  const scope = useRestoredViewState("project-scope");
  return <button onClick={() => write("project-scope", "archived")}>{scope ?? "all"}</button>;
}

function ScrollProbe({ containerKey }: { containerKey: string }) {
  const restored = useRestoredScrollOffset(containerKey);
  return <output data-testid="restored">{restored ?? "none"}</output>;
}

function EntryProbe({ containerKey }: { containerKey: string }) {
  const entry = useRestoredScrollEntry(containerKey);
  return (
    <output data-testid="entry">{entry ? JSON.stringify(entry) : "none"}</output>
  );
}

/** Dispatch a real scroll event from a marked container element. */
function scrollContainer(el: HTMLElement, top: number) {
  Object.defineProperty(el, "scrollTop", { configurable: true, value: top });
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    value: 2000,
  });
  el.dispatchEvent(new Event("scroll", { bubbles: false }));
}

describe("WebScrollRestorationProvider", () => {
  it("reads the destination's scope and scroll before the address bar catches up", () => {
    const renderRoute = (pathname: string) => {
      router.pathname = pathname;
      return (
        <WebScrollRestorationProvider>
          <div data-tab-scroll-root="projects" data-testid="container" />
          <ScopeProbe />
          <ScrollProbe containerKey="projects" />
        </WebScrollRestorationProvider>
      );
    };
    const view = render(renderRoute("/team/projects"));
    screen.getByRole("button").click();
    scrollContainer(screen.getByTestId("container"), 360);
    view.rerender(renderRoute("/team/projects/one"));
    expect(screen.getByRole("button").textContent).toBe("all");
    expect(screen.getByTestId("restored").textContent).toBe("none");
    view.rerender(renderRoute("/team/projects"));
    expect(screen.getByRole("button").textContent).toBe("archived");
    expect(screen.getByTestId("restored").textContent).toBe("360");
  });

  it("serves a captured container offset back for the same pathname", () => {
    const view = render(
      <WebScrollRestorationProvider>
        <div data-tab-scroll-root="main" data-testid="container" />
        <ScrollProbe containerKey="main" />
      </WebScrollRestorationProvider>,
    );

    scrollContainer(screen.getByTestId("container"), 480);

    // Remount — the same pull the view performs after navigating back.
    view.rerender(
      <WebScrollRestorationProvider>
        <ScrollProbe containerKey="main" />
      </WebScrollRestorationProvider>,
    );
    expect(screen.getByTestId("restored").textContent).toBe("480");
  });

  it("clears the saved offset when the container scrolls back to the top", () => {
    const view = render(
      <WebScrollRestorationProvider>
        <div data-tab-scroll-root="cleared" data-testid="container" />
        <ScrollProbe containerKey="cleared" />
      </WebScrollRestorationProvider>,
    );

    scrollContainer(screen.getByTestId("container"), 480);
    scrollContainer(screen.getByTestId("container"), 0);

    view.rerender(
      <WebScrollRestorationProvider>
        <ScrollProbe containerKey="cleared" />
      </WebScrollRestorationProvider>,
    );
    expect(screen.getByTestId("restored").textContent).toBe("none");
  });

  it("shields a just-served memento from the clamped scroll events a restore produces", () => {
    const view = render(
      <WebScrollRestorationProvider>
        <div data-tab-scroll-root="shielded" data-testid="container" />
        <ScrollProbe containerKey="shielded" />
      </WebScrollRestorationProvider>,
    );

    scrollContainer(screen.getByTestId("container"), 480);

    // Remount serves 480 (and arms the write shield) …
    view.rerender(
      <WebScrollRestorationProvider>
        <div data-tab-scroll-root="shielded" data-testid="container" />
        <ScrollProbe containerKey="shielded" />
      </WebScrollRestorationProvider>,
    );
    expect(screen.getByTestId("restored").textContent).toBe("480");

    // … so the browser clamping the restore assignment (content not yet at
    // full height → scrollTop lands at 100) must not overwrite the memento.
    scrollContainer(screen.getByTestId("container"), 100);
    view.rerender(
      <WebScrollRestorationProvider>
        <ScrollProbe containerKey="shielded" />
      </WebScrollRestorationProvider>,
    );
    expect(screen.getByTestId("restored").textContent).toBe("480");
  });

  it("keeps a container scrolled only sideways", () => {
    const view = render(
      <WebScrollRestorationProvider>
        <div data-tab-scroll-root="board" data-testid="container" />
      </WebScrollRestorationProvider>,
    );
    const container = screen.getByTestId("container");
    container.scrollLeft = 640;
    scrollContainer(container, 0);

    view.rerender(
      <WebScrollRestorationProvider>
        <EntryProbe containerKey="board" />
      </WebScrollRestorationProvider>,
    );
    expect(screen.getByTestId("entry").textContent).toBe(
      JSON.stringify({ top: 0, height: 2000, left: 640 }),
    );
  });

  it("keeps the last scroll when a full-size virtual list reads offsets between scrolls", () => {
    const list = () => (
      <WebScrollRestorationProvider>
        <div data-tab-scroll-root="virtual" data-testid="container" />
        <ScrollProbe containerKey="virtual" />
      </WebScrollRestorationProvider>
    );
    const view = render(list());
    const container = screen.getByTestId("container");
    Object.defineProperty(container, "clientHeight", { value: 400 });
    scrollContainer(container, 1425);
    view.rerender(list());
    scrollContainer(container, 1296);
    view.rerender(list());
    expect(screen.getByTestId("restored").textContent).toBe("1296");
    scrollContainer(container, 0);
    view.rerender(list());
    expect(screen.getByTestId("restored").textContent).toBe("none");
  });

  it("ignores scrolls from unmarked elements", () => {
    render(
      <WebScrollRestorationProvider>
        <div data-testid="plain" />
        <ScrollProbe containerKey="plain" />
      </WebScrollRestorationProvider>,
    );

    scrollContainer(screen.getByTestId("plain"), 480);
    expect(screen.getByTestId("restored").textContent).toBe("none");
  });
});
