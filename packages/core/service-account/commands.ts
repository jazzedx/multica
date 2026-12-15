import { CLOUD_SERVER_URL, normalizeCommandURL, type DaemonSetupTarget } from "../runtimes/commands";

/** The CLI profile a self-hosted daemon keeps its service-account login in. */
export const SERVICE_ACCOUNT_PROFILE = "self-hosted";

/**
 * The two commands that start a daemon on a self-hosted cloud machine as the
 * workspace service account. `--server-url` is named whenever the server is
 * known, because a fresh profile would otherwise point at the managed cloud.
 */
export function serviceAccountBootstrapCommands(opts: {
  token: string;
  target: DaemonSetupTarget;
  serverUrl?: string;
  profile?: string;
}): { login: string; start: string } {
  const profile = opts.profile ?? SERVICE_ACCOUNT_PROFILE;
  const serverUrl =
    opts.target === "cloud" ? CLOUD_SERVER_URL : normalizeCommandURL(opts.serverUrl);
  const server = serverUrl ? ` --server-url ${serverUrl}` : "";
  return {
    login: `multica login --token ${opts.token} --profile ${profile}${server}`,
    start: `multica daemon start --profile ${profile}`,
  };
}
