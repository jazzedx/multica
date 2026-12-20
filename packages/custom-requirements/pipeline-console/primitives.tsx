import type { ReactNode } from "react";
import { cn } from "@multica/ui/lib/utils";
import type { Tone } from "./model";

const PILL_TONE: Record<Tone, string> = {
  green: "bg-[#dcfce7] text-[#166534]",
  indigo: "bg-[#eef2ff] text-[#3730a3]",
  amber: "bg-[#fef3c7] text-[#92400e]",
  red: "bg-[#fee2e2] text-[#991b1b]",
  purple: "bg-[#ede9fe] text-[#5b21b6]",
  gray: "bg-[#f1f5f9] text-[#475569]",
};

const DOT_TONE: Record<Tone, string> = {
  green: "bg-[#16a34a]",
  indigo: "bg-[#4f46e5]",
  amber: "bg-[#d97706]",
  red: "bg-[#dc2626]",
  purple: "bg-[#7c3aed]",
  gray: "bg-[#94a3b8]",
};

export function toneDotClass(tone: Tone): string {
  return DOT_TONE[tone];
}

export function TonePill({
  tone,
  children,
  dot = true,
  className,
}: {
  tone: Tone;
  children: ReactNode;
  dot?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] leading-5 font-semibold",
        PILL_TONE[tone],
        className,
      )}
    >
      {dot ? <span aria-hidden="true" className={cn("size-1.5 rounded-full", DOT_TONE[tone])} /> : null}
      {children}
    </span>
  );
}

export function MonoTag({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border border-[#e2e8f0] bg-[#f1f5f9] px-1.5 py-0.5 font-mono text-[10.5px] whitespace-nowrap text-[#475569]",
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Panel({
  children,
  className,
  as: Tag = "div",
  id,
}: {
  children?: ReactNode;
  className?: string;
  as?: "div" | "section" | "aside";
  id?: string;
}) {
  return (
    <Tag
      id={id}
      className={cn(
        "rounded-[10px] border border-[#e2e8f0] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),0_1px_3px_rgba(15,23,42,0.06)]",
        className,
      )}
    >
      {children}
    </Tag>
  );
}

export function PanelHeader({
  title,
  subtitle,
  action,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-[#eef2f7] px-4 py-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-[13px] font-bold text-[#0f172a]">{title}</div>
        {subtitle ? <div className="mt-0.5 text-[11.5px] text-[#64748b]">{subtitle}</div> : null}
      </div>
      {action}
    </div>
  );
}

export const buttonClass = {
  base: "inline-flex h-[34px] items-center gap-1.5 rounded-lg border px-3 text-[12.5px] font-semibold whitespace-nowrap transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-50",
  default:
    "border-[#e2e8f0] bg-white text-[#334155] hover:bg-[#f8fafc] hover:text-[#0f172a]",
  primary:
    "border-[#4f46e5] bg-[#4f46e5] text-white shadow-[0_1px_2px_rgba(79,70,229,0.35)] hover:bg-[#4338ca]",
  ghost: "border-transparent bg-transparent text-[#64748b] hover:bg-[#f1f5f9] hover:text-[#0f172a]",
  small: "h-7 rounded-md px-2.5 text-[11.5px]",
};

export const cardLabelClass = "text-[11.5px] text-[#64748b]";
export const headingClass = "text-[21px] font-bold tracking-[0.1px] text-[#0f172a]";
export const subTextClass = "text-[12.5px] text-[#64748b]";
export const monoClass = "font-mono text-[11px]";
