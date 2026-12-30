"use client";

import { Check } from "@multica/ui/icons";
import type { AiDeliveryStage } from "./ai-delivery-board-model";
import { AgentAvatar } from "./agent-avatar";
import { useAiDeliveryBoardT } from "./i18n";

export function StageCard({
  stage,
  flowName,
  busPrefix,
}: {
  stage: AiDeliveryStage;
  flowName: string;
  busPrefix: string;
}) {
  const { t } = useAiDeliveryBoardT();
  return (
    <section className={`stage-card tone-${stage.tone}`} data-stage={stage.key}>
      <header className="stage-head">
        <span className="stage-badge">{stage.key}</span>
        <div className="stage-heading">
          <h2>{stage.title}</h2>
          <p>{stage.subtitle}</p>
        </div>
        <span className={`pill pill-tone-${stage.tone}`}>{stage.agentCount}</span>
        <span className="status-online">
          <span className="dot" />
          {stage.status}
        </span>
      </header>
      <div className="stage-body">
        <div className="stage-col col-inputs">
          <div className="col-label">{stage.inputsTitle}</div>
          <div className="col-stack">
            {stage.inputs.map((input) => (
              <div
                key={input.name}
                className={`input-chip tone-${input.tone}`}
                data-bus={`${busPrefix}-input`}
              >
                <span className="input-name">{input.name}</span>
                <span className="input-count">{input.count}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="stage-col col-agents">
          <div className="col-label">{t(($) => $.agents_label)}</div>
          <div className="col-stack">
            {stage.agents.map((agent) => (
              <div
                key={agent.name}
                className={`agent-row ${agent.done ? "is-done" : "is-idle"}`}
                data-bus={`${busPrefix}-agent`}
              >
                <AgentAvatar
                  name={agent.name}
                  avatarUrl={agent.avatarUrl}
                  status={agent.status}
                  size="md"
                />
                <span className="agent-copy">
                  <span className="agent-name">{agent.name}</span>
                  <span className="agent-desc">{agent.desc}</span>
                </span>
                {agent.done ? (
                  <span className="agent-ok">
                    <Check aria-hidden="true" />
                  </span>
                ) : (
                  <span className="agent-dot" />
                )}
              </div>
            ))}
          </div>
        </div>
        <div className="stage-col col-output">
          <div className="col-label">{t(($) => $.output_label)}</div>
          <div className="col-stack col-stack-center">
            <div className="output-card" data-flow={flowName} data-bus={`${busPrefix}-output`}>
              <div className="output-title">{stage.output.title}</div>
              <div className="output-meta">{stage.output.meta}</div>
              <ul className="output-checks">
                {stage.output.checks.map((check) => (
                  <li key={check}>{check}</li>
                ))}
              </ul>
              {stage.output.confirm ? <div className="output-confirm">{stage.output.confirm}</div> : null}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
