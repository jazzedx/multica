/**
 * Token-based Git provider integration types (Forgejo, Gitea, GitLab). Unlike
 * GitHub there is no App/installation model: each workspace stores a
 * token-based connection to a provider instance. Pull requests mirrored from any
 * of these providers surface through the shared GitHubPullRequest shape, tagged
 * with the matching `provider`.
 */

export type VCSProvider = "forgejo" | "gitea" | "gitlab";

export interface VcsRoutingUpdate {
  relay_id?: string | null;
  connection_mode?: "adaptive" | "relay" | "direct";
  auth_mode: "personal" | "fixed";
  access_token?: string;
}

export interface VCSConnection {
  relay_id?: string | null;
  connection_mode?: "adaptive" | "relay" | "direct";
  auth_mode?: string;
  id: string;
  workspace_id: string;
  provider: VCSProvider;
  /** Instance base URL, e.g. https://forgejo.example.com (no trailing slash). */
  instance_url: string;
  /** Login (user or org) the stored access token authenticates as. */
  account_login: string;
  /** Whether a board service token is stored: one fixed credential the
   * repository and board reads act as, independent of each member's own
   * token. The token itself is never returned. */
  board_token_set?: boolean;
  /** Account the board service token authenticates as. */
  board_account_login?: string;
  /** Absolute webhook endpoint to register on the provider. Empty when the server
   * has no public URL configured; the UI then prefixes `webhook_path`. */
  webhook_url: string;
  webhook_path: string;
  created_at: string;
}

export interface ListVCSConnectionsResponse {
  connections: VCSConnection[];
  /** Whether this deployment offers the integration at all (self-host only;
   * off on the managed cloud). When false the section is hidden entirely.
   * Older backends omit it; treat as true so the existing self-host UI still
   * renders (visibility is also gated by vcs_integration_available on
   * /api/config, which is the authoritative deployment signal). */
  available?: boolean;
  /** Whether the deployment has MULTICA_VCS_SECRET_KEY configured. When false
   * the connect form is disabled. Older backends omit it; treat as false. */
  configured?: boolean;
  /** Whether the caller can connect / disconnect. Non-admins get false. */
  can_manage?: boolean;
}

export interface ConnectVCSRequest {
  provider: VCSProvider;
  instance_url: string;
  access_token?: string;
  relay_id?: string | null;
  connection_mode?: "adaptive" | "relay" | "direct";
  auth_mode?: "fixed" | "personal";
}

/** A code host the member acts on as themselves, with their own bound token.
 * `connection_id` is absent for a token bound through another workspace. */
export interface CodeHostIdentity {
  connection_id?: string;
  provider: VCSProvider;
  instance_url: string;
  relay_id?: string;
  bound: boolean;
  login?: string;
  updated_at?: string;
}

/** One repository a code host account can reach (team or personal). */
export interface VCSRepository {
  id?: string;
  path_with_namespace: string;
  web_url?: string;
}

export interface ConnectVCSResponse extends VCSConnection {
  /** One-time plaintext webhook secret to paste into the provider (HMAC secret
   * for Forgejo/Gitea, X-Gitlab-Token value for GitLab). Not retrievable
   * afterwards (stored encrypted); reconnecting rotates it. */
  webhook_secret: string;
}
