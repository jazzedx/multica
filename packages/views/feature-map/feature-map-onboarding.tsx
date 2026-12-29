"use client";

import { ArrowRight } from "@multica/ui/icons";
import { openCreateIssueWithPreference } from "@multica/core/issues/stores";
import { useWorkspacePaths } from "@multica/core/paths";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { AppLink } from "../navigation";

const STEP_CLASS =
  "group/step flex w-full items-start gap-2 rounded-md border border-transparent p-2 text-left no-underline outline-none transition-colors duration-150 ease-ui-out hover:bg-surface-hover focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none";

function StepBody({ step, title, body }: { step: number; title: string; body: string }) {
  return (
    <>
      <span
        aria-hidden="true"
        className="size-5 shrink-0 rounded-full bg-brand text-center text-caption leading-5 font-medium tabular-nums text-primary-foreground"
      >
        {step}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body font-medium text-foreground">{title}</span>
        <span
          title={body}
          className="mt-0.5 line-clamp-4 text-caption text-muted-foreground max-sm:line-clamp-none"
        >
          {body}
        </span>
      </span>
      <ArrowRight
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-colors group-hover/step:text-foreground"
      />
    </>
  );
}

/**
 * "First use in three steps": a collapsible brand-tinted card between the
 * header and the search box. It belongs to no category and is hidden while a
 * search is active; its collapse state lives with the dialog body so it
 * survives category and search round trips.
 */
export function FeatureMapOnboarding({
  open,
  onToggle,
  onNavigate,
}: {
  open: boolean;
  onToggle: () => void;
  /** Close the dialog and report the navigation, then open the target. */
  onNavigate: () => void;
}) {
  const { t } = useT("feature-map");
  const p = useWorkspacePaths();
  return (
    <section
      data-testid="feature-map-first-use"
      aria-labelledby="fm-first-use"
      data-collapsed={!open}
      className="mx-3 mt-2 shrink-0 rounded-lg border border-brand/16 bg-brand/5 p-2 shadow-surface data-[collapsed=true]:pb-2 sm:mx-5 sm:mt-3 sm:p-3 sm:data-[collapsed=true]:pb-2"
    >
      <div className={cn("flex min-w-0 items-center gap-2 px-1", open ? "pb-1.5 sm:pb-2" : "pb-0")}>
        <span className="shrink-0 text-caption font-medium text-muted-foreground">
          {t(($) => $.dialog.first_use.label)}
        </span>
        <h3 id="fm-first-use" className="min-w-0 truncate text-body font-medium text-foreground">
          {t(($) => $.dialog.first_use.title)}
        </h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls="fm-guide-steps"
          onClick={onToggle}
          className="ml-auto h-7 shrink-0 rounded-md border border-transparent px-2 text-caption text-muted-foreground transition-colors duration-150 ease-ui-out hover:bg-surface-hover hover:text-foreground focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none"
        >
          {open ? t(($) => $.dialog.first_use.collapse) : t(($) => $.dialog.first_use.expand)}
        </button>
      </div>
      {open && (
        <ol id="fm-guide-steps" className="grid grid-cols-1 gap-0.5 sm:grid-cols-3 sm:gap-1">
          <li className="min-w-0">
            <AppLink href={p.runtimes()} onClick={onNavigate} className={STEP_CLASS}>
              <StepBody
                step={1}
                title={t(($) => $.dialog.first_use.connect_title)}
                body={t(($) => $.dialog.first_use.connect_body)}
              />
            </AppLink>
          </li>
          <li className="min-w-0">
            <AppLink href={p.newAgent()} onClick={onNavigate} className={STEP_CLASS}>
              <StepBody
                step={2}
                title={t(($) => $.dialog.first_use.agent_title)}
                body={t(($) => $.dialog.first_use.agent_body)}
              />
            </AppLink>
          </li>
          <li className="min-w-0">
            <button
              type="button"
              onClick={() => {
                onNavigate();
                openCreateIssueWithPreference();
              }}
              className={STEP_CLASS}
            >
              <StepBody
                step={3}
                title={t(($) => $.dialog.first_use.issue_title)}
                body={t(($) => $.dialog.first_use.issue_body)}
              />
            </button>
          </li>
        </ol>
      )}
    </section>
  );
}
