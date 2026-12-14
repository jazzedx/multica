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
  DocSyncProvider,
  DocSyncRemoteNode,
  DocSyncSource,
} from "@multica/core/types";
import { useT } from "../../i18n";

const NO_FOLDER = "root";
const NO_SERVER = "";
const NO_RELAY = "";

type Step = "connect" | "space" | "pages";

const adapterFor = (provider: DocSyncProvider) =>
  provider === "confluence" ? "confluence" : "ones-wiki";

/** Mirrors pages of one remote wiki into Docs. One-way: the remote wiki is the
 *  only author. The dialog is a three-step picker — connect, choose a page
 *  group (space), choose the pages — because the remote tree is unknown until
 *  a live connection exists. */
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

  const [step, setStep] = useState<Step>("connect");
  const [provider, setProvider] = useState<DocSyncProvider>("confluence");
  const [relayId, setRelayId] = useState(NO_RELAY);
  const [token, setToken] = useState("");
  const [team, setTeam] = useState("");
  // The token is debounced before the team list is read: typing a key must not
  // fire one station call per character.
  const [teamLookupToken, setTeamLookupToken] = useState("");
  const [submittedToken, setSubmittedToken] = useState("");
  const [submittedTeam, setSubmittedTeam] = useState("");
  const [spaceId, setSpaceId] = useState("");
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [targetFolderId, setTargetFolderId] = useState(NO_FOLDER);
  const [spaceFilter, setSpaceFilter] = useState("");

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
    () => adapterForStation(relayId),
    [servers.data, relayId, adapter],
  );
  const mcpServerId = adapterServer?.id ?? NO_SERVER;

  const teamsQuery = useQuery({
    ...docSyncTeamsOptions(wsId, provider, mcpServerId, teamLookupToken),
    enabled: open && provider === "ones" && mcpServerId !== "" && teamLookupToken !== "",
  });
  const teams = useMemo(() => teamsQuery.data ?? [], [teamsQuery.data]);

  const spacesQuery = useQuery({
    ...docSyncSpacesOptions(wsId, provider, mcpServerId, submittedToken, submittedTeam),
    enabled: open && mcpServerId !== "" && submittedToken !== "",
  });
  const treeQuery = useQuery({
    ...docSyncRemoteTreeOptions(wsId, provider, mcpServerId, spaceId, submittedToken, submittedTeam),
    enabled: open && spaceId !== "" && mcpServerId !== "" && submittedToken !== "",
  });

  const selectedSpace = useMemo(
    () => (spacesQuery.data?.spaces ?? []).find((space) => space.id === spaceId) ?? null,
    [spacesQuery.data, spaceId],
  );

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
    setSubmittedToken("");
    setTeamLookupToken("");
    setSubmittedTeam("");
    setSpaceId("");
    setName("");
    setNameEdited(false);
    setSelection(new Set());
    setExpanded(new Set());
    setSpaceFilter("");
  };

  const advanced = useRef<Set<string>>(new Set());

  // A successful connection opens the page-group list; a new provider or
  // relay server invalidates the space and page choices made before it.
  useEffect(() => {
    if (!open) resetWizard();
  }, [open]);
  useEffect(() => {
    setStep("connect");
    setSpaceId("");
    setSelection(new Set());
    setExpanded(new Set());
  }, [provider, relayId]);
  // A station selected on its own is the only sensible connection target.
  useEffect(() => {
    if (!open || relayId !== NO_RELAY || stationItems.length !== 1) return;
    const only = stationItems[0];
    if (only) setRelayId(only.value);
  }, [open, relayId, stationItems]);
  // Advance to the page-group list once per connection, so going back to the
  // connect step to review it does not bounce forward again.
  useEffect(() => {
    if (!open || step !== "connect" || !spacesQuery.isSuccess || mcpServerId === "") return;
    const key = `${provider}:${mcpServerId}`;
    if (advanced.current.has(key)) return;
    advanced.current.add(key);
    setStep("space");
  }, [open, step, spacesQuery.isSuccess, provider, mcpServerId]);
  useEffect(() => {
    if (!open) return;
    if (spaceId) setStep("pages");
  }, [open, spaceId]);
  // Read the token's teams after typing settles; a token that cannot list
  // teams leaves the field as a hand-typed UUID.
  useEffect(() => {
    const trimmed = token.trim();
    if (!trimmed) {
      setTeamLookupToken("");
      return;
    }
    const timer = window.setTimeout(() => setTeamLookupToken(trimmed), 600);
    return () => window.clearTimeout(timer);
  }, [token]);
  // A token that reaches exactly one team needs no choice.
  useEffect(() => {
    if (teams.length === 1 && !team) setTeam(teams[0]!.id);
  }, [teams, team]);
  useEffect(() => {
    if (!open || !selectedSpace || nameEdited) return;
    setName(selectedSpace.name);
  }, [open, selectedSpace, nameEdited]);

  const nodes = useMemo(() => treeQuery.data ?? [], [treeQuery.data]);
  const { childMap, roots } = useMemo(() => {
    const byParent = new Map<string, DocSyncRemoteNode[]>();
    const ids = new Set(nodes.map((node) => node.id));
    const children = new Map<string, DocSyncRemoteNode[]>();
    const level0: DocSyncRemoteNode[] = [];
    for (const node of nodes) {
      if (node.parentId && ids.has(node.parentId)) {
        const list = children.get(node.parentId) ?? [];
        list.push(node);
        children.set(node.parentId, list);
      } else {
        level0.push(node);
      }
    }
    return { childMap: byParent, roots: level0 };
  }, [nodes]);

  const visibleRows = useMemo(() => {
    const rows: { node: DocSyncRemoteNode; depth: number }[] = [];
    const walk = (list: DocSyncRemoteNode[], depth: number) => {
      for (const node of list) {
        rows.push({ node, depth });
        if (expanded.has(node.id)) walk(childMap.get(node.id) ?? [], depth + 1);
      }
    };
    walk(roots, 0);
    return rows;
  }, [roots, childMap, expanded]);

  const toggleNode = (node: DocSyncRemoteNode, checked: boolean) => {
    setSelection((previous) => {
      const next = new Set(previous);
      const ids = new Set<string>();
      const walk = (current: DocSyncRemoteNode) => {
        ids.add(current.id);
        for (const child of childMap.get(current.id) ?? []) walk(child);
      };
      walk(node);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const allSelected = nodes.length > 0 && selection.size >= nodes.length;
  const busy = createSource.isPending || runSync.isPending;
  const connected = spacesQuery.isSuccess && mcpServerId !== "" && submittedToken !== "";
  const connectionError = spacesQuery.error;

  const spaceItems = (spacesQuery.data?.spaces ?? []).filter((space) =>
    space.name.toLowerCase().includes(spaceFilter.trim().toLowerCase()),
  );

  const submit = async () => {
    if (!name.trim() || !mcpServerId || !selection.size) return;
    try {
      const source = await createSource.mutateAsync({
        name: name.trim(),
        provider,
        mcpServerId,
        remoteSpace: spaceId,
        remoteSpaceName: selectedSpace?.name ?? "",
        remoteRootId: selectedSpace?.rootId ?? "",
        remoteSelection: [...selection],
        targetFolderId: targetFolderId === NO_FOLDER ? null : targetFolderId,
      });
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

  const steps: { key: Step; label: string }[] = [
    { key: "connect", label: t(($) => $.sync.step_connect) },
    { key: "space", label: t(($) => $.sync.step_space) },
    { key: "pages", label: t(($) => $.sync.step_pages) },
  ];
  const order: Step[] = ["connect", "space", "pages"];
  const activeIndex = order.indexOf(step);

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
              <div key={entry.key} className="flex items-center gap-1.5">
                {index > 0 && <span className="text-caption text-muted-foreground">›</span>}
                <button
                  type="button"
                  disabled={index > activeIndex + 1}
                  onClick={() => setStep(entry.key)}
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
                  {entry.label}
                </button>
              </div>
            );
          })}
        </div>

        <div className="min-h-[320px] flex-1 overflow-y-auto px-5 py-4">
          {step === "connect" && (
            <div className="space-y-4">
              <p className="text-caption leading-relaxed text-muted-foreground">
                {t(($) => $.sync.connect_hint)}
              </p>
              <div className="space-y-1.5">
                <span className="text-caption text-muted-foreground">
                  {t(($) => $.sync.provider)}
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { value: "confluence", label: t(($) => $.sync.provider_confluence) },
                      { value: "ones", label: t(($) => $.sync.provider_ones) },
                    ] as { value: DocSyncProvider; label: string }[]
                  ).map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => setProvider(item.value)}
                      className={
                        provider === item.value
                          ? "rounded-lg border border-primary bg-primary/5 px-3 py-2.5 text-left text-body font-medium"
                          : "rounded-lg border border-border px-3 py-2.5 text-left text-body text-muted-foreground hover:border-foreground/30 hover:text-foreground"
                      }
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-caption text-muted-foreground">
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
              </div>

              {relayId !== NO_RELAY && mcpServerId === NO_SERVER && (
                <p className="text-caption leading-relaxed text-destructive">
                  {t(($) => $.sync.relay_missing_adapter, { adapter })}
                </p>
              )}

              {mcpServerId !== NO_SERVER && (
                <div className="space-y-2">
                  <label className="block space-y-1.5">
                    <span className="text-caption text-muted-foreground">
                      {t(($) => $.sync.token)}
                    </span>
                    <Input
                      type="password"
                      value={token}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={t(($) => $.sync.token_placeholder)}
                      onChange={(event) => {
                        setToken(event.target.value);
                        setSubmittedToken("");
                      }}
                    />
                  </label>
                  <p className="text-caption leading-relaxed text-muted-foreground">
                    {t(($) => $.sync.token_hint)}
                  </p>
                  {provider === "ones" && (
                    <div className="space-y-1.5">
                      <span className="text-caption text-muted-foreground">
                        {t(($) => $.sync.team)}
                      </span>
                      {teams.length > 0 ? (
                        <Select
                          items={teams.map((entry) => ({
                            value: entry.id,
                            label: entry.name === entry.id ? entry.id : `${entry.name} · ${entry.id}`,
                          }))}
                          value={team}
                          onValueChange={(value) => {
                            setTeam(value ?? "");
                            setSubmittedToken("");
                          }}
                        >
                          <SelectTrigger className="h-9 w-full" aria-label={t(($) => $.sync.team)}>
                            <SelectValue placeholder={t(($) => $.sync.team_select_placeholder)} />
                          </SelectTrigger>
                          <SelectContent align="start" alignItemWithTrigger={false} sideOffset={6} className="max-h-72">
                            {teams.map((entry) => (
                              <SelectItem key={entry.id} value={entry.id}>
                                <span className="truncate">{entry.name}</span>
                                {entry.name !== entry.id && (
                                  <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                                    {entry.id}
                                  </span>
                                )}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Input
                          value={team}
                          autoComplete="off"
                          spellCheck={false}
                          placeholder={t(($) => $.sync.team_placeholder)}
                          onChange={(event) => {
                            setTeam(event.target.value);
                            setSubmittedToken("");
                          }}
                        />
                      )}
                      {teamsQuery.isFetching && (
                        <p className="flex items-center gap-1.5 text-caption text-muted-foreground">
                          <Spinner className="size-3" />
                          {t(($) => $.sync.team_loading)}
                        </p>
                      )}
                      {!teamsQuery.isFetching && teams.length > 0 && (
                        <p className="text-caption text-muted-foreground">{t(($) => $.sync.team_hint)}</p>
                      )}
                      {!teamsQuery.isFetching && teamsQuery.isSuccess && teams.length === 0 && (
                        <p className="text-caption text-muted-foreground">{t(($) => $.sync.team_empty)}</p>
                      )}
                      {!teamsQuery.isFetching && teamsQuery.isError && (
                        <p className="text-caption text-muted-foreground">{t(($) => $.sync.team_manual)}</p>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant={connected ? "outline" : "default"}
                      disabled={!token.trim() || spacesQuery.isFetching}
                      onClick={() => {
                        setSubmittedTeam(team.trim());
                        setSubmittedToken(token.trim());
                      }}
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
                </div>
              )}

              <SourceList
                sources={sources.data ?? []}
                loading={sources.isPending}
                busy={runSync.isPending || deleteSource.isPending}
                onRun={(source) => void run(source)}
                onRemove={(source) => void remove(source)}
              />
            </div>
          )}

          {step === "space" && (
            <div className="flex h-full min-h-[300px] flex-col">
              <div className="relative mb-2">
                <SearchIcon className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={spaceFilter}
                  onChange={(event) => setSpaceFilter(event.target.value)}
                  placeholder={t(($) => $.sync.space_search)}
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
            </div>
          )}

          {step === "pages" && (
            <div className="flex h-full min-h-[300px] flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-caption text-muted-foreground">
                  {selectedSpace?.name ?? ""} ·{" "}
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
              <div className="grid grid-cols-2 gap-3 pt-1">
                <label className="block space-y-1">
                  <span className="text-caption text-muted-foreground">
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
                <div className="space-y-1">
                  <span className="text-caption text-muted-foreground">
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
              else setStep(order[activeIndex - 1] ?? "connect");
            }}
          >
            {step === "connect" ? t(($) => $.actions.cancel) : t(($) => $.sync.back)}
          </Button>
          {step === "connect" && (
            <Button type="button" disabled={!connected} onClick={() => setStep("space")}>
              {t(($) => $.sync.next)}
            </Button>
          )}
          {step === "space" && (
            <Button type="button" disabled={!spaceId} onClick={() => setStep("pages")}>
              {t(($) => $.sync.next)}
            </Button>
          )}
          {step === "pages" && (
            <Button
              type="button"
              disabled={busy || !name.trim() || selection.size === 0}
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
                {source.provider === "confluence"
                  ? t(($) => $.sync.provider_confluence)
                  : t(($) => $.sync.provider_ones)}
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
