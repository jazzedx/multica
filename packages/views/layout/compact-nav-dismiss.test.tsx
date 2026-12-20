import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sidebar = vi.hoisted(() => ({
  value: null as null | { isCompact: boolean; setOpenMobile: (open: boolean) => void },
}));

vi.mock("@multica/ui/components/ui/sidebar", () => ({
  useSidebarSafe: () => sidebar.value,
}));
vi.mock("../navigation", () => ({
  AppLink: ({
    children,
    href,
    newTabTitle: _newTabTitle,
    ...props
  }: { children: ReactNode; href: string; newTabTitle?: string } & React.ComponentProps<"a">) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import { PanelLink } from "./panel-nav";

function renderRow(onNavigate?: (event: React.MouseEvent<HTMLAnchorElement>) => void) {
  render(
    <ul>
      <PanelLink href="/acme/overview?board=agents" label="Agent collaboration" active={false} onNavigate={onNavigate} />
    </ul>,
  );
  return screen.getByRole("link", { name: "Agent collaboration" });
}

describe("PanelLink in the compact nav sheet", () => {
  const setOpenMobile = vi.fn();

  beforeEach(() => {
    setOpenMobile.mockReset();
    sidebar.value = { isCompact: true, setOpenMobile };
  });

  it("closes the sheet when a row that only changes the query string is followed", () => {
    const onNavigate = vi.fn();
    fireEvent.click(renderRow(onNavigate));
    expect(onNavigate).toHaveBeenCalledOnce();
    expect(setOpenMobile).toHaveBeenCalledWith(false);
  });

  it("closes the sheet even when the row navigates itself", () => {
    fireEvent.click(renderRow((event) => event.preventDefault()));
    expect(setOpenMobile).toHaveBeenCalledWith(false);
  });

  it("keeps the sheet open for clicks that open a new tab", () => {
    const link = renderRow();
    fireEvent.click(link, { metaKey: true });
    fireEvent.click(link, { ctrlKey: true });
    fireEvent.click(link, { shiftKey: true });
    expect(setOpenMobile).not.toHaveBeenCalled();
  });

  it("leaves the desktop sidebar alone", () => {
    sidebar.value = { isCompact: false, setOpenMobile };
    fireEvent.click(renderRow());
    expect(setOpenMobile).not.toHaveBeenCalled();
  });

  it("works outside a sidebar provider", () => {
    sidebar.value = null;
    expect(() => fireEvent.click(renderRow())).not.toThrow();
  });
});
