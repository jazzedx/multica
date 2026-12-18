"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useDefaultLayout } from "react-resizable-panels";
import {
  ChevronLeft,
  Loader2,
  MessageSquare,
  RotateCcw,
  Search,
  ShieldCheck,
} from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { CopyCheckIcon } from "@multica/ui/components/common/copy-check-icon";
import { Input } from "@multica/ui/components/ui/input";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@multica/ui/components/ui/resizable";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { copyText } from "@multica/ui/lib/clipboard";
import { cn } from "@multica/ui/lib/utils";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import { isWorkspaceOversightRole, useCurrentMember } from "@multica/core/permissions";
import { memberListOptions } from "@multica/core/workspace/queries";
import { api } from "@multica/core/api";
import {
  ADMIN_CHAT_TRANSCRIPT_PAGE,
  adminChatSessionsInfiniteOptions,
  chatKeys,
} from "@multica/core/chat/queries";
import type {
  AdminChatFilters,
  AdminChatSession,
  ChatMessage,
} from "@multica/core/types";
import { PageHeader } from "../layout/page-header";
import { CollectionPageState } from "../layout/collection-page";
import { RichContent } from "../rich-content";
import { ActorAvatar } from "../common/actor-avatar";
import { useDebouncedValue } from "../common/use-debounced-value";
import { useNavigation } from "../navigation";
import { useLocale, useT, useTimeAgo } from "../i18n";
import { CHAT_COLUMN, CHAT_GUTTER } from "./components/chat-column";

/** The list pane's persisted split width (VTX-94 follow-up). */
const HISTORY_LAYOUT_ID = "chat-history";

/**
 * Admin chat history (VTX-94). Owners/admins read every member's
 * conversations in the workspace — a review surface, not a chat surface, so
 * nothing here can send, rename or delete. Three filters compose:
 *   - who: everyone, only the caller, or one member;
 *   - when: an inclusive activity window;
 *   - what: a keyword over the chat title and every message body.
 *
 * Reached from the chat page's "All chat history" action; also addressable
 * directly at `/chat/history`.
 *
 * Access is decided by the server (`requireWorkspaceRole(..., "owner",
 * "admin")`), never by this page: the member list it reads a role from is only
 * a hint, so a role that has not resolved yet — a slow member payload, a
 * workspace whose member list omits the caller — still asks the API and
 * renders whatever it allows. An owner is therefore never locked out of a
 * surface its admins can open, and a plain member lands on the explanatory card
 * because the API answered 403, not because a client-side guess said so.
 */
export function ChatHistoryPage() {
  const { t } = useT("chat");
  const timeAgo = useTimeAgo();
  const locale = useLocale();
  const wsId = useWorkspaceId();
  const wsPaths = useWorkspacePaths();
  const { push } = useNavigation();
  const { userId, role } = useCurrentMember(wsId ?? "");
  // Unknown (still loading) is not a denial; only a role we positively know to
  // be below oversight skips the request.
  const roleBlocks = role !== null && !isWorkspaceOversightRole(role);

  const [userScope, setUserScope] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [keyword, setKeyword] = useState("");
  const debouncedKeyword = useDebouncedValue(keyword.trim(), 300);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // The split between the record list and the transcript, remembered across
  // visits like the other two-pane surfaces (issue detail, agent builder).
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: HISTORY_LAYOUT_ID,
  });

  const { data: members = [] } = useQuery({
    ...memberListOptions(wsId ?? ""),
    enabled: !!wsId,
  });

  const filters: AdminChatFilters = useMemo(
    () => ({
      user:
        userScope === "all"
          ? "all"
          : userScope === "me"
            ? "me"
            : { userId: userScope },
      // The date inputs are the reader's local calendar days; send them as
      // instants so the window is that local day, not the UTC day the server
      // would read from a bare date.
      from: from ? localDayStartIso(from) : undefined,
      to: to ? localDayEndIso(to) : undefined,
      q: debouncedKeyword || undefined,
    }),
    [userScope, from, to, debouncedKeyword],
  );

  const sessionsQuery = useInfiniteQuery(
    adminChatSessionsInfiniteOptions(wsId ?? "", filters, !!wsId && !roleBlocks),
  );
  // The total and the per-user facet describe the whole filter, so they come
  // from the first page; later pages only append rows.
  const firstSessionsPage = sessionsQuery.data?.pages[0];
  const sessions = useMemo(() => {
    const seen = new Set<string>();
    const out: AdminChatSession[] = [];
    // Offset paging can repeat a row when activity reorders the list between
    // pages; keep its first position.
    for (const page of sessionsQuery.data?.pages ?? []) {
      for (const session of page.sessions) {
        if (seen.has(session.id)) continue;
        seen.add(session.id);
        out.push(session);
      }
    }
    return out;
  }, [sessionsQuery.data]);
  const activeId = selectedId ?? sessions[0]?.id ?? null;
  const activeSession = sessions.find((s) => s.id === activeId) ?? null;

  const transcriptQuery = useInfiniteQuery({
    queryKey: [...chatKeys.adminTranscript(wsId ?? "", activeId ?? "", "pages")],
    enabled: !!wsId && !!activeId,
    initialPageParam: "",
    queryFn: ({ pageParam }) => {
      const [beforeCreatedAt, beforeId] = pageParam.split("|");
      return api.getAdminChatTranscript(
        activeId!,
        pageParam
          ? { beforeCreatedAt, beforeId, limit: ADMIN_CHAT_TRANSCRIPT_PAGE }
          : { limit: ADMIN_CHAT_TRANSCRIPT_PAGE },
        { workspaceId: wsId ?? undefined },
      );
    },
    // The server's cursor carries the boundary row's full timestamp; a
    // message's created_at is whole seconds and would skip rows that share it.
    getNextPageParam: (last) => {
      const cursor = last.next_cursor;
      if (!last.has_more || !cursor) return undefined;
      return `${cursor.created_at}|${cursor.id}`;
    },
  });

  const messages = useMemo(() => {
    const pages = transcriptQuery.data?.pages ?? [];
    // Each page is oldest-first; pages arrive newest-first, so reverse the
    // page order to read the conversation top-to-bottom.
    return [...pages].reverse().flatMap((page) => page.messages);
  }, [transcriptQuery.data]);

  const filtersActive = userScope !== "all" || !!from || !!to || !!debouncedKeyword;

  const resetFilters = () => {
    setUserScope("all");
    setFrom("");
    setTo("");
    setKeyword("");
  };

  // Per-user counts for the filter's dropdown (VTX-94): how much reviewing
  // each person would mean under the active time and keyword filters, so an
  // admin can pick the heaviest conversation owner without opening each one.
  const countByUser = new Map(
    (firstSessionsPage?.user_counts ?? []).map((entry) => [entry.user_id, entry.count]),
  );
  const allCount = firstSessionsPage?.user_counts?.length
    ? [...countByUser.values()].reduce((sum, count) => sum + count, 0)
    : (firstSessionsPage?.total ?? 0);
  const countFor = (value: string) => {
    if (value === "all") return allCount;
    if (value === "me") return userId ? (countByUser.get(userId) ?? 0) : 0;
    return countByUser.get(value) ?? 0;
  };

  // The option list is the union of the workspace's members and every person
  // the loaded rows say owns a conversation. Reading only the member list
  // dropped people who still have records but no longer have a member row —
  // exactly the cases an owner goes looking for — so a conversation owner the
  // member list does not carry is still selectable, under the name its own row
  // reported.
  const userItems = useMemo(() => {
    const labels = new Map<string, string>();
    for (const member of members) {
      if (member.user_id === userId) continue;
      labels.set(member.user_id, member.name || member.email);
    }
    for (const session of sessions) {
      if (!session.creator_id || session.creator_id === userId) continue;
      if (labels.has(session.creator_id)) continue;
      labels.set(
        session.creator_id,
        session.creator_name || session.creator_email || session.creator_id,
      );
    }
    // A selected user whose own rows are not on this page still needs an entry,
    // or the trigger would render an empty label.
    if (
      userScope !== "all" &&
      userScope !== "me" &&
      !labels.has(userScope)
    ) {
      labels.set(userScope, userScope);
    }
    return [
      { value: "all", label: t(($) => $.history.user_all) },
      ...(userId ? [{ value: "me", label: t(($) => $.history.user_me) }] : []),
      ...[...labels.entries()].map(([value, label]) => ({ value, label })),
    ];
  }, [members, sessions, userId, userScope, t]);

  const denied = errorStatus(sessionsQuery.error) === 403;

  if (roleBlocks || denied) {
    return (
      <div className="flex h-full flex-col">
        <PageHeader>
          <h1 className="px-2 text-body font-medium">{t(($) => $.history.title)}</h1>
        </PageHeader>
        <CollectionPageState
          icon={ShieldCheck}
          title={t(($) => $.history.admin_only_title)}
          description={t(($) => $.history.admin_only_description)}
          actions={
            <Button variant="outline" size="sm" onClick={() => push(wsPaths.chat())}>
              {t(($) => $.history.back_to_chat)}
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader>
        <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
          <IconButton
            label={t(($) => $.history.back_to_chat)}
            onClick={() => push(wsPaths.chat())}
          >
            <ChevronLeft className="size-4" />
          </IconButton>
          <h1 className="flex min-w-0 items-center gap-2 px-1 text-body font-medium">
            <MessageSquare aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{t(($) => $.history.title)}</span>
          </h1>
        </div>
        <p className="hidden shrink-0 px-2 text-caption text-muted-foreground sm:block">
          {t(($) => $.history.result_count, { count: firstSessionsPage?.total ?? 0 })}
        </p>
      </PageHeader>

      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
        <Select
          items={userItems}
          value={userScope}
          onValueChange={(next) => {
            setUserScope(next ?? "all");
            setSelectedId(null);
          }}
        >
          <SelectTrigger className="h-8 w-44" aria-label={t(($) => $.history.user_filter)}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            {userItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
                  <span className="truncate">{item.label}</span>
                  <span className="shrink-0 text-caption tabular-nums text-muted-foreground">
                    {countFor(item.value)}
                  </span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="flex items-center gap-1.5">
          <label className="text-caption text-muted-foreground" htmlFor="chat-history-from">
            {t(($) => $.history.from)}
          </label>
          <Input
            id="chat-history-from"
            type="date"
            value={from}
            max={to || undefined}
            onChange={(event) => {
              setFrom(event.target.value);
              setSelectedId(null);
            }}
            className="h-8 w-36"
          />
          <label className="text-caption text-muted-foreground" htmlFor="chat-history-to">
            {t(($) => $.history.to)}
          </label>
          <Input
            id="chat-history-to"
            type="date"
            value={to}
            min={from || undefined}
            onChange={(event) => {
              setTo(event.target.value);
              setSelectedId(null);
            }}
            className="h-8 w-36"
          />
        </div>

        <div className="relative min-w-52 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={keyword}
            onChange={(event) => {
              setKeyword(event.target.value);
              setSelectedId(null);
            }}
            placeholder={t(($) => $.history.search_placeholder)}
            aria-label={t(($) => $.history.search_placeholder)}
            className="h-8 pl-7"
          />
        </div>

        {filtersActive && (
          <Button variant="ghost" size="sm" onClick={resetFilters} className="h-8 gap-1.5">
            <RotateCcw className="size-3.5" />
            {t(($) => $.history.reset)}
          </Button>
        )}
      </div>

      {/* Same geometry as the chat surface: a draggable list on the left, the
          conversation in the shared reading column on the right. The split is
          the user's — a reviewer reading long transcripts widens the pane they
          are actually using, and the width is remembered per browser. */}
      <ResizablePanelGroup
        orientation="horizontal"
        defaultLayout={defaultLayout}
        onLayoutChanged={onLayoutChanged}
        className="flex min-h-0 flex-1"
      >
        <ResizablePanel
          id="records"
          defaultSize={340}
          minSize={240}
          maxSize={640}
          groupResizeBehavior="preserve-pixel-size"
          className="border-r"
        >
          <div className="h-full overflow-y-auto px-2 py-1.5">
            {sessionsQuery.isPending && !roleBlocks ? (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none text-muted-foreground" />
              </div>
            ) : sessionsQuery.isError && sessions.length === 0 ? (
              // Anything but the 403 handled above is a failure to load, not
              // an empty workspace: say so and offer a retry.
              <LoadFailed onRetry={() => void sessionsQuery.refetch()} />
            ) : sessions.length === 0 ? (
              <p className="px-3 py-10 text-center text-caption text-muted-foreground">
                {t(($) => $.history.empty)}
              </p>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {sessions.map((session) => (
                  <li key={session.id}>
                    <SessionRow
                      session={session}
                      active={session.id === activeId}
                      timeAgo={timeAgo}
                      locale={locale}
                      onSelect={() => setSelectedId(session.id)}
                    />
                  </li>
                ))}
                {sessionsQuery.hasNextPage && (
                  <li className="flex justify-center py-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={sessionsQuery.isFetchingNextPage}
                      onClick={() => void sessionsQuery.fetchNextPage()}
                    >
                      {sessionsQuery.isFetchingNextPage
                        ? t(($) => $.history.loading)
                        : t(($) => $.history.load_more)}
                    </Button>
                  </li>
                )}
              </ul>
            )}
          </div>
        </ResizablePanel>

        <ResizableHandle />

        <ResizablePanel id="transcript" minSize="35%">
          <div className="@container flex h-full min-h-0 flex-col">
            {!activeId ? (
              <div className="flex flex-1 items-center justify-center px-6 text-center text-caption text-muted-foreground">
                {t(($) => $.history.select_prompt)}
              </div>
            ) : (
              <>
                <div className={cn("border-b py-3", CHAT_GUTTER)}>
                  <h2 className="truncate text-body font-medium">
                    {activeSession?.title || t(($) => $.history.untitled)}
                  </h2>
                  <p className="mt-0.5 text-caption text-muted-foreground">
                    {activeSession
                      ? t(($) => $.history.session_meta, {
                          user: activeSession.creator_name || activeSession.creator_email,
                          agent: activeSession.agent_name,
                          count: activeSession.message_count,
                        })
                      : null}
                  </p>
                </div>

                <div className={cn("min-h-0 flex-1 overflow-y-auto py-4", CHAT_GUTTER)}>
                  <div className={cn("flex flex-col gap-3", CHAT_COLUMN)}>
                    {transcriptQuery.hasNextPage && (
                      <div className="flex justify-center">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={transcriptQuery.isFetchingNextPage}
                          onClick={() => void transcriptQuery.fetchNextPage()}
                        >
                          {transcriptQuery.isFetchingNextPage
                            ? t(($) => $.history.loading)
                            : t(($) => $.history.load_earlier)}
                        </Button>
                      </div>
                    )}
                    {transcriptQuery.isPending ? (
                      <div className="flex flex-1 items-center justify-center py-16">
                        <Loader2 className="size-4 animate-spin motion-reduce:animate-none text-muted-foreground" />
                      </div>
                    ) : transcriptQuery.isError && messages.length === 0 ? (
                      <LoadFailed onRetry={() => void transcriptQuery.refetch()} />
                    ) : messages.length === 0 ? (
                      <p className="text-caption text-muted-foreground">
                        {t(($) => $.history.no_messages)}
                      </p>
                    ) : (
                      messages.map((message) => (
                        <TranscriptMessage
                          key={message.id}
                          message={message}
                          agentName={activeSession?.agent_name ?? ""}
                          locale={locale}
                        />
                      ))
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}

function formatTimestamp(value: string, locale: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale || undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

/** Local midnight that starts a YYYY-MM-DD day, as an ISO instant. */
function localDayStartIso(day: string): string | undefined {
  const start = new Date(`${day}T00:00:00`);
  return Number.isNaN(start.getTime()) ? undefined : start.toISOString();
}

/** The last millisecond of a local YYYY-MM-DD day, as an ISO instant. */
function localDayEndIso(day: string): string | undefined {
  const next = new Date(`${day}T00:00:00`);
  if (Number.isNaN(next.getTime())) return undefined;
  // setDate keeps local wall time, so a DST day still ends at local midnight.
  next.setDate(next.getDate() + 1);
  return new Date(next.getTime() - 1).toISOString();
}

/** The HTTP status an API failure carries, or null for anything else. */
function errorStatus(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : null;
}

// A failed list or transcript load, kept apart from the empty states so a
// server error never reads as "no conversations".
function LoadFailed({ onRetry }: { onRetry: () => void }) {
  const { t } = useT("chat");
  return (
    <div className="flex flex-col items-center gap-2 px-3 py-10 text-center">
      <p role="alert" className="text-caption text-destructive">
        {t(($) => $.history.load_failed)}
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        {t(($) => $.history.retry)}
      </Button>
    </div>
  );
}

// One row of the record list, styled after the chat surface's own conversation
// list: the owner's avatar, the title with its time on the right, then one
// muted line naming who and which agent, then the preview. The preview is the
// keyword hit when a search is active — the reason the row is listed wins over
// the last message.
function SessionRow({
  session,
  active,
  timeAgo,
  locale,
  onSelect,
}: {
  session: AdminChatSession;
  active: boolean;
  timeAgo: (value: string) => string;
  locale: string;
  onSelect: () => void;
}) {
  const { t } = useT("chat");
  const preview = session.match_snippet || session.last_message?.content || "";
  const owner = session.creator_name || session.creator_email;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? "true" : undefined}
      title={
        session.match_snippet
          ? `${t(($) => $.history.match_label)}: ${session.match_snippet}`
          : undefined
      }
      className={cn(
        "flex w-full gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors",
        "hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        active && "bg-accent hover:bg-accent",
      )}
    >
      <ActorAvatar
        actorType="member"
        actorId={session.creator_id}
        name={owner}
        size="lg"
        profileLink={false}
        className="mt-0.5 shrink-0"
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-body font-medium">
            {session.title || t(($) => $.history.untitled)}
          </span>
          <span
            className="shrink-0 text-caption text-muted-foreground"
            title={formatTimestamp(session.last_activity_at, locale)}
          >
            {timeAgo(session.last_activity_at)}
          </span>
        </span>
        <span className="truncate text-caption text-muted-foreground">
          {owner}
          {session.agent_name ? ` · ${session.agent_name}` : ""}
          {` · ${t(($) => $.history.message_count, { count: session.message_count })}`}
        </span>
        {preview ? (
          <span
            className={cn(
              "line-clamp-2 text-caption",
              session.match_snippet ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {preview}
          </span>
        ) : null}
      </span>
    </button>
  );
}

function TranscriptMessage({
  message,
  agentName,
  locale,
}: {
  message: ChatMessage;
  agentName: string;
  locale: string;
}) {
  const { t } = useT("chat");
  const isUser = message.role === "user";
  const hasContent = message.content.trim().length > 0;
  return (
    <div className="flex flex-col gap-1 items-start">
      <div className="flex items-center gap-1.5 text-caption text-muted-foreground">
        <span className="font-medium text-foreground">
          {isUser ? t(($) => $.history.role_user) : agentName || t(($) => $.history.role_agent)}
        </span>
        <span title={formatTimestamp(message.created_at, locale)}>
          {formatTimestamp(message.created_at, locale)}
        </span>
        {hasContent && <TranscriptCopyButton content={message.content} />}
      </div>
      {/* Same markdown pipeline as the chat surface: a reply's table, code
       * fence or Mermaid diagram reads here exactly as the member saw it. The
       * user's own turn keeps the chat's muted bubble; the agent's reply is
       * plain prose, matching how it renders in the thread. Both use the full
       * reading column instead of the old 720px cap, so a wide pane is actually
       * used by the reply rather than leaving the right half empty. */}
      <div
        className={cn(
          "w-full max-w-full break-words text-body",
          isUser && "w-auto rounded-2xl bg-muted px-3.5 py-2 max-w-[80%]",
        )}
      >
        {hasContent ? (
          <RichContent
            content={message.content}
            attachments={message.attachments}
            density="compact"
            phase="settled"
          />
        ) : (
          <span className="text-muted-foreground">
            {t(($) => $.history.empty_message)}
          </span>
        )}
      </div>
      {message.attachments && message.attachments.length > 0 && (
        <p className="text-caption text-muted-foreground">
          {t(($) => $.history.attachment_count, { count: message.attachments.length })}
        </p>
      )}
    </div>
  );
}

// Copies the message's original markdown — what the member or agent actually
// wrote, not the rendered text — so a reviewer can quote it elsewhere.
function TranscriptCopyButton({ content }: { content: string }) {
  const { t } = useT("chat");
  const [copied, setCopied] = useState(false);
  const [timer, setTimer] = useState<ReturnType<typeof setTimeout> | null>(null);

  const handleCopy = async () => {
    if (await copyText(content)) {
      setCopied(true);
      if (timer) clearTimeout(timer);
      setTimer(setTimeout(() => setCopied(false), 2000));
      toast.success(t(($) => $.message_list.copied_toast));
    } else {
      toast.error(t(($) => $.message_list.copy_failed_toast));
    }
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-faint-foreground hover:text-foreground"
            onClick={handleCopy}
            aria-label={t(($) => $.message_list.copy_action)}
          />
        }
      >
        <CopyCheckIcon copied={copied} />
      </TooltipTrigger>
      <TooltipContent side="top">
        {t(($) => $.message_list.copy_action)}
      </TooltipContent>
    </Tooltip>
  );
}
