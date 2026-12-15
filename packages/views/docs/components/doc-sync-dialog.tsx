"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { Spinner } from "@multica/ui/components/ui/spinner";
import { CircleCheckIcon, OctagonXIcon, SearchIcon } from "@multica/ui/icons";
import {
  docSyncRemoteTreeOptions,
  docSyncSourcesOptions,
  docSyncSpacesOptions,
  docSyncTeamsOptions,
  docTreeOptions,
  useCreateDocSyncSource,
  useDeleteDocSyncSource,
  useRunDocSync,
} from "@multica/core/docs";
import { workspaceMcpServersOptions, workspaceRelaysOptions } from "@multica/core/workspace";
import { useWorkspaceId } from "@multica/core/hooks";
import type {
  DocSyncConnection,
  DocSyncProvider,
  DocSyncRemoteNode,
  DocSyncSource,
} from "@multica/core/types";
import { useT } from "../../i18n";
import { buildDocSyncSourceRequest } from "./doc-sync-request";
import {
  buildRemoteTree,
  initiallyExpandedRows,
  remoteSubtreeIds,
  visibleRemoteRows,
} from "./doc-sync-tree";
import {
  connectionReady,
  docSyncProfile,
  documentTokenOf,
  endpointFor,
  needsTeam,
  nextStep,
  previousStep,
  wizardSteps,
  type DocSyncStep,
} from "./doc-sync-wizard";

const NO_FOLDER = "root";
const NO_RELAY = "";

const PROVIDERS: DocSyncProvider[] = ["ones", "confluence", "feishu", "dingtalk"];

/** The station adapter that serves each platform. A station that predates a
 *  platform simply has no such adapter, which the picker says. */
const adapterFor = (provider: DocSyncProvider) =>
  provider === "confluence"
    ? "confluence"
    : provider === "ones"
      ? "ones-wiki"
      : provider === "feishu"
        ? "feishu"
        : "dingtalk";

/** Mirrors pages or group documents of one remote knowledge base into Docs.
 *  One-way: the remote service is the only author. The dialog connects first
 *  and only then offers the steps that follow — what they are depends on the
 *  platform, so nothing past the connection is shown before it works. */
export function DocSyncDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useT("docs");
  const wsId = useWorkspaceId();
  const sources = useQuery({ ...docSyncSourcesOptions(wsId), enabled: open });
  const tree = useQuery(docTreeOptions(wsId));
  const servers = useQuery({ ...workspaceMcpServersOptions(wsId), enabled: open });
  const relays = useQuery({ ...workspaceRelaysOptions(wsId), enabled: open });
  const createSource = useCreateDocSyncSource();
  const deleteSource = useDeleteDocSyncSource();
  const runSync = useRunDocSync();

  const [step, setStep] = useState<DocSyncStep>("connect");
  const [provider, setProvider] = useState<DocSyncProvider>("ones");
  // A direct connection is the default: most workspaces reach their wiki
  // without a station, and a station is a deliberate choice.
  const [connection, setConnection] = useState<DocSyncConnection>("direct");
  const [baseUrl, setBaseUrl] = useState("");
  const [relayId, setRelayId] = useState(NO_RELAY);
  const [appId, setAppId] = useState("");
  const [token, setToken] = useState("");
  // The ONES team is chosen in its own step, after the token has been proved.
  const [team, setTeam] = useState("");
  // Everything the verified connection proved. Editing any input clears the
  // submission, which is what takes the later steps away again.
  const [submitted, setSubmitted] = useState<{
    connection: DocSyncConnection;
    baseUrl: string;
    appId: string;
    token: string;
  } | null>(null);
  const [spaceId, setSpaceId] = useState("");
  // A Feishu or DingTalk application is often added to one cloud document
  // rather than to a wiki space, which the space listing cannot see; a
  // document resolved from its link is synced on its own.
  const [documentInput, setDocumentInput] = useState("");
  const [documentToken, setDocumentToken] = useState("");
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [targetFolderId, setTargetFolderId] = useState(NO_FOLDER);
  const [spaceFilter, setSpaceFilter] = useState("");

  const profile = docSyncProfile(provider);
  const adapter = adapterFor(provider);

  /** The relay station list is what the user chooses from; the adapter entry a
   *  station exposes for the provider is an implementation detail, resolved
   *  here so the picker never shows internal MCP resources. */
  const stationItems = useMemo(
    () =>
      (relays.data?.relays ?? [])
        .filter((relay) => relay.status !== "revoked")
        .map((relay) => ({ value: relay.id, label: relay.name })),
    [relays.data],
  );
  const adapterForStation = (station: string) =>
    (servers.data ?? []).find(
      (server) =>
        server.transport === "relay-adapter" &&
        server.relay_id === station &&
        server.adapter === adapter &&
        server.personal_auth !== false,
    ) ?? null;
  const adapterServer = useMemo(
    () => (connection === "relay" ? adapterForStation(relayId) : null),
    [servers.data, relayId, adapter, connection],
  );
  const mcpServerId = connection === "relay" ? (adapterServer?.id ?? "") : "";

  const submittedOptions = useMemo(
    () => ({
      provider,
      connection: submitted?.connection ?? connection,
      baseUrl: submitted?.baseUrl ?? "",
      appId: submitted?.appId ?? "",
      mcpServerId,
      token: submitted?.token ?? "",
      team: team.trim(),
    }),
    [provider, connection, submitted, mcpServerId, team],
  );

  // An ONES token names no team: the team list is what proves the token, and
  // the team step chooses from it. A page group can only be read once a team
  // is chosen, so that read waits for the step.
  const teamsQuery = useQuery({
    ...docSyncTeamsOptions(wsId, submittedOptions),
    enabled: open && provider === "ones" && submitted !== null,
  });
  const teams = useMemo(() => teamsQuery.data ?? [], [teamsQuery.data]);

  const spacesQuery = useQuery({
    ...docSyncSpacesOptions(wsId, submittedOptions),
    enabled: open && submitted !== null && (!needsTeam(provider) || team.trim() !== ""),
  });
  const selectedSpace = useMemo(
    () => (spacesQuery.data?.spaces ?? []).find((space) => space.id === spaceId) ?? null,
    [spacesQuery.data, spaceId],
  );

  // A document resolved from its link has no space around it: its own token is
  // the root the tree is read from.
  const treeRoot = selectedSpace?.rootId ?? documentToken;
  const treeQuery = useQuery({
    ...docSyncRemoteTreeOptions(wsId, submittedOptions, spaceId, treeRoot),
    enabled: open && (spaceId !== "" || documentToken !== "") && submitted !== null,
  });

  const folderItems = useMemo(() => {
    const folders = tree.data?.folders ?? [];
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    const depth = (id: string | null): number => {
      let level = 0;
      let current = id;
      const seen = new Set<string>();
      while (current && !seen.has(current)) {
        seen.add(current);
        const folder = byId.get(current);
        current = folder?.parentId ?? null;
        if (current) level++;
      }
      return level;
    };
    return [...folders]
      .sort((a, b) => a.title.localeCompare(b.title))
      .map((folder) => ({
        value: folder.id,
        label: `${"　".repeat(depth(folder.id))}${folder.title}`,
      }));
  }, [tree.data]);

  const resetWizard = () => {
    setStep("connect");
    setRelayId(NO_RELAY);
    setToken("");
    setTeam("");
    setAppId("");
    setBaseUrl("");
    setSubmitted(null);
    setSpaceId("");
    setDocumentInput("");
    setDocumentToken("");
    setName("");
    setNameEdited(false);
    setSelection(new Set());
    setExpanded(new Set());
    setSpaceFilter("");
  };

  // A new platform or a new endpoint is a different connection, so whatever
  // the previous one proved no longer holds.
  useEffect(() => {
    setSubmitted(null);
    setStep("connect");
    setSpaceId("");
    setSelection(new Set());
    setExpanded(new Set());
  }, [provider, connection, baseUrl, appId, relayId]);

  useEffect(() => {
    if (!open) resetWizard();
  }, [open]);

  // A station selected on its own is the only sensible connection target.
  useEffect(() => {
    if (!open || connection !== "relay" || relayId !== NO_RELAY || stationItems.length !== 1) return;
    const only = stationItems[0];
    if (only) setRelayId(only.value);
  }, [open, connection, relayId, stationItems]);

  // Advance past the connect step once per verified connection, so going back
  // to review it does not bounce forward again. ONES proves the token by
  // listing its teams; every other platform lists page groups straight away.
  const verified = needsTeam(provider) ? teamsQuery.isSuccess : spacesQuery.isSuccess;
  const advanced = useRef("");
  useEffect(() => {
    if (!open || step !== "connect" || submitted === null || !verified) return;
    const key = `${provider}:${connection}:${submitted.baseUrl}:${mcpServerId}`;
    if (advanced.current === key) return;
    advanced.current = key;
    setStep(nextStep(provider, "connect"));
  }, [open, step, submitted, verified, provider, connection, mcpServerId]);
  // Choosing a team is what a page group is read with, so the wizard moves on
  // as soon as that read succeeds.
  const teamAdvanced = useRef("");
  useEffect(() => {
    if (!open || !needsTeam(provider) || step !== "team" || !team || !spacesQuery.isSuccess) return;
    if (teamAdvanced.current === team) return;
    teamAdvanced.current = team;
    setStep(nextStep(provider, "team"));
  }, [open, provider, step, team, spacesQuery.isSuccess]);
  useEffect(() => {
    if (!open) return;
    if (spaceId) setStep("pages");
  }, [open, spaceId]);
  // A document resolved from its link is the whole selection.
  useEffect(() => {
    if (!open || !documentToken) return;
    setStep("pages");
  }, [open, documentToken]);
  // A token that reaches exactly one team needs no choice.
  useEffect(() => {
    if (teams.length === 1 && !team) setTeam(teams[0]!.id);
  }, [teams, team]);
  useEffect(() => {
    if (!open || !selectedSpace || nameEdited) return;
    setName(selectedSpace.name);
  }, [open, selectedSpace, nameEdited]);

  const nodes = useMemo(() => treeQuery.data ?? [], [treeQuery.data]);
  const { childMap, roots } = useMemo(() => buildRemoteTree(nodes), [nodes]);
  const visibleRows = useMemo(
    () => visibleRemoteRows(roots, childMap, expanded),
    [roots, childMap, expanded],
  );
  // The title of the document resolved from a link, if that is what is being
  // synced: a document has no page group name of its own.
  const selectedDocumentName = useMemo(
    () => nodes.find((node) => node.id === documentToken)?.title ?? "",
    [nodes, documentToken],
  );
  // A tree that arrives fully collapsed reads as "no pages": open every page
  // that has children once, per space, and leave later toggles alone.
  const openedFor = useRef("");
  useEffect(() => {
    if (!spaceId || treeQuery.data === undefined || openedFor.current === spaceId) return;
    openedFor.current = spaceId;
    setExpanded(new Set(initiallyExpandedRows(roots, childMap)));
  }, [spaceId, treeQuery.data, childMap]);
  useEffect(() => {
    if (!spaceId) openedFor.current = "";
  }, [spaceId]);

  const toggleNode = (node: DocSyncRemoteNode, checked: boolean) => {
    setSelection((previous) => {
      const next = new Set(previous);
      for (const id of remoteSubtreeIds(node, childMap)) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const allSelected = nodes.length > 0 && selection.size >= nodes.length;
  const busy = createSource.isPending || runSync.isPending;
  // ONES proves the token with the team list; every other platform proves it
  // by reading the page groups the connection can see.
  const connected = (needsTeam(provider) ? teamsQuery.isSuccess : spacesQuery.isSuccess) && submitted !== null;
  const connectionError = needsTeam(provider) ? teamsQuery.error : spacesQuery.error;

  const spaceItems = (spacesQuery.data?.spaces ?? []).filter((space) =>
    space.name.toLowerCase().includes(spaceFilter.trim().toLowerCase()),
  );

  const submit = async () => {
    if (!name.trim() || !submitted || !selection.size) return;
    // A document chosen by link has no page group: its token is the root and
    // the document's own title is the name the picker shows.
    const documentMode = documentToken !== "";
    try {
      const source = await createSource.mutateAsync(
        buildDocSyncSourceRequest({
          name,
          provider,
          connection: submitted.connection,
          baseUrl: submitted.baseUrl,
          appId: submitted.appId,
          mcpServerId,
          spaceId: documentMode ? "" : spaceId,
          spaceName: documentMode ? selectedDocumentName : (selectedSpace?.name ?? ""),
          rootId: documentMode ? documentToken : (selectedSpace?.rootId ?? ""),
          selection: [...selection],
          targetFolderId: targetFolderId === NO_FOLDER ? null : targetFolderId,
          token: submitted.token,
          team: team.trim(),
        }),
      );
      resetWizard();
      try {
        await runSync.mutateAsync(source.id);
        toast.success(t(($) => $.sync.started));
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t(($) => $.sync.errors.run));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t(($) => $.sync.errors.create));
    }
  };

  const run = async (source: DocSyncSource) => {
    try {
      await runSync.mutateAsync(source.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t(($) => $.sync.errors.run));
    }
  };

  const remove = async (source: DocSyncSource) => {
    if (!window.confirm(t(($) => $.sync.delete_confirm, { name: source.name }))) return;
    try {
      await deleteSource.mutateAsync(source.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t(($) => $.sync.errors.delete));
    }
  };

  // Only the steps this platform syncs through are offered, and the ones after
  // the connection appear only once it is verified.
  const steps = wizardSteps(provider, connected);
  const labels: Record<DocSyncStep, string> = {
    connect: t(($) => $.sync.step_connect),
    team: t(($) => $.sync.step_team),
    space:
      profile.group === "documents"
        ? t(($) => $.sync.step_space_documents)
        : t(($) => $.sync.step_space),
    pages:
      profile.group === "documents"
        ? t(($) => $.sync.step_pages_documents)
        : t(($) => $.sync.step_pages),
  };
  const activeIndex = steps.indexOf(step);
  const ready = connectionReady({ provider, connection, relayId, token, appId });
  const workspaceCredential = profile.credentials.includes("appId");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[86vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[680px]">
        <DialogHeader className="gap-1 border-b border-border px-5 py-4 pr-12">
          <DialogTitle className="text-body">{t(($) => $.sync.title)}</DialogTitle>
          <DialogDescription className="text-caption">
            {t(($) => $.sync.description)}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-1.5 border-b border-border px-5 py-2.5">
          {steps.map((entry, index) => {
            const done = index < activeIndex;
            const active = index === activeIndex;
            return (
              <div key={entry} className="flex items-center gap-1.5">
                {index > 0 && <span className="text-caption text-muted-foreground">›</span>}
                <button
                  type="button"
                  disabled={index > activeIndex}
                  onClick={() => setStep(entry)}
                  className={
                    active
                      ? "flex items-center gap-1.5 rounded-md bg-primary/10 px-2.5 py-1 text-caption font-medium text-primary"
                      : done
                        ? "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-caption text-foreground/80 hover:bg-accent"
                        : "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-caption text-muted-foreground disabled:opacity-60"
                  }
                >
                  <span
                    className={
                      active || done
                        ? "flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground"
                        : "flex size-4 items-center justify-center rounded-full border border-border text-[10px]"
                    }
                  >
                    {done ? "✓" : index + 1}
                  </span>
                  {labels[entry]}
                </button>
              </div>
            );
          })}
        </div>

        <div className="min-h-[320px] flex-1 overflow-y-auto px-5 py-4">
          {step === "connect" && (
            <div className="space-y-5">
              <div className="space-y-2">
                <span className="block text-caption text-muted-foreground">
                  {t(($) => $.sync.provider)}
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {PROVIDERS.map((value) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setProvider(value)}
                      className={
                        provider === value
                          ? "rounded-lg border border-primary bg-primary/5 px-3 py-2.5 text-left text-body font-medium"
                          : "rounded-lg border border-border px-3 py-2.5 text-left text-body text-muted-foreground hover:border-foreground/30 hover:text-foreground"
                      }
                    >
                      {value === "ones"
                        ? t(($) => $.sync.provider_ones)
                        : value === "confluence"
                          ? t(($) => $.sync.provider_confluence)
                          : value === "feishu"
                            ? t(($) => $.sync.provider_feishu)
                            : t(($) => $.sync.provider_dingtalk)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <span className="block text-caption text-muted-foreground">
                  {t(($) => $.sync.connection)}
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {(["direct", "relay"] as DocSyncConnection[]).map((value) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setConnection(value)}
                      className={
                        connection === value
                          ? "rounded-lg border border-primary bg-primary/5 px-3 py-2.5 text-left text-body font-medium"
                          : "rounded-lg border border-border px-3 py-2.5 text-left text-body text-muted-foreground hover:border-foreground/30 hover:text-foreground"
                      }
                    >
                      {value === "direct"
                        ? t(($) => $.sync.connection_direct)
                        : t(($) => $.sync.connection_relay)}
                    </button>
                  ))}
                </div>
                <p className="text-caption leading-relaxed text-muted-foreground">
                  {connection === "direct"
                    ? t(($) => $.sync.connection_direct_hint)
                    : t(($) => $.sync.connection_relay_hint)}
                </p>
              </div>

              <div className="space-y-2">
                <span className="block text-caption text-muted-foreground">
                  {t(($) => $.sync.endpoint)}
                </span>
                <Input
                  value={baseUrl}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={profile.endpoint}
                  onChange={(event) => setBaseUrl(event.target.value)}
                />
                <p className="text-caption leading-relaxed text-muted-foreground">
                  {t(($) => $.sync.endpoint_hint, { endpoint: profile.endpoint })}
                </p>
              </div>

              {connection === "relay" && (
                <div className="space-y-2">
                  <span className="block text-caption text-muted-foreground">
                    {t(($) => $.sync.mcp_server)}
                  </span>
                  <Select
                    items={stationItems}
                    value={relayId}
                    onValueChange={(value) => setRelayId(value ?? NO_RELAY)}
                  >
                    <SelectTrigger className="h-9 w-full" aria-label={t(($) => $.sync.mcp_server)}>
                      <SelectValue placeholder={t(($) => $.sync.mcp_placeholder)} />
                    </SelectTrigger>
                    <SelectContent align="start" alignItemWithTrigger={false} sideOffset={6} className="max-h-72">
                      {stationItems.map((item) => {
                        const usable = adapterForStation(item.value) !== null;
                        return (
                          <SelectItem key={item.value} value={item.value} disabled={!usable}>
                            <span className="truncate">{item.label}</span>
                            {!usable && (
                              <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                                {t(($) => $.sync.relay_missing_adapter, { adapter })}
                              </span>
                            )}
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                  {relays.isSuccess && stationItems.length === 0 && (
                    <p className="text-caption leading-relaxed text-muted-foreground">
                      {t(($) => $.sync.no_relay)}
                    </p>
                  )}
                  {relayId !== NO_RELAY && mcpServerId === "" && (
                    <p className="text-caption leading-relaxed text-destructive">
                      {t(($) => $.sync.relay_missing_adapter, { adapter })}
                    </p>
                  )}
                </div>
              )}

              <div className="space-y-3">
                {workspaceCredential && (
                  <label className="block space-y-2">
                    <span className="block text-caption text-muted-foreground">
                      {provider === "dingtalk"
                        ? t(($) => $.sync.app_key)
                        : t(($) => $.sync.app_id)}
                    </span>
                    <Input
                      value={appId}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={
                        provider === "dingtalk"
                          ? t(($) => $.sync.app_key_placeholder)
                          : t(($) => $.sync.app_id_placeholder)
                      }
                      onChange={(event) => setAppId(event.target.value)}
                    />
                  </label>
                )}
                <label className="block space-y-2">
                  <span className="block text-caption text-muted-foreground">
                    {workspaceCredential
                      ? t(($) => $.sync.app_secret)
                      : t(($) => $.sync.token)}
                  </span>
                  <Input
                    type="password"
                    value={token}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={
                      workspaceCredential
                        ? t(($) => $.sync.app_secret_placeholder)
                        : t(($) => $.sync.token_placeholder)
                    }
                    onChange={(event) => setToken(event.target.value)}
                  />
                </label>
                <p className="text-caption leading-relaxed text-muted-foreground">
                  {workspaceCredential
                    ? t(($) => $.sync.app_secret_hint)
                    : t(($) => $.sync.token_hint)}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={connected ? "outline" : "default"}
                    disabled={!ready || spacesQuery.isFetching}
                    onClick={() =>
                      setSubmitted({
                        connection,
                        baseUrl: endpointFor(provider, baseUrl),
                        appId: appId.trim(),
                        token: token.trim(),
                      })
                    }
                  >
                    {spacesQuery.isFetching && <Spinner className="mr-1.5 size-3.5" />}
                    {spacesQuery.isFetching
                      ? t(($) => $.sync.verifying)
                      : t(($) => $.sync.verify)}
                  </Button>
                  {connected && (
                    <span className="flex items-center gap-1.5 text-caption text-foreground/80">
                      <CircleCheckIcon className="size-3.5 text-emerald-600" />
                      {t(($) => $.sync.connected_as, {
                        account: spacesQuery.data?.account || "—",
                      })}
                    </span>
                  )}
                </div>
                {connectionError && (
                  <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-caption">
                    <OctagonXIcon className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-destructive">
                        {connectionError instanceof Error
                          ? connectionError.message
                          : t(($) => $.sync.connect_failed)}
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="mt-1 h-6 px-1.5"
                        onClick={() => void spacesQuery.refetch()}
                      >
                        {t(($) => $.sync.retry)}
                      </Button>
                    </div>
                  </div>
                )}
                {!connected && (
                  <p className="text-caption leading-relaxed text-muted-foreground">
                    {t(($) => $.sync.verify_first)}
                  </p>
                )}
              </div>

              <SourceList
                sources={sources.data ?? []}
                loading={sources.isPending}
                busy={runSync.isPending || deleteSource.isPending}
                onRun={(source) => void run(source)}
                onRemove={(source) => void remove(source)}
              />
            </div>
          )}

          {step === "team" && (
            <div className="flex h-full min-h-[300px] flex-col gap-2">
              <p className="text-caption leading-relaxed text-muted-foreground">
                {t(($) => $.sync.team_step_hint)}
              </p>
              <div className="-mx-1 min-h-0 flex-1 overflow-y-auto rounded-md border border-border">
                {teams.map((entry) => {
                  const active = team === entry.id;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => setTeam(entry.id)}
                      className={
                        active
                          ? "flex w-full items-center justify-between gap-3 bg-primary/10 px-3 py-2 text-left text-body font-medium text-primary"
                          : "flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-body hover:bg-accent"
                      }
                    >
                      <span className="truncate">{entry.name}</span>
                      <span className="shrink-0 text-caption text-muted-foreground">{entry.id}</span>
                    </button>
                  );
                })}
                {teamsQuery.isFetching && (
                  <p className="flex items-center justify-center gap-2 px-2 py-8 text-caption text-muted-foreground">
                    <Spinner className="size-3.5" />
                    {t(($) => $.sync.team_loading)}
                  </p>
                )}
                {!teamsQuery.isFetching && teamsQuery.isSuccess && teams.length === 0 && (
                  <p className="px-2 py-8 text-center text-caption text-muted-foreground">
                    {t(($) => $.sync.team_empty)}
                  </p>
                )}
                {!teamsQuery.isFetching && teamsQuery.isError && (
                  <div className="flex items-start gap-2 px-3 py-4 text-caption">
                    <OctagonXIcon className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-destructive">
                        {teamsQuery.error instanceof Error
                          ? teamsQuery.error.message
                          : t(($) => $.sync.connect_failed)}
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="mt-1 h-6 px-1.5"
                        onClick={() => void teamsQuery.refetch()}
                      >
                        {t(($) => $.sync.retry)}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {step === "space" && (
            <div className="flex h-full min-h-[300px] flex-col">
              <div className="relative mb-2">
                <SearchIcon className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={spaceFilter}
                  onChange={(event) => setSpaceFilter(event.target.value)}
                  placeholder={
                    profile.group === "documents"
                      ? t(($) => $.sync.space_search_documents)
                      : t(($) => $.sync.space_search)
                  }
                  className="h-8 pl-8 text-caption"
                />
              </div>
              <div className="-mx-1 flex-1 overflow-y-auto">
                {spaceItems.map((space) => (
                  <button
                    key={space.id}
                    type="button"
                    onClick={() => setSpaceId(space.id)}
                    className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-2 text-left text-body hover:bg-accent"
                  >
                    <span className="truncate">{space.name}</span>
                    <span className="shrink-0 text-caption text-muted-foreground">{space.id}</span>
                  </button>
                ))}
                {spacesQuery.isSuccess && !spaceItems.length && (
                  <p className="px-2 py-6 text-center text-caption text-muted-foreground">
                    {spaceFilter
                      ? t(($) => $.sync.space_no_match)
                      : t(($) => $.sync.space_empty)}
                  </p>
                )}
                {spacesQuery.isPending && (
                  <p className="flex items-center justify-center gap-2 px-2 py-6 text-caption text-muted-foreground">
                    <Spinner className="size-3.5" />
                    {t(($) => $.sync.connecting)}
                  </p>
                )}
              </div>
              {profile.hosted && (
                <div className="space-y-1.5 border-t border-border pt-2">
                  <span className="block text-caption text-muted-foreground">
                    {t(($) => $.sync.document_link)}
                  </span>
                  <div className="flex items-center gap-2">
                    <Input
                      value={documentInput}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={t(($) => $.sync.document_link_placeholder)}
                      onChange={(event) => setDocumentInput(event.target.value)}
                      className="h-8 flex-1 text-caption"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 shrink-0 text-caption"
                      disabled={documentTokenOf(documentInput) === ""}
                      onClick={() => {
                        const resolved = documentTokenOf(documentInput);
                        if (!resolved) return;
                        setSpaceId("");
                        setDocumentToken(resolved);
                        setSelection(new Set([resolved]));
                        if (!nameEdited) setName("");
                      }}
                    >
                      {t(($) => $.sync.document_link_read)}
                    </Button>
                  </div>
                  <p className="text-caption leading-relaxed text-muted-foreground">
                    {t(($) => $.sync.document_link_hint)}
                  </p>
                </div>
              )}
            </div>
          )}

          {step === "pages" && (
            <div className="flex h-full min-h-[300px] flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-caption text-muted-foreground">
                  {(documentToken ? selectedDocumentName : selectedSpace?.name) ?? ""} ·{" "}
                  {t(($) => $.sync.selected_count, { count: selection.size })}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-6 px-1.5 text-caption"
                    disabled={!nodes.length || allSelected}
                    onClick={() => setSelection(new Set(nodes.map((node) => node.id)))}
                  >
                    {t(($) => $.sync.select_all)}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-6 px-1.5 text-caption"
                    disabled={!selection.size}
                    onClick={() => setSelection(new Set())}
                  >
                    {t(($) => $.sync.clear)}
                  </Button>
                </div>
              </div>
              <div className="-mx-1 min-h-0 flex-1 overflow-y-auto rounded-md border border-border">
                {treeQuery.isPending && (
                  <p className="flex items-center justify-center gap-2 px-2 py-8 text-caption text-muted-foreground">
                    <Spinner className="size-3.5" />
                    {t(($) => $.sync.pages_loading)}
                  </p>
                )}
                {treeQuery.isError && (
                  <div className="flex items-start gap-2 px-3 py-4 text-caption">
                    <OctagonXIcon className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-destructive">
                        {treeQuery.error instanceof Error
                          ? treeQuery.error.message
                          : t(($) => $.sync.connect_failed)}
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="mt-1 h-6 px-1.5"
                        onClick={() => void treeQuery.refetch()}
                      >
                        {t(($) => $.sync.retry)}
                      </Button>
                    </div>
                  </div>
                )}
                {treeQuery.isSuccess && !nodes.length && (
                  <p className="px-2 py-8 text-center text-caption text-muted-foreground">
                    {t(($) => $.sync.pages_empty)}
                  </p>
                )}
                {visibleRows.map(({ node, depth }) => {
                  const checked = selection.has(node.id);
                  const partial =
                    !checked &&
                    (childMap.get(node.id) ?? []).some((child) => selection.has(child.id));
                  const hasChildren = node.hasChildren || (childMap.get(node.id)?.length ?? 0) > 0;
                  return (
                    <div
                      key={node.id}
                      className="flex items-center gap-1.5 rounded-sm py-1 pr-2 hover:bg-accent/60"
                      style={{ paddingLeft: 8 + depth * 14 }}
                    >
                      <button
                        type="button"
                        aria-label={node.title}
                        disabled={!hasChildren}
                        onClick={() =>
                          setExpanded((previous) => {
                            const next = new Set(previous);
                            if (next.has(node.id)) next.delete(node.id);
                            else next.add(node.id);
                            return next;
                          })
                        }
                        className="flex size-4 shrink-0 items-center justify-center text-muted-foreground disabled:opacity-0"
                      >
                        <span className="text-[10px]">
                          {expanded.has(node.id) ? "▾" : "▸"}
                        </span>
                      </button>
                      <Checkbox
                        checked={checked}
                        indeterminate={partial}
                        onCheckedChange={(value) => toggleNode(node, value === true)}
                      />
                      <span className="truncate text-body">{node.title || node.id}</span>
                    </div>
                  );
                })}
              </div>
              <div className="grid grid-cols-2 gap-3 pt-2">
                <label className="block space-y-1.5">
                  <span className="block text-caption text-muted-foreground">
                    {t(($) => $.sync.name)}
                  </span>
                  <Input
                    value={name}
                    maxLength={120}
                    placeholder={t(($) => $.sync.name_placeholder)}
                    onChange={(event) => {
                      setNameEdited(true);
                      setName(event.target.value);
                    }}
                  />
                </label>
                <div className="space-y-1.5">
                  <span className="block text-caption text-muted-foreground">
                    {t(($) => $.sync.target)}
                  </span>
                  <Select
                    items={[{ value: NO_FOLDER, label: t(($) => $.sync.root_folder) }, ...folderItems]}
                    value={targetFolderId}
                    onValueChange={(value) => setTargetFolderId(value ?? NO_FOLDER)}
                  >
                    <SelectTrigger className="w-full" aria-label={t(($) => $.sync.target)}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="start" alignItemWithTrigger={false} sideOffset={6}>
                      {[{ value: NO_FOLDER, label: t(($) => $.sync.root_folder) }, ...folderItems].map(
                        (item) => (
                          <SelectItem key={item.value} value={item.value}>
                            {item.label}
                          </SelectItem>
                        ),
                      )}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <p className="text-caption leading-relaxed text-muted-foreground">
                {t(($) => $.sync.pages_hint)}
              </p>
            </div>
          )}
        </div>

        <DialogFooter className="mx-0 mb-0 flex-row justify-between gap-2 border-t border-border px-5 py-3">
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              if (step === "connect") onOpenChange(false);
              else setStep(previousStep(provider, step));
            }}
          >
            {step === "connect" ? t(($) => $.actions.cancel) : t(($) => $.sync.back)}
          </Button>
          {step === "connect" && (
            <Button
              type="button"
              disabled={!connected}
              onClick={() => setStep(nextStep(provider, "connect"))}
            >
              {t(($) => $.sync.next)}
            </Button>
          )}
          {step === "team" && (
            <Button
              type="button"
              disabled={!team.trim()}
              onClick={() => setStep(nextStep(provider, "team"))}
            >
              {t(($) => $.sync.next)}
            </Button>
          )}
          {step === "space" && (
            <Button
              type="button"
              disabled={!spaceId && !documentToken}
              onClick={() => setStep(nextStep(provider, "space"))}
            >
              {t(($) => $.sync.next)}
            </Button>
          )}
          {step === "pages" && (
            <Button
              type="button"
              disabled={busy || !name.trim() || selection.size === 0 || submitted === null}
              onClick={() => void submit()}
            >
              {busy && <Spinner className="mr-1.5 size-3.5" />}
              {t(($) => $.sync.create)}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const providerLabelKey = (provider: DocSyncProvider) =>
  provider === "confluence"
    ? "provider_confluence"
    : provider === "ones"
      ? "provider_ones"
      : provider === "feishu"
        ? "provider_feishu"
        : "provider_dingtalk";

function SourceList({
  sources,
  loading,
  busy,
  onRun,
  onRemove,
}: {
  sources: DocSyncSource[];
  loading: boolean;
  busy: boolean;
  onRun: (source: DocSyncSource) => void;
  onRemove: (source: DocSyncSource) => void;
}) {
  const { t } = useT("docs");
  if (loading) return null;
  if (!sources.length) {
    return (
      <p className="border-t border-border pt-3 text-caption text-muted-foreground">
        {t(($) => $.sync.empty)}
      </p>
    );
  }
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <p className="text-caption text-muted-foreground">
        {t(($) => $.sync.connected_sources)}
      </p>
      {sources.map((source) => (
        <div key={source.id} className="rounded-md border border-border px-3 py-2 text-body">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate font-medium">{source.name}</span>
              <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                {(() => {
                  const key = providerLabelKey(source.provider);
                  return key === "provider_confluence"
                    ? t(($) => $.sync.provider_confluence)
                    : key === "provider_ones"
                      ? t(($) => $.sync.provider_ones)
                      : key === "provider_feishu"
                        ? t(($) => $.sync.provider_feishu)
                        : t(($) => $.sync.provider_dingtalk);
                })()}
              </span>
              <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                {source.connection === "relay"
                  ? t(($) => $.sync.connection_relay)
                  : t(($) => $.sync.connection_direct)}
              </span>
              {source.remoteSpaceName && (
                <span className="truncate text-caption text-muted-foreground">
                  · {source.remoteSpaceName}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <span className="text-caption text-muted-foreground">
                {source.lastStatus === "running"
                  ? t(($) => $.sync.status_running)
                  : source.lastStatus === "succeeded"
                    ? t(($) => $.sync.status_succeeded)
                    : source.lastStatus === "partial"
                      ? t(($) => $.sync.status_partial)
                      : source.lastStatus === "failed"
                        ? t(($) => $.sync.status_failed)
                        : t(($) => $.sync.status_never)}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-caption"
                disabled={busy || source.lastStatus === "running"}
                onClick={() => onRun(source)}
              >
                {t(($) => $.sync.run)}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-caption"
                disabled={busy}
                onClick={() => onRemove(source)}
              >
                {t(($) => $.sync.delete)}
              </Button>
            </div>
          </div>
          {source.lastRun && (
            <p className="mt-1 text-caption text-muted-foreground">
              {t(($) => $.sync.summary, {
                created: String(source.lastRun.docsCreated),
                updated: String(source.lastRun.docsUpdated),
                deleted: String(source.lastRun.docsDeleted),
              })}
            </p>
          )}
          {source.lastError && (
            <p className="mt-1 line-clamp-2 text-caption text-destructive">{source.lastError}</p>
          )}
        </div>
      ))}
    </div>
  );
}
