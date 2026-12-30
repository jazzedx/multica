"use client";

import type { AiDeliveryDeliveryStage } from "./ai-delivery-board-model";
import { useAiDeliveryBoardT } from "./i18n";

export function DeliveryCard({ stage }: { stage: AiDeliveryDeliveryStage }) {
  const { t } = useAiDeliveryBoardT();
  return (
    <section className="delivery-card" data-flow="deliver">
      <header className="stage-head">
        <span className="stage-badge">{stage.key}</span>
        <div className="stage-heading">
          <h2>{stage.title}</h2>
          <p>{stage.subtitle}</p>
        </div>
        {stage.agentCount ? (
          <span className="pill pill-tone-green">{stage.agentCount}</span>
        ) : null}
        <span className="status-online">
          <span className="dot" />
          {stage.status}
        </span>
      </header>
      <div className="delivery-body">
        <div className="delivery-counts">
          {stage.counts.map((count) => (
            <div key={count.label} className="delivery-count">
              <b>{count.value}</b>
              <span>{count.label}</span>
            </div>
          ))}
        </div>
        <div className="delivery-summary-title">{stage.summaryTitle}</div>
        {stage.progress != null ? (
          <div className="delivery-progress">
            <span>{stage.progressLabel}</span>
            <div className="pb">
              <i style={{ width: `${Math.max(0, Math.min(100, stage.progress))}%` }} />
            </div>
          </div>
        ) : null}
        <div className="recent-merges">
          <div className="recent-merges-title">{t(($) => $.recent_merges_title)}</div>
          {stage.recentMerges && stage.recentMerges.length > 0 ? (
            stage.recentMerges.map((merge) => (
              <div key={`${merge.id}-${merge.time}`} className="recent-merge">
                <span className="recent-merge-id">{merge.id}</span>
                <span className="recent-merge-title">{merge.title}</span>
                <span className="recent-merge-time">{merge.time}</span>
              </div>
            ))
          ) : (
            <div className="work-empty">{t(($) => $.no_merges)}</div>
          )}
        </div>
      </div>
    </section>
  );
}
