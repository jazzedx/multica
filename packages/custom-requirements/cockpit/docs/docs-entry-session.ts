import { DRAFT_NEW_SESSION, useChatStore } from "@multica/core/chat";

export interface DocsEntryChatStore {
  activeSessionId: string | null;
  clearInputDraft: (sessionId: string) => void;
  setActiveSession: (id: string | null) => void;
}

/**
 * 进入文档工作台主聊天视图时的一次性会话复位：
 * - 清空共享「新会话」草稿槽（保证输入框为空）；
 * - 清空共享 activeSessionId（无激活会话，历史会话列表不受影响）。
 */
export function resetDocsChatEntryState(
  store: DocsEntryChatStore = useChatStore.getState(),
): void {
  store.clearInputDraft(DRAFT_NEW_SESSION);
  if (store.activeSessionId !== null) store.setActiveSession(null);
}
