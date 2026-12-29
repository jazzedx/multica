import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_ISSUE_CREATE_FIELDS,
  useIssueCreateSettingsStore,
} from "./issue-create-settings-store";

describe("issue create settings store", () => {
  beforeEach(() => {
    useIssueCreateSettingsStore.setState({
      issueCreateFields: DEFAULT_ISSUE_CREATE_FIELDS,
      showRelationSuggestions: true,
    });
  });

  it("keeps fields in canonical order regardless of toggle sequence", () => {
    const { setIssueCreateFieldVisible } = useIssueCreateSettingsStore.getState();

    setIssueCreateFieldVisible("start_date", true);
    setIssueCreateFieldVisible("due_date", true);
    setIssueCreateFieldVisible("labels", false);

    expect(useIssueCreateSettingsStore.getState().issueCreateFields).toEqual([
      "status",
      "priority",
      "project",
      "due_date",
      "start_date",
    ]);
  });

  it("is a no-op to re-enable an already visible field", () => {
    const { setIssueCreateFieldVisible } = useIssueCreateSettingsStore.getState();

    setIssueCreateFieldVisible("status", true);

    expect(useIssueCreateSettingsStore.getState().issueCreateFields).toEqual(
      DEFAULT_ISSUE_CREATE_FIELDS,
    );
  });

  it("migrates persisted manualCreateFields and drops assignee", () => {
    const options = useIssueCreateSettingsStore.persist.getOptions();
    const merged = options.merge!(
      { manualCreateFields: ["project", "assignee", "due_date", "status"] },
      useIssueCreateSettingsStore.getState(),
    );
    expect(merged.issueCreateFields).toEqual(["status", "project", "due_date"]);
    expect(merged.showRelationSuggestions).toBe(true);
  });

  it("toggles and restores the related-task suggestion preference", () => {
    const { setShowRelationSuggestions } = useIssueCreateSettingsStore.getState();
    setShowRelationSuggestions(false);
    expect(useIssueCreateSettingsStore.getState().showRelationSuggestions).toBe(false);

    const options = useIssueCreateSettingsStore.persist.getOptions();
    const merged = options.merge!(
      { showRelationSuggestions: false },
      useIssueCreateSettingsStore.getState(),
    );
    expect(merged.showRelationSuggestions).toBe(false);
  });
});
