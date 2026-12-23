/**
 * MULT-239: turns docs-workbench failures (especially 409 conflicts) into
 * readable Chinese titles, reasons and executable actions instead of raw
 * `API error: 409 Conflict` or backend English sentences.
 */

export type DocsErrorAction = "relocate" | "refresh" | "retry" | "reload_latest";

export interface DocsErrorIssue {
  code?: string;
  message: string;
  childIndex?: number;
  field?: string;
  target?: string;
}

export interface DocsActionableError {
  kind:
    | "split_blocked"
    | "gate_blocked"
    | "revision_conflict"
    | "doc_merge_conflict"
    | "conflict"
    | "forbidden"
    | "timeout"
    | "unknown";
  title: string;
  detail: string;
  problems: string[];
  issues: DocsErrorIssue[];
  actions: DocsErrorAction[];
  actualRevision?: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseIssues(raw: unknown): DocsErrorIssue[] {
  if (!Array.isArray(raw)) return [];
  const issues: DocsErrorIssue[] = [];
  for (const entry of raw) {
    const record = asRecord(entry);
    if (!record) continue;
    const message = asString(record.message);
    if (!message) continue;
    const childIndex =
      typeof record.childIndex === "number" && Number.isFinite(record.childIndex)
        ? record.childIndex
        : typeof record.child_index === "number" && Number.isFinite(record.child_index)
          ? record.child_index
          : undefined;
    const code = asString(record.code) || undefined;
    const field = asString(record.field) || undefined;
    const baseTarget =
      childIndex !== undefined && field
        ? `split-child-${childIndex}-${field}`
        : field
          ? `g2-${field}`
          : undefined;
    const target = asString(record.target) || baseTarget;
    issues.push({
      message,
      ...(code ? { code } : {}),
      ...(childIndex !== undefined ? { childIndex } : {}),
      ...(field ? { field } : {}),
      ...(target ? { target } : {}),
    });
  }
  return issues;
}

function isTimeoutMessage(message: string): boolean {
  return /timeout|timed out|超时|504|network|网络|failed to fetch/i.test(message);
}

/** Classifies a docs action error into a readable notice with actions. */
export function describeDocsActionError(error: unknown): DocsActionableError {
  const record = asRecord(error);
  const status =
    typeof record?.status === "number"
      ? record.status
      : typeof (error as { status?: unknown } | null)?.status === "number"
        ? ((error as { status: number }).status)
        : 0;
  const body = asRecord(record?.body) ?? asRecord((error as { response?: unknown } | null)?.response);
  const code = asString(body?.code) || asString(record?.code);
  const problems = stringArray(body?.problems);
  const issues = parseIssues(body?.issues);
  const actualRevision =
    typeof body?.actual_revision === "number"
      ? body.actual_revision
      : typeof body?.actualRevision === "number"
        ? body.actualRevision
        : undefined;
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";

  if (status === 409 || code === "requirement_split_blocked" || code === "requirement_gate_blocked") {
    if (code === "requirement_split_blocked") {
      return {
        kind: "split_blocked",
        title: "拆分创建未通过校验（409 冲突）",
        detail: "拆分清单未满足可追溯/INVEST 要求，修正后重试即可；创建按标题幂等。",
        problems: problems.length > 0 ? problems : issues.map((issue) => issue.message),
        issues,
        actions: ["relocate", "refresh", "retry"],
      };
    }
    if (code === "requirement_gate_blocked") {
      return {
        kind: "gate_blocked",
        title: "范围确认未通过校验（409 冲突）",
        detail: "数据可能已被他人更新，也可能是仍有缺项；请刷新最新内容并补全后重新提交。",
        problems: problems.length > 0 ? problems : issues.map((issue) => issue.message),
        issues,
        actions: ["relocate", "refresh", "retry"],
      };
    }
    if (code === "revision_conflict") {
      return {
        kind: "revision_conflict",
        title: "内容版本已过期（409 版本冲突）",
        detail:
          actualRevision !== undefined
            ? `本地基于旧 revision，内容已被他人更新（最新 revision=${actualRevision}）。请刷新最新内容后再编辑。`
            : "本地基于旧 revision，内容已被他人更新。请刷新最新内容后再编辑。",
        problems,
        issues,
        actions: ["refresh", "reload_latest"],
        ...(actualRevision !== undefined ? { actualRevision } : {}),
      };
    }
    if (code === "doc_merge_conflict") {
      return {
        kind: "doc_merge_conflict",
        title: "并发编辑冲突（409）",
        detail: "保存期间他人修改了同一段内容，服务端无法自动合并；请刷新最新内容后对照差异重新应用。",
        problems,
        issues,
        actions: ["refresh", "reload_latest"],
      };
    }
    return {
      kind: "conflict",
      title: "操作与最新状态冲突（409）",
      detail: "数据已变化或被其他操作占用；已保留你的输入，请刷新最新内容后重试。",
      problems,
      issues,
      actions: ["refresh", "retry"],
    };
  }
  if (status === 403) {
    return {
      kind: "forbidden",
      title: "没有操作权限",
      detail: "当前账号无权执行该操作，请确认权限后重试。",
      problems: [],
      issues: [],
      actions: ["refresh"],
    };
  }
  if (isTimeoutMessage(message) || status === 504 || status === 408) {
    return {
      kind: "timeout",
      title: "请求超时或网络异常",
      detail: "AI/接口暂时不可用时可继续手动拆分与范围确认，稍后可重试。",
      problems: [],
      issues: [],
      actions: ["retry"],
    };
  }
  return {
    kind: "unknown",
    title: "操作失败",
    detail: "请稍后重试；如仍失败请刷新最新内容。",
    problems: problems.length > 0 ? problems : issues.map((issue) => issue.message),
    issues,
    actions: ["refresh", "retry"],
  };
}

export function docsErrorMessage(error: unknown): string {
  return describeDocsActionError(error).title;
}

export const DOCS_ERROR_ACTION_LABELS: Readonly<Record<DocsErrorAction, string>> = {
  relocate: "去补全",
  refresh: "刷新最新内容",
  reload_latest: "重新加载最新内容",
  retry: "重试",
};
