import type {
  CreateDocSyncSourceRequest,
  DocSyncConnection,
  DocSyncProvider,
} from "@multica/core/types";

export interface DocSyncSourceRequestInput {
  name: string;
  provider: DocSyncProvider;
  connection: DocSyncConnection;
  /** Endpoint the connection was verified against; empty means the default. */
  baseUrl: string;
  /** Application id a Feishu or DingTalk source signs in with. */
  appId: string;
  /** Only a relay connection names a station adapter. */
  mcpServerId: string;
  spaceId: string;
  spaceName: string;
  rootId: string;
  selection: string[];
  targetFolderId: string | null;
  token: string;
  team: string;
}

/**
 * The wizard's verified connection is the connection the source must keep:
 * saving a source without its endpoint and credentials let the connection
 * through once and then failed every sync, because the server reads the
 * platform with exactly what the wizard had already proved.
 */
export function buildDocSyncSourceRequest(
  input: DocSyncSourceRequestInput,
): CreateDocSyncSourceRequest {
  return {
    name: input.name.trim(),
    provider: input.provider,
    connection: input.connection,
    baseUrl: input.baseUrl.trim(),
    appId: input.appId.trim(),
    mcpServerId: input.connection === "relay" ? input.mcpServerId : "",
    remoteSpace: input.spaceId,
    remoteSpaceName: input.spaceName,
    remoteRootId: input.rootId,
    remoteSelection: [...input.selection],
    targetFolderId: input.targetFolderId,
    token: input.token.trim(),
    team: input.team.trim(),
  };
}
