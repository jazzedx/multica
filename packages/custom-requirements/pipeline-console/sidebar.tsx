import type { ReactNode } from "react";
import {
  Building2,
  FileText,
  GitBranch,
  Inbox,
  LayoutDashboard,
  ListTodo,
  MessageSquare,
  Network,
  Settings,
  SlidersHorizontal,
  Workflow,
} from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { CONSOLE_COPY } from "./copy";
import {
  formatRelative,
  type ConsoleSnapshot,
  type ConsoleView,
} from "./model";

function NavButton({
  active,
  onClick,
  icon,
  label,
  badge,
  soon,
}: {
  active: boolean;
  onClick: () => void;
  icon: ReactNode;
  label: string;
  badge?: number;
  soon?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-[#818cf8] motion-reduce:transition-none",
        active
          ? "bg-[#4f46e5] font-semibold text-white"
          : "text-[#cbd5e1] hover:bg-white/10 hover:text-white",
      )}
    >
      <span className={cn("shrink-0", active ? "text-white" : "text-[#94a3b8]")}>{icon}</span>
      <span className="truncate">{label}</span>
      {badge && badge > 0 ? (
        <span className="ml-auto rounded-full bg-[#d97706] px-1.5 text-[10px] leading-4 font-bold text-[#451a03]">
          {badge}
        </span>
      ) : soon ? (
        <span className="ml-auto rounded-full bg-white/10 px-1.5 text-[9.5px] leading-4 text-[#94a3b8]">
          {CONSOLE_COPY.navSoon}
        </span>
      ) : null}
    </button>
  );
}

export function ConsoleSidebar({
  snapshot,
  view,
  onNavigate,
}: {
  snapshot: ConsoleSnapshot | null;
  view: ConsoleView;
  onNavigate: (view: ConsoleView) => void;
}) {
  const inboxCount = snapshot
    ? snapshot.inbox.waiting_signoffs.length + snapshot.inbox.escalations.length
    : 0;
  const waiting = inboxCount > 0 ? inboxCount : (snapshot?.metrics.waiting_confirmation ?? 0);
  const health = snapshot?.health;
  return (
    <aside className="flex w-full shrink-0 flex-row gap-1 overflow-x-auto bg-[#0f172a] p-2 text-[#cbd5e1] min-[1180px]:min-h-0 min-[1180px]:w-[216px] min-[1180px]:flex-col min-[1180px]:overflow-y-auto min-[1180px]:p-3">
      <div className="hidden items-center gap-2.5 px-2 pt-0.5 pb-4 min-[1180px]:flex">
        <div className="grid size-8 shrink-0 place-items-center rounded-[9px] bg-gradient-to-br from-[#6366f1] to-[#4f46e5] text-white">
          <Workflow className="size-4" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <div className="text-[14px] font-semibold tracking-[0.2px] text-[#f8fafc]">
            {CONSOLE_COPY.brand}
          </div>
          <div className="text-[10px] tracking-[0.4px] text-[#64748b]">{CONSOLE_COPY.brandSub}</div>
        </div>
      </div>

      <div className="hidden px-2 text-[10px] font-semibold tracking-[1.2px] text-[#64748b] uppercase min-[1180px]:block">
        {CONSOLE_COPY.navWorkbench}
      </div>
      <div className="flex flex-row gap-1 min-[1180px]:mt-1 min-[1180px]:flex-col">
        <div className="min-w-[140px] min-[1180px]:min-w-0">
          <NavButton
            active={view === "overview" || view === "run"}
            onClick={() => onNavigate("overview")}
            icon={<LayoutDashboard className="size-[15px]" aria-hidden="true" />}
            label={CONSOLE_COPY.navOverview}
          />
        </div>
        <div className="min-w-[140px] min-[1180px]:min-w-0">
          <NavButton
            active={view === "chat"}
            onClick={() => onNavigate("chat")}
            icon={<MessageSquare className="size-[15px]" aria-hidden="true" />}
            label={CONSOLE_COPY.navChat}
          />
        </div>
        <div className="min-w-[140px] min-[1180px]:min-w-0">
          <NavButton
            active={view === "workspace"}
            onClick={() => onNavigate("workspace")}
            icon={<Building2 className="size-[15px]" aria-hidden="true" />}
            label={CONSOLE_COPY.navWorkspace}
          />
        </div>
        <div className="min-w-[140px] min-[1180px]:min-w-0">
          <NavButton
            active={view === "mytasks"}
            onClick={() => onNavigate("mytasks")}
            icon={<ListTodo className="size-[15px]" aria-hidden="true" />}
            label={CONSOLE_COPY.navMyTasks}
            badge={snapshot?.my_tasks.length}
          />
        </div>
        <div className="min-w-[140px] min-[1180px]:min-w-0">
          <NavButton
            active={view === "inbox"}
            onClick={() => onNavigate("inbox")}
            icon={<Inbox className="size-[15px]" aria-hidden="true" />}
            label={CONSOLE_COPY.navInbox}
            badge={waiting}
          />
        </div>
        <div className="min-w-[140px] min-[1180px]:min-w-0">
          <NavButton
            active={view === "trace"}
            onClick={() => onNavigate("trace")}
            icon={<Network className="size-[15px]" aria-hidden="true" />}
            label={CONSOLE_COPY.navTrace}
          />
        </div>
      </div>

      <div className="hidden px-2 pt-3 text-[10px] font-semibold tracking-[1.2px] text-[#64748b] uppercase min-[1180px]:block">
        {CONSOLE_COPY.navConfig}
      </div>
      <div className="flex flex-row gap-1 min-[1180px]:mt-1 min-[1180px]:flex-col">
        <div className="min-w-[140px] min-[1180px]:min-w-0">
          <NavButton
            active={view === "workflow"}
            onClick={() => onNavigate("workflow")}
            icon={<SlidersHorizontal className="size-[15px]" aria-hidden="true" />}
            label={CONSOLE_COPY.navWorkflow}
          />
        </div>
        <div className="min-w-[140px] min-[1180px]:min-w-0">
          <NavButton
            active={view === "evidence"}
            onClick={() => onNavigate("evidence")}
            icon={<FileText className="size-[15px]" aria-hidden="true" />}
            label={CONSOLE_COPY.navEvidence}
          />
        </div>
        <div className="min-w-[140px] min-[1180px]:min-w-0">
          <NavButton
            active={view === "settings"}
            onClick={() => onNavigate("settings")}
            icon={<Settings className="size-[15px]" aria-hidden="true" />}
            label={CONSOLE_COPY.navSettings}
          />
        </div>
      </div>

      {health ? (
        <div className="mt-auto hidden rounded-[9px] border border-white/10 bg-[#1e293b]/75 p-2.5 min-[1180px]:block">
          <div className="flex items-center gap-2 text-[11px] font-semibold text-[#a5b4fc]">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-[#34d399]" />
            {health.control_loop_label}
          </div>
          <div className="mt-2 space-y-1 text-[10.5px] text-[#94a3b8]">
            <div className="flex items-center justify-between gap-2">
              <span>{CONSOLE_COPY.sidebarBranch}</span>
              <span className="inline-flex items-center gap-1 font-mono text-[#cbd5e1]">
                <GitBranch className="size-3" aria-hidden="true" />
                {snapshot?.source.state_branch}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>{CONSOLE_COPY.sidebarSync}</span>
              <span>{formatRelative(health.last_sync_at)}</span>
            </div>
          </div>
        </div>
      ) : null}
    </aside>
  );
}
