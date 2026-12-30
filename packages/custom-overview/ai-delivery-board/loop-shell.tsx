"use client";

import { Check } from "@multica/ui/icons";
import type {
  AiDeliveryClosureRule,
  AiDeliveryGate,
  AiDeliveryHub,
  AiDeliveryWorkGroup,
  AiDeliveryWorkItem,
} from "./ai-delivery-board-model";
import { AgentAvatar } from "./agent-avatar";
import { BotGlyph } from "./bot-glyph";
import { useAiDeliveryBoardT } from "./i18n";

function WorkItem({ item, tone }: { item: AiDeliveryWorkItem; tone: "blue" | "red" }) {
  return (
    <div className={`work-item tone-${tone}`}>
      <div className="work-top">
        <AgentAvatar name={item.label} avatarUrl={item.avatarUrl} status={item.status} size="sm" />
        <span className="work-label">{item.label}</span>
        <span className="work-id">{item.id}</span>
        <span className="work-name">{item.name}</span>
        <span className="work-meta">{item.meta}</span>
        <span className="work-pct">{item.progress}%</span>
      </div>
      <div className="work-steps">
        {item.steps.map((step) => (
          <span
            key={step.name}
            className={`step ${step.done ? "is-done" : ""} ${step.active ? "is-active" : ""}`}
          >
            {step.name}
          </span>
        ))}
      </div>
      <div className="work-bar">
        <span style={{ width: `${item.progress}%` }} />
      </div>
      <div className="work-log">{item.log}</div>
    </div>
  );
}

function HubColumn({ hub }: { hub: AiDeliveryHub }) {
  const { t } = useAiDeliveryBoardT();
  return (
    <aside className="hub-col">
      <div className="hub-card" data-flow="hub" data-bus="hub">
        <BotGlyph size={48} tone="blue" />
        <div className="hub-title">{hub.title}</div>
        <div className="hub-sub">{hub.subtitle}</div>
      </div>
      <div className="hub-autopull">
        <span className="hub-autopull-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6" />
          </svg>
        </span>
        {hub.autoPull}
      </div>
      <div className="hub-stats">
        {hub.stats.map((stat) => (
          <div key={stat.label} className="hub-stat">
            <b>{stat.value}</b>
            <span>{stat.label}</span>
          </div>
        ))}
      </div>
      <div className="hub-meta">{hub.meta}</div>
      <div className="queue-title">{hub.queueTitle}</div>
      <div className="queue-list">
        {hub.queue.length === 0 ? (
          <div className="queue-empty">{t(($) => $.no_queue)}</div>
        ) : (
          hub.queue.map((item) => (
            <div key={item.id} className="queue-item">
              <span className="queue-id">{item.id}</span>
              <span>{item.name}</span>
            </div>
          ))
        )}
      </div>
    </aside>
  );
}

function WorkGroupCard({ group }: { group: AiDeliveryWorkGroup }) {
  const { t } = useAiDeliveryBoardT();
  const isFix = group.tone === "red";
  return (
    <section
      className={`loop-card tone-${group.tone}`}
      data-bus={isFix ? "fix" : "dev"}
      data-flow={isFix ? "fix" : undefined}
    >
      <header className="loop-head">
        <span className="stage-badge">{group.key}</span>
        <div className="loop-heading">
          <h3>{group.title}</h3>
          <p>{group.subtitle}</p>
        </div>
        {group.agentCount ? (
          <span className={`pill pill-tone-${group.tone}`}>{group.agentCount}</span>
        ) : null}
        <span className="status-online">
          <span className="dot" />
          {group.status}
        </span>
      </header>
      <div className="work-list">
        {group.items.length === 0 ? (
          <div className="work-empty">{t(($) => $.no_active_tasks)}</div>
        ) : (
          group.items.map((item) => (
            <WorkItem key={`${item.label}-${item.id}`} item={item} tone={group.tone} />
          ))
        )}
      </div>
    </section>
  );
}

function GateCard({ gate }: { gate: AiDeliveryGate }) {
  const { t } = useAiDeliveryBoardT();
  return (
    <aside className="ci-card" data-flow="ci" data-bus="ci">
      <BotGlyph size={40} tone="purple" />
      <div className="ci-head">
        <div>
          <div className="ci-title">{gate.title}</div>
          <div className="ci-sub">{gate.subtitle}</div>
        </div>
      </div>
      <div className="ci-list">
        {gate.checks.map((check) => (
          <div key={check.name} className="ci-item">
            <span className="ci-check">
              <Check aria-hidden="true" />
            </span>
            <span className="ci-copy">
              <b>{check.name}</b>
              <small>{check.desc}</small>
            </span>
          </div>
        ))}
      </div>
      <div className="ci-footer">{gate.footer}</div>
      {gate.recent && gate.recent.length > 0 ? (
        <div className="ci-recent">
          <div className="ci-recent-title">{t(($) => $.ci_recent_title)}</div>
          {gate.recent.map((item) => (
            <div key={`${item.sha}-${item.time}`} className="ci-recent-item">
              <span className="ci-recent-sha">{item.sha}</span>
              <span className={`ci-recent-state ${item.state === "passed" ? "is-passed" : "is-failed"}`}>
                {item.state === "passed" ? t(($) => $.ci_passed) : t(($) => $.ci_failed)}
              </span>
              <span className="ci-recent-time">{item.time}</span>
            </div>
          ))}
        </div>
      ) : null}
    </aside>
  );
}

export function LoopShell({
  title,
  subtitle,
  hub,
  dev,
  fix,
  ci,
  closureRule,
}: {
  title: string;
  subtitle: string;
  hub: AiDeliveryHub;
  dev: AiDeliveryWorkGroup;
  fix: AiDeliveryWorkGroup;
  ci: AiDeliveryGate;
  closureRule: AiDeliveryClosureRule;
}) {
  const { t } = useAiDeliveryBoardT();
  return (
    <section className="loop-shell">
      <header className="loop-shell-head">
        <span className="stage-badge">03</span>
        <div className="loop-shell-heading">
          <h2>{title}</h2>
          <p>{subtitle}</p>
        </div>
        <span className="pill pill-tone-blue">{t(($) => $.parallel_label)}</span>
        <span className="status-online">
          <span className="dot" />
          {t(($) => $.status.online)}
        </span>
      </header>
      <div className="loop-body">
        <HubColumn hub={hub} />
        <div className="loop-center">
          <WorkGroupCard group={dev} />
          <WorkGroupCard group={fix} />
        </div>
        <GateCard gate={ci} />
      </div>
      <footer className="closure-bar">
        <div className="closure-no">
          <span className="closure-badge no">{closureRule.no.badge}</span>
          <span>{closureRule.no.text}</span>
        </div>
        <div className="closure-yes">
          <span className="closure-badge yes">{closureRule.yes.badge}</span>
          <span>{closureRule.yes.text}</span>
        </div>
      </footer>
    </section>
  );
}
