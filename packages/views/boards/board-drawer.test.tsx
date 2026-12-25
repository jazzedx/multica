import { Sheet, SheetContent, SheetTitle } from "@multica/ui/components/ui/sheet";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../test/i18n";
import { boardDrawerClass } from "./board-drawer";
import { DeliveryRiskDrawer } from "./delivery-board/delivery-risk-drawer";

vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({ getActorName: () => "Ada" }),
}));

const drawerWidth = ["data-[side=right]:w-full", "data-[side=right]:sm:w-[max(45%,28rem)]"];

describe("board drawer frame", () => {
  afterEach(cleanup);

  it("replaces the sheet's own width instead of competing with it", () => {
    renderWithI18n(
      <Sheet open>
        <SheetContent side="right" className={boardDrawerClass}>
          <SheetTitle>Server</SheetTitle>
        </SheetContent>
      </Sheet>,
    );
    const dialog = screen.getByRole("dialog", { name: "Server" });
    expect(dialog).toHaveClass(...drawerWidth);
    expect(dialog).not.toHaveClass("data-[side=right]:w-3/4");
    expect(dialog).not.toHaveClass("data-[side=right]:sm:max-w-sm");
  });

  it("frames the delivery risk list", () => {
    renderWithI18n(
      <DeliveryRiskDrawer open title="Apollo" items={[]} onOpenChange={() => {}} onOpenIssue={() => {}} />,
    );
    expect(screen.getByRole("dialog")).toHaveClass(...drawerWidth);
  });
});
