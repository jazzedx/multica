import { z } from "zod";
const actor = z.enum(["member", "agent"]).catch("member");
const visibility = z.enum(["workspace", "private"]).catch("workspace").default("workspace");
const summary = z.object({
  id: z.string().min(1),
  workspace_id: z.string(),
  folder_id: z.string().nullable(),
  title: z.string(),
  position: z.number().nullable().optional().default(null),
  revision: z.number().int().positive(),
  version_count: z.number().int().positive(),
  visibility,
  owner_id: z.string().nullable().optional().default(null),
  created_by_type: actor,
  created_by_id: z.string(),
  updated_by_type: actor,
  updated_by_id: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});
function mapSummary(d: z.infer<typeof summary>) {
  return {
    id: d.id,
    workspaceId: d.workspace_id,
    folderId: d.folder_id,
    title: d.title,
    position: d.position ?? null,
    revision: d.revision,
    versionCount: d.version_count,
    visibility: d.visibility,
    ownerId: d.owner_id ?? null,
    createdByType: d.created_by_type,
    createdById: d.created_by_id,
    updatedByType: d.updated_by_type,
    updatedById: d.updated_by_id,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
  };
}
export const DocSummarySchema = summary.transform(mapSummary);
// Never default missing content or revision: a malformed fetch must not erase a doc on autosave.
export const DocSchema = summary
  .extend({ content: z.string() })
  .transform((d) => ({ ...mapSummary(d), content: d.content }));
export const DocFolderSchema = z
  .object({
    id: z.string().min(1),
    workspace_id: z.string(),
    parent_id: z.string().nullable(),
    title: z.string(),
    position: z.number().nullable().optional().default(null),
    visibility,
    owner_id: z.string().nullable().optional().default(null),
    created_by_type: actor,
    created_by_id: z.string(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .transform((d) => ({
    id: d.id,
    workspaceId: d.workspace_id,
    parentId: d.parent_id,
    title: d.title,
    position: d.position ?? null,
    visibility: d.visibility,
    ownerId: d.owner_id ?? null,
    createdByType: d.created_by_type,
    createdById: d.created_by_id,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
  }));
export const DocTreeSchema = z.object({
  folders: z.array(DocFolderSchema),
  docs: z.array(DocSummarySchema),
});
// One unparseable hit is dropped instead of emptying the whole result list.
const searchHit = summary
  .extend({
    match_source: z.enum(["title", "content"]).catch("content"),
    matched_snippet: z.string().nullable().optional(),
  })
  .transform((d) => ({
    ...mapSummary(d),
    matchSource: d.match_source,
    matchedSnippet: d.matched_snippet ?? null,
  }));
export const DocSearchResponseSchema = z.object({
  docs: z
    .array(z.unknown())
    .transform((rows) =>
      rows.flatMap((row) => {
        const hit = searchHit.safeParse(row);
        return hit.success ? [hit.data] : [];
      }),
    ),
});
export const DocCommentSchema = z
  .object({
    id: z.string().min(1),
    doc_id: z.string(),
    parent_id: z.string().nullable().default(null),
    author_type: actor,
    author_id: z.string(),
    content: z.string(),
    anchor_quote: z.string().default(""),
    anchor_prefix: z.string().default(""),
    anchor_suffix: z.string().default(""),
    resolved_at: z.string().nullable().default(null),
    resolved_by_type: actor.nullable().default(null),
    resolved_by_id: z.string().nullable().default(null),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .transform((c) => ({
    id: c.id,
    docId: c.doc_id,
    parentId: c.parent_id,
    authorType: c.author_type,
    authorId: c.author_id,
    content: c.content,
    anchorQuote: c.anchor_quote,
    anchorPrefix: c.anchor_prefix,
    anchorSuffix: c.anchor_suffix,
    resolvedAt: c.resolved_at,
    resolvedByType: c.resolved_by_type,
    resolvedById: c.resolved_by_id,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
  }));
// One unreadable comment is dropped instead of emptying the discussion list.
export const DocCommentListSchema = z.object({
  comments: z.array(z.unknown()).transform((rows) =>
    rows.flatMap((row) => {
      const comment = DocCommentSchema.safeParse(row);
      return comment.success ? [comment.data] : [];
    }),
  ),
});
const cancelledBy = z.object({ type: z.string(), id: z.string().optional(), name: z.string().optional() });
export const DocTaskRunSchema = z
  .object({
    id: z.string().min(1),
    agent_id: z.string(),
    doc_thread_id: z.string(),
    status: z.string(),
    failure_reason: z.string().default(""),
    error: z.string().nullable().catch(null).default(null),
    cancelled_by: cancelledBy.optional().catch(undefined),
    created_at: z.string().default(""),
    completed_at: z.string().nullable().catch(null).default(null),
    can_cancel: z.boolean().catch(false).default(false),
  })
  .transform((r) => ({
    id: r.id,
    agentId: r.agent_id,
    docThreadId: r.doc_thread_id,
    status: r.status,
    failureReason: r.failure_reason,
    error: r.error,
    cancelledBy: r.cancelled_by,
    createdAt: r.created_at,
    completedAt: r.completed_at,
    canCancel: r.can_cancel,
  }));
// One unreadable run is dropped instead of hiding every discussion's status.
export const DocTaskRunListSchema = z.object({
  tasks: z.array(z.unknown()).transform((rows) =>
    rows.flatMap((row) => {
      const run = DocTaskRunSchema.safeParse(row);
      return run.success ? [run.data] : [];
    }),
  ),
});
export const DocVersionSchema = z
  .object({
    doc_id: z.string(),
    number: z.number().int().positive(),
    title: z.string(),
    author_type: actor,
    author_id: z.string(),
    message: z.string().default(""),
    action: z.enum(["create", "edit", "restore"]).catch("edit"),
    action_ref: z.number().nullable().default(null),
    task_id: z.string().nullable().default(null),
    issue_id: z.string().nullable().default(null),
    doc_thread_id: z.string().nullable().catch(null).default(null),
    doc_thread_quote: z.string().nullable().catch(null).default(null),
    contributors: z
      .array(z.object({ type: actor, id: z.string() }))
      .catch([])
      .default([]),
    created_at: z.string(),
    updated_at: z.string(),
    content: z.string().optional(),
  })
  .transform((d) => ({
    docId: d.doc_id,
    number: d.number,
    title: d.title,
    authorType: d.author_type,
    authorId: d.author_id,
    message: d.message,
    action: d.action,
    actionRef: d.action_ref,
    taskId: d.task_id,
    issueId: d.issue_id,
    docThreadId: d.doc_thread_id,
    docThreadQuote: d.doc_thread_quote,
    contributors: d.contributors,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
    content: d.content,
  }));
export const DocVersionListSchema = z.object({
  versions: z.array(DocVersionSchema),
});
export const DocCollabTicketSchema = z
  .object({
    enabled: z.boolean(),
    token: z.string().optional(),
    document: z.string().optional(),
    expires_at: z.string().optional(),
    state: z.string().optional(),
  })
  .transform((t) =>
    t.enabled && t.token && t.document
      ? {
          enabled: true as const,
          token: t.token,
          document: t.document,
          expiresAt: t.expires_at ?? "",
          ...(t.state ? { state: t.state } : {}),
        }
      : { enabled: false as const },
  );
const syncStatus = z.enum(["running", "succeeded", "partial", "failed"]).catch("failed");
export const DocSyncRunSchema = z
  .object({
    id: z.string().min(1),
    source_id: z.string().default(""),
    status: syncStatus,
    docs_created: z.number().int().nonnegative().catch(0).default(0),
    docs_updated: z.number().int().nonnegative().catch(0).default(0),
    docs_deleted: z.number().int().nonnegative().catch(0).default(0),
    folders_created: z.number().int().nonnegative().catch(0).default(0),
    folders_deleted: z.number().int().nonnegative().catch(0).default(0),
    assets_skipped: z.number().int().nonnegative().catch(0).default(0),
    error: z.string().catch("").default(""),
    started_at: z.string().default(""),
    finished_at: z.string().nullable().catch(null).default(null),
  })
  .transform((r) => ({
    id: r.id,
    sourceId: r.source_id,
    status: r.status,
    docsCreated: r.docs_created,
    docsUpdated: r.docs_updated,
    docsDeleted: r.docs_deleted,
    foldersCreated: r.folders_created,
    foldersDeleted: r.folders_deleted,
    assetsSkipped: r.assets_skipped,
    error: r.error,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  }));
export const DocSyncSourceSchema = z
  .object({
    id: z.string().min(1),
    workspace_id: z.string().default(""),
    name: z.string(),
    provider: z.enum(["ones", "confluence", "feishu", "dingtalk"]).catch("confluence"),
    connection: z.enum(["direct", "relay"]).catch("direct").default("direct"),
    relay_id: z.string().default(""),
    mcp_server_id: z.string().default(""),
    base_url: z.string().catch("").default(""),
    app_id: z.string().catch("").default(""),
    remote_space: z.string().catch("").default(""),
    remote_space_name: z.string().catch("").default(""),
    remote_root_id: z.string().catch("").default(""),
    remote_selection: z.array(z.string()).catch([]).default([]),
    target_folder_id: z.string().nullable().catch(null).default(null),
    enabled: z.boolean().catch(true).default(true),
    created_by_type: actor,
    created_by_id: z.string().default(""),
    last_status: syncStatus.nullable().catch(null).default(null),
    last_error: z.string().catch("").default(""),
    last_run_at: z.string().nullable().catch(null).default(null),
    last_run: DocSyncRunSchema.nullable().catch(null).default(null),
    created_at: z.string().default(""),
    updated_at: z.string().default(""),
  })
  .transform((s) => ({
    id: s.id,
    workspaceId: s.workspace_id,
    name: s.name,
    provider: s.provider,
    connection: s.connection,
    relayId: s.relay_id,
    mcpServerId: s.mcp_server_id,
    baseUrl: s.base_url,
    appId: s.app_id,
    remoteSpace: s.remote_space,
    remoteSpaceName: s.remote_space_name,
    remoteRootId: s.remote_root_id,
    remoteSelection: s.remote_selection,
    targetFolderId: s.target_folder_id,
    enabled: s.enabled,
    createdByType: s.created_by_type,
    createdById: s.created_by_id,
    lastStatus: s.last_status,
    lastError: s.last_error,
    lastRunAt: s.last_run_at,
    lastRun: s.last_run,
    createdAt: s.created_at,
    updatedAt: s.updated_at,
  }));
// One unreadable source is dropped rather than failing the whole panel.
export const DocSyncSourceListSchema = z.object({
  sources: z.array(z.unknown()).transform((rows) =>
    rows.flatMap((row) => {
      const source = DocSyncSourceSchema.safeParse(row);
      return source.success ? [source.data] : [];
    }),
  ),
});
export const DocSyncRunListSchema = z.object({
  runs: z.array(z.unknown()).transform((rows) =>
    rows.flatMap((row) => {
      const run = DocSyncRunSchema.safeParse(row);
      return run.success ? [run.data] : [];
    }),
  ),
});

export const DocSyncRemoteTeamSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().default(""),
  })
  .transform((team) => ({
    id: team.id,
    name: team.name || team.id,
  }));

// One unreadable team is dropped instead of hiding the whole list.
export const DocSyncRemoteTeamsSchema = z.object({
  teams: z.array(z.unknown()).transform((rows) =>
    rows.flatMap((row) => {
      const team = DocSyncRemoteTeamSchema.safeParse(row);
      return team.success ? [team.data] : [];
    }),
  ),
});

export const DocSyncRemoteSpaceSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().default(""),
    root_id: z.string().catch("").default(""),
  })
  .transform((space) => ({
    id: space.id,
    name: space.name || space.id,
    rootId: space.root_id,
  }));

// One unreadable space is dropped instead of hiding the whole picker.
export const DocSyncRemoteSpacesSchema = z.object({
  account: z.string().catch("").default(""),
  spaces: z.array(z.unknown()).transform((rows) =>
    rows.flatMap((row) => {
      const space = DocSyncRemoteSpaceSchema.safeParse(row);
      return space.success ? [space.data] : [];
    }),
  ),
});

export const DocSyncRemoteNodeSchema = z
  .object({
    id: z.string().min(1),
    parent_id: z.string().catch("").default(""),
    title: z.string().catch("").default(""),
    has_children: z.boolean().catch(false).default(false),
  })
  .transform((node) => ({
    id: node.id,
    parentId: node.parent_id,
    title: node.title,
    hasChildren: node.has_children,
  }));

export const DocSyncRemoteTreeSchema = z.object({
  nodes: z.array(z.unknown()).transform((rows) =>
    rows.flatMap((row) => {
      const node = DocSyncRemoteNodeSchema.safeParse(row);
      return node.success ? [node.data] : [];
    }),
  ),
});
