export type DocAuthorType = "member" | "agent";
export type DocVisibility = "workspace" | "private";
export interface DocSummary {
  id: string;
  workspaceId: string;
  folderId: string | null;
  title: string;
  position?: number | null;
  revision: number;
  versionCount: number;
  visibility: DocVisibility;
  ownerId: string | null;
  createdByType: DocAuthorType;
  createdById: string;
  updatedByType: DocAuthorType;
  updatedById: string;
  createdAt: string;
  updatedAt: string;
}
/**
 * A comment in a discussion on a doc's text. The discussion's first comment
 * (parentId null) carries the anchor: the quoted text and up to 64 characters
 * of context on each side, re-located by text in the rendered doc.
 */
export interface DocComment {
  id: string;
  docId: string;
  parentId: string | null;
  authorType: DocAuthorType;
  authorId: string;
  content: string;
  anchorQuote: string;
  anchorPrefix: string;
  anchorSuffix: string;
  resolvedAt: string | null;
  resolvedByType: DocAuthorType | null;
  resolvedById: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface CreateDocCommentRequest {
  content: string;
  parentId?: string;
  anchorQuote?: string;
  anchorPrefix?: string;
  anchorSuffix?: string;
}
/** A doc search hit: where the query matched, with an excerpt for content hits. */
export interface SearchDocResult extends DocSummary {
  matchSource: "title" | "content";
  matchedSnippet: string | null;
}
export interface SearchDocsResponse {
  docs: SearchDocResult[];
}
export interface Doc extends DocSummary {
  content: string;
}
export interface DocFolder {
  id: string;
  workspaceId: string;
  parentId: string | null;
  title: string;
  position?: number | null;
  visibility: DocVisibility;
  ownerId: string | null;
  createdByType: DocAuthorType;
  createdById: string;
  createdAt: string;
  updatedAt: string;
}
export interface DocTree {
  folders: DocFolder[];
  docs: DocSummary[];
}
/** An agent's run on a doc discussion, as the discussion shows it. */
export interface DocTaskRun {
  id: string;
  agentId: string;
  docThreadId: string;
  /** Open wire value; the task statuses (queued, running, failed, ...). */
  status: string;
  failureReason: string;
  /** Only for viewers who can see the agent. */
  error: string | null;
  cancelledBy?: { type: string; id?: string; name?: string };
  createdAt: string;
  completedAt: string | null;
  /** The viewer can see the agent and the run is still active. */
  canCancel: boolean;
}
export interface DocVersion {
  docId: string;
  number: number;
  title: string;
  authorType: DocAuthorType;
  authorId: string;
  message: string;
  action: "create" | "edit" | "restore";
  actionRef: number | null;
  taskId: string | null;
  issueId: string | null;
  /** The discussion an agent was answering when it saved this version, with
   *  the text that discussion is about; null otherwise or once deleted. */
  docThreadId: string | null;
  docThreadQuote: string | null;
  /** Everyone whose edits the version carries. Empty for versions saved
   *  before live co-editing; the author is the one then. */
  contributors: { type: DocAuthorType; id: string }[];
  createdAt: string;
  updatedAt: string;
  content?: string;
}
/** Lets an editor join a doc's live session; `enabled: false` when the
 *  server runs without the collaboration service. */
export type DocCollabTicket =
  | {
      enabled: true;
      token: string;
      document: string;
      expiresAt: string;
      /** Base64 Yjs state saved with the doc's current revision, when asked
       *  for and the live session would load it unchanged. */
      state?: string;
    }
  | { enabled: false };
export interface CreateDocRequest {
  title: string;
  content?: string;
  folderId?: string | null;
  visibility?: DocVisibility;
  message?: string;
}
export interface UpdateDocRequest {
  baseRevision: number;
  title?: string;
  content?: string;
  message?: string;
  action?: "edit" | "restore";
  actionRef?: number;
}
export interface CreateDocFolderRequest {
  title: string;
  parentId?: string | null;
  visibility?: DocVisibility;
}
export interface ReorderDocTreeRequest {
  kind: "folder" | "doc";
  parentId: string | null;
  visibility?: DocVisibility;
  orderedIds: string[];
}
/** External knowledge base a docs folder mirrors, one-way. */
/** A knowledge base a source can mirror. ONES and Confluence are self-hosted
 *  wikis read with a personal access token or a domain account; Feishu and
 *  DingTalk are hosted platforms whose group documents are read by an
 *  application (App ID + App Secret). */
export type DocSyncProvider = "ones" | "confluence" | "feishu" | "dingtalk";

/** How a source reaches its platform: directly from the server, or through a
 *  relay station inside the member's network. Direct is the default. */
export type DocSyncConnection = "direct" | "relay";
export type DocSyncStatus = "running" | "succeeded" | "partial" | "failed";
export interface DocSyncRun {
  id: string;
  sourceId: string;
  status: DocSyncStatus;
  docsCreated: number;
  docsUpdated: number;
  docsDeleted: number;
  foldersCreated: number;
  foldersDeleted: number;
  assetsSkipped: number;
  error: string;
  startedAt: string;
  finishedAt: string | null;
}
export interface DocSyncSource {
  id: string;
  workspaceId: string;
  name: string;
  provider: DocSyncProvider;
  connection: DocSyncConnection;
  relayId: string;
  mcpServerId: string;
  /** The platform's own endpoint, when the source names one. Empty means the
   *  platform's default site. */
  baseUrl: string;
  remoteSpace: string;
  remoteSpaceName: string;
  remoteRootId: string;
  remoteSelection: string[];
  targetFolderId: string | null;
  enabled: boolean;
  createdByType: DocAuthorType;
  createdById: string;
  lastStatus: DocSyncStatus | null;
  lastError: string;
  lastRunAt: string | null;
  lastRun: DocSyncRun | null;
  createdAt: string;
  updatedAt: string;
}
export interface CreateDocSyncSourceRequest {
  name: string;
  provider: DocSyncProvider;
  connection: DocSyncConnection;
  baseUrl?: string;
  appId?: string;
  /** Only a relay connection names a station adapter. */
  mcpServerId?: string;
  remoteSpace?: string;
  remoteSpaceName?: string;
  remoteRootId?: string;
  remoteSelection?: string[];
  targetFolderId?: string | null;
  /** Personal access token the connection was verified with; ONES Wiki needs it. */
  token?: string;
  /** ONES team the token belongs to. */
  team?: string;
}
export interface UpdateDocSyncSourceRequest {
  name?: string;
  remoteSpace?: string;
  remoteSpaceName?: string;
  remoteRootId?: string;
  remoteSelection?: string[];
  targetFolderId?: string | null;
  enabled?: boolean;
}

/** One ONES team a personal access token belongs to; the picker offers these
 *  instead of asking for a team UUID. */
export interface DocSyncRemoteTeam {
  id: string;
  name: string;
}

/** One remote space (Confluence space or ONES page group) the source picker
 *  offers after it connects with the member's domain account. */
export interface DocSyncRemoteSpace {
  id: string;
  name: string;
  rootId: string;
}

/** One page of a remote space's tree, as the picker shows it. */
export interface DocSyncRemoteNode {
  id: string;
  parentId: string;
  title: string;
  hasChildren: boolean;
}
