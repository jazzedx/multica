import type { useBoardsT } from "../i18n";

type BoardsT = ReturnType<typeof useBoardsT>["t"];

/** Readable label for a sample failure code; unknown codes read as words. */
export function opsReasonLabel(t: BoardsT, code: string) {
  switch (code) {
    case "connection_failed":
      return t(($) => $.ops.reason.connection_failed);
    case "relay_offline":
      return t(($) => $.ops.reason.relay_offline);
    case "host_untrusted":
      return t(($) => $.ops.reason.host_untrusted);
    case "host_key_confirmation_required":
      return t(($) => $.ops.reason.host_key_confirmation_required);
    case "connection_refused":
      return t(($) => $.ops.reason.connection_refused);
    case "credential_key_unavailable":
      return t(($) => $.ops.reason.credential_key_unavailable);
    case "timeout":
      return t(($) => $.ops.reason.timeout);
    case "host_key_mismatch":
      return t(($) => $.ops.reason.host_key_mismatch);
    case "auth_failed":
      return t(($) => $.ops.reason.auth_failed);
    case "unreachable":
      return t(($) => $.ops.reason.unreachable);
    default:
      return code.replaceAll("_", " ");
  }
}
