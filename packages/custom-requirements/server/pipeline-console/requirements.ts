import type {
  InboxRequirementClause,
  InboxRequirements,
  SnapshotEnvelope,
} from "../../pipeline-console/model";

const HEADING_PATTERN = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const MAX_REQUIREMENT_ISSUES = 8;
const DEFAULT_TIMEOUT_MS = 5000;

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
}

async function fetchOptionalJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<unknown | null> {
  try {
    const res = await fetchImpl(url, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export interface InboxIssueFact {
  status: string;
  requirements?: InboxRequirements;
}

/**
 * Loads the live Issue status plus description and dispatch comments for
 * pending sign-offs. The console uses the status to reflect a write-back
 * immediately instead of waiting for the control loop to sync the state
 * branch. Failures return no entry and never fail the snapshot request.
 */
export async function fetchInboxIssueFacts(
  options: FetchInboxRequirementsOptions,
): Promise<Map<string, InboxIssueFact>> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBase = options.apiBase.replace(/\/+$/, "");
  const headers = options.headers ?? {};
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const issueIds = new Set<string>();
  for (const issue of options.issues) {
    if (!issue.issueId || issueIds.has(issue.issueId) || issueIds.size >= MAX_REQUIREMENT_ISSUES) continue;
    issueIds.add(issue.issueId);
  }

  const entries = await Promise.all(
    [...issueIds].map(async (issueId) => {
      const encoded = encodeURIComponent(issueId);
      const [issueRaw, commentsRaw] = await Promise.all([
        fetchOptionalJson(fetchImpl, `${apiBase}/api/issues/${encoded}`, headers, timeoutMs),
        fetchOptionalJson(fetchImpl, `${apiBase}/api/issues/${encoded}/comments`, headers, timeoutMs),
      ]);
      const issueRecord = isRecord(issueRaw)
        ? isRecord(issueRaw.issue)
          ? issueRaw.issue
          : issueRaw
        : null;
      if (!issueRecord) return null;
      const status = typeof issueRecord.status === "string" ? issueRecord.status : "";
      const description = typeof issueRecord.description === "string" ? issueRecord.description : "";
      const comments = Array.isArray(commentsRaw)
        ? commentsRaw
        : isRecord(commentsRaw) && Array.isArray(commentsRaw.comments)
          ? commentsRaw.comments
          : [];
      const parsed = parseIssueRequirements({ description, comments });
      if (!status && !parsed) return null;
      return [issueId, { status, ...(parsed ? { requirements: parsed } : {}) }] as const;
    }),
  );

  const result = new Map<string, InboxIssueFact>();
  for (const entry of entries) {
    if (entry) result.set(entry[0], entry[1]);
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
