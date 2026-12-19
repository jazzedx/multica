/**
 * MULT-149 P2: parseable Given-When-Then acceptance entries and traceability
 * checks for L2 task cards (L1 GWT refs + contract version), plus the pre-G8
 * uncovered GWT list.
 */

export interface GWTEntry {
  id: string;
  reqId: string;
  given: string;
  when: string;
  then: string;
}

export interface TaskCardTrace {
  issueId: string;
  title: string;
  level?: string;
  gwtRefs?: readonly string[];
  contractVersion?: string;
}

const REQ_HEADING = /^#{2,6}\s+((?:REQ|SPEC)-\d+)/i;
const GWT_HEADING = /^#{2,6}\s+(GWT-\d+)\b/i;
const GWT_INLINE = /^[-*+]\s*(GWT-\d+)\s*[：:]\s*(.+)$/i;
const GWT_PART = /^[-*+]\s*(Given|When|Then)\s*[：:]\s*(.+)$/i;
const GWT_INLINE_PARTS = /Given\s*[：:]?\s*(.*?)\s*When\s*[：:]?\s*(.*?)\s*Then\s*[：:]?\s*(.*)$/i;

function parseInlineGwt(text: string): [string, string, string] | null {
  const match = GWT_INLINE_PARTS.exec(text.trim());
  if (!match) return null;
  return [(match[1] ?? "").trim(), (match[2] ?? "").trim(), (match[3] ?? "").trim()];
}

export function parseGWTEntries(content: string | null | undefined): GWTEntry[] {
  const normalized = (content ?? "").replace(/\r\n?/g, "\n");
  const entries: GWTEntry[] = [];
  const seen = new Set<string>();
  let reqId = "";
  let current: GWTEntry | null = null;
  const flush = () => {
    if (!current) return;
    if (current.given || current.when || current.then) {
      const id = current.id.toUpperCase();
      if (!seen.has(id)) {
        seen.add(id);
        entries.push(current);
      }
    }
    current = null;
  };
  for (const raw of normalized.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const reqMatch = REQ_HEADING.exec(line);
    if (reqMatch) reqId = (reqMatch[1] ?? "").toUpperCase();
    const headMatch = GWT_HEADING.exec(line);
    if (headMatch) {
      flush();
      const id = (headMatch[1] ?? "").toUpperCase();
      if (seen.has(id)) continue;
      const rest = line.replace(/^#{2,6}\s+GWT-\d+\s*[：:]?\s*/i, "").trim();
      const inline = parseInlineGwt(rest);
      if (inline) {
        seen.add(id);
        entries.push({ id, reqId, given: inline[0], when: inline[1], then: inline[2] });
        continue;
      }
      current = { id, reqId, given: "", when: "", then: "" };
      continue;
    }
    const inlineMatch = GWT_INLINE.exec(line);
    if (inlineMatch) {
      flush();
      const id = (inlineMatch[1] ?? "").toUpperCase();
      if (seen.has(id)) continue;
      const inline = parseInlineGwt(inlineMatch[2] ?? "");
      if (inline) {
        seen.add(id);
        entries.push({ id, reqId, given: inline[0], when: inline[1], then: inline[2] });
      }
      continue;
    }
    if (current) {
      const part = GWT_PART.exec(line);
      if (part) {
        const label = (part[1] ?? "").toLowerCase();
        const value = (part[2] ?? "").trim();
        if (label === "given") current.given = value;
        else if (label === "when") current.when = value;
        else if (label === "then") current.then = value;
      }
    }
  }
  flush();
  return entries;
}

export interface TaskTraceInput {
  tasks: readonly TaskCardTrace[];
  entries: readonly GWTEntry[];
  contractVersion?: string;
}

export function taskTraceProblems(input: TaskTraceInput): string[] {
  const problems: string[] = [];
  const entryIds = new Set(input.entries.map((entry) => entry.id.toUpperCase()));
  for (const task of input.tasks) {
    if (task.level && task.level !== "L2") continue;
    const title = (task.title || task.issueId).trim();
    const refs = task.gwtRefs ?? [];
    if (refs.length === 0) {
      problems.push(`L2 任务卡「${title}」缺少承接的 L1 GWT 条目引用`);
    }
    for (const ref of refs) {
      const id = ref.trim().toUpperCase();
      if (!id || !entryIds.has(id)) {
        problems.push(`L2 任务卡「${title}」引用了不存在的 GWT 条目 ${ref}`);
      }
    }
    const version = (task.contractVersion ?? "").trim();
    if (!version) {
      problems.push(`L2 任务卡「${title}」缺少契约版本引用`);
    } else if (input.contractVersion && version !== input.contractVersion.trim()) {
      problems.push(
        `L2 任务卡「${title}」引用的契约版本 ${version} 与当前契约版本 ${input.contractVersion.trim()} 不一致`,
      );
    }
  }
  return problems;
}

export function uncoveredGWTList(
  entries: readonly GWTEntry[],
  tasks: readonly TaskCardTrace[],
): string[] {
  const covered = new Set<string>();
  for (const task of tasks) {
    if (task.level && task.level !== "L2") continue;
    for (const ref of task.gwtRefs ?? []) covered.add(ref.trim().toUpperCase());
  }
  const uncovered: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const id = entry.id.trim().toUpperCase();
    if (!id || covered.has(id) || seen.has(id)) continue;
    seen.add(id);
    uncovered.push(entry.id);
  }
  return uncovered;
}

export function g8UncoveredGWTProblems(
  entries: readonly GWTEntry[],
  tasks: readonly TaskCardTrace[],
): string[] {
  return uncoveredGWTList(entries, tasks)
    .slice()
    .sort()
    .map((id) => `未覆盖 GWT 条目：${id}`);
}

export function gwtsForTask(task: TaskCardTrace, entries: readonly GWTEntry[]): GWTEntry[] {
  const byId = new Map(entries.map((entry) => [entry.id.toUpperCase(), entry]));
  const resolved: GWTEntry[] = [];
  for (const ref of task.gwtRefs ?? []) {
    const entry = byId.get(ref.trim().toUpperCase());
    if (entry) resolved.push(entry);
  }
  return resolved;
}
