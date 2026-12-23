import { COLLAB_COPY } from "./copy";
import type { FlowConfig, ReturnFact } from "./contract";
import type { AnalysisPackage } from "./mika-analysis";
import { STAGE_VIEW_DEFS, viewOfStep, viewStepIds, type StageStepMap, type StageViewId } from "./stage-view";
import type { WorkbenchDirectory } from "./workbench-types";

/**
 * Pure projection of real platform data onto the seven visible stage product
 * areas. Sources are Issue comments, attachments, registered Docs, linked MRs
 * and the (real) Mika analysis package. Nothing is fabricated: a stage with
 * no matching records shows its expected products as 待产出.
 */

export type ProductKind =
  | "document"
  | "image"
  | "code"
  | "mr"
  | "test_report"
  | "analysis"
  | "record"
  | "attachment"
  | "other";

export type ProductSource = "doc" | "attachment" | "comment" | "mr" | "analysis" | "return";

/** Who actually submitted a product record (member/agent/squad), never the stage's handler. */
export interface ProductAuthor {
  type: "member" | "agent" | "squad" | "system" | "unknown";
  id?: string | null;
  name?: string | null;
}

export interface AuthorRef {
  type?: string | null;
  id?: string | null;
  name?: string | null;
}

function authorTypeOf(type: string | null | undefined): ProductAuthor["type"] {
  const normalized = (type ?? "").trim();
  if (
    normalized === "member" ||
    normalized === "agent" ||
    normalized === "squad" ||
    normalized === "system"
  ) {
    return normalized;
  }
  return "unknown";
}

/** Names a product author through the live workspace directory, falling back to the raw id. */
export function resolveProductAuthor(
  ref: AuthorRef | null | undefined,
  directory?: WorkbenchDirectory | null,
): ProductAuthor | null {
  if (!ref) return null;
  const id = (ref.id ?? "").trim();
  const explicitName = (ref.name ?? "").trim();
  const type = authorTypeOf(ref.type);
  if (!id && !explicitName && !(ref.type ?? "").trim()) return null;
  let name = explicitName;
  if (!name && id && directory) {
    if (type === "member") {
      name =
        directory.members.find((member) => member.id === id || member.userId === id)?.name ?? "";
    } else if (type === "agent") {
      name = directory.agents.find((agent) => agent.id === id)?.name ?? "";
    } else if (type === "squad") {
      name = directory.squads.find((squad) => squad.id === id)?.name ?? "";
    }
  }
  if (!name && id) name = id;
  return {
    type,
    ...(id ? { id } : {}),
    ...(name ? { name } : {}),
  };
}

/** Display label for a product author; empty when no author was recorded. */
export function productAuthorLabel(author: ProductAuthor | null | undefined): string {
  if (!author) return "";
  return (author.name ?? "").trim() || (author.id ?? "").trim();
}

export interface StageTask {
  id: string;
  identifier: string;
  title: string;
  status: string | null;
  /** Where the real sub-issue can be opened; null when the page has no link. */
  href?: string | null;
  /** Real creator recorded on the split child issue. */
  creator_type?: string | null;
  creator_id?: string | null;
  /** Directory-resolved creator display name, or empty when unrecorded. */
  creatorName?: string | null;
}

export interface ProductArtifactInput {
  step: string;
  title: string;
  docId?: string;
  kind?: string;
  author?: AuthorRef | null;
}

export interface ProductAttachmentInput {
  id: string;
  filename: string;
  url?: string;
  download_url?: string;
  markdown_url?: string;
  created_at?: string;
  uploader_type?: string | null;
  uploader_id?: string | null;
}

export interface ProductCommentInput {
  id: string;
  content?: string | null;
  created_at?: string;
  author_type?: string | null;
  author_id?: string | null;
}

export interface ProductPullRequestInput {
  id: string;
  number: number;
  title: string;
  state: "open" | "closed" | "merged" | "draft";
  html_url: string;
  merged_at?: string | null;
  pr_updated_at?: string;
  author?: AuthorRef | null;
}

export interface StageProduct {
  id: string;
  stageId: StageViewId;
  kind: ProductKind;
  title: string;
  taskId: string | null;
  taskLabel: string | null;
  versionOrTime: string | null;
  href: string | null;
  source: ProductSource;
  docId?: string | null;
  description?: string | null;
  meta?: string | null;
  analysis?: AnalysisPackage | null;
  /** Actual submitter of this product; absent for records without author data. */
  author?: ProductAuthor | null;
}

export interface BuildStageProductsInput {
  config: FlowConfig;
  tasks: readonly StageTask[];
  /** The dispatch records' child issue → real source step association. */
  dispatchTasks: readonly { childIssueId: string | null; sourceStep: string }[];
  artifacts: readonly ProductArtifactInput[];
  rootAttachments: readonly ProductAttachmentInput[];
  rootComments?: readonly ProductCommentInput[];
  rootPullRequests?: readonly ProductPullRequestInput[];
  taskSources: Readonly<
    Record<
      string,
      {
        attachments?: readonly ProductAttachmentInput[];
        comments?: readonly ProductCommentInput[];
        pullRequests?: readonly ProductPullRequestInput[];
      }
    >
  >;
  returns?: readonly ReturnFact[];
  analysis?: {
    pkg: AnalysisPackage;
    confirmed: boolean;
    author?: AuthorRef | null;
  } | null;
  /** Workspace directory used to resolve real member/agent/squad names. */
  directory?: WorkbenchDirectory | null;
  docHref: (docId: string) => string | null;
  taskHref: (taskId: string) => string | null;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
const CODE_EXT = /\.(diff|patch|ts|tsx|js|jsx|go|py|java|json|sql|ya?ml|sh)$/i;
const TEST_HINT = /(测试|test|测试报告|jest|vitest|junit|coverage)/i;
const NOTE_PREFIX = /^\/note(?:\s|$)/;
const CHAT_MARKERS = /workbench:chat|analysis:session|analysis:decision|collab:(?:handoff|step|accept|return|dispatch)|pipeline:(?:gate|artifact)/;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;

function trimmed(value: string | null | undefined): string {
  return (value ?? "").trim();
}

function cut(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function clockOf(iso: string | null | undefined): string | null {
  const value = trimmed(iso);
  if (!value) return null;
  return value.length >= 16 ? `${value.slice(0, 10)} ${value.slice(11, 16)}` : value;
}

export function kindOfAttachment(filename: string): ProductKind {
  if (IMAGE_EXT.test(filename)) return "image";
  if (TEST_HINT.test(filename)) return "test_report";
  if (CODE_EXT.test(filename)) return "code";
  return "attachment";
}

export function pullRequestStateLabel(state: ProductPullRequestInput["state"]): string {
  switch (state) {
    case "merged":
      return "已合并";
    case "closed":
      return "已关闭";
    case "draft":
      return "草稿";
    default:
      return "打开";
  }
}

function attachmentHref(attachment: ProductAttachmentInput): string | null {
  return trimmed(attachment.markdown_url) || trimmed(attachment.download_url) || trimmed(attachment.url) || null;
}

function prHref(pr: ProductPullRequestInput): string | null {
  return trimmed(pr.html_url) || null;
}

/** Visible, real comments only: no `/note` records, no workbench markers. */
export function productCommentText(content: string | null | undefined): string | null {
  const raw = content ?? "";
  if (NOTE_PREFIX.test(raw.trim())) return null;
  if (CHAT_MARKERS.test(raw)) return null;
  const text = raw.replace(HTML_COMMENT, "").trim();
  return text || null;
}

export function stageTaskLabel(task: StageTask): string {
  return `${task.identifier} ${task.title}`.trim();
}

export function buildStageProducts(input: BuildStageProductsInput): StageProduct[] {
  const mapping: StageStepMap = viewStepIds(input.config);
  const products: StageProduct[] = [];
  const taskById = new Map(input.tasks.map((task) => [task.id, task]));
  const taskLabelOf = (taskId: string | null): string | null => {
    if (!taskId) return null;
    const task = taskById.get(taskId);
    return task ? stageTaskLabel(task) : taskId;
  };
  const taskStage = new Map<string, StageViewId>();
  for (const dispatch of input.dispatchTasks) {
    if (!dispatch.childIssueId) continue;
    const view = viewOfStep(mapping, dispatch.sourceStep);
    if (view) taskStage.set(dispatch.childIssueId, view);
  }
  const stageOfTask = (taskId: string | null): StageViewId =>
    (taskId && taskStage.get(taskId)) || "analysis";
  const authorOf = (type?: string | null, id?: string | null): ProductAuthor | null =>
    resolveProductAuthor({ type, id }, input.directory);

  const addAttachments = (taskId: string | null, attachments: readonly ProductAttachmentInput[] | undefined) => {
    if (!attachments) return;
    const stageId = stageOfTask(taskId);
    for (const attachment of attachments) {
      const title = trimmed(attachment.filename) || attachment.id;
      products.push({
        id: `attachment:${taskId ?? "root"}:${attachment.id}`,
        stageId,
        kind: kindOfAttachment(title),
        title,
        taskId,
        taskLabel: taskLabelOf(taskId),
        versionOrTime: clockOf(attachment.created_at),
        href: attachmentHref(attachment),
        source: "attachment",
        author: authorOf(attachment.uploader_type, attachment.uploader_id),
      });
    }
  };

  const addComments = (taskId: string | null, comments: readonly ProductCommentInput[] | undefined) => {
    if (!comments) return;
    const stageId = stageOfTask(taskId);
    const visible = comments
      .map((comment) => ({ comment, text: productCommentText(comment.content) }))
      .filter((entry): entry is { comment: ProductCommentInput; text: string } => entry.text !== null)
      // Keep the most recent few records per issue so the product area stays readable.
      .slice(-5);
    for (const { comment, text } of visible) {
      const firstLine = text.split("\n").find((line) => line.trim()) ?? text;
      products.push({
        id: `comment:${taskId ?? "root"}:${comment.id}`,
        stageId,
        kind: "record",
        title: cut(firstLine.trim(), COLLAB_COPY.stage.commentTitleCut),
        taskId,
        taskLabel: taskLabelOf(taskId),
        versionOrTime: clockOf(comment.created_at),
        href: taskId ? input.taskHref(taskId) : null,
        source: "comment",
        description: cut(text, COLLAB_COPY.stage.commentPreviewCut),
        author: authorOf(comment.author_type, comment.author_id),
      });
    }
  };

  const addPullRequests = (taskId: string | null, prs: readonly ProductPullRequestInput[] | undefined) => {
    if (!prs) return;
    const baseStage = taskId ? stageOfTask(taskId) : "release";
    for (const pr of prs) {
      const product: StageProduct = {
        id: `mr:${taskId ?? "root"}:${pr.id}`,
        stageId: baseStage,
        kind: "mr",
        title: `!${pr.number} ${pr.title}`.trim(),
        taskId,
        taskLabel: taskLabelOf(taskId),
        versionOrTime: clockOf(pr.merged_at ?? pr.pr_updated_at),
        href: prHref(pr),
        source: "mr",
        meta: pullRequestStateLabel(pr.state),
        author: pr.author ? resolveProductAuthor(pr.author, input.directory) : null,
      };
      products.push(product);
      if (baseStage !== "release") {
        // 打回或者合并上线 lists every task's MR with its merge state.
        products.push({ ...product, id: `${product.id}:release`, stageId: "release" });
      }
    }
  };

  // 1. Real analysis package from Mika's chat reply (shown under 需求分析/拆分).
  if (input.analysis) {
    products.push({
      id: "analysis:package",
      stageId: "analysis",
      kind: "analysis",
      title: COLLAB_COPY.stage.analysisProductTitle,
      taskId: null,
      taskLabel: null,
      versionOrTime: null,
      href: null,
      source: "analysis",
      meta: COLLAB_COPY.stage.analysisProductMeta(input.analysis.confirmed),
      analysis: input.analysis.pkg,
      description: input.analysis.pkg.goal,
      author: input.analysis.author
        ? resolveProductAuthor(input.analysis.author, input.directory)
        : null,
    });
  }

  // 2. Registered Docs on the root issue, mapped from their real step.
  for (const artifact of input.artifacts) {
    const stageId = viewOfStep(mapping, artifact.step);
    if (!stageId) continue;
    products.push({
      id: `doc:${artifact.step}:${artifact.docId ?? artifact.title}`,
      stageId,
      kind: "document",
      title: artifact.title,
      taskId: null,
      taskLabel: null,
      versionOrTime: null,
      href: artifact.docId ? input.docHref(artifact.docId) : null,
      source: "doc",
      docId: artifact.docId ?? null,
      author: artifact.author ? resolveProductAuthor(artifact.author, input.directory) : null,
    });
  }

  // 3. Root-level real attachments, comments and linked MRs.
  addAttachments(null, input.rootAttachments);
  addComments(null, input.rootComments);
  addPullRequests(null, input.rootPullRequests);

  // 4. Each split task's real attachments, comments and linked MRs.
  for (const task of input.tasks) {
    const source = input.taskSources[task.id];
    if (!source) continue;
    addAttachments(task.id, source.attachments);
    addComments(task.id, source.comments);
    addPullRequests(task.id, source.pullRequests);
  }

  // 5. Real return records (打回记录) belong to 打回或者合并上线.
  for (const [index, entry] of (input.returns ?? []).entries()) {
    const fromTitle = stageTitleOf(mapping, entry.fromStep) ?? entry.fromStep;
    const toTitle = stageTitleOf(mapping, entry.toStep) ?? entry.toStep;
    products.push({
      id: `return:${index}:${entry.fromStep}:${entry.toStep}`,
      stageId: "release",
      kind: "record",
      title: `打回记录：${fromTitle} → ${toTitle}`,
      taskId: null,
      taskLabel: null,
      versionOrTime: null,
      href: null,
      source: "return",
      meta: entry.open ? "修改中" : "已完成",
    });
  }

  return products;
}

function stageTitleOf(mapping: StageStepMap, stepId: string): string | null {
  const viewId = viewOfStep(mapping, stepId);
  return viewId ? (STAGE_VIEW_DEFS.find((def) => def.id === viewId)?.title ?? null) : null;
}

/** Products of one stage, optionally focused on one split task. */
export function productsOfStage(
  products: readonly StageProduct[],
  stageId: StageViewId,
  taskId: string | "all" = "all",
): StageProduct[] {
  return products.filter(
    (product) => product.stageId === stageId && (taskId === "all" || product.taskId === taskId),
  );
}

/** How much of a product's description the chat card shows before folding. */
export const PRODUCT_SUMMARY_LIMIT = 80;

/**
 * The chat stream's product feed. It reads the same StageProduct rows as the
 * left ledger; the release stage's cross-stage mirrors and duplicate ids are
 * dropped so one real artifact is pushed to the conversation once.
 */
export function chatProductFeed(products: readonly StageProduct[]): StageProduct[] {
  const ids = new Set(products.map((product) => product.id));
  const seen = new Set<string>();
  const feed: StageProduct[] = [];
  for (const product of products) {
    if (product.id.endsWith(":release")) {
      const baseId = product.id.slice(0, -":release".length);
      if (ids.has(baseId)) continue;
    }
    if (seen.has(product.id)) continue;
    seen.add(product.id);
    feed.push(product);
  }
  return feed;
}

/** One-line chat card summary: a folded description, the state meta, or a fallback. */
export function productCardSummary(product: Pick<StageProduct, "description" | "meta">): string {
  const description = (product.description ?? "").trim();
  if (description) {
    return description.length > PRODUCT_SUMMARY_LIMIT
      ? `${description.slice(0, PRODUCT_SUMMARY_LIMIT)}…`
      : description;
  }
  const meta = (product.meta ?? "").trim();
  if (meta) return meta;
  return COLLAB_COPY.stage.productCard.summaryFallback;
}

/** Whether the chat product card has a full text / document body to expand. */
export function productCardHasFullText(
  product: Pick<StageProduct, "description" | "analysis" | "docId">,
): boolean {
  const description = (product.description ?? "").trim();
  if (description.length > PRODUCT_SUMMARY_LIMIT) return true;
  if (product.analysis) return true;
  return Boolean(product.docId);
}

/** Groups products by split task, preserving first-seen order; null groups tasks-less items. */
export function groupProductsByTask(
  products: readonly StageProduct[],
): { taskId: string | null; taskLabel: string | null; products: StageProduct[] }[] {
  const groups: { taskId: string | null; taskLabel: string | null; products: StageProduct[] }[] = [];
  for (const product of products) {
    let group = groups.find((candidate) => candidate.taskId === product.taskId);
    if (!group) {
      group = { taskId: product.taskId, taskLabel: product.taskLabel, products: [] };
      groups.push(group);
    }
    group.products.push(product);
  }
  return groups;
}
