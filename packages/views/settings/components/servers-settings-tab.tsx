"use client";

import { useRef, useState, type ReactNode } from "react";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentMember } from "@multica/core/permissions";
import { useWorkspacePaths } from "@multica/core/paths";
import { ApiError } from "@multica/core/api/client";
import {
  protocols,
  requestedFingerprint,
  useServerActions,
  useServers,
  type AuthType,
  type ConnectionInput,
  type Protocol,
  type ServerAgentAccess,
  type ServerConnection,
} from "@multica/core/resources";
import { Plus, Server, ShieldCheck, SquareTerminal } from "@multica/ui/icons";
import { Button, buttonVariants } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Input } from "@multica/ui/components/ui/input";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { AppLink } from "../../navigation";
import {
  panel,
  QueryState,
  selectClass,
  useResourceText,
} from "../../resources/shared";
import { useT } from "../../i18n";
import { CollectionPageState } from "../../layout/collection-page";
import {
  ServerAgentAccessField,
  ServerAgentAccessLabel,
} from "../../resources/server-agent-access";
import {
  ConnectionModeField,
  ConnectionModeName,
  useValidateRelayMode,
} from "./relay-access";
import { SettingsReadOnlyNotice, SettingsTab } from "./settings-layout";

export function ServersSettingsTab() {
  const ws = useWorkspaceId();
  const { role, isLoading } = useCurrentMember(ws);
  const { t } = useT("settings");
  return (
    <SettingsTab
      title={t(($) => $.page.tabs.servers)}
      description={t(($) => $.server_connections.description)}
      scope="workspace"
    >
      {isLoading ? (
        <QueryState loading />
      ) : role === "owner" || role === "admin" ? (
        <ConnectionList key={ws} ws={ws} />
      ) : (
        <>
          <SettingsReadOnlyNotice wsId={ws} />
          <ReadOnlyConnectionList key={ws} ws={ws} />
        </>
      )}
    </SettingsTab>
  );
}

/**
 * First-run state of the connection list: what will appear here, then the
 * first step for an admin or whom a member should ask.
 */
function ServerConnectionsEmptyState({
  canManage,
  action,
}: {
  canManage: boolean;
  action?: ReactNode;
}) {
  const { t } = useT("settings");
  return (
    <CollectionPageState
      icon={SquareTerminal}
      title={t(($) => $.server_connections.empty_title)}
      description={t(($) =>
        canManage
          ? $.server_connections.empty_admin
          : $.server_connections.empty_member,
      )}
      actions={canManage ? action : undefined}
      className="rounded-xl border border-surface-border"
    />
  );
}
/** The connection list as members see it: what exists, without controls. */
function ReadOnlyConnectionList({ ws }: { ws: string }) {
  const t = useResourceText();
  const paths = useWorkspacePaths();
  const connections = useServers(ws);
  if (!connections.isPending && !connections.error && !connections.data?.length) {
    return <ServerConnectionsEmptyState canManage={false} />;
  }
  return (
    <div className="space-y-4">
      <h2 className="text-title-sm font-medium">{t("connections")}</h2>
      <QueryState
        loading={connections.isPending}
        error={connections.error}
        retry={connections.refetch}
      >
        <div className={cn(panel, "divide-y")}>
          {connections.data?.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center gap-3 p-4">
              <Server className="size-5 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <h3 className="break-words text-body font-medium">{s.name}</h3>
                <p className="break-all text-caption text-muted-foreground">
                  {s.protocol.toUpperCase()} · {s.host}:{s.port}
                </p>
              </div>
              <AppLink
                className={buttonVariants({ variant: "ghost", size: "xs" })}
                href={paths.serverDetail(s.id)}
              >
                {t("view")}
              </AppLink>
            </div>
          ))}
        </div>
      </QueryState>
    </div>
  );
}

function ConnectionList({ ws }: { ws: string }) {
  const t = useResourceText();
  const paths = useWorkspacePaths();
  const connections = useServers(ws);
  const { revoke, testStored } = useServerActions(ws);
  const [edit, setEdit] = useState<ServerConnection | "new" | null>(null);
  const [remove, setRemove] = useState<ServerConnection | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [results, setResults] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});
  const closeDelete = () => {
    setRemove(null);
    setFailed(false);
  };
  const performTest = async (server: ServerConnection) => {
    if (testing) return;
    setTesting(server.id);
    setResults((current) => {
      const next = { ...current };
      delete next[server.id];
      return next;
    });
    try {
      await testStored(server.id);
      setResults((current) => ({
        ...current,
        [server.id]: { ok: true, message: t("connected") },
      }));
    } catch {
      setResults((current) => ({
        ...current,
        [server.id]: { ok: false, message: t("test_error") },
      }));
    } finally {
      setTesting(null);
    }
  };
  const performDelete = async () => {
    if (!remove || pending) return;
    setPending(true);
    setFailed(false);
    try {
      await revoke(remove.id);
      closeDelete();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };
  const addButton = (
    <Button size="sm" onClick={() => setEdit("new")}>
      <Plus />
      {t("new_connection")}
    </Button>
  );
  const empty =
    !connections.isPending && !connections.error && !connections.data?.length;
  return (
    <div className="space-y-4">
      {!empty && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-title-sm font-medium">{t("connections")}</h2>
          {addButton}
        </div>
      )}
      {empty ? (
        <ServerConnectionsEmptyState canManage action={addButton} />
      ) : (
      <QueryState
        loading={connections.isPending}
        error={connections.error}
        retry={connections.refetch}
      >
        <div className={cn(panel, "divide-y")}>
          {connections.data?.map((s) => {
            const result = results[s.id];
            return (
            <div key={s.id} className="flex flex-wrap items-center gap-3 p-4">
              <Server className="size-5 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <h3 className="break-words text-body font-medium">{s.name}</h3>
                <p className="break-all text-caption text-muted-foreground">
                  {s.protocol.toUpperCase()} · {s.host}:{s.port} ·{" "}
                  <ServerAgentAccessLabel ws={ws} server={s} /> ·{" "}
                  <ConnectionModeName mode={s.connection_mode ?? (s.relay_id ? "relay" : "direct")} />
                </p>
                {result && (
                  <p
                    role={result.ok ? "status" : "alert"}
                    className={cn(
                      "mt-1 text-caption",
                      result.ok ? "text-success" : "text-destructive",
                    )}
                  >
                    {result.message}
                  </p>
                )}
              </div>
              <AppLink
                className={buttonVariants({ variant: "ghost", size: "xs" })}
                href={paths.serverDetail(s.id)}
              >
                {t("view")}
              </AppLink>
              <Button
                size="xs"
                variant="outline"
                disabled={testing === s.id}
                aria-busy={testing === s.id || undefined}
                onClick={() => void performTest(s)}
              >
                {t("test_connection")}
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() => setEdit(s)}
                disabled={s.protocol === "unknown"}
              >
                {t("edit")}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                className="text-destructive"
                onClick={() => setRemove(s)}
              >
                {t("revoke")}
              </Button>
            </div>
            );
          })}
        </div>
      </QueryState>
      )}
      {edit && (
        <ConnectionForm
          ws={ws}
          server={edit === "new" ? undefined : edit}
          close={() => setEdit(null)}
        />
      )}
      <Dialog
        open={!!remove}
        onOpenChange={(open) => {
          if (!open && !pending) closeDelete();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("revoke")} · {remove?.name}
            </DialogTitle>
            <DialogDescription>{t("revoke_desc")}</DialogDescription>
          </DialogHeader>
          {failed && (
            <p role="alert" className="text-destructive">
              {t("save_error")}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={closeDelete}>
              {t("cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={pending}
              onClick={performDelete}
            >
              {t("revoke")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
const DEFAULT_TRANSFER_ROOT = "/srv/multica";
const defaults: Record<Protocol, number> = {
  ssh: 22,
  sftp: 22,
  telnet: 23,
  ftp: 21,
};
function Field({ title, children }: { title: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 gap-1.5 text-label font-medium">
      <span>{title}</span>
      {children}
    </label>
  );
}
function ConnectionForm({
  ws,
  server,
  close,
}: {
  ws: string;
  server?: ServerConnection;
  close: () => void;
}) {
  const t = useResourceText();
  const actions = useServerActions(ws);
  const validateRelayMode = useValidateRelayMode(ws);
  const { t: settingsText } = useT("settings");
  const [connectionMode, setConnectionMode] = useState<"relay" | "direct">(
    server?.connection_mode === "relay" || server?.relay_id ? "relay" : "direct",
  );
  const [agentAccess, setAgentAccess] = useState<ServerAgentAccess>(
    server?.agent_access ?? "selected",
  );
  const [allowedAgents, setAllowedAgents] = useState<string[]>(
    server?.allowed_agent_ids ?? [],
  );
  const form = useRef<HTMLFormElement>(null);
  const [protocol, setProtocol] = useState<Protocol>(
    server?.protocol && server.protocol !== "unknown" ? server.protocol : "ssh",
  );
  const [port, setPort] = useState(String(server?.port ?? defaults.ssh));
  const [name, setName] = useState(server?.name ?? "");
  const [host, setHost] = useState(server?.host ?? "");
  const [username, setUsername] = useState(server?.username ?? "");
  const [auth, setAuth] = useState<AuthType>(
    server?.auth_type === "private_key" ? "private_key" : "password",
  );
  const [replace, setReplace] = useState(false);
  const [secret, setSecret] = useState("");
  const [root, setRoot] = useState(server?.root_path ?? "");
  const [fingerprint, setFingerprint] = useState(
    server?.host_fingerprint ?? "",
  );
  const [challenge, setChallenge] = useState<{
    fingerprint: string;
    intent: "save" | "test";
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [result, setResult] = useState<
    | "relay_unavailable"
    | "connected"
    | "test_error"
    | "save_error"
    | "invalid_connection"
    | "relay_host_untrusted"
    | "denied"
    | null
  >(null);
  const [granted, setGranted] = useState(!!server);
  const secure = protocol === "ssh" || protocol === "sftp";
  const transfer = protocol === "sftp" || protocol === "ftp";
  const sameTarget =
    !!server &&
    connectionMode === (server.connection_mode ?? (server.relay_id ? "relay" : "direct")) &&
    (connectionMode !== "relay" ||
      !transfer ||
      (root.trim() || DEFAULT_TRANSFER_ROOT) ===
        (server.root_path || DEFAULT_TRANSFER_ROOT)) &&
    protocol === server.protocol &&
    Number(port) === server.port &&
    host.trim() === server.host &&
    username.trim() === server.username &&
    auth === server.auth_type &&
    fingerprint === (server.host_fingerprint ?? "");
  const needsSecret = !server?.has_secret || !sameTarget || replace;
  const clear = () => {
    setResult(null);
    setChallenge(null);
  };
  const changeProtocol = (p: Protocol) => {
    setProtocol(p);
    setPort(String(defaults[p]));
    setFingerprint("");
    setSecret("");
    setRoot("");
    if (p === "telnet" || p === "ftp") setAuth("password");
  };
  async function submit(intent: "test" | "save", confirmed?: string) {
    if (
      pending.current ||
      !form.current?.reportValidity() ||
      (intent === "save" && !granted)
    )
      return;
    // A changed host key identifies a new target. Request a replacement before retrying.
    if (
      confirmed &&
      server &&
      confirmed !== (server.host_fingerprint ?? "") &&
      !secret
    ) {
      setFingerprint(confirmed);
      setChallenge(null);
      setReplace(true);
      return;
    }
    const input: ConnectionInput = {
      name: name.trim(),
      connection_mode: connectionMode,
      host: host.trim(),
      port: Number(port),
      protocol,
      username: username.trim(),
      auth_type: auth,
      ...(needsSecret ||
      (confirmed && server && confirmed !== server.host_fingerprint)
        ? { secret }
        : {}),
      ...(secure && (confirmed || fingerprint)
        ? { host_fingerprint: confirmed || fingerprint }
        : {}),
      ...(transfer && root.trim() ? { root_path: root.trim() } : {}),
      agent_access: agentAccess,
      allowed_agent_ids: agentAccess === "selected" ? allowedAgents : [],
    };
    pending.current = true;
    setBusy(true);
    setChallenge(null);
    setResult(null);
    try {
      if (connectionMode === "relay") {
        try {
          await validateRelayMode();
        } catch {
          setResult("relay_unavailable");
          return;
        }
      }
      if (intent === "test") {
        await actions.test(input, server?.id);
        setResult("connected");
        if (confirmed) setFingerprint(confirmed);
      } else {
        await actions.save(input, server?.id);
        setSecret("");
        close();
      }
    } catch (e) {
      const fp = requestedFingerprint(e);
      if (fp) setChallenge({ fingerprint: fp, intent });
      else if (
        connectionMode === "relay" &&
        e instanceof ApiError &&
        (e.status === 503 && e.message === "workspace relay unavailable" ||
          e.status === 400 && e.message === "relay is unavailable in this workspace")
      )
        setResult("relay_unavailable");
      else if (e instanceof ApiError && e.status === 403)
        setResult(
          e.message === "SSH host is not trusted by the relay"
            ? "relay_host_untrusted"
            : "denied",
        );
      else if (e instanceof ApiError && e.status === 400)
        setResult("invalid_connection");
      else setResult(intent === "test" ? "test_error" : "save_error");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending.current) close();
      }}
    >
      <DialogContent className="max-h-[90%] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t(server ? "edit_connection" : "new_connection")}
          </DialogTitle>
          <DialogDescription>{t("agent_access_authorization")}</DialogDescription>
        </DialogHeader>
        <form
          ref={form}
          onSubmit={(e) => {
            e.preventDefault();
            void submit("save");
          }}
          onChange={clear}
          className="space-y-4"
          autoComplete="off"
        >
          <fieldset
            disabled={busy}
            className="grid min-w-0 gap-4 sm:grid-cols-2"
          >
            <Field title={t("name")}>
              <Input
                required
                maxLength={128}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field title={t("protocol")}>
              <select
                className={selectClass}
                value={protocol}
                onChange={(e) => changeProtocol(e.target.value as Protocol)}
              >
                {protocols.map((p) => (
                  <option key={p} value={p}>
                    {p.toUpperCase()}
                  </option>
                ))}
              </select>
            </Field>
            <div className="sm:col-span-2">
              <ConnectionModeField
                wsId={ws}
                mode={connectionMode}
                disabled={busy}
                onChange={(next) => {
                  if (next === connectionMode) return;
                  setConnectionMode(next);
                  setFingerprint("");
                  setSecret("");
                  clear();
                }}
              />
              {connectionMode === "relay" && (
                <p className="mt-1.5 text-caption text-muted-foreground">
                  {secure
                    ? settingsText(($) => $.relays.ssh_target_hint)
                    : settingsText(($) => $.relays.server_target_hint)}
                </p>
              )}
            </div>
            <Field title={t("host")}>
              <Input
                required
                maxLength={253}
                value={host}
                onChange={(e) => {
                  setHost(e.target.value);
                  setFingerprint("");
                }}
              />
            </Field>
            <Field title={t("port")}>
              <Input
                required
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => {
                  setPort(e.target.value);
                  setFingerprint("");
                }}
              />
            </Field>
            <Field title={t("username")}>
              <Input
                required
                maxLength={128}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </Field>
            <Field title={t("authentication")}>
              <select
                className={selectClass}
                value={auth}
                onChange={(e) => {
                  setAuth(e.target.value as AuthType);
                  setSecret("");
                }}
              >
                <option value="password">{t("password")}</option>
                {secure && (
                  <option value="private_key">{t("private_key")}</option>
                )}
              </select>
            </Field>
            <div className="space-y-2 sm:col-span-2">
              {sameTarget && server?.has_secret && (
                <label className="flex items-center gap-2 text-body">
                  <Checkbox
                    disabled={busy}
                    checked={replace}
                    onCheckedChange={(checked) => {
                      setReplace(checked);
                      setSecret("");
                    }}
                  />
                  {t("replace_secret")}
                </label>
              )}
              {needsSecret && (
                <Field title={t(auth)}>
                  {auth === "private_key" ? (
                    <Textarea
                      required
                      autoComplete="off"
                      spellCheck={false}
                      className="font-mono"
                      value={secret}
                      onChange={(e) => setSecret(e.target.value)}
                    />
                  ) : (
                    <Input
                      required
                      autoComplete="new-password"
                      type="password"
                      value={secret}
                      onChange={(e) => setSecret(e.target.value)}
                    />
                  )}
                </Field>
              )}
            </div>
            {transfer && (
              <div className="sm:col-span-2">
                <Field title={t("root_path")}>
                  <Input
                    value={root}
                    pattern="/.+"
                    placeholder={DEFAULT_TRANSFER_ROOT}
                    onChange={(e) => setRoot(e.target.value)}
                  />
                </Field>
              </div>
            )}
            {secure && fingerprint && (
              <p className="break-all text-caption text-muted-foreground sm:col-span-2">
                {t("fingerprint")} <code>{fingerprint}</code>
              </p>
            )}
            {!secure && (
              <p className="rounded-md border bg-muted p-3 text-body sm:col-span-2">
                {t("plaintext")}
              </p>
            )}
            <div className="sm:col-span-2">
              <ServerAgentAccessField
                ws={ws}
                access={agentAccess}
                allowed={allowedAgents}
                disabled={busy}
                onAccessChange={(next) => {
                  setAgentAccess(next);
                  clear();
                }}
                onAllowedChange={(next) => {
                  setAllowedAgents(next);
                  clear();
                }}
              />
            </div>
            <label className="flex items-center gap-2 rounded-md border p-3 text-body sm:col-span-2">
              <Checkbox
                disabled={busy}
                checked={granted}
                onCheckedChange={setGranted}
              />
              <ShieldCheck className="size-4 shrink-0" />
              {t("agent_access_grant")}
            </label>
          </fieldset>
          {challenge && (
            <div className="space-y-2 rounded-md border p-3" role="alert">
              <p className="text-body">{t("verify_fingerprint")}</p>
              <code className="block break-all text-caption">
                {challenge.fingerprint}
              </code>
              <Button
                size="sm"
                type="button"
                variant="outline"
                onClick={() =>
                  void submit(challenge.intent, challenge.fingerprint)
                }
              >
                {t("confirm_fingerprint")}
              </Button>
            </div>
          )}
          {result && (
            <p
              role={result === "connected" ? "status" : "alert"}
              className={cn(
                "text-body",
                result === "connected" ? "text-success" : "text-destructive",
              )}
            >
              {result === "relay_unavailable"
                ? settingsText(($) => $.relays.choose)
                : t(result)}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void submit("test")}
            >
              {t("test_connection")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={close}
            >
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={busy || !granted}>
              {t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
