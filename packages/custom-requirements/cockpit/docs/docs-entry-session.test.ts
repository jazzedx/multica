import { describe, expect, it, vi } from "vitest";
import { DRAFT_NEW_SESSION } from "@multica/core/chat";
import {
  resetDocsChatEntryState,
  type DocsEntryChatStore,
} from "./docs-entry-session";

function makeStore(activeSessionId: string | null) {
  const state: { activeSessionId: string | null } = { activeSessionId };
  const clearInputDraft = vi.fn();
  const setActiveSession = vi.fn((id: string | null) => {
    state.activeSessionId = id;
  });
  const store: DocsEntryChatStore = {
    get activeSessionId() {
      return state.activeSessionId;
    },
    clearInputDraft,
    setActiveSession,
  };
  return { store, clearInputDraft, setActiveSession, state };
}

describe("MULT-291 docs entry session reset", () => {
  it("clears the new-session draft slot and clears a persisted active session", () => {
    const { store, clearInputDraft, setActiveSession } = makeStore("session-old");
    resetDocsChatEntryState(store);
    expect(clearInputDraft).toHaveBeenCalledTimes(1);
    expect(clearInputDraft).toHaveBeenCalledWith(DRAFT_NEW_SESSION);
    expect(setActiveSession).toHaveBeenCalledTimes(1);
    expect(setActiveSession).toHaveBeenCalledWith(null);
  });

  it("skips setActiveSession when no session is active but still clears the draft", () => {
    const { store, clearInputDraft, setActiveSession } = makeStore(null);
    resetDocsChatEntryState(store);
    expect(clearInputDraft).toHaveBeenCalledWith(DRAFT_NEW_SESSION);
    expect(setActiveSession).not.toHaveBeenCalled();
  });

  it("is idempotent when called twice and only touches the entry session/draft", () => {
    const { store, clearInputDraft, setActiveSession, state } = makeStore("session-old");
    resetDocsChatEntryState(store);
    resetDocsChatEntryState(store);
    expect(clearInputDraft).toHaveBeenCalledTimes(2);
    expect(setActiveSession).toHaveBeenCalledTimes(1);
    expect(setActiveSession).toHaveBeenCalledWith(null);
    expect(state.activeSessionId).toBeNull();
  });
});
