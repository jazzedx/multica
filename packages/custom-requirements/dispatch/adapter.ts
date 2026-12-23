import type { CreateIssueRequest } from "@multica/core/types";
import {
  createDispatchLedger,
  dispatchIssueDescription,
  parseDispatchRecords,
  planDispatch,
  recordMarker,
  type DispatchAdapter,
  type DispatchCommand,
  type DispatchError,
  type DispatchRecord,
  type DispatchResult,
  type FlowConfig,
  type RunFacts,
  type TargetDirectory,
} from "../collab";
import { chatRoleOf } from "../collab/chat";
import { collectRunFacts } from "./facts";
import {
  isDefiniteRefusal,
  isGatewayFailure,
  type DispatchCommentLike,
  type DispatchIssueLike,
  type DispatchMemberLike,
  type MulticaDispatchGateway,
} from "./gateway";
import {
  acceptMarker,
  enterStepMarker,
  readRootMarkers,
  recordReturnMarker,
  resolveReturnMarker,
} from "./markers";
import type { SquadHandoffFact } from "./facts";

/**
 * The Multica dispatch adapter: the one place that turns a dispatch command
 * into platform writes and platform reads into run facts.
 *
 * How each target is dispatched, and why nothing else is started here:
 * - `member`: one sub-issue assigned to the person. The platform notifies the
 *   assignee when an issue is created; no run starts for a member assignee.
 * - `agent`: one sub-issue assigned to the agent. Created as `todo` the
 *   platform enqueues a run for it; created as `backlog` it only waits.
 * - `squad`: one sub-issue assigned to the squad. The platform enqueues a
 *   single run for the squad's leader and never fans out to the members.
 * Those rules are the platform's (`server/internal/service/issue_trigger.go`),
 * so the adapter sends the assignment it planned and nothing more.
 *
 * A dispatch result says only that a sub-issue exists. It never reports how
 * the work itself is going; that is what `collectFacts` reads.
 */

export interface CollabAdapterOptions {
  /** The flow configuration as it is right now; editing it dispatches nothing. */
  config: () => FlowConfig;
}

/** A dispatch whose outcome is unclear may say why, when the adapter knows. */
export type AdapterDispatchResult =
  | DispatchResult
  | Extract<DispatchResult, { status: "unknown" }> & { message?: string };

/** The seam the workbench talks to: the flow contract's `DispatchAdapter`, plus the run-state reads and records. */
export interface MulticaCollabAdapter extends DispatchAdapter {
  dispatch(command: DispatchCommand): Promise<AdapterDispatchResult>;
  /** Only reads. Settles a dispatch whose creation was never confirmed. */
  reconcile(parentIssueId: string, dispatchKey: string): Promise<DispatchResult>;
  collectFacts(rootIssueId: string): Promise<RunFacts & { handoffs: SquadHandoffFact[] }>;
  /** Records that the root issue entered a step. Entering a step is what makes its dispatches current. */
  enterStep(rootIssueId: string, stepId: string): Promise<void>;
  /** Records that a person accepted a step's work. This, not a finished run, completes a step. */
  acceptStep(rootIssueId: string, stepId: string): Promise<void>;
  recordReturn(rootIssueId: string, fromStep: string, toStep: string): Promise<void>;
  resolveReturn(rootIssueId: string, fromStep: string, toStep: string): Promise<void>;
}

const STEP_ID = /^[A-Za-z0-9_-]+$/;

const LOCK_WRITE_FAILED =
  "派发记录未能写入平台。关闭页面后请先在根 Issue 核对是否已有该子任务，再用新的 dispatch_key 派发。";

interface RootRead {
  root: DispatchIssueLike;
  comments: DispatchCommentLike[];
  children: DispatchIssueLike[];
  records: DispatchRecord[];
  byChild: Map<string, DispatchRecord>;
}

function recordKey(record: DispatchRecord): string {
  return JSON.stringify([record.parent_issue_id, record.dispatch_key]);
}

function rejected(code: DispatchError["code"], message: string, field?: string): DispatchResult {
  return { status: "rejected", error: { code, message, ...(field ? { field } : {}) } };
}

function statusOf(error: unknown): number | undefined {
  const status = isGatewayFailure(error) ? (error as { status?: unknown }).status : undefined;
  return typeof status === "number" ? status : undefined;
}

function messageOf(error: unknown): string {
  return isGatewayFailure(error) && error.message ? error.message : String(error);
}

/** A refusal the platform answered with, in the contract's vocabulary. */
function refusalError(error: unknown): DispatchError {
  const status = statusOf(error);
  const message = messageOf(error);
  if (status === 401 || status === 403) {
    return { code: "permission_denied", message: `没有权限执行该派发：${message}` };
  }
  return { code: "invalid_command", message: `平台拒绝了该派发：${message}` };
}

/**
 * A refusal while reading the platform, before anything was created. Reading is
 * not dispatching, so it is not a dispatch outcome: a permission problem is the
 * one case the contract has a code for, and everything else is raised to the
 * caller. Nothing was dispatched when it is raised.
 */
function isPermissionRefusal(error: unknown): boolean {
  const status = statusOf(error);
  return status === 401 || status === 403;
}

function readError(error: unknown): Error {
  return new Error(`平台未能完成读取，未创建子任务：${messageOf(error)}`);
}

/**
 * The platform stores a member assignee as the user id, while a handler names
 * the member row. Either id resolves to the user id; an unknown id to null.
 */
function memberUserId(handlerId: string, members: readonly DispatchMemberLike[]): string | null {
  const member = members.find((candidate) => candidate.id === handlerId || candidate.user_id === handlerId);
  return member ? member.user_id : null;
}

export function createMulticaDispatchAdapter(
  gateway: MulticaDispatchGateway,
  options: CollabAdapterOptions,
): MulticaCollabAdapter {
  /**
   * The dispatch_key ledger. It lives for as long as the adapter does, which is
   * what makes a second click a duplicate before any read can interleave; at
   * the start of every call it is rebuilt from the records the platform holds,
   * keeping only the entries the platform does not know about yet.
   */
  let ledger = createDispatchLedger();
  const parents = new Set<string>();

  function syncLedger(records: readonly DispatchRecord[]): void {
    const persisted = new Set(records.map(recordKey));
    const volatile: DispatchRecord[] = [];
    for (const parent of parents) {
      volatile.push(...ledger.list(parent).filter((record) => !persisted.has(recordKey(record))));
    }
    ledger = createDispatchLedger([...records, ...volatile]);
  }

  /** Forgets a reservation the platform definitely refused, so the key can be used again. */
  function release(parentId: string, dispatchKey: string): void {
    const kept: DispatchRecord[] = [];
    for (const parent of parents) {
      kept.push(
        ...ledger
          .list(parent)
          .filter((record) => record.dispatch_key !== dispatchKey || record.parent_issue_id !== parentId),
      );
    }
    ledger = createDispatchLedger(kept);
  }

  function readRecords(
    comments: readonly DispatchCommentLike[],
    children: readonly DispatchIssueLike[],
  ): Pick<RootRead, "records" | "byChild"> {
    const records: DispatchRecord[] = [];
    const byChild = new Map<string, DispatchRecord>();
    // A marker in a sub-issue's description is that sub-issue: created.
    for (const child of children) {
      for (const record of parseDispatchRecords([child.description ?? ""])) {
        const created = { ...record, child_issue_id: child.id, status: "created" as const };
        records.push(created);
        byChild.set(child.id, created);
      }
    }
    // A marker in a root comment is the adapter's own lock: creation unconfirmed.
    const createdKeys = new Set(records.map(recordKey));
    // A workbench-chat comment is conversation, not flow bookkeeping: a record
    // marker a person typed into a question or an answer must never lock a
    // stage as an unconfirmed dispatch. The other marker readers skip the same
    // comments by the same rule (`./markers` and
    // `server/internal/custom/workbench`), so no reader can disagree about
    // whether a dispatch is locked.
    const rootComments = comments.filter((comment) => !chatRoleOf(comment.content ?? ""));
    for (const record of parseDispatchRecords(rootComments.map((comment) => comment.content ?? ""))) {
      if (record.child_issue_id || createdKeys.has(recordKey(record))) continue;
      records.push({ ...record, child_issue_id: null, status: "unknown" });
    }
    return { records, byChild };
  }

  async function readRoot(rootIssueId: string): Promise<RootRead> {
    const [root, comments, children] = await Promise.all([
      gateway.getIssue(rootIssueId),
      gateway.listComments(rootIssueId),
      gateway.listChildren(rootIssueId),
    ]);
    return { root, comments, children, ...readRecords(comments, children) };
  }

  /**
   * Every comment the adapter writes is a note. A comment on an issue assigned
   * to an agent can start a run of that agent, so a state record starts with
   * the platform's `/note` prefix: it is stored like any comment and never
   * triggers one. Recording state is not dispatching.
   */
  async function postMarker(rootIssueId: string, marker: string, text: string): Promise<void> {
    await gateway.addComment(rootIssueId, ["/note", marker, "", text].join("\n"));
  }

  function requireStep(stepId: string): string {
    const step = options.config().steps.find((candidate) => candidate.id === stepId);
    if (!step || !STEP_ID.test(stepId)) throw new Error(`未知流程步骤：${stepId}`);
    return step.title;
  }

  async function dispatch(command: DispatchCommand): Promise<AdapterDispatchResult> {
    const parentId = command?.parent_issue_id?.trim();
    // A command without a parent is judged by the contract's own validator, against no platform state.
    if (!parentId) {
      const plan = planDispatch(command, {
        config: options.config(),
        currentStep: null,
        approvedGates: [],
        directory: { members: [], agents: [], squads: [] },
        ledger,
      });
      return plan.ok ? rejected("invalid_command", "缺少父任务", "parent_issue_id") : { status: "rejected", error: plan.error };
    }

    let read: RootRead;
    let members: DispatchMemberLike[];
    let directory: TargetDirectory;
    try {
      const [rootRead, memberList, agentList, squadList] = await Promise.all([
        readRoot(parentId),
        gateway.listMembers(),
        gateway.listAgents(),
        gateway.listSquads(),
      ]);
      read = rootRead;
      members = memberList;
      directory = { members: memberList, agents: agentList, squads: squadList };
    } catch (error) {
      if (isPermissionRefusal(error)) return rejected("permission_denied", "没有权限读取需求项，未创建子任务");
      throw readError(error);
    }

    // No await from here to the plan: a second click must find this reservation.
    syncLedger(read.records);
    const markers = readRootMarkers(read.comments);
    const plan = planDispatch(command, {
      config: options.config(),
      currentStep: markers.currentStep,
      approvedGates: markers.approvedGates,
      directory,
      ledger,
    });
    if (!plan.ok) return { status: "rejected", error: plan.error };

    const recordParent = plan.record.parent_issue_id;
    const key = plan.record.dispatch_key;
    parents.add(recordParent);
    const assigneeId =
      plan.effect.assignee.kind === "member" ? memberUserId(plan.effect.assignee.id, members) : plan.effect.assignee.id;
    if (!assigneeId) {
      release(recordParent, key);
      return rejected("invalid_target", "目标成员不在当前工作区");
    }

    const request: CreateIssueRequest = {
      title: plan.command.title,
      // The description carries the parent + dispatch_key association, so the
      // sub-issue and its record are created in one write.
      description: dispatchIssueDescription(plan.command),
      status: plan.effect.issueStatus,
      priority: read.root.priority,
      assignee_type: plan.effect.assignee.kind,
      assignee_id: assigneeId,
      parent_issue_id: recordParent,
      project_id: read.root.project_id ?? undefined,
      // Sibling order is the stage; dependencies between sub-issues are not this flow's concern.
      stage: plan.command.stage,
    };

    try {
      const issue = await gateway.createIssue(request);
      return { status: "created", record: ledger.settle(recordParent, key, "created", issue.id) };
    } catch (error) {
      if (isDefiniteRefusal(error)) {
        release(recordParent, key);
        return { status: "rejected", error: refusalError(error) };
      }
      return settleUnconfirmed(plan.record, request);
    }
  }

  /**
   * The create call gave no usable answer. Read first: a lost answer often
   * still created the sub-issue. Only when the platform holds none is the key
   * locked, so the same intent is never created twice.
   */
  async function settleUnconfirmed(record: DispatchRecord, request: CreateIssueRequest): Promise<AdapterDispatchResult> {
    const parentId = record.parent_issue_id;
    const key = record.dispatch_key;
    let childId: string | undefined;
    try {
      const { byChild } = readRecords([], await gateway.listChildren(parentId));
      childId = [...byChild.values()].find((candidate) => candidate.dispatch_key === key)?.child_issue_id ?? undefined;
    } catch {
      // Unreadable counts as not found: the key stays locked either way.
    }
    if (childId) {
      return { status: "created", record: ledger.settle(parentId, key, "created", childId) };
    }

    let message: string | undefined;
    try {
      await postMarker(
        parentId,
        recordMarker({ ...record, child_issue_id: null }),
        `派发「${request.title}」的创建结果未确认，已锁定该派发。请先对账，不要重复创建。`,
      );
    } catch {
      message = LOCK_WRITE_FAILED;
    }
    return { status: "unknown", record: ledger.settle(parentId, key, "unknown"), ...(message ? { message } : {}) };
  }

  async function reconcile(parentIssueId: string, dispatchKey: string): Promise<DispatchResult> {
    let read: RootRead;
    try {
      read = await readRoot(parentIssueId);
    } catch (error) {
      if (isPermissionRefusal(error)) return rejected("permission_denied", "没有权限读取需求项，未对账");
      throw readError(error);
    }
    syncLedger(read.records);
    const record =
      read.records.find((candidate) => candidate.dispatch_key === dispatchKey) ?? ledger.lookup(parentIssueId, dispatchKey);
    if (!record) {
      return rejected("invalid_command", `dispatch_key「${dispatchKey}」没有待对账的派发记录`, "dispatch_key");
    }
    if (record.child_issue_id) {
      return { status: "created", record: ledger.lookup(parentIssueId, dispatchKey) ?? record };
    }
    return { status: "unknown", record: ledger.settle(parentIssueId, dispatchKey, "unknown") };
  }

  async function collectFacts(rootIssueId: string): Promise<RunFacts & { handoffs: SquadHandoffFact[] }> {
    const [comments, children, squads] = await Promise.all([
      gateway.listComments(rootIssueId),
      gateway.listChildren(rootIssueId),
      gateway.listSquads(),
    ]);
    const { records, byChild } = readRecords(comments, children);
    syncLedger(records);
    const runs = await Promise.all(children.map((child) => gateway.listRuns(child.id)));
    const runList = Object.fromEntries(children.map((child, index) => [child.id, runs[index] ?? []]));
    return collectRunFacts({ comments, children, runs: runList, squads, recordOf: (child) => byChild.get(child.id) });
  }

  async function enterStep(rootIssueId: string, stepId: string): Promise<void> {
    await postMarker(rootIssueId, enterStepMarker(stepId), `流程进入步骤「${requireStep(stepId)}」。`);
  }

  async function acceptStep(rootIssueId: string, stepId: string): Promise<void> {
    await postMarker(rootIssueId, acceptMarker(stepId), `步骤「${requireStep(stepId)}」的业务结果已由人工验收。`);
  }

  async function recordReturn(rootIssueId: string, fromStep: string, toStep: string): Promise<void> {
    const from = requireStep(fromStep);
    const to = requireStep(toStep);
    if (fromStep === toStep) throw new Error("退回的目标步骤不能是当前步骤");
    await postMarker(rootIssueId, recordReturnMarker(fromStep, toStep), `步骤「${from}」的成果被退回到「${to}」修改。`);
  }

  async function resolveReturn(rootIssueId: string, fromStep: string, toStep: string): Promise<void> {
    requireStep(fromStep);
    const to = requireStep(toStep);
    await postMarker(rootIssueId, resolveReturnMarker(fromStep, toStep), `退回到「${to}」的修改已完成。`);
  }

  return { dispatch, reconcile, collectFacts, enterStep, acceptStep, recordReturn, resolveReturn };
}
