// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { UsageRangeControl } from "./usage-board";

const localeDir = join(dirname(fileURLToPath(import.meta.url)), "../../views/locales/en");
const resources = {
  en: Object.fromEntries(
    readdirSync(localeDir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => [name.slice(0, -5), JSON.parse(readFileSync(join(localeDir, name), "utf8"))]),
  ),
};

afterEach(cleanup);

const renderControl = (allTime: boolean) =>
  render(
    <I18nProvider locale="en" resources={resources}>
      <UsageRangeControl allTime={allTime} days={30} onDays={vi.fn()} />
    </I18nProvider>,
  );

describe("usage range control", () => {
  it("offers the day ranges on windowed views", () => {
    renderControl(false);
    expect(screen.getByRole("button", { name: "30d" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText("All time")).toBeNull();
  });

  it("says all time inside a task, where the numbers ignore the range", () => {
    renderControl(true);
    expect(screen.getByText("All time")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "30d" })).toBeNull();
  });
});
