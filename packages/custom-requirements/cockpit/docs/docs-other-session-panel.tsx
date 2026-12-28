"use client";

import { Button } from "@multica/ui/components/ui/button";
import { DOCS_COPY } from "./copy";
import { DOCS_SCENARIOS, type DocsScenarioId } from "./scenario-model";
import type { ScenarioTranscriptMessage } from "./scenario-artifact-model";

export interface OtherSessionArtifactPanelProps {
  sessionId: string;
  sessionTitle: string | null;
  messages: readonly ScenarioTranscriptMessage[];
  onStartNew: () => void;
  onConvert: (scenarioId: DocsScenarioId) => void;
}

function focusRing() {
  return "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
}

const PREVIEW_LIMIT = 120;

function lastMessagePreview(messages: readonly ScenarioTranscriptMessage[]): string | null {
  const last = messages.at(-1);
  const content = last?.content.trim() ?? "";
  if (!content) return null;
  return content.length > PREVIEW_LIMIT ? `${content.slice(0, PREVIEW_LIMIT)}…` : content;
}

/**
 * 「其他」分类会话的专用右侧面板：说明会话来源、展示会话概要，并提供
 * 「新开文档场景 / 转为某写作场景」两个下一步。纯展示组件，不直接访问
 * store 或 API；状态与副作用由壳通过回调注入。
 */
export function OtherSessionArtifactPanel({
  sessionId,
  sessionTitle,
  messages,
  onStartNew,
  onConvert,
}: OtherSessionArtifactPanelProps) {
  const copy = DOCS_COPY.otherSession;
  const title = sessionTitle?.trim() || copy.untitledSession;
  const preview = lastMessagePreview(messages);

  return (
    <div
      data-other-session-panel
      data-other-session-id={sessionId}
      className="grid gap-3 rounded-lg border bg-background p-3"
    >
      <div className="grid gap-1">
        <p data-other-session-title className="text-body font-medium text-foreground">
          {copy.panelTitle}
        </p>
        <p
          data-other-session-description
          className="break-words text-caption text-muted-foreground"
        >
          {copy.description}
        </p>
      </div>

      <section
        aria-label={copy.summaryTitle}
        data-other-session-summary
        className="grid gap-1.5 rounded-md border bg-muted/30 p-2.5 text-caption"
      >
        <p className="font-medium text-foreground">{copy.summaryTitle}</p>
        <div className="grid gap-0.5">
          <span className="text-muted-foreground">{copy.sessionTitleLabel}</span>
          <span className="break-words text-foreground">{title}</span>
        </div>
        <div className="grid gap-0.5">
          <span className="text-muted-foreground">{copy.lastMessageLabel}</span>
          <span className="break-words text-foreground">
            {preview ?? copy.noMessages}
          </span>
        </div>
        <p className="text-muted-foreground">{copy.messageCount(messages.length)}</p>
      </section>

      <p data-other-session-guidance className="break-words text-caption text-muted-foreground">
        {copy.guidance}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="xs"
          variant="brand"
          data-other-session-new
          onClick={onStartNew}
          className={focusRing()}
        >
          {copy.startNewAction}
        </Button>
      </div>

      <div className="grid gap-1.5">
        <p className="text-caption font-medium text-muted-foreground">{copy.convertLabel}</p>
        <div className="flex flex-wrap gap-1.5">
          {DOCS_SCENARIOS.map((scenario) => (
            <Button
              key={scenario.id}
              type="button"
              size="xs"
              variant="outline"
              data-other-session-convert={scenario.id}
              onClick={() => onConvert(scenario.id)}
              className={focusRing()}
            >
              {copy.convertAction(scenario.label)}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}
