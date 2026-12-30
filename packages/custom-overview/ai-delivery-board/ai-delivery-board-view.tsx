"use client";

import { useRef } from "react";
import type { AiDeliverySnapshot } from "./ai-delivery-board-model";
import { DeliveryCard } from "./delivery-card";
import { EventStream } from "./event-stream";
import { FlowOverlay } from "./flow-overlay";
import { useAiDeliveryBoardT } from "./i18n";
import { KpiRow } from "./kpi-row";
import { LoopShell } from "./loop-shell";
import { StageCard } from "./stage-card";
import { StageNav } from "./stage-nav";
import { TestCard } from "./test-card";

export function AiDeliveryBoardView({ snapshot }: { snapshot: AiDeliverySnapshot }) {
  const { t } = useAiDeliveryBoardT();
  const boardRef = useRef<HTMLDivElement>(null);
  const { pipeline } = snapshot;
  return (
    <div className="ai-delivery-board-view">
      {snapshot.summary ? (
        <div className="status-line">
          <span className="dot" />
          {snapshot.summary}
        </div>
      ) : null}
      <KpiRow kpis={snapshot.kpis} ariaLabel={t(($) => $.kpi_aria)} />
      <StageNav nav={snapshot.stageNav} />
      <div className="board" ref={boardRef}>
        <div className="col-left">
          <StageCard stage={pipeline.requirement} flowName="req-doc" busPrefix="req" />
          <StageCard stage={pipeline.design} flowName="design-spec" busPrefix="design" />
        </div>
        <div className="col-mid">
          <LoopShell
            title={pipeline.loopShell.title}
            subtitle={pipeline.loopShell.subtitle}
            hub={pipeline.hub}
            dev={pipeline.dev}
            fix={pipeline.fix}
            ci={pipeline.ci}
            closureRule={pipeline.closureRule}
          />
        </div>
        <div className="col-right">
          <TestCard stage={pipeline.test} />
          <DeliveryCard stage={pipeline.delivery} />
        </div>
        <FlowOverlay boardRef={boardRef} labels={snapshot.flowLabels} />
      </div>
      <EventStream events={snapshot.events} />
    </div>
  );
}
