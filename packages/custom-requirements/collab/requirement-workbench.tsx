"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useWorkspaceId } from "@multica/core/hooks";
import { docDetailOptions, useUpdateDoc } from "@multica/core/docs";
import { issueStatusListOptions } from "@multica/core/issue-statuses";
import { issueWorkflowKeys, issueWorkflowListOptions } from "@multica/core/issue-workflows";
import {
  childIssuesOptions,
  issueDetailOptions,
  issueTimelineOptions,
  useCreateComment,
  useUpdateIssue,
} from "@multica/core/issues";
import { agentListOptions, memberListOptions, squadListOptions } from "@multica/core/workspace/queries";
import { isMikaAgent } from "@multica/core/onboarding";
import { projectDetailOptions, projectMembersOptions } from "@multica/core/projects/queries";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import type { TimelineEntry } from "@multica/core/types";
import { AlertCircle, Loader2 } from "@multica/ui/icons";
import { firstDocMention } from "../model";
import { createMulticaDispatchAdapter, createCoreApiGateway, type MulticaCollabAdapter } from "../dispatch";
import { askWorkbenchAssistant } from "./assistant";
import { COLLAB_COPY } from "./copy";
import { gateReturnCommand, resolveGatekeeper, returnRounds, type Gatekeeper } from "./materials";
import type { FlowConfig, HandlerRef, RunFacts } from "./contract";
import type { StepMaterial, WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";
import { errorText, gateApprovalComment, runWorkbenchEffect, withAssistantAgent } from "./workbench-effects";
import { useAssistantAgent } from "../cockpit/assistant-picker";
import { projectCollabGraph } from "./projection";
import { researchBriefFromDescription, type ResearchBrief } from "./research-brief";
import { analysisBriefFromSources } from "./analysis-brief";
import { scopeArtifacts } from "./scope";
import { chatMessages } from "./comments";
import { adoptCommentToIssue, adoptCommentToPrd } from "../cockpit/requirement-writeback";
import type { AnalysisWriteBackRequest } from "./analysis";
import {
  collabSetupFromWorkflow,
  findCollabWorkflow,
  isPermissionDenied,
  workflowHandlerPatch,
  workflowPosition,
} from "./workflow";
import type { SquadHandoffFact } from "../dispatch/facts";
import { stepsInOrder } from "./config";
import {
  createHandoffController,
  fixedHandoffTarget,
  handoffBlockerReason,
  handoffDispatchKey,
  hasHandoffMarker,
  issueShowsHandoff,
} from "./handoff";
import {
  analysisConfirmStorageKey,
  defaultStorage,
  readStoredValue,
  writeStoredValue,
} from "./mika-chat";
import { MikaWorkbench, type MikaHandoffModel, type MikaReviewModel, type MikaStageProductModel } from "./mika-workbench";
import { useMikaChat, type MikaAgentRef } from "./use-mika-chat";
import { primaryActionFor } from "./workbench-actions";
import { STAGE_VIEW_DEFS, returnTargetStepId, viewOfStep, viewStepIds, type StageViewId } from "./stage-view";
import {
  buildStageProducts,
  resolveProductAuthor,
  type ProductAuthor,
  type ProductPullRequestInput,
  type StageTask,
} from "./stage-products";
import {
  initialWorkbenchState,
  workbenchReducer,
  type FlowPosition,
  type WorkbenchAction,
  type WorkbenchEffect,
} from "./workbench-state";

interface SquadMemberRow {
  member_type: "member" | "agent";
  member_id: string;
  role: string;
}

interface ChildIssueRow {
  id: string;
  identifier: string;
  title: string;
  status: string | null;
  creator_type?: string | null;
  creator_id?: string | null;
}

/** What a person reads of a comment: its text, without the machine markers. */
const NO_HANDOFFS: readonly SquadHandoffFact[] = [];

const EMPTY_FACTS: RunFacts = {
  currentStep: null,
  approvedGates: [],
  acceptedSteps: [],
  tasks: [],
  returns: [],
  artifacts: [],
};

/** The workflow's squad handlers, before the roster is known. */
function workflowSquadIds(workflow: { steps: { handler: { type: string; id?: string } }[] } | null): string[] {
  if (!workflow) return [];
  const ids = workflow.steps
    .filter((step) => step.handler.type === "squad" && step.handler.id)
    .map((step) => step.handler.id!);
  return [...new Set(ids)];
}

export interface RequirementWorkbenchProps {
  issueId: string;
}

/**
 * The collaboration workbench for one requirement issue. The chain comes from
 * the nine-station workflow the workspace was seeded with, and every actor from
 * the workspace's real agents, people and Squads: when that workflow is
 * missing, the page says so instead of drawing a flow of its own.
 */
export function RequirementWorkbench({ issueId }: RequirementWorkbenchProps) {
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const issue = useQuery(issueDetailOptions(wsId, issueId));
  const timeline = useQuery(issueTimelineOptions(issueId));
  const children = useQuery(childIssuesOptions(wsId, issueId));
  const agents = useQuery(agentListOptions(wsId));
  const members = useQuery(memberListOptions(wsId));
  const squads = useQuery(squadListOptions(wsId));
  const statuses = useQuery(issueStatusListOptions(wsId));
  const workflows = useQuery(issueWorkflowListOptions(wsId));
  // The root issue's project names the gatekeeper: its lead, else its creator,
  // else one of its members. Both reads are skipped when the issue has none.
  const projectId = issue.data?.project_id ?? null;
  const project = useQuery({ ...projectDetailOptions(wsId, projectId ?? ""), enabled: Boolean(projectId) });
  const projectMembers = useQuery({
    ...projectMembersOptions(wsId, projectId ?? ""),
    enabled: Boolean(projectId),
  });
  const createComment = useCreateComment(issueId);
  // The workspace's built-in Mika is the agent the page's chat session runs
  // with; archived or absent Mika is reported honestly by the chat surface.
  const rawMika = useMemo(() => (agents.data ?? []).find(isMikaAgent), [agents.data]);
  const mikaAgent = useMemo<MikaAgentRef | null>(
    () => (rawMika ? { id: rawMika.id, archived: Boolean(rawMika.archived_at) } : null),
    [rawMika],
  );
  // The member list only names people; a workspace that does not return it
  // still gets a workbench, with agents and squads resolved by id.
  const memberRows = useMemo(() => members.data ?? (members.error ? [] : undefined), [members.data, members.error]);

  const workflow = useMemo(
    () => (workflows.data ? findCollabWorkflow(workflows.data, issue.data?.project_id) : null),
    [workflows.data, issue.data?.project_id],
  );

  const directory = useMemo<WorkbenchDirectory>(
    () => ({
      agents: (agents.data ?? [])
        .filter((agent) => !agent.archived_at)
        .map((agent) => ({ id: agent.id, name: agent.name, system_key: agent.system_key })),
      members: (memberRows ?? []).map((member) => ({
        id: member.id,
        name: member.name,
        userId: member.user_id,
      })),
      squads: (squads.data ?? [])
        .filter((squad) => !squad.archived_at)
        .map((squad) => ({
          id: squad.id,
          name: squad.name,
          leaderId: squad.leader_id,
          members: (squad.member_preview ?? []).map((member) => ({
            kind: member.member_type,
            id: member.member_id,
            role: member.role,
          })),
        })),
    }),
    [agents.data, memberRows, squads.data],
  );

  // The list endpoint carries only a member preview; the full roster is read
  // for each squad the workflow's chain hands work to.
  const rosterIds = useMemo(() => workflowSquadIds(workflow), [workflow]);
  const rosters = useQuery({
    queryKey: ["workspaces", "collab", "squad-members", rosterIds] as const,
    queryFn: async () => {
      const entries = await Promise.all(
        rosterIds.map(async (squadId) => [squadId, await api.listSquadMembers(squadId)] as const),
      );
      return Object.fromEntries(entries) as Record<string, SquadMemberRow[]>;
    },
    enabled: rosterIds.length > 0,
  });
  const fullDirectory = useMemo<WorkbenchDirectory>(() => {
    const roster = rosters.data;
    if (!roster) return directory;
    return {
      ...directory,
      squads: directory.squads.map((squad) => {
        const rows = roster[squad.id];
        return rows
          ? { ...squad, members: rows.map((row) => ({ kind: row.member_type, id: row.member_id, role: row.role })) }
          : squad;
      }),
    };
  }, [directory, rosters.data]);

  const gatekeeper = useMemo<Gatekeeper | null>(
    () =>
      resolveGatekeeper({
        project: project.data ?? null,
        projectMemberUserIds: (projectMembers.data?.members ?? []).map((member) => member.user_id),
        members: directory.members,
      }),
    [project.data, projectMembers.data, directory.members],
  );

  const statusNames = useMemo(
    () => Object.fromEntries((statuses.data ?? []).map((entry) => [entry.key, entry.name])),
    [statuses.data],
  );
  // The workflow's member handlers list the requester by user id.
  const requesterUserId = issue.data?.creator_type === "member" ? issue.data.creator_id : null;
  const setup = useMemo(
    () =>
      workflow
        ? collabSetupFromWorkflow({
            workflow,
            statusNames,
            directory: fullDirectory,
            requesterUserId,
          })
        : null,
    [workflow, statusNames, fullDirectory, requesterUserId],
  );

  const failed = issue.error ?? timeline.error ?? children.error ?? statuses.error ?? workflows.error;
  const research = useMemo(() => researchBriefFromDescription(issue.data?.description), [issue.data?.description]);
  if (failed) {
    return (
      <p className="flex items-center gap-2 p-6 text-label text-destructive" role="alert">
        <AlertCircle className="size-4 shrink-0" />
        {isPermissionDenied(failed) ? COLLAB_COPY.load.forbidden : COLLAB_COPY.load.failed}
        {isPermissionDenied(failed) ? null : errorText(failed)}
      </p>
    );
  }
  if (!issue.data || !agents.data || !squads.data || !memberRows || !statuses.data || !workflows.data) {
    return (
      <p className="flex items-center gap-2 p-6 text-label text-muted-foreground" role="status">
        <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
        {COLLAB_COPY.load.loading}
      </p>
    );
  }

  const briefDoc = firstDocMention(issue.data.description);
  const brief = briefDoc ? { id: briefDoc.id, title: briefDoc.title, href: paths.docDetail(briefDoc.id) } : null;
  const statusCategory = statuses.data.find((entry) => entry.key === issue.data.status)?.category ?? null;
  const canStart = statusCategory !== "done" && statusCategory !== "closed";

  if (!workflow || !setup) {
    return (
      <div className="flex w-full flex-col gap-2 p-6">
        <p className="flex items-center gap-2 text-label text-destructive" role="alert">
          <AlertCircle className="size-4 shrink-0" />
          {COLLAB_COPY.workflow.missing}
        </p>
        <p className="text-label text-muted-foreground">{COLLAB_COPY.workflow.missingHint}</p>
      </div>
    );
  }

  if (setup.config.steps.length === 0) {
    return (
      <p className="flex items-center gap-2 p-6 text-label text-destructive" role="alert">
        <AlertCircle className="size-4 shrink-0" />
        {COLLAB_COPY.workflow.noSteps}
        {COLLAB_COPY.separator}
        {workflow.name}
      </p>
    );
  }

  return (
    <WorkbenchSession
      key={issueId}
      wsId={wsId}
      issueId={issueId}
      issueKey={issue.data.identifier}
      requirementTitle={issue.data.title}
      issueStatus={issue.data.status}
      issueAssigneeType={issue.data.assignee_type}
      issueAssigneeId={issue.data.assignee_id}
      projectId={issue.data.project_id}
      mikaAgent={mikaAgent}
      mikaName={rawMika?.name ?? null}
      agentsLoaded={agents.isSuccess}
      workflowId={setup.workflowId}
      workflowName={workflow.name}
      instructions={setup.instructions}
      config={setup.config}
      squad={setup.squad}
      setupIssues={setup.issues}
      directory={fullDirectory}
      gatekeeper={gatekeeper}
      canStart={canStart}
      timeline={timeline.data ?? []}
      childIssues={children.data ?? []}
      brief={brief}
      research={research}
      description={issue.data.description ?? ""}
      docHref={paths.docDetail}
      issueHref={(child: ChildIssueRow) => paths.issueDetail(issueRouteRef(child))}
      post={createComment.mutateAsync}
    />
  );
}

interface SessionProps {
  wsId: string;
  issueId: string;
  issueKey: string;
  requirementTitle: string;
  issueStatus: string | null;
  issueAssigneeType: string | null;
  issueAssigneeId: string | null;
  projectId: string | null;
  mikaAgent: MikaAgentRef | null;
  mikaName: string | null;
  agentsLoaded: boolean;
  workflowId: string;
  workflowName: string;
  instructions: Readonly<Record<string, string>>;
  config: FlowConfig;
  squad: ReturnType<typeof collabSetupFromWorkflow>["squad"];
  setupIssues: readonly string[];
  directory: WorkbenchDirectory;
  gatekeeper: Gatekeeper | null;
  canStart: boolean;
  timeline: readonly TimelineEntry[];
  childIssues: readonly ChildIssueRow[];
  brief: { id: string; title: string; href: string } | null;
  research: ResearchBrief;
  /** Root requirement body, the fallback source for the analysis spec. */
  description: string;
  docHref: (id: string) => string;
  issueHref: (child: ChildIssueRow) => string;
  post: (input: { content: string; attachmentIds?: string[] }) => Promise<unknown>;
}

type Send = (action: WorkbenchAction) => void;

/** One mounted session: its state, the adapter it dispatches through and the effects it runs. */
function WorkbenchSession({
  wsId,
  issueId,
  issueKey,
  requirementTitle,
  issueStatus,
  issueAssigneeType,
  issueAssigneeId,
  projectId,
  mikaAgent,
  mikaName,
  agentsLoaded,
  workflowId,
  workflowName,
  instructions,
  config,
  squad,
  setupIssues,
  directory,
  gatekeeper,
  canStart,
  timeline,
  childIssues,
  brief,
  research,
  description,
  docHref,
  issueHref,
  post,
}: SessionProps) {
  const qc = useQueryClient();
  const initialPosition = useMemo<FlowPosition | undefined>(() => {
    const fromStatus = workflowPosition(config, issueStatus);
    return fromStatus ? { currentStep: fromStatus.currentStep, approvedGates: [...fromStatus.approvedGates] } : undefined;
  }, [config, issueStatus]);
  const [state, setState] = useState(() =>
    initialWorkbenchState({
      config,
      position: initialPosition,
      rootIssueId: issueId,
      rootIssueKey: issueKey,
      briefTitle: brief?.title ?? null,
      briefDocId: brief?.id ?? null,
    }),
  );
  // The latest state and facts are read outside React's render cycle, so two
  // actions in quick succession (a double click) reduce one after the other.
  const latest = useRef(state);
  latest.current = state;
  const autoFollow = useRef(true);
  const autoSelecting = useRef(false);
  const autoPicked = useRef<string | null>(initialPosition?.currentStep ?? null);
  const configRef = useRef(state.config);
  configRef.current = state.config;
  const positionRef = useRef<FlowPosition>({ currentStep: null, approvedGates: [] });
  const instructionsRef = useRef(instructions);
  instructionsRef.current = instructions;

  // The lower half of the page is Mika's real chat session for this
  // requirement: the session id is remembered per requirement and every
  // message is stored by the platform, so reloading keeps the history.
  const storageRef = useRef(defaultStorage());
  const storage = storageRef.current;
  const chat = useMikaChat({
    wsId,
    issueId,
    agent: mikaAgent,
    agentsLoaded,
    context: {
      identifier: issueKey,
      title: requirementTitle,
      description,
      projectId,
      stages: stepsInOrder(state.config).map((step) => ({ title: step.title })),
    },
    storage,
  });

  // Real product sources for the seven-stage product areas: linked MRs,
  // comments and attachments on the root issue and every split task issue.
  const childIdKey = childIssues.map((child) => child.id).join(",");
  const productSourceQuery = useQuery({
    queryKey: ["workspaces", "collab", "stage-products", wsId, issueId, childIdKey] as const,
    queryFn: async () => {
      const ids = [issueId, ...childIssues.map((child) => child.id)];
      const [prLists, commentLists, attachmentLists] = await Promise.all([
        Promise.all(ids.map(async (id) => [id, await api.listIssuePullRequests(id)] as const)),
        Promise.all(ids.map(async (id) => [id, await api.listComments(id)] as const)),
        Promise.all(ids.map(async (id) => [id, await api.listAttachments(id)] as const)),
      ]);
      return {
        pullRequests: Object.fromEntries(
          prLists.map(([id, response]) => [
            id,
            (response.pull_requests ?? []).map((pr) => ({
              id: pr.id,
              number: pr.number,
              title: pr.title,
              state: pr.state,
              html_url: pr.html_url,
              merged_at: pr.merged_at ?? null,
              pr_updated_at: pr.pr_updated_at ?? undefined,
            })),
          ]),
        ) as Record<string, ProductPullRequestInput[]>,
        comments: Object.fromEntries(
          commentLists.map(([id, list]) => [
            id,
            list.map((comment) => ({
              id: comment.id,
              content: comment.content ?? "",
              created_at: comment.created_at,
              author_type: comment.author_type,
              author_id: comment.author_id,
            })),
          ]),
        ) as Record<
          string,
          { id: string; content?: string | null; created_at?: string; author_type?: string; author_id?: string }[]
        >,
        attachments: Object.fromEntries(
          attachmentLists.map(([id, list]) => [
            id,
            list.map((attachment) => ({
              id: attachment.id,
              filename: attachment.filename,
              url: attachment.url,
              download_url: attachment.download_url,
              markdown_url: attachment.markdown_url,
              created_at: attachment.created_at,
              uploader_type: attachment.uploader_type,
              uploader_id: attachment.uploader_id,
            })),
          ]),
        ) as Record<
          string,
          {
            id: string;
            filename: string;
            url?: string;
            download_url?: string;
            markdown_url?: string;
            created_at?: string;
            uploader_type?: string;
            uploader_id?: string;
          }[]
        >,
      };
    },
    retry: false,
  });

  const adapter = useMemo<MulticaCollabAdapter>(
    () => createMulticaDispatchAdapter(createCoreApiGateway(api, wsId), { config: () => configRef.current }),
    [wsId],
  );
  const [factsTick, setFactsTick] = useState(0);
  const facts = useQuery({
    queryKey: ["workspaces", "collab", "facts", wsId, issueId, factsTick] as const,
    queryFn: () => adapter.collectFacts(issueId),
  });
  const refreshFacts = useCallback(() => setFactsTick((tick) => tick + 1), []);
  // Files on the root requirement issue are the inputs every step receives.
  const attachments = useQuery({
    queryKey: ["workspaces", "collab", "materials", wsId, issueId] as const,
    queryFn: () => api.listAttachments(issueId),
  });
  const materials = useMemo<StepMaterial[]>(
    () =>
      (attachments.data ?? []).map((attachment) => ({
        id: attachment.id,
        title: attachment.filename,
        href: attachment.markdown_url || attachment.download_url || attachment.url,
      })),
    [attachments.data],
  );

  const linkOf = useMemo(() => {
    const byId = new Map(childIssues.map((child) => [child.id, child]));
    return (childId: string | null) => {
      const child = childId ? byId.get(childId) : undefined;
      return child ? { identifier: child.identifier, href: issueHref(child) } : undefined;
    };
  }, [childIssues, issueHref]);

  // The root issue's own status is where the flow stands when it is one of the
  // workflow's columns; markers only speak for statuses outside the flow. A
  // gate the workflow does not model as a column (the scope gate) is approved
  // only by its marker, so marker approvals are merged in, never dropped.
  const position = useMemo<FlowPosition>(() => {
    const collected = facts.data;
    const fromStatus = workflowPosition(state.config, issueStatus);
    const marked = collected?.approvedGates ?? [];
    if (fromStatus) {
      const approvedGates = [...fromStatus.approvedGates];
      for (const gate of marked) if (!approvedGates.includes(gate)) approvedGates.push(gate);
      return { currentStep: fromStatus.currentStep, approvedGates };
    }
    return {
      currentStep: collected?.currentStep ?? null,
      approvedGates: [...marked],
    };
  }, [state.config, issueStatus, facts.data]);

  const snapshot = useMemo<WorkbenchSnapshot>(() => {
    const collected = facts.data ?? { ...EMPTY_FACTS, handoffs: NO_HANDOFFS };
    const taskLinks: Record<string, { identifier: string; href: string }> = {};
    for (const task of collected.tasks) {
      const link = linkOf(task.record.child_issue_id);
      if (link) taskLinks[task.record.dispatch_key] = link;
    }
    return {
      config: state.config,
      squad,
      squadLeaders: Object.fromEntries(directory.squads.map((squad) => [squad.id, squad.leaderId])),
      facts: {
        currentStep: position.currentStep,
        approvedGates: position.approvedGates,
        acceptedSteps: collected.acceptedSteps,
        tasks: collected.tasks,
        returns: collected.returns,
        artifacts: collected.artifacts,
      },
      handoffs: collected.handoffs,
      taskLinks,
      docHref: (docId?: string) => (docId ? docHref(docId) : null),
    };
  }, [state.config, squad, directory, facts.data, linkOf, docHref, position]);
  const artifactDocIdKey = [
    ...new Set(
      snapshot.facts.artifacts
        .map((artifact) => artifact.docId)
        .filter((docId): docId is string => Boolean(docId)),
    ),
  ].join(",");
  const docAuthorQuery = useQuery({
    queryKey: ["workspaces", "collab", "doc-authors", wsId, artifactDocIdKey] as const,
    queryFn: async () => {
      const docIds = artifactDocIdKey.split(",").filter(Boolean);
      const entries = await Promise.all(
        docIds.map(async (docId) => {
          const versions = await api.listDocVersions(docId).catch(() => []);
          const latest = [...versions].sort((left, right) => right.number - left.number)[0];
          return [
            docId,
            latest ? { type: latest.authorType, id: latest.authorId } : null,
          ] as const;
        }),
      );
      return Object.fromEntries(entries) as Record<
        string,
        { type?: string | null; id?: string | null } | null
      >;
    },
    enabled: Boolean(artifactDocIdKey),
    retry: false,
  });
  const graph = useMemo(() => projectCollabGraph(snapshot), [snapshot]);
  const messages = useMemo(() => chatMessages(timeline), [timeline]);

  // The analysis station parses its spec from the registered PRD document
  // first and falls back to the requirement body; the PRD's doc id comes from
  // the same scope-artifact report the gate checks, not from a guessed mention.
  const prdArtifact = useMemo(
    () => scopeArtifacts(state.config, snapshot.facts.artifacts).current.prd ?? null,
    [state.config, snapshot.facts.artifacts],
  );
  const prdDocId = prdArtifact?.docId ?? "";
  const prdDoc = useQuery({
    ...docDetailOptions(wsId, prdDocId),
    enabled: Boolean(prdDocId),
  });
  const analysis = useMemo(
    () => analysisBriefFromSources({ prdContent: prdDoc.data?.content, issueDescription: description }),
    [prdDoc.data?.content, description],
  );
  const prdHref = prdDocId ? docHref(prdDocId) : null;
  const prd =
    prdArtifact && prdDocId && prdHref
      ? { id: prdDocId, title: prdDoc.data?.title || prdArtifact.title, href: prdHref }
      : null;
  const uedArtifact = useMemo(() => {
    const report = scopeArtifacts(state.config, snapshot.facts.artifacts);
    return report.current.ued ?? null;
  }, [state.config, snapshot.facts.artifacts]);
  const uedDocId = uedArtifact?.docId ?? "";
  const uedDoc = useQuery({
    ...docDetailOptions(wsId, uedDocId),
    enabled: Boolean(uedDocId),
  });
  const uedHref = uedDocId ? docHref(uedDocId) : null;
  const ued =
    uedArtifact && uedDocId && uedHref
      ? { id: uedDocId, title: uedDoc.data?.title || uedArtifact.title, href: uedHref }
      : null;
  const updateIssue = useUpdateIssue();
  const updateDoc = useUpdateDoc();
  const adoptComment = useCallback(
    async ({ content, target }: AnalysisWriteBackRequest) => {
      if (target === "prd" || target === "ued") {
        const docId = target === "prd" ? prdDocId : uedDocId;
        if (!docId) {
          throw new Error(target === "prd" ? COLLAB_COPY.analysis.adoptNoPrd : COLLAB_COPY.analysis.adoptNoUed);
        }
        return adoptCommentToPrd(docId, content, {
          getDoc: (id) => api.getDoc(id),
          updateDoc: (id, data) => updateDoc.mutateAsync({ id, ...data }),
        });
      }
      return adoptCommentToIssue(issueId, content, {
        getIssue: (id) => api.getIssue(id),
        updateIssue: (id, data) => updateIssue.mutateAsync({ id, ...data }),
      });
    },
    [issueId, prdDocId, uedDocId, updateDoc, updateIssue],
  );

  // --- Mika analysis confirmation and the single fixed-squad handoff ---
  // Confirmation is per analysis content: a revised package has a different
  // fingerprint and needs a fresh confirmation before anything is dispatched.
  const [confirmedFingerprint, setConfirmedFingerprint] = useState<string | null>(() =>
    readStoredValue(storage, analysisConfirmStorageKey(wsId, issueId)),
  );
  const analysisFinding = chat.analysis;
  const analysisConfirmed =
    analysisFinding !== null && confirmedFingerprint === analysisFinding.fingerprint;
  const confirmAnalysis = useCallback(() => {
    if (!analysisFinding) return;
    setConfirmedFingerprint(analysisFinding.fingerprint);
    writeStoredValue(storage, analysisConfirmStorageKey(wsId, issueId), analysisFinding.fingerprint);
  }, [analysisFinding, issueId, storage, wsId]);

  const handoffKey = handoffDispatchKey(issueId);
  const targetLookup = useMemo(
    () => fixedHandoffTarget(state.config, directory),
    [state.config, directory],
  );
  const handoffComments = useQuery({
    queryKey: ["workspaces", "collab", "handoff-comments", wsId, issueId] as const,
    queryFn: () => api.listComments(issueId),
  });
  const [handedOffLocally, setHandedOffLocally] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const [handoffWarning, setHandoffWarning] = useState<string | null>(null);
  const handoffBusyRef = useRef(false);
  const updateIssueRef = useRef(updateIssue.mutateAsync);
  updateIssueRef.current = updateIssue.mutateAsync;
  const postRef = useRef(post);
  postRef.current = post;
  // The controller keeps the in-flight handoff and completed keys for the
  // whole mounted session, so a double click shares one call and never sends
  // a second assignment.
  const handoffControllerRef = useRef<ReturnType<typeof createHandoffController> | null>(null);
  if (!handoffControllerRef.current) {
    handoffControllerRef.current = createHandoffController({
      listComments: () => api.listComments(issueId),
      updateIssue: (patch) => updateIssueRef.current({ id: issueId, ...patch }),
      addComment: (content) => postRef.current({ content }),
    });
  }
  const target = targetLookup.target;
  const platformHandedOff =
    hasHandoffMarker(handoffComments.data ?? [], handoffKey) ||
    issueShowsHandoff(
      { status: issueStatus, assignee_type: issueAssigneeType, assignee_id: issueAssigneeId },
      target,
    );
  const handedOff = handedOffLocally || platformHandedOff;

  // Refs mirror the latest analysis/confirmation/handoff state so the click
  // handler reads one consistent snapshot without re-creating the callback.
  const analysisRef = useRef(analysisFinding);
  analysisRef.current = analysisFinding;
  const confirmedRef = useRef(analysisConfirmed);
  confirmedRef.current = analysisConfirmed;
  const handedOffRef = useRef(handedOff);
  handedOffRef.current = handedOff;
  const targetRef = useRef(target);
  targetRef.current = target;
  const problemRef = useRef(targetLookup.problem);
  problemRef.current = targetLookup.problem;

  const onHandoff = useCallback(async () => {
    if (handoffBusyRef.current) return;
    const finding = analysisRef.current;
    const targetNow = targetRef.current;
    const blocker = handedOffRef.current
      ? null
      : handoffBlockerReason({
          analysis: finding?.pkg ?? null,
          confirmed: confirmedRef.current,
          target: targetNow,
          problem: problemRef.current,
          busy: false,
        });
    if (blocker || !finding || !targetNow) return;
    handoffBusyRef.current = true;
    setHandoffBusy(true);
    setHandoffError(null);
    setHandoffWarning(null);
    try {
      const outcome = await handoffControllerRef.current!.handoff({
        issueId,
        analysis: finding.pkg,
        confirmed: confirmedRef.current,
        target: targetNow,
        problem: problemRef.current,
      });
      if (outcome.status === "done" || outcome.status === "already") {
        setHandedOffLocally(true);
        if (outcome.status === "done") {
          if (outcome.recordFailed) setHandoffWarning(outcome.warning ?? "");
          void qc.invalidateQueries({
            queryKey: ["workspaces", "collab", "handoff-comments", wsId, issueId],
          });
          refreshFacts();
        }
      } else if (outcome.status === "failed") {
        setHandoffError(outcome.reason);
      }
    } catch (error) {
      setHandoffError(errorText(error));
    } finally {
      handoffBusyRef.current = false;
      setHandoffBusy(false);
    }
  }, [issueId, qc, refreshFacts, wsId]);

  const handoffModel: MikaHandoffModel = {
    target,
    problem: targetLookup.problem,
    handedOff,
    busy: handoffBusy,
    error: handoffError,
    warning: handoffWarning,
    onHandoff,
  };

  // --- Seven-stage product areas: real comments, attachments, Docs, MRs ---
  const taskRows = useMemo<StageTask[]>(
    () =>
      childIssues.map((child) => {
        const creator: ProductAuthor | null = resolveProductAuthor(
          { type: child.creator_type, id: child.creator_id },
          directory,
        );
        return {
          id: child.id,
          identifier: child.identifier,
          title: child.title || child.identifier,
          status: child.status ?? null,
          href: issueHref(child),
          creator_type: child.creator_type ?? null,
          creator_id: child.creator_id ?? null,
          creatorName: creator ? (creator.name ?? creator.id ?? null) : null,
        };
      }),
    [childIssues, issueHref, directory],
  );
  const stageProducts = useMemo(() => {
    const sources = productSourceQuery.data;
    const taskSources = Object.fromEntries(
      taskRows.map((task) => [
        task.id,
        {
          attachments: sources?.attachments[task.id] ?? [],
          comments: sources?.comments[task.id] ?? [],
          pullRequests: sources?.pullRequests[task.id] ?? [],
        },
      ]),
    );
    return buildStageProducts({
      config: state.config,
      tasks: taskRows,
      dispatchTasks: snapshot.facts.tasks.map((task) => ({
        childIssueId: task.record.child_issue_id,
        sourceStep: task.record.source_step,
      })),
      artifacts: snapshot.facts.artifacts.map((artifact) => ({
        ...artifact,
        author: artifact.docId ? (docAuthorQuery.data?.[artifact.docId] ?? null) : null,
      })),
      rootAttachments: sources?.attachments[issueId] ?? [],
      rootComments: sources?.comments[issueId] ?? [],
      rootPullRequests: sources?.pullRequests[issueId] ?? [],
      taskSources,
      returns: snapshot.facts.returns,
      analysis: analysisFinding
        ? {
            pkg: analysisFinding.pkg,
            confirmed: analysisConfirmed,
            author: mikaAgent ? { type: "agent", id: mikaAgent.id } : null,
          }
        : null,
      directory,
      docHref,
      taskHref: (taskId) => {
        const child = childIssues.find((candidate) => candidate.id === taskId);
        return child ? issueHref(child) : null;
      },
    });
  }, [
    state.config,
    taskRows,
    snapshot.facts.tasks,
    snapshot.facts.artifacts,
    snapshot.facts.returns,
    productSourceQuery.data,
    docAuthorQuery.data,
    issueId,
    analysisFinding,
    analysisConfirmed,
    directory,
    mikaAgent,
    docHref,
    issueHref,
    childIssues,
  ]);
  const productModel: MikaStageProductModel = {
    tasks: taskRows,
    products: stageProducts,
    loading: productSourceQuery.isLoading,
    error: productSourceQuery.error
      ? `${COLLAB_COPY.stage.loadFailed}${errorText(productSourceQuery.error)}`
      : null,
    retry: () => {
      void productSourceQuery.refetch();
    },
  };

  // --- 人工审核 / 打回与合并上线 actions (real workflow writes) ---
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewNotice, setReviewNotice] = useState<string | null>(null);
  const reviewBusyRef = useRef(false);
  const runReviewAction = useCallback(
    async (action: () => Promise<string>) => {
      if (reviewBusyRef.current) return;
      reviewBusyRef.current = true;
      setReviewBusy(true);
      setReviewError(null);
      setReviewNotice(null);
      try {
        const notice = await action();
        setReviewNotice(notice);
        refreshFacts();
        void qc.invalidateQueries({
          queryKey: ["workspaces", "collab", "stage-products", wsId, issueId, childIdKey],
        });
      } catch (error) {
        setReviewError(errorText(error));
      } finally {
        reviewBusyRef.current = false;
        setReviewBusy(false);
      }
    },
    [childIdKey, issueId, qc, refreshFacts, wsId],
  );
  const onApproveReview = useCallback(() => {
    void runReviewAction(async () => {
      const configNow = configRef.current;
      const mapping = viewStepIds(configNow);
      const gate = configNow.gates.find((candidate) => mapping.review.includes(candidate.afterStep));
      if (gate) await postRef.current({ content: gateApprovalComment(gate, "") });
      const releaseStep = mapping.release[0];
      if (!releaseStep) throw new Error(COLLAB_COPY.stage.reviewTargetRequired);
      await updateIssueRef.current({ id: issueId, status: releaseStep });
      return COLLAB_COPY.stage.reviewApproved;
    });
  }, [issueId, runReviewAction]);
  const onReturnStage = useCallback(
    (input: { targetViewId: StageViewId; reason: string }) => {
      void runReviewAction(async () => {
        const reason = input.reason.trim();
        if (!reason) throw new Error(COLLAB_COPY.stage.reviewReasonRequired);
        const configNow = configRef.current;
        const mapping = viewStepIds(configNow);
        const targetStep = returnTargetStepId(configNow, input.targetViewId);
        if (!targetStep) throw new Error(COLLAB_COPY.stage.reviewTargetRequired);
        const stepExists = (id: string | null | undefined): id is string =>
          Boolean(id && configNow.steps.some((step) => step.id === id));
        const fromStep = [
          latest.current.position.currentStep,
          ...mapping.review.slice().reverse(),
          ...mapping.release,
        ].find(
          (id) =>
            stepExists(id) &&
            id !== targetStep &&
            viewOfStep(mapping, id) !== input.targetViewId,
        );
        if (!fromStep) throw new Error(COLLAB_COPY.stage.reviewTargetRequired);
        await adapter.recordReturn(issueId, fromStep, targetStep);
        await updateIssueRef.current({ id: issueId, status: targetStep });
        const viewTitle =
          STAGE_VIEW_DEFS.find((def) => def.id === input.targetViewId)?.title ?? input.targetViewId;
        await postRef.current({
          content: `/note\n人工审核打回：回退至「${viewTitle}」。\n\n打回原因：${reason}`,
        });
        return COLLAB_COPY.stage.reviewReturned(viewTitle);
      });
    },
    [adapter, issueId, runReviewAction],
  );
  const onCompleteRelease = useCallback(() => {
    void runReviewAction(async () => {
      const retroStep = viewStepIds(configRef.current).retro[0];
      if (!retroStep) throw new Error(COLLAB_COPY.stage.reviewTargetRequired);
      await updateIssueRef.current({ id: issueId, status: retroStep });
      return COLLAB_COPY.stage.releaseCompleted;
    });
  }, [issueId, runReviewAction]);
  const reviewModel: MikaReviewModel = {
    busy: reviewBusy,
    error: reviewError,
    notice: reviewNotice,
    onApprove: onApproveReview,
    onReturn: onReturnStage,
    onCompleteRelease,
  };

  const actionableStepId = useMemo(
    () =>
      primaryActionFor({
        config: state.config,
        graph,
        snapshot,
        directory,
        currentStepId: state.position.currentStep,
        approvedGates: state.position.approvedGates,
        busyKey: state.busyKey,
        lockedSteps: state.lockedSteps,
        hasDraft: state.draft !== null,
        gatekeeper,
        canStart,
      })?.focusId ?? state.position.currentStep ?? null,
    [
      state.config,
      state.position.currentStep,
      state.position.approvedGates,
      state.busyKey,
      state.lockedSteps,
      state.draft,
      graph,
      snapshot,
      directory,
      gatekeeper,
      canStart,
    ],
  );
  const factsError = facts.error;

  // A handler edit is saved on the workflow, never dispatched: the write only
  // changes who the next step entry hands work to.
  const saveHandler = useCallback(
    async ({
      statusKey,
      handler,
      instructions: raw,
    }: {
      statusKey: string;
      handler: HandlerRef | null;
      instructions: string;
    }) => {
      const userId =
        handler?.kind === "member"
          ? (directory.members.find((member) => member.id === handler.id)?.userId ?? handler.id)
          : null;
      const stored: HandlerRef | null =
        handler && handler.kind === "member" && userId ? { kind: "member", id: userId } : handler;
      await api.setWorkflowHandoff(workflowId, statusKey, workflowHandlerPatch(stored, raw));
      await qc.invalidateQueries({ queryKey: issueWorkflowKeys.list(wsId) });
    },
    [workflowId, directory, qc, wsId],
  );

  // The research questioning assistant's agent selection is stored per
  // workspace, requirement and assistant kind; the request reads it through a
  // ref so switching agents never rebuilds the effect runner.
  const researchAssistant = useAssistantAgent({
    wsId,
    requirementKey: issueId,
    kind: "research_question",
    compact: true,
  });
  const researchAssistantAgentIdRef = useRef<string | null>(researchAssistant.agentId);
  researchAssistantAgentIdRef.current = researchAssistant.agentId;

  // Every write the workbench makes goes through the adapter; the runner
  // only sequences the calls and reports what came back.
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const runEffect = useCallback(
    async (effect: WorkbenchEffect, send: Send) => {
      await runWorkbenchEffect(
        effect,
        {
          adapter,
          rootIssueId: issueId,
          post,
          askAssistant: withAssistantAgent(askWorkbenchAssistant, () => researchAssistantAgentIdRef.current),
          saveHandler,
          instructions: () => instructionsRef.current,
          config: () => configRef.current,
          position: () => positionRef.current,
          artifacts: () => snapshotRef.current.facts.artifacts,
          uploadMaterial: async (file) => {
            const attachment = await api.uploadFile(file, { issueId });
            return {
              id: attachment.id,
              title: attachment.filename,
              href: attachment.markdown_url || attachment.download_url || attachment.url,
            };
          },
          // A gate's return hands the reviewed step back as a new round: the
          // round counter is the returns already recorded for this gate, so
          // each return gets its own dispatch_key.
          rework: (gateId, note) =>
            gateReturnCommand({
              config: configRef.current,
              gateId,
              parentIssueId: issueId,
              briefTitle: brief?.title ?? null,
              briefDocId: brief?.id ?? null,
              materials: latest.current.materials,
              note,
              round: returnRounds(snapshotRef.current.facts, gateId, configRef.current) + 1,
            }),
        },
        send,
      );
      if (effect.type === "dispatch" || effect.type === "decide_gate" || effect.type === "accept_step") {
        refreshFacts();
      }
      if (effect.type === "upload_materials") {
        void qc.invalidateQueries({ queryKey: ["workspaces", "collab", "materials", wsId, issueId] });
      }
    },
    [adapter, issueId, post, saveHandler, refreshFacts, brief, qc, wsId],
  );

  // An effect settles by sending another action (`dispatch_settled`, ...), so
  // the effect receives this same `send` instead of reaching for state itself.
  const send = useCallback<Send>(
    (action) => {
      if (action.type === "select" && !autoSelecting.current) autoFollow.current = false;
      const next = workbenchReducer(latest.current, action);
      latest.current = next.state;
      setState(next.state);
      for (const effect of next.effects) void runEffect(effect, send);
    },
    [runEffect],
  );

  // The workflow's own chain is the source of truth: a create, a save or a
  // reload replaces the page's copy.
  useEffect(() => {
    send({ type: "sync_config", config });
  }, [config, send]);
  useEffect(() => {
    positionRef.current = position;
    send({ type: "sync_position", position });
  }, [position, send]);
  useEffect(() => {
    send({ type: "sync_materials", materials });
  }, [materials, send]);
  // Focus the step the page is asking about, and keep following the flow as
  // it advances until the reader selects something else.
  useEffect(() => {
    if (!autoFollow.current) return;
    const nextId = actionableStepId;
    if (!nextId) {
      autoPicked.current = null;
      return;
    }
    if (autoPicked.current === nextId) return;
    autoPicked.current = nextId;
    if (latest.current.selection?.kind === "step" && latest.current.selection.id === nextId) return;
    autoSelecting.current = true;
    send({ type: "select", selection: { kind: "step", id: nextId } });
    autoSelecting.current = false;
  }, [actionableStepId, send]);

  return (
    <>
      {factsError ? (
        <p className="flex items-center gap-2 text-label text-destructive" role="alert">
          <AlertCircle className="size-4 shrink-0" />
          {COLLAB_COPY.load.failedFacts}
          {errorText(factsError)}
        </p>
      ) : null}
      <MikaWorkbench
        state={state}
        graph={graph}
        snapshot={snapshot}
        directory={directory}
        comments={messages}
        dispatch={send}
        brief={brief}
        materials={state.materials}
        onUploadMaterials={(files) => send({ type: "upload_materials", files })}
        setupIssues={setupIssues}
        gatekeeper={gatekeeper}
        canStart={canStart}
        requirement={{ title: requirementTitle, identifier: issueKey }}
        research={research}
        analysisBrief={analysis}
        prd={prd}
        ued={ued}
        onAdoptComment={adoptComment}
        chat={chat}
        analysisConfirmed={analysisConfirmed}
        onConfirmAnalysis={confirmAnalysis}
        handoff={handoffModel}
        products={productModel}
        review={reviewModel}
        mikaName={mikaName}
        assistantPicker={researchAssistant.picker}
        source={`${COLLAB_COPY.workflow.source}${COLLAB_COPY.separator}${workflowName}${COLLAB_COPY.dot}${workflowId}`}
      />
    </>
  );
}
