"use client";

import type { CSSProperties } from "react";
import type { AiDeliveryTestStage } from "./ai-delivery-board-model";
import { AgentAvatar } from "./agent-avatar";
import { useAiDeliveryBoardT } from "./i18n";

export function TestCard({ stage }: { stage: AiDeliveryTestStage }) {
  const { t } = useAiDeliveryBoardT();
  return (
    <section className="test-card" data-flow="test">
      <header className="stage-head">
        <span className="stage-badge">{stage.key}</span>
        <div className="stage-heading">
          <h2>{stage.title}</h2>
          <p>{stage.subtitle}</p>
        </div>
        <span className="pill pill-tone-cyan">{stage.agentCount}</span>
        <span className="status-online">
          <span className="dot" />
          {stage.status}
        </span>
      </header>
      <div className="test-body">
        <div className="test-agents">
          {stage.agents.length === 0 ? (
            <div className="work-empty">{t(($) => $.no_test_agents)}</div>
          ) : null}
          {stage.agents.map((agent, index) => {
            const pct = stage.coverage[index]?.value ?? 0;
            const filled = Math.round((pct / 100) * 12);
            return (
              <div key={agent.name} className="test-agent">
                <AgentAvatar name={agent.name} avatarUrl={agent.avatarUrl} status={agent.status} size="md" />
                <span className="agent-copy">
                  <span className="agent-name">
                    {agent.name}
                    <span className="test-queue">{agent.queue}</span>
                  </span>
                  <span className="agent-desc">{agent.desc}</span>
                  <span className="cells" aria-hidden="true">
                    {Array.from({ length: 12 }).map((_, cell) => (
                      <i key={cell} className={cell < filled ? "on" : ""} />
                    ))}
                  </span>
                </span>
              </div>
            );
          })}
        </div>
        <div className="coverage-heading">{stage.coverageTitle ?? t(($) => $.coverage_title)}</div>
        <div className="coverage-row">
          {stage.coverage.map((item) => (
            <div key={item.label} className="coverage-item">
              <div className="donut" style={{ "--pct": item.value } as CSSProperties}>
                <svg viewBox="0 0 44 44" aria-hidden="true">
                  <circle cx="22" cy="22" r="16" fill="none" stroke="var(--border)" strokeWidth="4.5" />
                  <circle
                    cx="22"
                    cy="22"
                    r="16"
                    fill="none"
                    stroke="var(--brand)"
                    strokeWidth="4.5"
                    strokeLinecap="round"
                    strokeDasharray={`${(item.value / 100) * 100.5} 100.5`}
                    transform="rotate(-90 22 22)"
                  />
                </svg>
                <span>{item.value}%</span>
              </div>
              <span className="coverage-label">{item.label}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
