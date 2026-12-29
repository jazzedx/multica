"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, ApiError } from "@multica/core/api";
import { useAuthStore } from "@multica/core/auth";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths } from "@multica/core/paths";
import type { ChatMessage } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import { Checkbox } from "@multica/ui/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "@multica/ui/components/ui/dialog";
import { ArrowLeft, Copy, Download, Link2, Lock } from "@multica/ui/icons";
import { copyText } from "@multica/ui/lib/clipboard";
import { downloadBlob } from "../../editor/utils/mermaid-export";
import { RefreshNotice } from "../../common/refresh-notice";
import { useLocale, useT } from "../../i18n";
import { useNavigation } from "../../navigation";
import { chatShareImage, excerptRows } from "../share-image";
import { ShareMarkdown } from "./share-markdown";

type ShareMessage = Pick<ChatMessage, "role" | "content">;
const MAX_SHARE_MESSAGES = 100;
type ShareProps = {
  wsId: string;
  sessionId: string;
  messages: ChatMessage[];
  hasOlder: boolean;
  loadingOlder: boolean;
  loadOlder: () => void;
};

function Transcript({ messages }: { messages: ShareMessage[] }) {
  const { t } = useT("chat");
  return (
    <div className="flex flex-col gap-3">
      {messages.map((message, index) => (
        <article key={index} className={message.role === "user"
          ? "rounded-lg bg-accent p-3"
          : "rounded-lg border border-border p-3"}>
          <h3 className="mb-1 text-caption font-medium text-muted-foreground">
            {message.role === "user" ? t(($) => $.share.question) : t(($) => $.share.answer)}
          </h3>
          <ShareMarkdown content={message.content} />
        </article>
      ))}
    </div>
  );
}

// The server answers 403 or 404 for a link that was revoked, expired or is not
// open to this viewer. That is a result, not a failed read: returning it
// replaces the loaded excerpt, so a later network error cannot bring it back.
async function readSharedChat(wsId: string, shareId: string) {
  try {
    return await api.readChatShare(wsId, shareId);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return null;
    throw error;
  }
}

// Do not mount the personal chat controller on a shared link. Opening a
// review must never select, mark read or send into a private conversation.
export function SharedChatPage({ shareId }: { shareId: string }) {
  const { t } = useT("chat");
  const locale = useLocale();
  const wsId = useWorkspaceId();
  const viewer = useAuthStore((s) => s.user?.id);
  const paths = useWorkspacePaths();
  const { push } = useNavigation();
  const valid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(shareId);
  const share = useQuery({
    queryKey: ["workspaces", wsId, "shared-chat", viewer, shareId],
    queryFn: () => readSharedChat(wsId, shareId),
    enabled: valid && !!wsId && !!viewer,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchInterval: (query) => query.state.data === null ? false : 15000,
  });
  const expires = Date.parse(share.data?.expires_at ?? "");
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!Number.isFinite(expires)) return;
    const remaining = expires - Date.now();
    if (remaining > 2147483647) return;
    const timer = setTimeout(() => setExpired(true), Math.max(remaining, 0));
    return () => clearTimeout(timer);
  }, [expires]);
  return (
    <main className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-5 px-5 py-6">
        <Button className="self-start" variant="ghost" size="sm" onClick={() => push(paths.chat())}>
          <ArrowLeft />{t(($) => $.share.back)}
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          <Lock className="size-4 text-muted-foreground" />
          <h1 className="text-title font-medium">{t(($) => $.share.readonly)}</h1>
        </div>
        {!valid || share.data === null || expired ? (
          <p role="alert">{t(($) => $.share.unavailable)}</p>
        ) : !share.data && share.isError ? (
          <RefreshNotice stale={false} busy={share.isFetching} onRetry={() => void share.refetch()} />
        ) : !share.data || !share.isFetchedAfterMount ? (
          <p aria-busy="true">{t(($) => $.share.loading)}</p>
        ) : (
          <>
            {share.isError && (
              <RefreshNotice stale busy={share.isFetching} onRetry={() => void share.refetch()} />
            )}
            <p className="text-caption text-muted-foreground">
              {t(($) => $.share.expires, { date: new Date(expires).toLocaleString(locale) })}
            </p>
            <Transcript messages={share.data.messages} />
          </>
        )}
      </div>
    </main>
  );
}

export function ChatShareButton(props: ShareProps) {
  const { t } = useT("chat");
  const [open, setOpen] = useState(false);
  const label = t(($) => $.share.title);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        aria-label={label} title={label}
        className="flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-caption text-muted-foreground hover:bg-accent focus-visible:ring-1 focus-visible:ring-brand"
      >
        <Link2 aria-hidden className="size-3.5" />
        <span className="hidden @md:inline">{t(($) => $.share.short)}</span>
      </DialogTrigger>
      <DialogContent className="flex max-h-[min(85%,48rem)] flex-col gap-3 overflow-hidden sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>{t(($) => $.share.scope)}</DialogDescription>
        </DialogHeader>
        {open && <ShareComposer {...props} />}
      </DialogContent>
    </Dialog>
  );
}

function ShareComposer({ wsId, sessionId, messages, hasOlder, loadingOlder, loadOlder }: ShareProps) {
  const { t } = useT("chat");
  const locale = useLocale();
  const paths = useWorkspacePaths();
  const { getShareableUrl } = useNavigation();
  const viewer = useAuthStore((s) => s.user?.id);
  const cache = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);
  const [step, setStep] = useState<"select" | "preview" | "links">("select");
  const [days, setDays] = useState(7);
  const previewRef = useRef<HTMLDivElement>(null);
  const visible = messages.filter((m) => m.chat_session_id === sessionId && !m.id.startsWith("optimistic:") && !m.failure_reason &&
    (!m.message_kind || m.message_kind === "message") && m.content.trim() &&
    (m.role === "user" || m.role === "assistant"));
  // Select all keeps the newest messages when the loaded window exceeds the
  // server's 100-message cap, and only offers messages the cap can hold.
  const selectableIds = visible.slice(-MAX_SHARE_MESSAGES).map((m) => m.id);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selected.includes(id));
  const linksKey = ["workspaces", wsId, "chat-shares", viewer, sessionId];
  const links = useQuery({
    queryKey: linksKey,
    queryFn: () => api.listChatShares(wsId, sessionId),
    enabled: step === "links",
    gcTime: 0,
    retry: false,
  });
  const shareUrl = (id: string) => getShareableUrl(paths.chat() + "?shared=" + encodeURIComponent(id));
  const copy = async (text: string) => {
    if (await copyText(text)) toast.success(t(($) => $.message_list.copied_toast));
    else toast.error(t(($) => $.message_list.copy_failed_toast));
  };
  const onError = () => toast.error(t(($) => $.share.failed));
  const refresh = () => cache.invalidateQueries({ queryKey: linksKey });
  const preview = useMutation({
    mutationFn: (ids: string[]) => api.previewChatShare(wsId, sessionId, ids),
    onSuccess: () => setStep("preview"),
    onError: () => toast.error(t(($) => $.share.invalid)),
    gcTime: 0,
  });
  const create = useMutation({
    mutationFn: (fingerprint: string) => api.createChatShare(wsId, sessionId, selected, fingerprint, days),
    onSuccess: async (link) => {
      setStep("links");
      await Promise.all([copy(shareUrl(link.id)), refresh()]);
    },
    onError,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeChatShare(wsId, sessionId, id),
    onSuccess: async (_, id) => {
      toast.success(t(($) => $.share.revoked));
      await Promise.all([
        refresh(),
        cache.invalidateQueries({ queryKey: ["workspaces", wsId, "shared-chat", viewer, id] }),
      ]);
    },
    onError,
  });
  const excerpt = (preview.data?.messages ?? []).map((m) => ({
    label: m.role === "user" ? t(($) => $.share.question) : t(($) => $.share.answer),
    question: m.role === "user",
  }));
  const previewBodies = () => {
    const bodies = previewRef.current?.querySelectorAll<HTMLElement>("[data-share-body]");
    if (!bodies || bodies.length !== excerpt.length) throw new Error("Preview unavailable");
    return Array.from(bodies);
  };
  const save = useMutation({
    mutationFn: () => chatShareImage(t(($) => $.share.readonly), excerpt, previewBodies()),
    onSuccess: (blob) => downloadBlob(blob, "multica-chat.png"),
    onError: (err) => toast.error(err instanceof RangeError ? t(($) => $.share.too_long) : t(($) => $.share.failed)),
    gcTime: 0,
  });
  const busy = preview.isPending || create.isPending || revoke.isPending || save.isPending;
  // Keep the scrollbar visible at rest: the app's quiet scrollbars hide the
  // thumb until the pointer nears the edge or the list scrolls, which makes a
  // long selectable list look complete inside a dialog.
  const scroll = "min-h-0 overflow-y-auto overscroll-contain [scrollbar-gutter:stable] [--sb-thumb:var(--scrollbar-thumb)]";
  if (step === "links") {
    return (
      <>
        <Button variant="ghost" size="sm" className="self-start" disabled={busy} onClick={() => setStep("select")}>
          <ArrowLeft />{t(($) => $.share.select)}
        </Button>
        <div className={scroll}>
          {links.isError ? <p role="alert">{t(($) => $.share.failed)}</p>
            : links.isPending ? <p>{t(($) => $.share.loading)}</p>
            : links.data.length === 0 ? <p>{t(($) => $.share.no_links)}</p>
            : links.data.map((link) => (
              <div key={link.id} className="flex flex-col gap-2 border-t border-border py-3">
                <p className="font-medium">
                  {new Date(link.created_at).toLocaleString(locale)} · {t(($) => $.share.selected, { n: link.message_count })}
                </p>
                <p className="text-caption text-muted-foreground">
                  {t(($) => $.share.expires, { date: new Date(link.expires_at).toLocaleString(locale) })}
                </p>
                <input readOnly value={shareUrl(link.id)} aria-label={t(($) => $.share.readonly)}
                  onFocus={(e) => e.target.select()} className="w-full rounded-md border border-border px-2 py-1 text-caption" />
                <div className="flex flex-wrap gap-1">
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => void copy(shareUrl(link.id))}>
                    <Copy />{t(($) => $.share.copy_link)}
                  </Button>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => revoke.mutate(link.id)}>
                    {t(($) => $.share.revoke)}
                  </Button>
                </div>
              </div>
            ))}
        </div>
      </>
    );
  }
  if (step === "preview" && preview.data) {
    const { messages: text, fingerprint } = preview.data;
    return (
      <>
        <Button variant="ghost" size="sm" className="self-start" disabled={busy} onClick={() => setStep("select")}>
          <ArrowLeft />{t(($) => $.share.select)}
        </Button>
        <div ref={previewRef} className={scroll}><Transcript messages={text} /></div>
        <p className="text-caption text-muted-foreground">{t(($) => $.share.warning)}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => save.mutate()}>
            <Download />{t(($) => $.share.image)}
          </Button>
          <Button size="sm" variant="outline" disabled={busy}
            onClick={() => void copy(previewBodies().map((body, i) =>
              [excerpt[i]?.label, ...excerptRows(body).map((row) => row.cells.join("\t"))].join("\n"),
            ).join("\n\n"))}>
            <Copy />{t(($) => $.share.copy_text)}
          </Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <label className="flex items-center gap-2 text-caption">
            {t(($) => $.share.lifetime)}
            <select className="rounded-md border border-border bg-background px-2 py-1" value={days}
              disabled={busy} onChange={(e) => setDays(Number(e.target.value))}>
              <option value={1}>{t(($) => $.share.day)}</option>
              <option value={7}>{t(($) => $.share.week)}</option>
              <option value={30}>{t(($) => $.share.month)}</option>
            </select>
          </label>
          <Button size="sm" disabled={busy} onClick={() => create.mutate(fingerprint)}>
            <Link2 />{t(($) => $.share.create)}
          </Button>
        </div>
      </>
    );
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex cursor-pointer items-center gap-2 text-caption">
            <Checkbox
              checked={allSelected}
              indeterminate={selected.length > 0 && !allSelected}
              disabled={busy || loadingOlder || selectableIds.length === 0}
              onCheckedChange={(checked) => setSelected(checked ? selectableIds : [])}
            />
            {t(($) => $.share.select_all)}
          </label>
          <span className="text-caption text-muted-foreground">{t(($) => $.share.selected, { n: selected.length })}</span>
        </div>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setStep("links")}>
          <Link2 />{t(($) => $.share.manage)}
        </Button>
      </div>
      <div className={scroll}>
        {hasOlder && (
          <Button className="w-full" size="sm" variant="ghost" onClick={loadOlder} disabled={loadingOlder}>
            {t(($) => $.share.older)}
          </Button>
        )}
        {!visible.length && <p>{t(($) => $.share.empty)}</p>}
        {visible.map((m) => (
          <label key={m.id} className="flex cursor-pointer items-start gap-3 rounded-lg p-3 hover:bg-accent has-checked:bg-accent">
            <Checkbox className="mt-1" checked={selected.includes(m.id)}
              disabled={busy || (selected.length >= 100 && !selected.includes(m.id))}
              onCheckedChange={(checked) => setSelected((ids) => checked ? [...ids, m.id] : ids.filter((id) => id !== m.id))} />
            <span className="min-w-0">
              <span className="text-caption font-medium text-muted-foreground">
                {m.role === "user" ? t(($) => $.share.question) : t(($) => $.share.answer)}
              </span>
              <span className="line-clamp-3 whitespace-pre-wrap wrap-anywhere">{m.content}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1 border-t border-border pt-3">
        <Button size="sm" variant="ghost" disabled={busy || !selected.length} onClick={() => setSelected([])}>
          {t(($) => $.share.clear)}
        </Button>
        <Button size="sm" disabled={busy || !selected.length} onClick={() => preview.mutate(selected)}>
          {t(($) => $.share.preview)}
        </Button>
      </div>
    </>
  );
}
