import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "../../test/i18n";
import en from "../locales/en.json";
import zhHans from "../locales/zh-Hans.json";
import { PipelineCicdPanel } from "./pipeline-cicd-panel";

const access = vi.hoisted(() => ({ role: "member" as string | null, isLoading: false }));
vi.mock("@multica/core/permissions", () => ({ useCurrentMember: () => access }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-123" }));
const toastSuccess = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));

afterEach(() => {
  access.role = "member";
  toastSuccess.mockClear();
  toastError.mockClear();
  vi.unstubAllGlobals();
  // Undo the per-test clipboard stub so cases do not leak into each other.
  Reflect.deleteProperty(navigator, "clipboard");
  document.execCommand = originalExecCommand;
});
const originalExecCommand = document.execCommand;

function renderEmpty(locale: "en" | "zh-Hans" = "en") {
  return renderWithI18n(<PipelineCicdPanel deployments={[]} tz="UTC" />, { locale });
}

async function hover(element: HTMLElement) {
  await act(async () => {
    fireEvent.pointerEnter(element, { pointerType: "mouse" });
    fireEvent.mouseEnter(element);
    fireEvent.pointerMove(element, { pointerType: "mouse" });
    fireEvent.mouseMove(element);
  });
}

describe("PipelineCicdPanel when builds cannot be read", () => {
  it("offers a retry beside the error", () => {
    const onRetry = vi.fn();
    renderWithI18n(<PipelineCicdPanel deployments={undefined} isError onRetry={onRetry} tz="UTC" />);
    expect(screen.getByRole("alert")).toHaveTextContent(en.pipeline.cicd_load_failed);
    fireEvent.click(screen.getByRole("button", { name: en.retry }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe("PipelineCicdPanel with no build reported", () => {
  it("says what reports builds and gives an admin the prerequisite and the workspace ID", async () => {
    access.role = "admin";
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    renderEmpty();

    expect(screen.getByText(en.pipeline.cicd_empty)).toBeInTheDocument();
    expect(screen.getByText(en.pipeline.cicd_empty_desc)).toHaveTextContent(
      "each build's version, commit and result",
    );
    expect(screen.queryByText(en.pipeline.cicd_empty_member)).toBeNull();
    // The prerequisite sits behind the copy button's hover, not in the body.
    expect(screen.queryByText(en.pipeline.cicd_empty_admin_tip)).toBeNull();
    const copy = screen.getByRole("button", { name: en.pipeline.cicd_copy_workspace_id });
    await hover(copy);
    await waitFor(() =>
      expect(document.querySelector("[data-slot='tooltip-content']")).toHaveTextContent(
        en.pipeline.cicd_empty_admin_tip,
      ),
    );
    expect(document.querySelector("[data-slot='tooltip-content']")).toHaveTextContent(
      "MULTICA_BUILD_REPORT_TOKEN",
    );

    fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith("ws-123");
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(en.pipeline.cicd_workspace_id_copied),
    );
  });

  it("copies the workspace ID on a plain-http instance without the Clipboard API", async () => {
    access.role = "admin";
    expect(navigator.clipboard).toBeUndefined();
    const execCommand = vi.fn().mockReturnValue(true);
    document.execCommand = execCommand;
    renderEmpty();

    fireEvent.click(screen.getByRole("button", { name: en.pipeline.cicd_copy_workspace_id }));
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(en.pipeline.cicd_workspace_id_copied),
    );
    expect(execCommand).toHaveBeenCalledWith("copy");
  });

  it("says so when the workspace ID could not be copied", async () => {
    access.role = "admin";
    document.execCommand = vi.fn().mockReturnValue(false);
    renderEmpty();

    fireEvent.click(screen.getByRole("button", { name: en.pipeline.cicd_copy_workspace_id }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(en.pipeline.cicd_workspace_id_copy_failed),
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("tells a member who sets it up, without the admin's setup details", () => {
    renderEmpty();
    expect(screen.getByText(en.pipeline.cicd_empty_member)).toBeInTheDocument();
    expect(screen.queryByText(en.pipeline.cicd_empty_admin_tip)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("reads in Simplified Chinese", () => {
    renderEmpty("zh-Hans");
    expect(screen.getByText(zhHans.pipeline.cicd_empty_desc)).toBeInTheDocument();
    expect(screen.getByText(zhHans.pipeline.cicd_empty_member)).toBeInTheDocument();
  });
});

describe("PipelineCicdPanel filtered to one repository with no build", () => {
  it("does not claim reporting is missing, and explains how builds match a repository", () => {
    access.role = "admin";
    renderWithI18n(<PipelineCicdPanel deployments={[]} filtered tz="UTC" />);
    expect(screen.getByText(en.pipeline.cicd_empty_filtered)).toBeInTheDocument();
    expect(screen.getByText(en.pipeline.cicd_empty_filtered_hint)).toHaveTextContent(
      "MULTICA_BUILD_REPOSITORY_ID",
    );
    expect(screen.queryByText(en.pipeline.cicd_empty)).toBeNull();
    expect(screen.queryByText(en.pipeline.cicd_empty_admin_tip)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows a member no setup note either", () => {
    renderWithI18n(<PipelineCicdPanel deployments={[]} filtered tz="UTC" />, {
      locale: "zh-Hans",
    });
    expect(screen.getByText(zhHans.pipeline.cicd_empty_filtered)).toBeInTheDocument();
    expect(screen.queryByText(zhHans.pipeline.cicd_empty_member)).toBeNull();
  });
});
