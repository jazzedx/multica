"use client";

import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import type { AgentTask } from "@multica/core/types";

export type RunExtensionProps = {
  task: AgentTask;
  children?: ReactNode;
  area: "row" | "summary" | "transcript" | "details" | "legacy";
};

export const RunExtensionSlot = createContext<ComponentType<RunExtensionProps> | null>(null);

export function RunExtension({ children, ...props }: RunExtensionProps) {
  const Extension = useContext(RunExtensionSlot);
  return Extension ? <Extension {...props}>{children}</Extension> : children ?? null;
}

export type IssueEntryProps = {
  assigneeType?: string;
  assigneeId?: string;
  isSubIssue: boolean;
  editor: { current: { insertMarkdownAtEnd: (content: string) => boolean; getMarkdown: () => string } | null };
};

const issueEntryFallback = {
  Guide: () => null,
  appendContent: (text: string) => text,
};

export const IssueEntrySlot = createContext<{
  Guide: ComponentType<IssueEntryProps>;
  appendContent: (text: string) => string;
}>(issueEntryFallback);

export function useIssueEntry() {
  return useContext(IssueEntrySlot);
}
