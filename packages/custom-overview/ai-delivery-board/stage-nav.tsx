"use client";

import type { AiDeliveryStageNav } from "./ai-delivery-board-model";
import { useAiDeliveryBoardT } from "./i18n";

export function StageNav({ nav }: { nav: AiDeliveryStageNav }) {
  const { t } = useAiDeliveryBoardT();
  const linkByFrom = new Map(nav.links.map((link) => [link.from, link]));
  return (
    <nav className="stage-nav" aria-label={t(($) => $.stage_nav_aria)}>
      <div className="nav-title">
        <span className="nav-title-dot" />
        {nav.title}
      </div>
      {nav.stages.map((stage, index) => {
        if (stage.key === "03-04") {
          const [devName = "开发实现", fixName = "问题修复"] = stage.name.split(" · ");
          return (
            <div key={stage.key} className="nav-stage-wrap">
              <div className="nav-stage nav-stage-wide tone-blue-red is-active">
                <span className="stage-num blue">03</span>
                <span className="stage-name">{devName}</span>
                <span className="stage-sep">·</span>
                <span className="stage-num red">04</span>
                <span className="stage-name">{fixName}</span>
                <span className="stage-meta">{stage.meta}</span>
              </div>
              <div className="nav-bi-arrows" aria-label={t(($) => $.nav_bug_return)}>
                <span className="nav-bi-top">
                  <span>{t(($) => $.nav_mr_test)}</span>
                  <i />
                </span>
                <span className="nav-bi-bottom">
                  <span>{t(($) => $.nav_bug_return)}</span>
                  <i />
                </span>
              </div>
            </div>
          );
        }
        const link = linkByFrom.get(index);
        return (
          <div key={stage.key} className="nav-stage-wrap">
            <div className={`nav-stage tone-${stage.tone}`}>
              <span className="stage-num">{stage.key}</span>
              <span className="stage-name">{stage.name}</span>
              <span className="stage-meta">{stage.meta}</span>
            </div>
            {link ? (
              <div className={`nav-link tone-${link.tone}`}>
                <span>{link.label}</span>
                <i />
              </div>
            ) : null}
          </div>
        );
      })}
      <div className="nav-online">
        <span className="dot" />
        {nav.online}
      </div>
    </nav>
  );
}
