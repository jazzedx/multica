"use client";

import type { ReactNode } from "react";
import { cn } from "@multica/ui/lib/utils";

export function OpsDrawerSection({
  title,
  icon,
  children,
  className,
}: {
  title: string;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-lg border border-border bg-surface p-3.5", className)}>
      <h3 className="mb-2.5 flex items-center gap-1.5 text-label font-semibold">
        {icon ? <span className="text-muted-foreground">{icon}</span> : null}
        {title}
      </h3>
      {children}
    </section>
  );
}