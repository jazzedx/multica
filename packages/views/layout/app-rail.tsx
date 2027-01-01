"use client";

import { useCallback, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useQuery } from "@tanstack/react-query";
import { useReducedMotion } from "@multica/core/appearance";
import { UI_EASE_IN, UI_EASE_OUT, UI_MOTION_DURATION } from "@multica/ui/lib/motion";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { CheckCheck, ExternalLink, Link2, RotateCcw, Settings, Users, type IconComponent } from "@multica/ui/icons";
import { toast } from "sonner";
import { useChatStore } from "@multica/core/chat";
import { useMarkAllChatSessionsRead } from "@multica/core/chat/mutations";
import { chatSessionsOptions } from "@multica/core/chat/queries";
import {
  deduplicateInboxItems,
  inboxListOptions,
  useInboxUnreadCount,
} from "@multica/core/inbox/queries";
import { useMarkAllInboxRead } from "@multica/core/inbox/mutations";
import { useInboxSnoozeWake } from "@multica/core/inbox/use-snooze-wake";
import { useSidebarTreeStore } from "@multica/core/issues/stores/sidebar-tree-store";
import { resolveRailOrder, useRailOrderStore } from "@multica/core/navigation";
import { useCurrentMember } from "@multica/core/permissions";
import type { ShortcutActionId } from "@multica/core/shortcuts";
import {
  RAIL_SPACES,
  useCurrentWorkspace,
  useWorkspacePaths,
  type AppSpaceId,
  type RailSpaceId,
} from "@multica/core/paths";
import { TooltipHint } from "@multica/ui/components/common/tooltip-hint";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { CappedNumberFlow } from "@multica/ui/components/ui/number-flow";
import { cn } from "@multica/ui/lib/utils";
import { copyText } from "@multica/ui/lib/clipboard";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "@multica/ui/components/ui/dropdown-menu";
import { aiDeliveryBoardSearch } from "../boards/board-views";
import { useChatUnreadCount } from "../chat/use-chat-unread-count";
import { useRowMenu } from "../common/point-menu";
import { isDesktopShell } from "../platform/local-directory";
import { ActionShortcutKeycaps } from "../common/shortcut-keycaps";
import { useT } from "../i18n";
import { AppLink, useIntentNavigate, useNavigation } from "../navigation";
import { AccountMenu } from "./account-menu";
import { useAppShell } from "./app-shell-context";
import { NewIssueButton, SearchButton } from "./global-actions";
import { HelpLauncher } from "./help-launcher";
import { RuntimeQuotaStatus } from "../runtimes/components/runtime-quota-popover";
import { isPathWithin } from "./panel-nav";
import { useOwnOfflineRunsAlert } from "./panels/team-status";
import { RAIL_ICON_BUTTON_CLASS, RAIL_SPACE_ITEM_WIDTH_CLASS } from "./rail-styles";
import { RailResizeHandle } from "./rail-resize-handle";
import { RAIL_WIDTH_MIN, RAIL_WIDTH_PRESETS, useRailWidth } from "./rail-width";
import { RailWorkspaces } from "./rail-workspaces";
import { routeIconForPath } from "./route-icon-components";
import { useDragClickGuard } from "./use-drag-click-guard";
import { ExperienceFeedbackRailEntry } from "../experience-feedback/experience-feedback-rail";

type RailBadge =
  | { kind: "count"; value: number; tone: "brand" | "neutral" }
  | { kind: "dot" };

/**
 * Rail badges. Work counts unread notifications (its panel heads with the
 * Inbox) unless the Inbox settings turn that off, and Chat counts unread
 * messages; Team only flags that something needs a look — the panel says
 * what. A dot must be something the user can clear, so a failed autopilot run
 * is shown in the Autopilots panel only.
 */
function useRailBadges(guest: boolean): Partial<Record<RailSpaceId, RailBadge>> {
  const wsId = useCurrentWorkspace()?.id;
  const memberWsId = guest ? undefined : wsId;
  const p = useWorkspacePaths();
  const { pathname } = useNavigation();
  const inboxUnread = useInboxUnreadCount(wsId);
  useInboxSnoozeWake(wsId);
  const inboxBadge = useSidebarTreeStore((s) => s.inboxSettings.railBadge);

  const floatingChatOpen = useChatStore((s) => s.isOpen);
  const chatUnread = useChatUnreadCount(
    memberWsId,
    floatingChatOpen || isPathWithin(pathname, p.chat()),
  );

  const offlineRuns = useOwnOfflineRunsAlert(memberWsId);

  const badges: Partial<Record<RailSpaceId, RailBadge>> = {};
  if (inboxBadge && inboxUnread > 0) badges.work = { kind: "count", value: inboxUnread, tone: "brand" };
  if (chatUnread > 0) badges.chat = { kind: "count", value: chatUnread, tone: "neutral" };
  if (offlineRuns) badges.team = { kind: "dot" };
  return badges;
}

function RailBadgeMark({ badge, compact }: { badge?: RailBadge; compact?: boolean }) {
  const reduceMotion = useReducedMotion();
  // The ring cuts the badge out of whatever the item is painted with.
  const ring = compact
    ? "ring-[1.5px] ring-app-shell group-aria-[current=page]:ring-sidebar-accent"
    : "ring-2 ring-app-shell group-aria-[current=page]:ring-sidebar-accent";
  return (
    <AnimatePresence initial={false}>
      {badge?.kind === "dot" && (
        <motion.span
          key="dot"
          aria-hidden
          initial={reduceMotion ? false : { opacity: 0, scale: 0.5 }}
          animate={{
            opacity: 1,
            scale: 1,
            transition: { duration: reduceMotion ? 0 : UI_MOTION_DURATION.fast, ease: UI_EASE_OUT },
          }}
          exit={{
            opacity: 0,
            scale: reduceMotion ? 1 : 0.5,
            transition: { duration: reduceMotion ? 0 : UI_MOTION_DURATION.micro, ease: UI_EASE_IN },
          }}
          className={cn(
            compact
              ? "absolute top-0.5 right-0.5 size-1.5 rounded-full bg-warning"
              : "absolute top-1 right-3 size-2 rounded-full bg-warning",
            ring,
          )}
        />
      )}
      {badge?.kind === "count" && (
        <motion.span
          key="count"
          initial={reduceMotion ? false : { opacity: 0, scale: 0.6 }}
          animate={{
            opacity: 1,
            scale: 1,
            transition: { duration: reduceMotion ? 0 : UI_MOTION_DURATION.fast, ease: UI_EASE_OUT },
          }}
          exit={{
            opacity: 0,
            scale: reduceMotion ? 1 : 0.6,
            transition: { duration: reduceMotion ? 0 : UI_MOTION_DURATION.micro, ease: UI_EASE_IN },
          }}
          className={cn(
            "pointer-events-none absolute flex",
            compact ? "-top-1 -right-1" : "top-0 right-1",
          )}
        >
          <CappedNumberFlow
            value={badge.value}
            animated={!reduceMotion}
            className={cn(
              "flex items-center justify-center rounded-full leading-none font-medium tabular-nums",
              compact
                ? "h-3.5 min-w-3.5 px-[3.5px] text-[9px]"
                : "h-4 min-w-4 px-1 text-[10px]",
              ring,
              badge.tone === "brand" ? "bg-brand text-brand-foreground" : "bg-foreground text-background",
            )}
          />
        </motion.span>
      )}
    </AnimatePresence>
  );
}

/**
 * Work can return to the Inbox page at the last notification opened there.
 * Once that notification has left the active list (archived here, on another
 * device, or by the server), the Inbox page treats `?issue=` as a shared link
 * and replaces itself with the issue, so the click looks like it did nothing.
 * Drop a selection the cached list no longer holds; with no cached list the
 * page still decides.
 */
function useInboxReturnHref(href: string, wsId: string | undefined): string {
  const p = useWorkspacePaths();
  const { data: items } = useQuery({ ...inboxListOptions(wsId ?? ""), enabled: false });
  return useMemo(() => {
    const queryAt = href.indexOf("?");
    if (!items || queryAt < 0 || href.slice(0, queryAt) !== p.inbox()) return href;
    const params = new URLSearchParams(href.slice(queryAt + 1));
    const key = params.get("issue");
    if (!key || params.has("view")) return href;
    if (deduplicateInboxItems(items).some((item) => (item.issue_id ?? item.id) === key)) return href;
    params.delete("issue");
    const query = params.toString();
    const path = href.slice(0, queryAt);
    return query ? `${path}?${query}` : path;
  }, [href, items, p]);
}

/** Hover previews of a collapsed nav. Mouse only: a touch tap navigates. */
function usePeekHandlers(space: AppSpaceId, peekable: boolean) {
  const shell = useAppShell();
  return {
    onPointerEnter: (e: React.PointerEvent) => {
      if (!shell || e.pointerType !== "mouse") return;
      if (peekable && shell.navCollapsed) shell.requestPeek(space);
      else if (shell.peekSpace) shell.releasePeek();
    },
    onPointerLeave: (e: React.PointerEvent) => {
      if (shell && e.pointerType === "mouse") shell.releasePeek();
    },
  };
}

function RailSpaceLink({
  space,
  href,
  icon: Icon,
  label,
  fullLabel,
  shortcutAction,
  active,
  badge,
  showLabel,
  discloseShortcut,
}: {
  space: RailSpaceId;
  href: string;
  icon: IconComponent;
  label: string;
  fullLabel: string;
  shortcutAction?: ShortcutActionId;
  active: boolean;
  badge?: RailBadge;
  showLabel: boolean;
  discloseShortcut: boolean;
}) {
  const peekHandlers = usePeekHandlers(space, true);
  // Desktop only: in a browser the link keeps the browser's own link menu.
  const { openInNewTab } = useNavigation();
  const rowMenu = useRowMenu();
  const link = (
    <AppLink
      href={href}
      data-space={space}
      aria-label={label !== fullLabel ? (badge?.kind === "count" ? `${fullLabel} ${badge.value}` : fullLabel) : undefined}
      newTabTitle={fullLabel}
      draggable={false}
      aria-current={active ? "page" : undefined}
      onContextMenu={openInNewTab ? rowMenu.openAtPointer : undefined}
      {...peekHandlers}
      className={cn(
        "group relative flex h-12 flex-col items-center justify-center gap-1 rounded-rail-item text-rail-item transition-colors outline-none hover:bg-rail-item-hover hover:text-rail-item-active-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring aria-[current=page]:bg-rail-item-active aria-[current=page]:font-medium aria-[current=page]:text-rail-item-active-foreground",
        RAIL_SPACE_ITEM_WIDTH_CLASS,
      )}
    >
      <Icon className="size-5" />
      <span className={showLabel ? "max-w-full truncate px-0.5 text-micro leading-3.5" : "sr-only"}>{label}</span>
      <RailBadgeMark badge={badge} />
    </AppLink>
  );
  // The menu portals out of the sortable item, but its React events still
  // bubble through it; a press inside the menu must not start a drag.
  const menu = rowMenu.menu.point && (
    <span className="contents" onPointerDown={(event) => event.stopPropagation()}>
      <RailSpaceMenu space={space} href={href} title={fullLabel} state={rowMenu} />
    </span>
  );
  // Icon-only rail items disclose their full name (and any bound shortcut)
  // immediately on hover/focus. Labeled items (mobile/compact sheet) only need
  // a standard-delay tooltip when truncated or abbreviated.
  if (showLabel && !discloseShortcut && label === fullLabel) {
    return (
      <>
        <TruncatedTooltip content={fullLabel} side="right">
          {link}
        </TruncatedTooltip>
        {menu}
      </>
    );
  }
  return (
    <>
      <TooltipHint
        label={fullLabel}
        shortcut={(!showLabel || discloseShortcut) && shortcutAction ? <ActionShortcutKeycaps action={shortcutAction} /> : undefined}
        side="right"
        delay={showLabel && !discloseShortcut ? undefined : 0}
      >
        {link}
      </TooltipHint>
      {menu}
    </>
  );
}

/** A rail space's right-click menu. */
function RailSpaceMenu({
  space,
  href,
  title,
  state,
}: {
  space: RailSpaceId;
  href: string;
  title: string;
  state: ReturnType<typeof useRowMenu>;
}) {
  const { t } = useT("layout");
  const { t: tCommon } = useT("common");
  const { getShareableUrl } = useNavigation();
  const intentNavigate = useIntentNavigate();
  const copyLink = async () => {
    if (await copyText(getShareableUrl(href))) toast.success(t(($) => $.rail.link_copied));
  };
  const wsId = useCurrentWorkspace()?.id;
  const markAllRead = useMarkAllInboxRead();
  const inboxUnread = useInboxUnreadCount(wsId);
  const markAllChatsRead = useMarkAllChatSessionsRead();
  const { data: chatSessions = [] } = useQuery({
    ...chatSessionsOptions(wsId ?? ""),
    enabled: space === "chat" && !!wsId,
  });
  const unreadChatIds = chatSessions.filter((s) => (s.unread_count ?? 0) > 0).map((s) => s.id);
  const customOrder = useRailOrderStore((s) => s.order !== null);
  const setOrder = useRailOrderStore((s) => s.setOrder);
  return (
    <DropdownMenu open={state.menu.open} onOpenChange={state.onOpenChange}>
      <DropdownMenuContent align="start" anchor={state.anchor} className="w-auto min-w-44">
        <DropdownMenuItem onClick={() => intentNavigate(href, "foreground-tab", title)}>
          <ExternalLink />
          {tCommon(($) => $.navigation.open_in_new_tab)}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => void copyLink()}>
          <Link2 />
          {t(($) => $.rail.copy_link)}
        </DropdownMenuItem>
        {space === "work" && inboxUnread > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() =>
                markAllRead.mutate(undefined, {
                  onError: () => toast.error(t(($) => $.rail.mark_all_read_failed)),
                })
              }
            >
              <CheckCheck />
              {t(($) => $.rail.mark_all_read)}
            </DropdownMenuItem>
          </>
        )}
        {space === "chat" && unreadChatIds.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() =>
                markAllChatsRead.mutate(unreadChatIds, {
                  onError: () => toast.error(t(($) => $.rail.mark_all_read_failed)),
                })
              }
            >
              <CheckCheck />
              {t(($) => $.rail.mark_all_read)}
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!customOrder} onClick={() => setOrder(RAIL_SPACES)}>
          <RotateCcw />
          {t(($) => $.rail.reset_order)}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SortableRailItem({ id, children }: { id: RailSpaceId; children: React.ReactNode }) {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <li
      ref={setNodeRef}
      data-rail-item={id}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("relative rounded-rail-item", isDragging && "z-10 bg-app-shell shadow-menu")}
      {...listeners}
    >
      {children}
    </li>
  );
}

const DRAG_MODIFIERS = [restrictToVerticalAxis, restrictToFirstScrollableAncestor];

/**
 * The app rail: workspaces, New issue and search, the four spaces in the
 * user's order (drag to reorder), then help, settings and the account. It
 * sits on the app shell, outside the content card, and stays put while the
 * panel beside it collapses.
 */
export function AppRail({
  topSlot,
  footerSlot,
  showLabels = true,
  discloseShortcuts = false,
  className,
  resizable = true,
}: {
  topSlot?: React.ReactNode;
  footerSlot?: React.ReactNode;
  /** Show text labels beneath space icons (kept on touch/compact sheets where hover tooltips are unavailable). */
  showLabels?: boolean;
  discloseShortcuts?: boolean;
  className?: string;
  /** The compact nav sheet keeps the rail at its narrowest width. */
  resizable?: boolean;
}) {
  const { t } = useT("layout");
  const { width: railWidth, resolvedMax, commit, reset } = useRailWidth(resizable);
  // Dragging previews the width without persisting it until release.
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const width = resizable ? (previewWidth ?? railWidth) : railWidth;
  const widthMenu = useRowMenu();
  const resizableWidth = resizable && resolvedMax > RAIL_WIDTH_MIN;
  const p = useWorkspacePaths();
  const shell = useAppShell();
  const wsId = useCurrentWorkspace()?.id;
  // A guest (MUL-9420) has only the Work space and cannot create issues.
  const { role, isLoading } = useCurrentMember(wsId ?? "");
  const guest = role === "guest";
  const badges = useRailBadges(guest);
  const space = shell?.space ?? null;
  const workHref = useInboxReturnHref(shell?.spaceHref("work", p.issues()) ?? p.issues(), wsId);
  const settingsPeek = usePeekHandlers("settings", space === "settings");
  const savedOrder = useRailOrderStore((s) => s.order);
  const setOrder = useRailOrderStore((s) => s.setOrder);
  const order = useMemo(() => resolveRailOrder(savedOrder), [savedOrder]);
  // The desktop shell keeps the overview boards hidden, as the panels do.
  const spaces = useMemo(
    () => (isDesktopShell() ? order.filter((id) => id !== "boards") : order),
    [order],
  );
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const { arm: armClickGuard, release: releaseClickGuard } = useDragClickGuard();

  const onDragEnd = useCallback(
    ({ active, over }: DragEndEvent) => {
      releaseClickGuard();
      if (!over || active.id === over.id) return;
      const from = spaces.indexOf(active.id as RailSpaceId);
      const to = spaces.indexOf(over.id as RailSpaceId);
      if (from === -1 || to === -1) return;
      setOrder(arrayMove(spaces, from, to));
    },
    [spaces, releaseClickGuard, setOrder],
  );

  const items: Record<
    RailSpaceId,
    { href: string; icon: IconComponent; label: string; fullLabel: string; shortcutAction?: ShortcutActionId }
  > = {
    work: {
      href: p.issues(),
      icon: routeIconForPath(p.issues()),
      label: t(($) => $.rail.work),
      fullLabel: t(($) => $.spaces.work),
    },
    boards: {
      href: `${p.boards()}${aiDeliveryBoardSearch()}`,
      icon: routeIconForPath(p.boards()),
      label: t(($) => $.rail.boards),
      fullLabel: t(($) => $.spaces.boards),
    },
    docs: {
      href: p.docs(),
      icon: routeIconForPath(p.docs()),
      label: t(($) => $.rail.docs),
      fullLabel: t(($) => $.nav.docs),
    },
    team: {
      href: p.agents(),
      icon: Users,
      label: t(($) => $.rail.team),
      fullLabel: t(($) => $.spaces.team),
    },
    chat: {
      href: p.chat(),
      icon: routeIconForPath(p.chat()),
      label: t(($) => $.rail.chat),
      fullLabel: t(($) => $.nav.chat),
      shortcutAction: "goChat",
    },
    autopilots: {
      href: p.autopilots(),
      icon: routeIconForPath(p.autopilots()),
      label: t(($) => $.rail.autopilots),
      fullLabel: t(($) => $.nav.autopilots),
      shortcutAction: "goAutopilots",
    },
    cockpit: {
      href: p.cockpit(),
      icon: routeIconForPath(p.cockpit()),
      label: resizable ? t(($) => $.nav.cockpit) : t(($) => $.rail.cockpit),
      fullLabel: t(($) => $.nav.cockpit),
    },
  };

  // The 28px workspace tile is centred on the card's 48px header band, so it
  // shares a centre line with the column and page titles: the card starts
  // 8px down, plus (48 - 34) / 2. Desktop's card starts below its title bar,
  // so it passes its own top inset with the same 7px.
  //
  // The tile's unread dot overhangs its top-right corner by 4px (2px offset
  // plus a 2px ring), so the scroll area starts 4px higher and carries that
  // 4px as top padding; otherwise the scroll container's overflow clips the
  // top of the dot.
  return (
    <nav
      aria-label={t(($) => $.rail.label)}
      data-slot="app-rail"
      data-mc="app-rail"
      style={{ "--rail-width": `${width}px` } as React.CSSProperties}
      className={cn(
        "relative flex h-full w-(--rail-width) shrink-0 flex-col items-center pt-3",
        className,
      )}
      onContextMenu={
        resizableWidth
          ? (event) => {
              if (event.defaultPrevented) return;
              const target = event.target as Element | null;
              // Links, buttons and the mega-menus keep their own menus.
              if (target?.closest("a, button, [role='menu']")) return;
              widthMenu.openAtPointer(event);
            }
          : undefined
      }
    >
      {topSlot}
      {/* Only this part scrolls: the footer below stays on screen on a short
          window without painting over the rail's own fill. */}
      <div
        data-slot="app-rail-scroll"
        className="no-scrollbar flex min-h-0 w-full flex-1 flex-col items-center overflow-y-auto overflow-x-hidden pt-1"
      >
        <RailWorkspaces />
        <div className="my-2 flex flex-col items-center gap-1">
          {!guest && <NewIssueButton className={RAIL_ICON_BUTTON_CLASS} tooltipSide="right" />}
          <SearchButton className={RAIL_ICON_BUTTON_CLASS} tooltipSide="right" />
        </div>
        {!guest && (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={DRAG_MODIFIERS}
            onDragStart={armClickGuard}
            onDragEnd={onDragEnd}
            onDragCancel={releaseClickGuard}
          >
            <SortableContext items={spaces} strategy={verticalListSortingStrategy}>
              <ul className="flex flex-col items-center gap-0.5">
                {spaces.map((id) => (
                  <SortableRailItem key={id} id={id}>
                    <RailSpaceLink
                      showLabel={showLabels}
                      discloseShortcut={discloseShortcuts}
                      space={id}
                      {...items[id]}
                      href={id === "work" ? workHref : (shell?.spaceHref(id, items[id].href) ?? items[id].href)}
                      active={space === id}
                      badge={badges[id]}
                    />
                  </SortableRailItem>
                ))}
              </ul>
            </SortableContext>
          </DndContext>
        )}
      </div>
      <div
        data-slot="app-rail-footer"
        className="flex w-full shrink-0 flex-col items-center gap-1 pt-2 pb-2"
      >
        {footerSlot}
        {!guest && !isLoading && wsId && <RuntimeQuotaStatus wsId={wsId} />}
        {!guest && (
          <ExperienceFeedbackRailEntry
            badge={(count) => (
              <RailBadgeMark badge={count > 0 ? { kind: "count", value: count, tone: "brand" } : undefined} />
            )}
          />
        )}
        <HelpLauncher />
        <TooltipHint
          label={t(($) => $.nav.settings)}
          shortcut={<ActionShortcutKeycaps action="goSettings" />}
          side="right"
          delay={showLabels ? undefined : 0}
        >
          <AppLink
            href={shell?.spaceHref("settings", p.settings()) ?? p.settings()}
            aria-label={t(($) => $.nav.settings)}
            aria-current={space === "settings" ? "page" : undefined}
            // Settings has no standalone preview; it only floats its own
            // list column while open.
            {...settingsPeek}
            className={RAIL_ICON_BUTTON_CLASS}
          >
            <Settings />
          </AppLink>
        </TooltipHint>
        <AccountMenu />
      </div>
      {resizable && (
        <RailResizeHandle
          width={width}
          max={resolvedMax}
          onChange={setPreviewWidth}
          onCommit={(next) => {
            setPreviewWidth(null);
            commit(next);
          }}
          onCancel={() => setPreviewWidth(null)}
          onReset={() => {
            setPreviewWidth(null);
            reset();
          }}
        />
      )}
      {resizableWidth && (
        <DropdownMenu open={widthMenu.menu.open} onOpenChange={widthMenu.onOpenChange}>
          <DropdownMenuContent align="start" anchor={widthMenu.anchor} className="w-auto min-w-44">
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t(($) => $.rail.width_menu)}</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={RAIL_WIDTH_PRESETS.some((preset) => preset === width) ? String(width) : ""}
                onValueChange={(value) => {
                  setPreviewWidth(null);
                  commit(Number(value));
                }}
              >
                {RAIL_WIDTH_PRESETS.map((preset) => (
                  <DropdownMenuRadioItem
                    key={preset}
                    value={String(preset)}
                    disabled={preset > resolvedMax}
                  >
                    {preset === 56
                      ? t(($) => $.rail.width_compact)
                      : preset === 72
                        ? t(($) => $.rail.width_standard)
                        : t(($) => $.rail.width_wide)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => {
                setPreviewWidth(null);
                reset();
              }}
            >
              <RotateCcw />
              {t(($) => $.rail.width_reset)}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </nav>
  );
}
