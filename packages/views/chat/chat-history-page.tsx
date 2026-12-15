"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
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
import { useCurrentMember } from "@multica/core/permissions";
import { memberListOptions } from "@multica/core/workspace/queries";
import { api } from "@multica/core/api";
import {
  ADMIN_CHAT_TRANSCRIPT_PAGE,
  adminChatSessionsOptions,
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
import { useDebouncedValue } from "../common/use-debounced-value";
import { useNavigation } from "../navigation";
import { useLocale, useT, useTimeAgo } from "../i18n";

/**
 * Admin chat history (VTX-94). Owners/admins read every member's
 * conversations in the workspace — a review surface, not a chat surface, so
 * nothing here can send, rename or delete. Three filters compose:
 *   - who: everyone, only the caller, or one member;
 *   - when: an inclusive activity window;
 *   - what: a keyword over the chat title and every message body.
 *
 * Reached from the chat page's "All chat history" action; also addressable
 * directly at `/chat/history`. The server enforces the role, so a plain member
 * who lands here sees an explanatory card instead of other people's chats.
 */
export function ChatHistoryPage() {
  const { t } = useT("chat");
  const timeAgo = useTimeAgo();
  const locale = useLocale();
  const wsId = useWorkspaceId();
  const wsPaths = useWorkspacePaths();
  const { push } = useNavigation();
  const { userId, role, isLoading: roleLoading } = useCurrentMember(wsId ?? "");
  const isAdmin = role === "owner" || role === "admin";

  const [userScope, setUserScope] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [keyword, setKeyword] = useState("");
  const debouncedKeyword = useDebouncedValue(keyword.trim(), 300);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { data: members = [] } = useQuery({
    ...memberListOptions(wsId ?? ""),
    enabled: isAdmin && !!wsId,
  });

  const filters: AdminChatFilters = useMemo(
    () => ({
      user:
        userScope === "all"
          ? "all"
          : userScope === "me"
            ? "me"
            : { userId: userScope },
      from: from || undefined,
      // A bare date as the upper bound means the whole day; the server widens
      // it, so the field can stay a plain date input.
      to: to || undefined,
      q: debouncedKeyword || undefined,
      limit: 50,
    }),
    [userScope, from, to, debouncedKeyword],
  );

  const sessionsQuery = useQuery(
    adminChatSessionsOptions(wsId ?? "", filters, isAdmin && !!wsId),
  );
  const sessions = sessionsQuery.data?.sessions ?? [];
  const activeId = selectedId ?? sessions[0]?.id ?? null;
  const activeSession = sessions.find((s) => s.id === activeId) ?? null;

  const transcriptQuery = useInfiniteQuery({
    queryKey: [...chatKeys.adminTranscript(wsId ?? "", activeId ?? "", "pages")],
    enabled: isAdmin && !!wsId && !!activeId,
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
    getNextPageParam: (last) => {
      const oldest = last.messages[0];
      if (!last.has_more || !oldest) return undefined;
      return `${oldest.created_at}|${oldest.id}`;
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

  if (roleLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!isAdmin) {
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

  // Per-user counts for the filter's dropdown (VTX-94): how much reviewing
  // each person would mean under the active time and keyword filters, so an
  // admin can pick the heaviest conversation owner without opening each one.
  const countByUser = new Map(
    (sessionsQuery.data?.user_counts ?? []).map((entry) => [entry.user_id, entry.count]),
  );
  const allCount = sessionsQuery.data?.user_counts?.length
    ? [...countByUser.values()].reduce((sum, count) => sum + count, 0)
    : (sessionsQuery.data?.total ?? 0);
  const countFor = (value: string) => {
    if (value === "all") return allCount;
    if (value === "me") return userId ? (countByUser.get(userId) ?? 0) : 0;
    return countByUser.get(value) ?? 0;
  };

  const userItems = [
    { value: "all", label: t(($) => $.history.user_all) },
    ...(userId ? [{ value: "me", label: t(($) => $.history.user_me) }] : []),
    ...members
      .filter((member) => member.user_id !== userId)
      .map((member) => ({ value: member.user_id, label: member.name || member.email })),
  ];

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
          {t(($) => $.history.result_count, { count: sessionsQuery.data?.total ?? 0 })}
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

      <div className="flex min-h-0 flex-1">
        <div className="flex w-[320px] shrink-0 flex-col overflow-y-auto border-r">
          {sessionsQuery.isPending ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="size-4 animate-spin text-muted-foreground" />
            </div>
          ) : sessions.length === 0 ? (
            <p className="px-4 py-10 text-center text-caption text-muted-foreground">
              {t(($) => $.history.empty)}
            </p>
          ) : (
            <ul className="flex flex-col">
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
            </ul>
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          {!activeId ? (
            <div className="flex flex-1 items-center justify-center px-6 text-center text-caption text-muted-foreground">
              {t(($) => $.history.select_prompt)}
            </div>
          ) : (
            <>
              <div className="border-b px-4 py-3">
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

              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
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
                  <div className="flex flex-1 items-center justify-center">
                    <Loader2 className="size-4 animate-spin text-muted-foreground" />
                  </div>
                ) : messages.length === 0 ? (
                  <p className="flex flex-1 items-center justify-center text-caption text-muted-foreground">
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
            </>
          )}
        </div>
      </div>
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
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? "true" : undefined}
      className={cn(
        "flex w-full flex-col gap-1 border-b px-4 py-3 text-left transition-colors hover:bg-accent/60",
        active && "bg-accent/70",
      )}
    >
      <span className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-body">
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
        {session.creator_name || session.creator_email}
        {session.agent_name ? ` · ${session.agent_name}` : ""}
        {` · ${t(($) => $.history.message_count, { count: session.message_count })}`}
      </span>
      {session.match_snippet ? (
        <span className="line-clamp-2 text-caption text-foreground/80">
          {t(($) => $.history.match_label)}: {session.match_snippet}
        </span>
      ) : session.last_message?.content ? (
        <span className="line-clamp-2 text-caption text-muted-foreground">
          {session.last_message.content}
        </span>
      ) : null}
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
        <span className="font-medium text-foreground/80">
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
       * plain prose, matching how it renders in the thread. */}
      <div
        className={cn(
          "max-w-[min(720px,100%)] break-words text-body",
          isUser && "rounded-2xl bg-muted px-3.5 py-2",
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
