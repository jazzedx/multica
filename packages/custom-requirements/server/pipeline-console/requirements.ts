import type {
  ConsolePerson,
  InboxRequirementClause,
  InboxRequirements,
  SnapshotEnvelope,
} from "../../pipeline-console/model";

const HEADING_PATTERN = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const MAX_REQUIREMENT_ISSUES = 16;
const DEFAULT_TIMEOUT_MS = 5000;
const MAX_TASK_RUN_ERROR_CHARS = 240;
const MAX_TASK_RUN_OUTPUT_CHARS = 600;
const MAX_COMMENT_EXCERPT_CHARS = 180;
const HTML_COMMENT_PATTERN = /<!--[\s\S]*?-->/g;

const ACCEPTANCE_BLOCK = { pattern: /验收标准|验收口径/, title: "验收标准" } as const;
const STATION_BLOCK = { pattern: /工位要求/, title: "工位要求" } as const;

interface Heading {
  level: number;
  title: string;
  line: number;
  end: number;
}

interface LineLabel {
  title: string;
  inline: string;
  bold: boolean;
}

interface ExtractedBlock {
  content: string;
  remainder: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function scanHeadings(lines: readonly string[]): Heading[] {
  const raw: Array<{ level: number; title: string; line: number }> = [];
  lines.forEach((line, index) => {
    const match = HEADING_PATTERN.exec(line.trim());
    if (!match) return;
    raw.push({ level: match[1]!.length, title: match[2]!.trim(), line: index });
  });
  return raw.map((heading, index) => {
    let end = lines.length;
    for (let next = index + 1; next < raw.length; next += 1) {
      if (raw[next]!.level <= heading.level) {
        end = raw[next]!.line;
        break;
      }
    }
    return { ...heading, end };
  });
}

function parseLabelLine(line: string): LineLabel | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const bold = /^(?:\*\*|__)([^*_]+?)(?:\*\*|__)\s*(?:[:：]\s*(.*))?$/.exec(trimmed);
  if (bold) {
    return {
      title: bold[1]!.trim().replace(/[:：]$/, ""),
      inline: (bold[2] ?? "").trim(),
      bold: true,
    };
  }
  const plain = /^([^:：*#]{1,12})[:：]\s*(.*)$/.exec(trimmed);
  if (!plain) return null;
  const title = plain[1]!.trim();
  if (!title) return null;
  return { title, inline: plain[2]!.trim(), bold: false };
}

/**
 * Pulls one requirement section out of markdown. Headings win; bold/inline
 * labels cover issue bodies that do not use markdown headings.
 */
function extractBlock(
  markdown: string,
  target: { pattern: RegExp; title: string },
): ExtractedBlock | null {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const heading = scanHeadings(lines).find((item) => target.pattern.test(item.title));
  if (heading) {
    const content = lines.slice(heading.line + 1, heading.end).join("\n").trim();
    if (content) {
      const remainder = [...lines.slice(0, heading.line), ...lines.slice(heading.end)]
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      return { content, remainder };
    }
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (HEADING_PATTERN.test(line.trim())) continue;
    const label = parseLabelLine(line);
    if (!label || !target.pattern.test(label.title)) continue;

    let end = lines.length;
    if (label.bold && !label.inline) {
      for (let next = index + 1; next < lines.length; next += 1) {
        const candidate = lines[next]!.trim();
        if (HEADING_PATTERN.test(candidate) || parseLabelLine(candidate)?.bold) {
          end = next;
          break;
        }
      }
    } else {
      for (let next = index + 1; next < lines.length; next += 1) {
        const candidate = lines[next]!;
        if (!candidate.trim() || HEADING_PATTERN.test(candidate.trim()) || parseLabelLine(candidate)) {
          end = next;
          break;
        }
      }
    }

    const content = [label.inline, ...lines.slice(index + 1, end)]
      .filter((part) => part.trim().length > 0)
      .join("\n")
      .trim();
    if (!content) continue;
    const remainder = [...lines.slice(0, index), ...lines.slice(end)]
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return { content, remainder };
  }
  return null;
}

export interface ParseIssueRequirementsInput {
  description?: string | null;
  comments?: readonly unknown[];
}

/**
 * Derives task description and requirement clauses from Issue facts:
 * acceptance criteria from the Issue description, station requirements from
 * the latest pipeline dispatch comment.
 */
export function parseIssueRequirements(input: ParseIssueRequirementsInput): InboxRequirements | null {
  const rawDescription = typeof input.description === "string" ? input.description : "";
  const acceptance = extractBlock(rawDescription, ACCEPTANCE_BLOCK);
  const descriptionAfterAcceptance = acceptance ? acceptance.remainder : rawDescription;
  const stationFromDescription = extractBlock(descriptionAfterAcceptance, STATION_BLOCK);

  let stationContent = stationFromDescription?.content ?? "";
  if (!stationContent) {
    const comments = (Array.isArray(input.comments) ? input.comments : [])
      .filter(isRecord)
      .map((comment) => ({
        content: typeof comment.content === "string" ? comment.content : "",
        createdAt: typeof comment.created_at === "string" ? comment.created_at : "",
      }))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    for (let index = comments.length - 1; index >= 0; index -= 1) {
      const block = extractBlock(comments[index]!.content, STATION_BLOCK);
      if (block) {
        stationContent = block.content;
        break;
      }
    }
  }

  const clauses: InboxRequirementClause[] = [];
  if (acceptance) clauses.push({ title: ACCEPTANCE_BLOCK.title, content: acceptance.content });
  if (stationContent) clauses.push({ title: STATION_BLOCK.title, content: stationContent });
  const description = (stationFromDescription ? stationFromDescription.remainder : descriptionAfterAcceptance).trim();
  if (!description && clauses.length === 0) return null;
  return { description, clauses };
}

export interface InboxRequirementIssue {
  issueId: string;
  issueIdentifier: string;
}

export interface FetchInboxRequirementsOptions {
  apiBase: string;
  headers?: Record<string, string>;
  issues: readonly InboxRequirementIssue[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  includeTaskRuns?: boolean;
  /** Resolves agent/member ids in task-run and comment facts to display names. */
  nameDirectory?: Readonly<Record<string, string>>;
}

export interface InboxTaskRunFact {
  id?: string;
  status: string;
  attempt: number | null;
  max_attempts: number | null;
  error: string | null;
  failure_reason?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  at: string | null;
  duration_seconds?: number | null;
  output?: string | null;
  agent_name?: string | null;
}

export type InboxFactReadState = "ok" | "failed" | "skipped";

export interface InboxFactsStatus {
  task_runs: InboxFactReadState;
  comments: InboxFactReadState;
}

export interface InboxCommentFact {
  author_type: string;
  author_name?: string | null;
  excerpt: string;
  at: string;
}

type OptionalJsonResult = { ok: true; data: unknown } | { ok: false };

async function fetchOptionalJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<OptionalJsonResult> {
  try {
    const res = await fetchImpl(url, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false };
    return { ok: true, data: await res.json() };
  } catch {
    return { ok: false };
  }
}

function truncateText(text: string, maxChars: number): string {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length > maxChars ? `${compact.slice(0, maxChars - 1)}…` : compact;
}

function nullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function resolveDirectoryName(
  id: unknown,
  names?: Readonly<Record<string, string>>,
): string | null {
  if (typeof id !== "string" || !id.trim() || !names) return null;
  const name = names[id.trim()];
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

function cleanCommentText(content: string): string {
  return content
    .replace(HTML_COMMENT_PATTERN, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\/note\b\s*/gim, " ");
}

function taskRunOutput(result: unknown): string | null {
  if (typeof result === "string") {
    return truncateText(result, MAX_TASK_RUN_OUTPUT_CHARS) || null;
  }
  if (!isRecord(result)) return null;
  for (const key of ["output", "comment", "summary", "message"]) {
    const value = result[key];
    if (typeof value === "string" && value.trim()) {
      const text = truncateText(value, MAX_TASK_RUN_OUTPUT_CHARS);
      if (text) return text;
    }
  }
  return null;
}

function taskRunDurationSeconds(run: Record<string, unknown>): number | null {
  const started = Date.parse(typeof run.started_at === "string" ? run.started_at : "");
  const completed = Date.parse(typeof run.completed_at === "string" ? run.completed_at : "");
  if (!Number.isFinite(started) || !Number.isFinite(completed)) return null;
  return Math.max(0, Math.round((completed - started) / 1000));
}

export const MAX_INBOX_TASK_RUNS = 8;

/**
 * Parses task runs newest first, keeping at most `MAX_INBOX_TASK_RUNS` so the
 * console can show the recent run process without unbounded payloads.
 */
export function parseTaskRuns(
  raw: unknown,
  names?: Readonly<Record<string, string>>,
): InboxTaskRunFact[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.task_runs)
      ? raw.task_runs
      : [];
  return list
    .filter(isRecord)
    .map((run) => {
      const startedAt = typeof run.started_at === "string" && run.started_at ? run.started_at : null;
      const completedAt = typeof run.completed_at === "string" && run.completed_at ? run.completed_at : null;
      const at =
        completedAt ||
        startedAt ||
        (typeof run.dispatched_at === "string" && run.dispatched_at) ||
        (typeof run.created_at === "string" && run.created_at) ||
        null;
      const errorText =
        (typeof run.error === "string" && run.error) ||
        (typeof run.failure_reason === "string" && run.failure_reason) ||
        "";
      const failureReason =
        typeof run.failure_reason === "string" && run.failure_reason.trim()
          ? run.failure_reason.trim()
          : "";
      const agent =
        isRecord(run.agent) && typeof run.agent.name === "string" && run.agent.name.trim()
          ? run.agent.name.trim()
          : resolveDirectoryName(run.agent_id, names);
      const output = taskRunOutput(run.result);
      const duration = taskRunDurationSeconds(run);
      const id = typeof run.id === "string" && run.id.trim() ? run.id.trim() : null;
      return {
        ...(id ? { id } : {}),
        status: typeof run.status === "string" ? run.status : "",
        attempt: nullableNumber(run.attempt),
        max_attempts: nullableNumber(run.max_attempts),
        error: errorText ? truncateText(errorText, MAX_TASK_RUN_ERROR_CHARS) : null,
        at,
        ...(failureReason ? { failure_reason: failureReason } : {}),
        ...(startedAt ? { started_at: startedAt } : {}),
        ...(completedAt ? { completed_at: completedAt } : {}),
        ...(duration !== null ? { duration_seconds: duration } : {}),
        ...(output ? { output } : {}),
        ...(agent ? { agent_name: agent } : {}),
      };
    })
    .sort((left, right) => {
      const byTime = (right.at ?? "").localeCompare(left.at ?? "");
      if (byTime !== 0) return byTime;
      return (right.attempt ?? 0) - (left.attempt ?? 0);
    })
    .slice(0, MAX_INBOX_TASK_RUNS);
}

function parseLatestComment(
  raw: unknown,
  names?: Readonly<Record<string, string>>,
): InboxCommentFact | null {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.comments)
      ? raw.comments
      : [];
  const comments = list
    .filter(isRecord)
    .map((comment) => ({
      authorType: typeof comment.author_type === "string" ? comment.author_type : "",
      authorName: resolveDirectoryName(comment.author_id, names),
      content: typeof comment.content === "string" ? comment.content : "",
      at:
        (typeof comment.created_at === "string" && comment.created_at) ||
        (typeof comment.updated_at === "string" && comment.updated_at) ||
        "",
    }))
    .sort((left, right) => left.at.localeCompare(right.at));
  for (let index = comments.length - 1; index >= 0; index -= 1) {
    const comment = comments[index]!;
    const excerpt = truncateText(cleanCommentText(comment.content), MAX_COMMENT_EXCERPT_CHARS);
    if (!excerpt) continue;
    return {
      author_type: comment.authorType,
      ...(comment.authorName ? { author_name: comment.authorName } : {}),
      excerpt,
      at: comment.at,
    };
  }
  return null;
}

export interface InboxIssueFact {
  status: string;
  requirements?: InboxRequirements;
  task_runs?: InboxTaskRunFact[];
  latest_task_run?: InboxTaskRunFact | null;
  latest_comment?: InboxCommentFact | null;
  owner?: ConsolePerson;
  facts_status?: InboxFactsStatus;
}

function resolveIssueOwner(
  record: Record<string, unknown>,
  nameDirectory?: Readonly<Record<string, string>>,
): ConsolePerson | undefined {
  const id = typeof record.assignee_id === "string" ? record.assignee_id.trim() : "";
  if (!id) return undefined;
  const rawType = record.assignee_type;
  const type: ConsolePerson["type"] =
    rawType === "member" || rawType === "agent" || rawType === "squad"
      ? rawType
      : "unassigned";
  const resolved = nameDirectory?.[id];
  const label =
    resolved ||
    (type === "member"
      ? `成员 ${id.slice(0, 8)}…`
      : type === "agent"
        ? `Agent ${id.slice(0, 8)}…`
        : type === "squad"
          ? `Squad ${id.slice(0, 8)}…`
          : id.slice(0, 8));
  return { id, type, label };
}

/**
 * Loads the live Issue status plus description and dispatch comments for
 * inbox items. The console uses the status to reflect a write-back
 * immediately instead of waiting for the control loop to sync the state
 * branch. With `includeTaskRuns`, the recent task runs and latest comment give
 * all inbox cards the facts needed to explain the run process and last stop.
 * Failures record a degraded status and never fail the snapshot request.
 */
export async function fetchInboxIssueFacts(
  options: FetchInboxRequirementsOptions,
): Promise<Map<string, InboxIssueFact>> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBase = options.apiBase.replace(/\/+$/, "");
  const headers = options.headers ?? {};
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const includeTaskRuns = options.includeTaskRuns === true;
  const issueIds = new Set<string>();
  for (const issue of options.issues) {
    if (!issue.issueId || issueIds.has(issue.issueId) || issueIds.size >= MAX_REQUIREMENT_ISSUES) continue;
    issueIds.add(issue.issueId);
  }

  const entries = await Promise.all(
    [...issueIds].map(async (issueId) => {
      const encoded = encodeURIComponent(issueId);
      const [issueResult, commentsResult, taskRunsResult] = await Promise.all([
        fetchOptionalJson(fetchImpl, `${apiBase}/api/issues/${encoded}`, headers, timeoutMs),
        fetchOptionalJson(fetchImpl, `${apiBase}/api/issues/${encoded}/comments`, headers, timeoutMs),
        includeTaskRuns
          ? fetchOptionalJson(fetchImpl, `${apiBase}/api/issues/${encoded}/task-runs`, headers, timeoutMs)
          : Promise.resolve({ ok: true, data: null } as const),
      ]);
      const factsStatus: InboxFactsStatus = {
        task_runs: includeTaskRuns ? (taskRunsResult.ok ? "ok" : "failed") : "skipped",
        comments: commentsResult.ok ? "ok" : "failed",
      };
      const issueRaw = issueResult.ok ? issueResult.data : null;
      const issueRecord = isRecord(issueRaw)
        ? isRecord(issueRaw.issue)
          ? issueRaw.issue
          : issueRaw
        : null;
      if (!issueRecord) {
        return [issueId, { status: "", facts_status: factsStatus }] as const;
      }
      const status = typeof issueRecord.status === "string" ? issueRecord.status : "";
      const description = typeof issueRecord.description === "string" ? issueRecord.description : "";
      const commentsRaw = commentsResult.ok ? commentsResult.data : null;
      const comments = Array.isArray(commentsRaw)
        ? commentsRaw
        : isRecord(commentsRaw) && Array.isArray(commentsRaw.comments)
          ? commentsRaw.comments
          : [];
      const parsed = parseIssueRequirements({ description, comments });
      const fact: InboxIssueFact = { status, facts_status: factsStatus };
      if (parsed) fact.requirements = parsed;
      const owner = resolveIssueOwner(issueRecord, options.nameDirectory);
      if (owner) fact.owner = owner;
      if (includeTaskRuns && taskRunsResult.ok) {
        const runs = parseTaskRuns(taskRunsResult.data, options.nameDirectory);
        fact.task_runs = runs;
        fact.latest_task_run = runs[0] ?? null;
      }
      if (commentsResult.ok) {
        fact.latest_comment = parseLatestComment(commentsRaw, options.nameDirectory);
      }
      return [issueId, fact] as const;
    }),
  );

  const result = new Map<string, InboxIssueFact>();
  for (const entry of entries) {
    result.set(entry[0], entry[1]);
  }
  return result;
}

/**
 * Loads Issue description and dispatch comments for pending sign-offs so the
 * console can show requirement text. Failures return no entry and never fail
 * the snapshot request.
 */
export async function fetchInboxRequirements(
  options: FetchInboxRequirementsOptions,
): Promise<Map<string, InboxRequirements>> {
  const facts = await fetchInboxIssueFacts(options);
  const result = new Map<string, InboxRequirements>();
  for (const [issueId, fact] of facts) {
    if (fact.requirements) result.set(issueId, fact.requirements);
  }
  return result;
}

/**
 * Attaches live Issue requirements and the resolved owner to matching
 * sign-offs. Missing facts leave the sign-off (and any state-derived owner)
 * untouched, so the snapshot never fails on upstream errors.
 */
export function attachInboxSignoffFacts(
  envelope: SnapshotEnvelope,
  facts: ReadonlyMap<string, InboxIssueFact>,
): SnapshotEnvelope {
  if (!envelope.available || facts.size === 0) return envelope;
  const waiting = envelope.snapshot.inbox.waiting_signoffs;
  if (!waiting.some((item) => facts.has(item.issue_id))) return envelope;
  return {
    ...envelope,
    snapshot: {
      ...envelope.snapshot,
      inbox: {
        ...envelope.snapshot.inbox,
        waiting_signoffs: waiting.map((item) => {
          const fact = facts.get(item.issue_id);
          if (!fact) return item;
          const withRequirements = fact.requirements !== undefined;
          const withOwner = fact.owner !== undefined;
          if (!withRequirements && !withOwner) return item;
          return {
            ...item,
            ...(withRequirements ? { requirements: fact.requirements } : {}),
            ...(withOwner ? { owner: fact.owner } : {}),
          };
        }),
      },
    },
  };
}

export function attachInboxRequirements(
  envelope: SnapshotEnvelope,
  requirements: ReadonlyMap<string, InboxRequirements>,
): SnapshotEnvelope {
  if (!envelope.available || requirements.size === 0) return envelope;
  const waiting = envelope.snapshot.inbox.waiting_signoffs;
  if (!waiting.some((item) => requirements.has(item.issue_id))) return envelope;
  return {
    ...envelope,
    snapshot: {
      ...envelope.snapshot,
      inbox: {
        ...envelope.snapshot.inbox,
        waiting_signoffs: waiting.map((item) => {
          const requirement = requirements.get(item.issue_id);
          return requirement ? { ...item, requirements: requirement } : item;
        }),
      },
    },
  };
}

function factFields(fact: InboxIssueFact): Partial<InboxIssueFact> {
  const fields: Partial<InboxIssueFact> = {};
  if (fact.requirements !== undefined) fields.requirements = fact.requirements;
  if (fact.task_runs !== undefined) fields.task_runs = fact.task_runs;
  if (fact.latest_task_run !== undefined) fields.latest_task_run = fact.latest_task_run;
  if (fact.latest_comment !== undefined) fields.latest_comment = fact.latest_comment;
  if (fact.facts_status !== undefined) fields.facts_status = fact.facts_status;
  return fields;
}

/**
 * Attaches live Issue facts (requirements, recent task runs, latest task run,
 * latest comment and read states) to every inbox card kind, so sign-offs,
 * escalations and stuck items all explain the run process and last stop.
 * Items without a matching fact are left untouched.
 */
export function attachInboxFacts(
  envelope: SnapshotEnvelope,
  facts: ReadonlyMap<string, InboxIssueFact>,
): SnapshotEnvelope {
  if (!envelope.available || facts.size === 0) return envelope;
  const inbox = envelope.snapshot.inbox;
  const waiting = inbox.waiting_signoffs;
  const escalations = inbox.escalations;
  const stuck = inbox.stuck ?? [];
  let changed = false;
  const apply = <T extends { issue_id: string }>(item: T): T => {
    const fact = facts.get(item.issue_id);
    if (!fact) return item;
    const fields = factFields(fact);
    if (Object.keys(fields).length === 0) return item;
    changed = true;
    return { ...item, ...fields };
  };
  const nextWaiting = waiting.map(apply);
  const nextEscalations = escalations.map(apply);
  const nextStuck = stuck.map(apply);
  if (!changed) return envelope;
  return {
    ...envelope,
    snapshot: {
      ...envelope.snapshot,
      inbox: {
        ...inbox,
        waiting_signoffs: nextWaiting,
        escalations: nextEscalations,
        ...(inbox.stuck !== undefined ? { stuck: nextStuck } : {}),
      },
    },
  };
}

/**
 * Attaches the live Issue requirements, latest task-run outcome and comment to
 * stuck items so the handling card explains what the task asked for and what
 * the last agent run actually did. Missing facts leave the item untouched.
 */
export function attachStuckIssueFacts(
  envelope: SnapshotEnvelope,
  facts: ReadonlyMap<string, InboxIssueFact>,
): SnapshotEnvelope {
  if (!envelope.available || facts.size === 0) return envelope;
  const stuck = envelope.snapshot.inbox.stuck ?? [];
  const signoffs = envelope.snapshot.inbox.waiting_signoffs;
  if (stuck.length === 0 && signoffs.length === 0) return envelope;
  let changed = false;
  const nextStuck = stuck.map((item) => {
    const fact = facts.get(item.issue_id);
    if (!fact) return item;
    const fields = factFields(fact);
    if (Object.keys(fields).length === 0) return item;
    changed = true;
    return { ...item, ...fields };
  });
  // The snapshot route passes the complete live facts map here, so sign-off
  // owner facts ride along without a separate route-side enrichment step.
  const nextSignoffs = signoffs.map((item) => {
    const owner = facts.get(item.issue_id)?.owner;
    if (!owner) return item;
    changed = true;
    return { ...item, owner };
  });
  if (!changed) return envelope;
  return {
    ...envelope,
    snapshot: {
      ...envelope.snapshot,
      inbox: {
        ...envelope.snapshot.inbox,
        stuck: nextStuck,
        waiting_signoffs: nextSignoffs,
      },
    },
  };
}
