"use client";

import type { AiDeliveryTestStage } from "./ai-delivery-board-model";
import { AgentAvatar } from "./agent-avatar";
import { ProgressRing } from "./progress-ring";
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
        <div className="col-label">{t(($) => $.test_agents_label)}</div>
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
              <ProgressRing value={item.value} size={72} />
              <span className="coverage-label">{item.label}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
