"use client";

import { Check } from "@multica/ui/icons";
import type { AiDeliveryDeliveryStage } from "./ai-delivery-board-model";

export function DeliveryCard({ stage }: { stage: AiDeliveryDeliveryStage }) {
  return (
    <section className="delivery-card" data-flow="deliver">
      <header className="stage-head">
        <span className="stage-badge">{stage.key}</span>
        <div className="stage-heading">
          <h2>{stage.title}</h2>
          <p>{stage.subtitle}</p>
        </div>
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
        <div className="delivery-summary">
          <div className="delivery-summary-title">{stage.summaryTitle}</div>
          {stage.summaryChecks.map((check) => (
            <div key={check} className="delivery-check">
              <span>
                <Check aria-hidden="true" />
              </span>
              {check}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
