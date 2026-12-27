"use client";

import { useEffect, useMemo, useState, type FormEvent, type KeyboardEvent, type MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { paths } from "@multica/core/paths";
import { childIssuesOptions, issueTimelineOptions, useUpdateIssue } from "@multica/core/issues";
import { propertyListOptions } from "@multica/core/properties/queries";
import { agentListOptions, memberListOptions } from "@multica/core/workspace/queries";
import type { IssueProperty, IssueStatus, Project } from "@multica/core/types";
import {
  OmacWorkspace,
  type OmacBridge,
  type OmacBridgeStateHandle,
} from "@multica/custom-omac";
import type {
  ContractRecord,
  OmacRequirementContext,
} from "@multica/custom-omac/model";
import { AlertCircle, LoaderCircle, RefreshCw } from "@multica/ui/icons";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { cn } from "@multica/ui/lib/utils";
import { useOptionalNavigation } from "@multica/views/navigation";
import { readRootMarkers } from "../../dispatch/markers";
import { RequirementWorkbench } from "../../collab";
import { RequirementStageBadge, RequirementStageTrail } from "../../stage-chain/stage-badge";
import {
  devGateProblems,
  devGateTargetStatus,
  nextDevGate,
} from "../../lifecycle";
import type { RequirementType } from "../../model";
import { linkedContractsForRequirement, requirementDeliveryEvidence } from "../model";
import type { RequirementPrdSource } from "../requirement-context";
import { RetroArchivePanel } from "../retro-archive";
import { useProjectKnowledgeBase } from "../research/use-knowledge-base";
import {
  requirementOriginLabel,
  workbenchUrl,
  type WorkbenchRequirement,
} from "../workbench-model";
import { approveRequirementGate, createDirectRequirement, gateErrorMessage, setRequirementProperty } from "./api";
import { DevIssuePanel } from "./dev-issue-panel";
import { GatePrecheckPanel } from "../p3";
import type { LinearNodeOwnerDirectory } from "../../linear-flow/pipeline-nodes";
import { DEV_COPY } from "./copy";
import { PendingAnalysisGroup } from "./pending-analysis-group";
import {
  createdRequirementRef,
  deliveryBucketOf,
  devGateTitle,
  devNodeProjection,
  devOverview,
  standardRequirementPropertyOp,
  splitIssuesOf,
  sourceTraceLines,
  validateDirectInput,
  groupDeliveryRequirements,
  releaseRequirements,
  DELIVERY_BUCKETS,
  DEV_ZONES,
  type DeliveryBucket,
  type DevZone,
  type DirectInputDraft,
} from "./model";

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

const inputClass =
  "min-h-8 w-full rounded-md border bg-background px-2.5 py-1.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

export interface DevWorkbenchProps {
  wsId: string;
  slug: string;
  project: Project;
  /** Dev slice requirements for the current project. */
  requirements: readonly WorkbenchRequirement[];
  /** Every requirement of the project, so Feature/Story items outside the dev slice are still listed. */
  projectRequirements?: readonly WorkbenchRequirement[];
  /**
   * 待分析通过（仍在文档工作台切片）的需求。
   * 仅用于「需求交付」「概览」分区的置灰占位与跳转；不参与四个交付桶、表格与页头选择。
   * 缺省视为 []（既有调用方与单测无需改动）。
   */
  pendingAnalysis?: readonly WorkbenchRequirement[];
  selected: WorkbenchRequirement | null;
  contracts: readonly ContractRecord[];
  prd: RequirementPrdSource | null;
  requirementContext: OmacRequirementContext | null;
  bridge: OmacBridge;
  omac: OmacBridgeStateHandle;
  /** Start on the delivery zone with the engineer direct-input form open. */
  openDirectInput?: boolean;
  /** Start on the 研发 Issue zone (deep link from the requirement ledger). */
  openIssues?: boolean;
  onSelectRequirement: (requirementId: string) => void;
  onChanged: () => void;
  onOpenWorkbench: (href: string | undefined) => void;
}

export function DevWorkbench({
  wsId,
  slug,
  project,
  requirements,
  projectRequirements,
  pendingAnalysis,
  selected,
  contracts,
  prd,
  requirementContext,
  bridge,
  omac,
  openDirectInput = false,
  openIssues = false,
  onSelectRequirement,
  onChanged,
  onOpenWorkbench,
}: DevWorkbenchProps) {
  const navigation = useOptionalNavigation();
  const knowledgeBase = useProjectKnowledgeBase(wsId, project.id);
  const properties = useQuery(propertyListOptions(wsId));
  const agentsQuery = useQuery(agentListOptions(wsId));
  const membersQuery = useQuery(memberListOptions(wsId));
  const ownerDirectory = useMemo<LinearNodeOwnerDirectory>(
    () => ({
      agents: Object.fromEntries((agentsQuery.data ?? []).map((agent) => [agent.id, agent.name])),
      members: Object.fromEntries((membersQuery.data ?? []).map((member) => [member.id, member.name])),
    }),
    [agentsQuery.data, membersQuery.data],
  );
  const pendingAnalysisRows = pendingAnalysis ?? [];
  const [zone, setZone] = useState<DevZone>(() =>
    openDirectInput
      ? "delivery"
      : openIssues
        ? "issues"
        : requirements.length === 0 && pendingAnalysisRows.length > 0
          ? "delivery"
          : selected
            ? "collab"
            : "overview",
  );
  const [bucket, setBucket] = useState<DeliveryBucket>("ready");
  const [directInputNotice, setDirectInputNotice] = useState<string | null>(null);
  const [wishLinkedId, setWishLinkedId] = useState<string | null>(() => selected?.id ?? null);

  useEffect(() => {
    setWishLinkedId(selected?.id ?? null);
  }, [selected?.id]);

  const wishLinked = useMemo(() => {
    if (!wishLinkedId) return null;
    return (
      requirements.find((row) => row.id === wishLinkedId) ??
      (selected?.id === wishLinkedId ? selected : null)
    );
  }, [wishLinkedId, requirements, selected]);

  const selectWishRequirement = (requirementId: string) => {
    const next = requirementId || null;
    setWishLinkedId(next);
    onSelectRequirement(next ?? "");
  };

  const openHref = (href: string | undefined) => {
    if (href && navigation) navigation.push(href);
  };

  const selectAndOpenDelivery = (requirementId: string) => {
    onSelectRequirement(requirementId);
    setZone("delivery");
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <div
        role="tablist"
        aria-label={DEV_COPY.zonesLabel}
        className="flex flex-wrap items-center gap-1 self-start rounded-lg bg-muted/60 p-1"
      >
        {DEV_ZONES.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            data-zone={key}
            aria-selected={zone === key}
            onClick={() => setZone(key)}
            className={cn(
              "rounded-md px-3 py-1.5 text-label transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
              "hover:text-foreground",
              focusRing(),
              "motion-reduce:transition-none",
              zone === key
                ? "bg-background font-medium text-foreground shadow-sm"
                : "text-muted-foreground",
            )}
          >
            {DEV_COPY.zoneLabels[key]}
          </button>
        ))}
      </div>

      <section
        role="tabpanel"
        aria-label={DEV_COPY.zoneLabels[zone]}
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-4"
      >
        {zone === "overview" ? (
          <OverviewZone
            slug={slug}
            projectId={project.id}
            requirements={requirements}
            pendingAnalysis={pendingAnalysisRows}
            contracts={contracts}
            onOpenHref={openHref}
            onOpenBucket={(nextBucket) => {
              setBucket(nextBucket);
              setZone("delivery");
            }}
            onOpenRequirement={selectAndOpenDelivery}
          />
        ) : zone === "delivery" ? (
          <DeliveryZone
            wsId={wsId}
            slug={slug}
            projectId={project.id}
            requirements={requirements}
            pendingAnalysis={pendingAnalysisRows}
            selected={selected}
            contracts={contracts}
            properties={properties.data ?? []}
            bucket={bucket}
            ownerDirectory={ownerDirectory}
            onOpenHref={openHref}
            onBucket={setBucket}
            initialFormOpen={openDirectInput}
            directInputNotice={directInputNotice}
            onDirectInputNotice={setDirectInputNotice}
            onSelectRequirement={onSelectRequirement}
            onChanged={onChanged}
            onOpenCollab={() => setZone("collab")}
            onOpenWish={() => setZone("blueprint")}
          />
        ) : zone === "issues" ? (
          <DevIssuePanel
            wsId={wsId}
            slug={slug}
            project={project}
            requirements={projectRequirements ?? requirements}
            selected={selected}
            onSelectRequirement={onSelectRequirement}
            onChanged={onChanged}
            onOpenWorkbench={onOpenWorkbench}
          />
        ) : zone === "collab" ? (
          <CollabZone selected={selected} />
        ) : zone === "blueprint" ? (
          <BlueprintZone
            project={project}
            requirements={requirements}
            linked={wishLinked}
            contracts={contracts}
            requirementContext={
              wishLinked && selected?.id === wishLinked.id ? requirementContext : null
            }
            bridge={bridge}
            omac={omac}
            onSelectRequirement={selectWishRequirement}
          />
        ) : (
          <ReleaseZone
            slug={slug}
            project={project}
            requirements={requirements}
            selected={selected}
            contracts={contracts}
            prd={prd}
            knowledgeBase={knowledgeBase}
            onSelectRequirement={onSelectRequirement}
            onOpenHref={openHref}
          />
        )}
      </section>
    </div>
  );
}

function CollabZone({ selected }: { selected: WorkbenchRequirement | null }) {
  if (!selected) {
    return (
      <div className="grid min-h-40 place-items-center rounded-xl border border-dashed p-6 text-body text-muted-foreground">
        {DEV_COPY.collabNoSelected}
      </div>
    );
  }
  const issueId = selected.issueId ?? selected.id;
  return (
    <div
      aria-label={DEV_COPY.collabTitle}
      data-collab-requirement={selected.id}
      className="flex h-[calc(100vh-220px)] min-h-[560px] min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card"
    >
      <RequirementWorkbench key={issueId} issueId={issueId} />
    </div>
  );
}

function OverviewZone({
  slug,
  projectId,
  requirements,
  pendingAnalysis,
  contracts,
  onOpenHref,
  onOpenBucket,
  onOpenRequirement,
}: {
  slug: string;
  projectId: string;
  requirements: readonly WorkbenchRequirement[];
  pendingAnalysis: readonly WorkbenchRequirement[];
  contracts: readonly ContractRecord[];
  onOpenHref: (href: string | undefined) => void;
  onOpenBucket: (bucket: DeliveryBucket) => void;
  onOpenRequirement: (requirementId: string) => void;
}) {
  const overview = useMemo(
    () => devOverview(requirements, contracts, { slug }),
    [requirements, contracts, slug],
  );
  const stats: { key: DeliveryBucket; label: string }[] = [
    { key: "ready", label: DEV_COPY.statReady },
    { key: "in_dev", label: DEV_COPY.statInDev },
    { key: "released", label: DEV_COPY.statReleased },
    { key: "retro_done", label: DEV_COPY.statRetro },
  ];

  return (
    <div className="grid gap-4">
      <div>
        <h2 className="font-heading text-title-sm font-semibold">{DEV_COPY.overviewTitle}</h2>
        <p className="mt-1 text-caption text-muted-foreground">{DEV_COPY.overviewHint}</p>
      </div>

      <ul aria-label={DEV_COPY.overviewTitle} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((stat) => (
          <li
            key={stat.key}
            data-stat={stat.key}
            className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4"
          >
            <span className="text-caption text-muted-foreground">{stat.label}</span>
            <span className="font-heading text-title font-semibold tabular-nums">
              {overview.counts[stat.key]}
            </span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="self-start"
              onClick={() => onOpenBucket(stat.key)}
            >
              {DEV_COPY.bucketLabels[stat.key]}
            </Button>
          </li>
        ))}
      </ul>

      <PendingAnalysisGroup
        variant="overview"
        slug={slug}
        projectId={projectId}
        rows={pendingAnalysis}
        onOpenHref={onOpenHref}
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-label={DEV_COPY.pendingGatesTitle} className="rounded-xl border bg-card p-4">
          <h3 className="text-label font-semibold">{DEV_COPY.pendingGatesTitle}</h3>
          {overview.pendingGates.length === 0 ? (
            <p className="mt-2 text-caption text-muted-foreground">{DEV_COPY.pendingGatesEmpty}</p>
          ) : (
            <ul className="mt-3 grid gap-1.5">
              {overview.pendingGates.map((item) => (
                <li key={`${item.requirementId}:${item.gateId}`} className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-pending-gate={item.requirementId}
                    data-node-key={item.gateId}
                    onClick={() => onOpenRequirement(item.requirementId)}
                    className={cn(
                      "flex min-w-0 flex-1 items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 text-left text-label hover:bg-muted/40",
                      focusRing(),
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {DEV_COPY.pendingGateItem(
                        item.requirementId,
                        item.requirementTitle,
                        item.gateTitle,
                      )}
                    </span>
                    {!item.manualGate ? (
                      <Badge variant="outline" className="shrink-0">
                        {item.gateId}
                      </Badge>
                    ) : null}
                  </button>
                  {item.manualGate ? (
                    <>
                      <Badge variant="secondary" data-pending-confirmation="true" className="shrink-0">
                        {DEV_COPY.pendingConfirmBadge}
                      </Badge>
                      {item.signoffHref ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          data-go-signoff={item.requirementId}
                          onClick={() => onOpenHref(item.signoffHref ?? undefined)}
                        >
                          {DEV_COPY.goSignoff}
                        </Button>
                      ) : null}
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label={DEV_COPY.evidenceTitle} className="grid content-start gap-3 rounded-xl border bg-card p-4">
          <h3 className="text-label font-semibold">{DEV_COPY.evidenceTitle}</h3>
          <p className="text-caption text-muted-foreground">
            {DEV_COPY.evidenceSummary(
              overview.evidence.video,
              overview.evidence.sandbox,
              overview.evidence.link,
            )}
          </p>
          <p className="text-caption text-muted-foreground">
            {overview.evidenceMissing.length === 0
              ? DEV_COPY.evidenceMissingEmpty
              : DEV_COPY.evidenceMissing(overview.evidenceMissing.length)}
          </p>
          <div className="grid gap-1.5">
            <p className="text-caption font-medium text-muted-foreground">{DEV_COPY.blockedTitle}</p>
            {overview.blocked.length === 0 ? (
              <p className="text-caption text-muted-foreground">{DEV_COPY.blockedEmpty}</p>
            ) : (
              <ul className="grid gap-1">
                {overview.blocked.map((item) => (
                  <li key={item.requirementId} className="truncate text-label">
                    {DEV_COPY.blockedItem(item.requirementId, item.requirementTitle)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      <section aria-label={DEV_COPY.recentTitle} className="rounded-xl border bg-card p-4">
        <h3 className="text-label font-semibold">{DEV_COPY.recentTitle}</h3>
        {overview.recentContracts.length === 0 ? (
          <p className="mt-2 text-caption text-muted-foreground">{DEV_COPY.recentEmpty}</p>
        ) : (
          <ul className="mt-3 grid gap-1.5">
            {overview.recentContracts.map((item) => (
              <li key={item.contractId} className="flex min-w-0 items-center gap-2 text-label">
                {item.requirementId ? (
                  <Badge variant="outline" className="shrink-0">
                    {item.requirementId}
                  </Badge>
                ) : null}
                <span className="min-w-0 flex-1 truncate">
                  {DEV_COPY.recentContract(item.version, item.wish)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function DeliveryZone({
  wsId,
  slug,
  projectId,
  requirements,
  pendingAnalysis,
  selected,
  contracts,
  properties,
  bucket,
  ownerDirectory,
  onOpenHref,
  onBucket,
  initialFormOpen = false,
  directInputNotice,
  onDirectInputNotice,
  onSelectRequirement,
  onChanged,
  onOpenCollab,
  onOpenWish,
}: {
  wsId: string;
  slug: string;
  projectId: string;
  requirements: readonly WorkbenchRequirement[];
  pendingAnalysis: readonly WorkbenchRequirement[];
  selected: WorkbenchRequirement | null;
  contracts: readonly ContractRecord[];
  properties: readonly IssueProperty[];
  bucket: DeliveryBucket;
  ownerDirectory: LinearNodeOwnerDirectory;
  onOpenHref: (href: string | undefined) => void;
  onBucket: (bucket: DeliveryBucket) => void;
  initialFormOpen?: boolean;
  directInputNotice: string | null;
  onDirectInputNotice: (notice: string | null) => void;
  onSelectRequirement: (requirementId: string) => void;
  onChanged: () => void;
  onOpenCollab: () => void;
  onOpenWish: () => void;
}) {
  const groups = useMemo(() => groupDeliveryRequirements(requirements), [requirements]);
  const [formOpen, setFormOpen] = useState(initialFormOpen);

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-heading text-title-sm font-semibold">{DEV_COPY.deliveryTitle}</h2>
          <p className="mt-1 text-caption text-muted-foreground">{DEV_COPY.deliveryHint}</p>
        </div>
        <Button
          type="button"
          size="sm"
          aria-expanded={formOpen}
          onClick={() => setFormOpen((open) => !open)}
        >
          {DEV_COPY.directInputOpen}
        </Button>
      </div>

      {formOpen ? (
        <DirectInputPanel
          projectId={projectId}
          onDone={(createdRef) => {
            setFormOpen(false);
            onDirectInputNotice(DEV_COPY.directInputDone);
            onChanged();
            onSelectRequirement(createdRef);
          }}
          onCancel={() => setFormOpen(false)}
        />
      ) : null}
      {directInputNotice ? (
        <p role="status" className="text-caption text-muted-foreground">
          {directInputNotice}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1 rounded-lg bg-muted/60 p-1">
        {DELIVERY_BUCKETS.map((key) => (
          <button
            key={key}
            type="button"
            data-bucket={key}
            aria-pressed={bucket === key}
            onClick={() => onBucket(key)}
            className={cn(
              "rounded-md px-2.5 py-1.5 text-label transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
              "hover:text-foreground",
              focusRing(),
              "motion-reduce:transition-none",
              bucket === key
                ? "bg-background font-medium text-foreground shadow-sm"
                : "text-muted-foreground",
            )}
          >
            {`${DEV_COPY.bucketLabels[key]} ${groups[key].length}`}
          </button>
        ))}
      </div>

      <PendingAnalysisGroup
        variant="delivery"
        slug={slug}
        projectId={projectId}
        rows={pendingAnalysis}
        onOpenHref={onOpenHref}
      />

      <div className="min-h-0 overflow-auto rounded-xl border bg-card">
        {groups[bucket].length === 0 ? (
          <div className="grid min-h-32 place-items-center p-6 text-body text-muted-foreground">
            {DEV_COPY.bucketEmpty}
          </div>
        ) : (
          <table className="w-full min-w-[720px] border-collapse text-left text-label">
            <thead>
              <tr className="bg-muted/40 text-caption text-muted-foreground">
                <th className="px-3 py-2 font-medium">{DEV_COPY.colId}</th>
                <th className="px-3 py-2 font-medium">{DEV_COPY.colTitle}</th>
                <th className="px-3 py-2 font-medium">{DEV_COPY.colOrigin}</th>
                <th className="px-3 py-2 font-medium">{DEV_COPY.colType}</th>
                <th className="px-3 py-2 font-medium">{DEV_COPY.colNode}</th>
                <th className="px-3 py-2 font-medium">{DEV_COPY.colOwner}</th>
                <th className="px-3 py-2 font-medium">{DEV_COPY.colNextStep}</th>
                <th className="px-3 py-2 font-medium">{DEV_COPY.colEvidence}</th>
              </tr>
            </thead>
            <tbody>
              {groups[bucket].map((row) => {
                const selectedRow = selected?.id === row.id;
                const projection = devNodeProjection(row, { slug, directory: ownerDirectory });
                const evidence = requirementDeliveryEvidence(row, contracts);
                const select = (event?: MouseEvent | KeyboardEvent) => {
                  event?.stopPropagation();
                  onSelectRequirement(row.id);
                };
                return (
                  <tr
                    key={row.id}
                    data-requirement={row.id}
                    data-node-key={projection.nodeKey}
                    data-pending-confirmation={projection.pendingConfirmation ? "true" : undefined}
                    data-selected={selectedRow}
                    tabIndex={0}
                    onClick={() => select()}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      select();
                    }}
                    className={cn(
                      "cursor-pointer border-t transition-colors hover:bg-muted/40",
                      focusRing(),
                      "motion-reduce:transition-none",
                      selectedRow ? "bg-primary/5" : undefined,
                    )}
                  >
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-caption text-muted-foreground">
                      {row.id}
                    </td>
                    <td className="px-3 py-2 font-medium">{row.title}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {requirementOriginLabel(row)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{DEV_COPY.typeLabels[row.requirementType ?? "标准"]}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <RequirementStageBadge stage={projection.chainStage} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{projection.ownerLabel}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {projection.pendingConfirmation ? (
                        <span className="flex items-center gap-1.5">
                          <Badge variant="secondary">{DEV_COPY.pendingConfirmBadge}</Badge>
                          {projection.signoffHref ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              data-go-signoff={row.id}
                              onClick={(event) => {
                                event.stopPropagation();
                                onOpenHref(projection.signoffHref ?? undefined);
                              }}
                            >
                              {DEV_COPY.goSignoff}
                            </Button>
                          ) : null}
                        </span>
                      ) : (
                        projection.nextActionLabel
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                      {evidence.items.length}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {selected ? (
        <SelectedRequirementView
          wsId={wsId}
          slug={slug}
          requirement={selected}
          contracts={contracts}
          properties={properties}
          ownerDirectory={ownerDirectory}
          onOpenHref={onOpenHref}
          onChanged={onChanged}
          onOpenCollab={onOpenCollab}
          onOpenWish={onOpenWish}
        />
      ) : (
        <p className="text-caption text-muted-foreground">{DEV_COPY.noSelectedHint}</p>
      )}
    </div>
  );
}

function DirectInputPanel({
  projectId,
  onDone,
  onCancel,
}: {
  projectId: string;
  onDone: (createdRef: string) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [requirementType, setRequirementType] = useState<RequirementType>("轻量");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const draft: DirectInputDraft = { title, description, requirementType };
    const problems = validateDirectInput(draft);
    if (problems.length > 0) {
      setError(problems.join("；"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await createDirectRequirement(projectId, draft);
      onDone(createdRequirementRef(created));
    } catch (submitError) {
      setError(`${DEV_COPY.directInputFailed}${gateErrorMessage(submitError)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      aria-label={DEV_COPY.directInputTitle}
      className="grid gap-3 rounded-xl border bg-card p-4"
      onSubmit={(event) => void submit(event)}
    >
      <div>
        <h3 className="text-label font-semibold">{DEV_COPY.directInputTitle}</h3>
        <p className="mt-1 text-caption text-muted-foreground">{DEV_COPY.directInputHint}</p>
      </div>
      <div className="grid gap-1">
        <label htmlFor="dev-direct-input-title" className="text-label font-medium">
          {DEV_COPY.directInputTitleLabel}
        </label>
        <input
          id="dev-direct-input-title"
          value={title}
          disabled={busy}
          placeholder={DEV_COPY.directInputTitlePlaceholder}
          className={inputClass}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <div className="grid gap-1">
        <label htmlFor="dev-direct-input-description" className="text-label font-medium">
          {DEV_COPY.directInputDescriptionLabel}
        </label>
        <Textarea
          id="dev-direct-input-description"
          value={description}
          disabled={busy}
          placeholder={DEV_COPY.directInputDescriptionPlaceholder}
          className="min-h-20 resize-y"
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
      <div className="grid gap-1">
        <label htmlFor="dev-direct-input-type" className="text-label font-medium">
          {DEV_COPY.directInputTypeLabel}
        </label>
        <select
          id="dev-direct-input-type"
          value={requirementType}
          disabled={busy}
          className={inputClass}
          onChange={(event) => setRequirementType(event.target.value as RequirementType)}
        >
          <option value="轻量">{DEV_COPY.typeLabels.轻量}</option>
          <option value="标准">{DEV_COPY.typeLabels.标准}</option>
        </select>
        <p className="text-caption text-muted-foreground">{DEV_COPY.directInputTypeHint}</p>
      </div>
      {error ? (
        <p role="alert" className="flex items-start gap-1.5 text-caption text-destructive">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : null}
          {busy ? DEV_COPY.directInputSubmitting : DEV_COPY.directInputSubmit}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onCancel}>
          {DEV_COPY.directInputCancel}
        </Button>
      </div>
    </form>
  );
}

function SelectedRequirementView({
  wsId,
  slug,
  requirement,
  contracts,
  properties,
  ownerDirectory,
  onOpenHref,
  onChanged,
  onOpenCollab,
  onOpenWish,
}: {
  wsId: string;
  slug: string;
  requirement: WorkbenchRequirement;
  contracts: readonly ContractRecord[];
  properties: readonly IssueProperty[];
  ownerDirectory: LinearNodeOwnerDirectory;
  onOpenHref: (href: string | undefined) => void;
  onChanged: () => void;
  onOpenCollab: () => void;
  onOpenWish: () => void;
}) {
  const issueId = requirement.issueId ?? requirement.id;
  const projection = devNodeProjection(requirement, { slug, directory: ownerDirectory });
  const children = useQuery({
    ...childIssuesOptions(wsId, issueId),
    enabled: Boolean(issueId),
  });
  const splitNodes = useMemo(() => splitIssuesOf(children.data ?? []), [children.data]);
  const linked = useMemo(
    () => linkedContractsForRequirement(requirement, contracts),
    [requirement, contracts],
  );
  const evidence = useMemo(
    () => requirementDeliveryEvidence(requirement, contracts),
    [requirement, contracts],
  );
  const traceLines = useMemo(() => sourceTraceLines(requirement.sourceTrace), [requirement.sourceTrace]);

  return (
    <section
      aria-label={DEV_COPY.selectedTitle}
      data-selected-requirement={requirement.id}
      className="grid gap-4 rounded-xl border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-mono text-caption text-muted-foreground">{requirement.id}</p>
          <h3 className="mt-0.5 break-words text-label font-semibold">{requirement.title}</h3>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Badge variant="outline">
            {DEV_COPY.typeLabels[requirement.requirementType ?? "标准"]}
          </Badge>
          <Badge variant="secondary">{requirementOriginLabel(requirement)}</Badge>
          <RequirementStageBadge stage={projection.chainStage} />
          {projection.pendingConfirmation ? (
            <Badge variant="secondary" data-pending-confirmation="true">
              {DEV_COPY.pendingConfirmBadge}
            </Badge>
          ) : null}
        </div>
      </div>

      <RequirementStageTrail stage={projection.chainStage} ownerLabel={projection.ownerLabel} />

      <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
        <span>{`${DEV_COPY.colOwner}：${projection.ownerLabel}`}</span>
        <span>{`${DEV_COPY.colNextStep}：${projection.nextActionLabel}`}</span>
        {projection.signoffHref ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-go-signoff={requirement.id}
            onClick={() => onOpenHref(projection.signoffHref ?? undefined)}
          >
            {DEV_COPY.goSignoff}
          </Button>
        ) : null}
      </div>

      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onOpenCollab}
        >
          {DEV_COPY.openDelivery}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onOpenWish}
        >
          {DEV_COPY.openWish}
        </Button>
      </div>

      <section aria-label={DEV_COPY.sourceTraceTitle} className="grid gap-1.5">
        <h4 className="text-label font-semibold">{DEV_COPY.sourceTraceTitle}</h4>
        {traceLines.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DEV_COPY.sourceTraceEmpty}</p>
        ) : (
          <dl className="grid gap-1 text-caption">
            {traceLines.map((line) => (
              <div key={line.label} className="flex min-w-0 gap-2">
                <dt className="shrink-0 text-muted-foreground">{line.label}</dt>
                <dd className="min-w-0 break-words text-foreground">{line.value}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      <section aria-label={DEV_COPY.splitTitle} className="grid gap-1.5">
        <h4 className="text-label font-semibold">{DEV_COPY.splitTitle}</h4>
        {children.isLoading ? (
          <p role="status" className="flex items-center gap-2 text-caption text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {DEV_COPY.splitLoading}
          </p>
        ) : children.isError ? (
          <p role="alert" className="text-caption text-destructive">
            {`${DEV_COPY.splitLoadFailed}${gateErrorMessage(children.error)}`}
          </p>
        ) : splitNodes.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DEV_COPY.splitEmpty}</p>
        ) : (
          <ul className="grid gap-1.5">
            {splitNodes.map((node) => (
              <li
                key={node.id}
                data-split-issue={node.identifier}
                className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 text-label"
              >
                <span className="font-mono text-caption text-muted-foreground">
                  {node.identifier}
                </span>
                <span className="min-w-0 flex-1 truncate">{node.title}</span>
                {node.isContractTask ? (
                  <Badge variant="secondary" className="shrink-0">
                    {DEV_COPY.splitContractBadge}
                  </Badge>
                ) : null}
                <Badge variant="outline" className="shrink-0">
                  {DEV_COPY.splitStatus(node.statusName)}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label={DEV_COPY.blueprintTitle} className="grid gap-1.5" title={DEV_COPY.blueprintHint}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-label font-semibold">{DEV_COPY.blueprintTitle}</h4>
          <Badge variant="outline">
            {linked.length === 0 ? DEV_COPY.blueprintNoContract : DEV_COPY.linkedContracts(linked.length)}
          </Badge>
        </div>
        {linked.length > 0 ? (
          <ul className="grid gap-2">
            {linked.map((contract) => (
              <li key={contract.id} className="grid gap-1 rounded-lg border bg-background p-2.5">
                <div className="flex flex-wrap items-center gap-2 text-caption">
                  <Badge variant="secondary" className="shrink-0">
                    {DEV_COPY.versionTag(contract.version)}
                  </Badge>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {contract.wish}
                  </span>
                </div>
                {contract.tasks.length === 0 ? (
                  <p className="text-caption text-muted-foreground">{DEV_COPY.contractTasksEmpty}</p>
                ) : (
                  <ul className="grid gap-1">
                    {contract.tasks.map((task) => (
                      <li key={task.id} className="text-caption text-muted-foreground">
                        {DEV_COPY.contractTaskLine(task.id, task.title, task.stage)}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <GatePanel requirement={requirement} onChanged={onChanged} />

      {requirement.requirementType === "轻量" ? (
        <section aria-label={DEV_COPY.upgradeTitle} className="grid gap-2">
          <h4 className="text-label font-semibold">{DEV_COPY.upgradeTitle}</h4>
          <p className="text-caption text-muted-foreground">{DEV_COPY.upgradeHint}</p>
          <div>
            <UpgradeToStandardButton
              issueId={issueId}
              properties={properties}
              onChanged={onChanged}
            />
          </div>
        </section>
      ) : null}

      <section aria-label={DEV_COPY.evidenceSectionTitle} className="grid gap-1.5">
        <h4 className="text-label font-semibold">{DEV_COPY.evidenceSectionTitle}</h4>
        {linked.length === 0 ? (
          <p className="text-caption text-muted-foreground">
            {DEV_COPY.evidenceSectionUnavailable}
          </p>
        ) : evidence.items.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DEV_COPY.evidenceSectionEmpty}</p>
        ) : (
          <ul className="grid gap-2">
            {evidence.items.map((item) => {
              const kindLabel = item.link.kind === "video"
                ? DEV_COPY.evidenceKindVideo
                : item.link.kind === "sandbox"
                  ? DEV_COPY.evidenceKindSandbox
                  : DEV_COPY.evidenceKindLink;
              return (
                <li
                  key={`${item.contractId}:${item.taskId}:${item.link.url}`}
                  className="grid gap-1 rounded-lg border bg-background p-2.5"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary" className="shrink-0">
                      {kindLabel}
                    </Badge>
                    <span className="min-w-0 flex-1 truncate text-caption text-muted-foreground">
                      {DEV_COPY.evidenceTask(item.taskId, item.taskTitle)}
                    </span>
                  </div>
                  <p className="break-words text-caption text-muted-foreground">{item.criterion}</p>
                  <a
                    href={item.link.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    aria-label={DEV_COPY.evidenceOpen(item.link.url)}
                    className="min-w-0 truncate text-caption text-info underline underline-offset-2 outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                  >
                    {item.link.label}
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </section>
  );
}

function GatePanel({
  requirement,
  onChanged,
}: {
  requirement: WorkbenchRequirement;
  onChanged: () => void;
}) {
  const issueId = requirement.issueId ?? requirement.id;
  const timeline = useQuery(issueTimelineOptions(issueId));
  const updateIssue = useUpdateIssue();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const approvedGates = useMemo(() => {
    const comments = (timeline.data ?? []).flatMap((entry) =>
      entry.type === "comment"
        ? [{ content: entry.content, created_at: entry.created_at }]
        : [],
    );
    return readRootMarkers(comments).approvedGates;
  }, [timeline.data]);
  const requirementType: RequirementType = requirement.requirementType ?? "标准";
  const nextGate = nextDevGate(approvedGates);
  const problems = nextGate ? devGateProblems(nextGate, approvedGates, requirementType) : [];

  const approve = async () => {
    if (!nextGate || problems.length > 0) return;
    const title = devGateTitle(nextGate);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await approveRequirementGate({ issueId, gateId: nextGate, note });
      await updateIssue
        .mutateAsync({
          id: issueId,
          status: devGateTargetStatus(nextGate) as IssueStatus,
          suppress_run: true,
        })
        .catch(() => undefined);
      setNote("");
      setNotice(DEV_COPY.gatePassed(title));
      await timeline.refetch();
      onChanged();
    } catch (approveError) {
      setError(`${DEV_COPY.gateFailed}${gateErrorMessage(approveError)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label={DEV_COPY.devLoopTitle}
      title={DEV_COPY.devLoopHint}
      className="grid gap-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-label font-semibold">{DEV_COPY.devLoopTitle}</h4>
        <div className="flex flex-wrap items-center gap-2" data-next-gate={nextGate ?? ""}>
          {nextGate ? (
            <Badge variant="outline">{DEV_COPY.gateCurrent(devGateTitle(nextGate))}</Badge>
          ) : (
            <Badge variant="secondary">{DEV_COPY.gateNoPending}</Badge>
          )}
          <span className="text-caption text-muted-foreground">
            {DEV_COPY.approvedGatesInline(approvedGates.map((gate) => devGateTitle(gate)).join("、"))}
          </span>
        </div>
      </div>
      {problems.length > 0 ? (
        <p role="alert" className="text-caption text-destructive">
          {`${DEV_COPY.gateBlocked}${problems.join("；")}`}
        </p>
      ) : null}
      {nextGate ? (
        <GatePrecheckPanel
          issueId={issueId}
          gateId={nextGate}
          requirementType={requirementType}
          requirementId={requirement.id}
          onApplyDescription={async (nextDescription) => {
            await updateIssue.mutateAsync({ id: issueId, description: nextDescription });
            await timeline.refetch();
          }}
        />
      ) : null}
      {nextGate ? (
        <>
          <label className="grid gap-1 text-label font-medium">
            <span>{DEV_COPY.gateNoteLabel}</span>
            <Textarea
              value={note}
              disabled={busy}
              placeholder={DEV_COPY.gateNotePlaceholder}
              className="min-h-16 resize-y"
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          <div>
            <Button
              type="button"
              size="sm"
              disabled={busy || problems.length > 0}
              onClick={() => void approve()}
            >
              {busy ? (
                <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : null}
              {busy ? DEV_COPY.approvingGate : DEV_COPY.approveGate(devGateTitle(nextGate))}
            </Button>
          </div>
        </>
      ) : null}
      {notice ? (
        <p role="status" className="text-caption text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-caption text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function UpgradeToStandardButton({
  issueId,
  properties,
  onChanged,
}: {
  issueId: string;
  properties: readonly IssueProperty[];
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const operation = useMemo(() => standardRequirementPropertyOp(properties), [properties]);

  const upgrade = async () => {
    if (!operation) return;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      await setRequirementProperty(issueId, operation.propertyId, operation.optionId);
      setNotice(DEV_COPY.upgradeDone);
      onChanged();
    } catch (upgradeError) {
      setError(`${DEV_COPY.upgradeFailed}${gateErrorMessage(upgradeError)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-1.5">
      <div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || !operation}
          onClick={() => void upgrade()}
        >
          {busy ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : null}
          {busy ? DEV_COPY.upgrading : DEV_COPY.upgradeAction}
        </Button>
      </div>
      {!operation ? (
        <p className="text-caption text-muted-foreground">{DEV_COPY.upgradeUnavailable}</p>
      ) : null}
      {notice ? (
        <p role="status" className="text-caption text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-caption text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function BlueprintZone({
  project,
  requirements,
  linked,
  contracts,
  requirementContext,
  bridge,
  omac,
  onSelectRequirement,
}: {
  project: Project;
  requirements: readonly WorkbenchRequirement[];
  linked: WorkbenchRequirement | null;
  contracts: readonly ContractRecord[];
  requirementContext: OmacRequirementContext | null;
  bridge: OmacBridge;
  omac: OmacBridgeStateHandle;
  onSelectRequirement: (requirementId: string) => void;
}) {
  const linkedCount = linked
    ? linkedContractsForRequirement(linked, contracts).length
    : 0;
  const options = useMemo(
    () =>
      linked && !requirements.some((row) => row.id === linked.id)
        ? [linked, ...requirements]
        : requirements,
    [linked, requirements],
  );
  const connectionLabel =
    omac.connection === "connected"
      ? DEV_COPY.bridgeConnected
      : omac.connection === "loading"
        ? DEV_COPY.bridgeConnecting
        : omac.connection === "reconnecting"
          ? DEV_COPY.bridgeReconnecting
          : DEV_COPY.bridgeDisconnected;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div>
        <h2 className="font-heading text-title-sm font-semibold">{DEV_COPY.blueprintsTitle}</h2>
        <p className="mt-1 text-caption text-muted-foreground">{DEV_COPY.blueprintsHint}</p>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-xl border bg-card px-4 py-3">
        <label className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
          <select
            aria-label={DEV_COPY.wishRequirementLabel}
            value={linked?.id ?? ""}
            onChange={(event) => onSelectRequirement(event.target.value)}
            className="h-8 max-w-56 min-w-0 truncate rounded-md border bg-background px-2 text-label text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          >
            <option value="">{DEV_COPY.wishRequirementDirect}</option>
            {options.map((row) => (
              <option key={row.id} value={row.id}>
                {row.id} {row.title}
              </option>
            ))}
          </select>
        </label>
        {linked ? (
          <>
            <Badge variant="secondary" className="shrink-0">
              {DEV_COPY.linkedRequirementChip(linked.id)}
            </Badge>
            <span className="min-w-0 flex-1 truncate text-label font-medium">{linked.title}</span>
            {linkedCount > 0 ? (
              <Badge variant="outline" className="shrink-0">
                {DEV_COPY.linkedContractsCount(linkedCount)}
              </Badge>
            ) : null}
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate text-caption text-muted-foreground">
            {DEV_COPY.directWishHint}
          </span>
        )}
        <Badge
          variant={omac.connection === "error" ? "destructive" : "outline"}
          className="shrink-0"
        >
          {omac.connection === "loading" || omac.connection === "reconnecting" ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : null}
          {connectionLabel}
        </Badge>
      </div>

      {omac.connection === "reconnecting" ? (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center gap-2 rounded-xl border bg-muted/40 px-4 py-2 text-label text-muted-foreground"
        >
          <LoaderCircle className="size-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">{DEV_COPY.bridgeReconnectingNotice}</span>
          <Button type="button" variant="outline" size="sm" onClick={omac.reconnect}>
            <RefreshCw aria-hidden="true" />
            {DEV_COPY.reconnect}
          </Button>
        </div>
      ) : null}

      {omac.connection === "error" ? (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2 text-label text-destructive"
        >
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">
            {omac.connectionError || DEV_COPY.bridgeError}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={omac.reconnect}>
            <RefreshCw aria-hidden="true" />
            {DEV_COPY.reconnect}
          </Button>
        </div>
      ) : null}

      <div className="flex h-[560px] min-h-[420px] shrink-0 flex-col overflow-hidden rounded-xl border bg-background">
        <OmacWorkspace
          key={linked?.id ?? "direct"}
          bridge={bridge}
          state={omac.state}
          onState={omac.setState}
          serverAvailable={omac.connection === "connected"}
          initialParentIssueId={linked ? (linked.issueId ?? linked.id) : undefined}
          projectId={linked?.projectId ?? project.id}
          requirementContext={linked ? requirementContext : null}
        />
      </div>
    </div>
  );
}

function ReleaseZone({
  slug,
  project,
  requirements,
  selected,
  contracts,
  prd,
  knowledgeBase,
  onSelectRequirement,
  onOpenHref,
}: {
  slug: string;
  project: Project;
  requirements: readonly WorkbenchRequirement[];
  selected: WorkbenchRequirement | null;
  contracts: readonly ContractRecord[];
  prd: RequirementPrdSource | null;
  knowledgeBase: ReturnType<typeof useProjectKnowledgeBase>;
  onSelectRequirement: (requirementId: string) => void;
  onOpenHref: (href: string | undefined) => void;
}) {
  const rows = useMemo(() => releaseRequirements(requirements), [requirements]);
  const linked = useMemo(
    () => (selected ? linkedContractsForRequirement(selected, contracts) : []),
    [selected, contracts],
  );
  const evidence = useMemo(
    () => requirementDeliveryEvidence(selected, contracts),
    [selected, contracts],
  );
  const isRetro = selected ? deliveryBucketOf(selected) === "retro_done" : false;
  const catalog = knowledgeBase.catalog;

  return (
    <div className="grid gap-4">
      <div>
        <h2 className="font-heading text-title-sm font-semibold">{DEV_COPY.releaseTitle}</h2>
        <p className="mt-1 text-caption text-muted-foreground">{DEV_COPY.releaseHint}</p>
      </div>

      <section aria-label={DEV_COPY.releaseListTitle} className="grid gap-2 rounded-xl border bg-card p-4">
        <h3 className="text-label font-semibold">{DEV_COPY.releaseListTitle}</h3>
        {rows.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DEV_COPY.releaseListEmpty}</p>
        ) : (
          <ul className="grid gap-1.5">
            {rows.map((row) => {
              const bucket = deliveryBucketOf(row);
              return (
                <li key={row.id}>
                  <button
                    type="button"
                    data-release-requirement={row.id}
                    aria-pressed={selected?.id === row.id}
                    onClick={() => onSelectRequirement(row.id)}
                    className={cn(
                      "flex w-full min-w-0 items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 text-left text-label hover:bg-muted/40",
                      focusRing(),
                      selected?.id === row.id ? "border-primary/40 bg-primary/5" : undefined,
                    )}
                  >
                    <span className="font-mono text-caption text-muted-foreground">{row.id}</span>
                    <span className="min-w-0 flex-1 truncate">{row.title}</span>
                    <Badge variant="outline" className="shrink-0">
                      {bucket ? DEV_COPY.bucketLabels[bucket] : row.status}
                    </Badge>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {selected ? (
        <section
          aria-label={DEV_COPY.releaseRecordTitle}
          data-release-selected={selected.id}
          className="grid gap-3 rounded-xl border bg-card p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-mono text-caption text-muted-foreground">{selected.id}</p>
              <h3 className="mt-0.5 break-words text-label font-semibold">{selected.title}</h3>
            </div>
            <Badge variant="outline" className="shrink-0">
              {DEV_COPY.releaseReleasedAt(selected.status)}
            </Badge>
          </div>
          {deliveryBucketOf(selected) === "released" || isRetro ? (
            <p className="text-caption text-muted-foreground">
              {DEV_COPY.releaseEvidenceSummary(
                evidence.video,
                evidence.sandbox,
                evidence.link,
              )}
            </p>
          ) : (
            <p className="text-caption text-muted-foreground">{DEV_COPY.releaseRecordEmpty}</p>
          )}
          {isRetro ? (
            <RetroArchivePanel requirement={selected} contracts={linked} prd={prd} />
          ) : (
            <p className="text-caption text-muted-foreground">{DEV_COPY.releaseRetroMissing}</p>
          )}
        </section>
      ) : (
        <p className="text-caption text-muted-foreground">{DEV_COPY.releaseNoSelected}</p>
      )}

      <section aria-label={DEV_COPY.archiveDocsTitle} className="grid gap-2 rounded-xl border bg-card p-4">
        <h3 className="text-label font-semibold">{DEV_COPY.archiveDocsTitle}</h3>
        {knowledgeBase.isLoading ? (
          <p role="status" className="flex items-center gap-2 text-caption text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {DEV_COPY.archiveDocsLoading}
          </p>
        ) : knowledgeBase.isError ? (
          <div className="grid gap-1.5">
            <p role="alert" className="text-caption text-destructive">
              {`${DEV_COPY.archiveDocsFailed}${gateErrorMessage(knowledgeBase.error)}`}
            </p>
            <div>
              <Button type="button" variant="outline" size="sm" onClick={knowledgeBase.refresh}>
                {DEV_COPY.archiveDocsRetry}
              </Button>
            </div>
          </div>
        ) : !catalog || catalog.archiveDocs.length === 0 ? (
          <p className="text-caption text-muted-foreground">{DEV_COPY.archiveDocsEmpty}</p>
        ) : (
          <ul className="grid gap-1.5">
            {catalog.archiveDocs.map((doc) => (
              <li
                key={doc.id}
                className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 text-label"
              >
                <span className="min-w-0 flex-1 truncate">{doc.title}</span>
                <Badge variant="outline" className="shrink-0">
                  {DEV_COPY.archiveRevision(doc.revision)}
                </Badge>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onOpenHref(paths.workspace(slug).docDetail(doc.id))}
                >
                  {DEV_COPY.knowledgeArchiveOpen}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label={DEV_COPY.knowledgeReturnTitle} className="grid gap-2 rounded-xl border bg-card p-4">
        <h3 className="text-label font-semibold">{DEV_COPY.knowledgeReturnTitle}</h3>
        <p className="text-caption text-muted-foreground">{DEV_COPY.knowledgeReturnHint}</p>
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              onOpenHref(
                workbenchUrl(slug, "research", {
                  project: project.id,
                  req: selected?.id ?? null,
                }),
              )
            }
          >
            {DEV_COPY.knowledgeReturnOpen}
          </Button>
        </div>
      </section>
    </div>
  );
}
