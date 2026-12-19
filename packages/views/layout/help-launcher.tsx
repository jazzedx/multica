"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  CircleHelp,
  Compass,
  Download,
  History,
  Loader2,
  Megaphone,
  MessageCircle,
  Star,
} from "@multica/ui/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { useSidebarSafe } from "@multica/ui/components/ui/sidebar";
import { TooltipHint } from "@multica/ui/components/common/tooltip-hint";
import { useAuthStore } from "@multica/core/auth";
import { useModalStore } from "@multica/core/modals";
import { useConfigStore, useFeatureEnabled } from "@multica/core/config";
import { EXPERIENCE_FEEDBACK_V1_FLAG } from "@multica/core/feature-flags";
import { deploymentOffers } from "@multica/core/deployment";
import { formatStarCount, githubStarsOptions, MULTICA_GITHUB_URL } from "@multica/core/github/stars";
import { createLogger } from "@multica/core/logger";
import { markStarPromptStarred } from "@multica/core/star-prompt";
import { isDesktopShell } from "../platform/local-directory";
import { openExternal } from "../platform/open-external";
import {
  checkDirectGithubStar,
  hasDirectGithubStarBridge,
  starDirectGithubRepo,
  useGithubStarLocalStore,
  type DirectGithubStarGrant,
} from "../platform/github-star";
import { DISCORD_URL, DiscordIcon } from "./discord";
import { GitHubIcon } from "../onboarding/components/brand-icons";
import { useT } from "../i18n";
import { docsLocalePrefix } from "../common/docs-locale";
import { RAIL_ICON_BUTTON_CLASS } from "./rail-styles";
import { CHANGELOG_URL, DOCS_URL, DOWNLOAD_URL } from "./help-links";
import { useWhatsNewMenuPanel, WhatsNewMenuPanel } from "../whats-new/whats-new-menu-panel";
import { FeatureMapDialog } from "../feature-map/feature-map-dialog";
import { useFeedbackHubEntry } from "../modals/feedback-hub-entry";

const logger = createLogger("help-launcher");

export function HelpLauncher() {
  const { t, i18n } = useT("layout");
  const serverVersion = useConfigStore((state) => state.serverVersion);
  // Web-only: offering "download the desktop app" inside the desktop app is
  // nonsense, and this rail is shared — apps/desktop renders the same app
  // shell as the web dashboard, so the entry has to be gated here.
  //
  // No `mounted` deferral (cf. browser-notification-setting.tsx): the desktop
  // renderer is a locally-bundled SPA with no SSR pass, and on web
  // `isDesktopShell()` is false both on the server and after hydration. The
  // markup matches either way, so the link can ship in the SSR payload instead
  // of popping in a frame late.
  const desktop = isDesktopShell();
  const offers = deploymentOffers();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const whatsNew = useWhatsNewMenuPanel();
  // With the feedback hub's flag on, the feedback item may open the hub's
  // create dialog instead (the modal registry routes it); its label then
  // asks who the viewer is (see FeedbackItemLabel).
  const feedbackHubFlag = useFeatureEnabled(EXPERIENCE_FEEDBACK_V1_FLAG, false);
  // The feature map mounts on first open, so Help itself asks nothing about
  // the workspace or the viewer's role.
  const [featureMap, setFeatureMap] = useState({ mounted: false, open: false });
  // Below `md` Help lives in the compact nav sheet, which closes itself only
  // on a pathname change. Feature-map destinations often differ from the
  // current page only in the query (/settings?tab=x), so close it here.
  const sidebar = useSidebarSafe();
  const [open, setOpen] = useState(false);
  const [starring, setStarring] = useState(false);
  const [probeGrant, setProbeGrant] = useState<DirectGithubStarGrant | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Keep server-side no-nag history (`star_prompt_starred_at`, which legacy
  // builds wrote on plain browser-link clicks) separate from locally verified
  // GitHub star state. Only a verified local `gh` probe/mutation shows the
  // "Starred on GitHub" badge in the Help menu.
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const localStarStatus = useGithubStarLocalStore((s) => s.status);
  // Asked only once the menu opens, so closed sessions never call GitHub.
  const { data: stars } = useQuery({ ...githubStarsOptions(), enabled: open && offers.marketing });

  // Probe once per menu open and keep this menu's own probe grant isolated
  // from StarPrompt so neither surface can overwrite the other's target machine.
  useEffect(() => {
    // The GitHub entry is hidden when the deployment offers no marketing
    // links, so there is nothing to probe for.
    if (!open || !userId || !offers.marketing) {
      setProbeGrant(null);
      return;
    }
    if (useGithubStarLocalStore.getState().status === "starred" || !hasDirectGithubStarBridge()) {
      setProbeGrant(null);
      return;
    }
    let cancelled = false;
    const activeUserId = userId;
    void checkDirectGithubStar().then((probe) => {
      if (
        cancelled ||
        !mountedRef.current ||
        (useAuthStore.getState().user?.id ?? null) !== activeUserId
      ) {
        return;
      }
      if (probe.status === "starred") {
        setProbeGrant(null);
        if (!useAuthStore.getState().user?.star_prompt_starred_at) {
          markStarPromptStarred().catch((err) => logger.warn("failed to record existing star", err));
        }
        return;
      }
      setProbeGrant(probe.status === "not_starred" ? probe.grant : null);
    });
    return () => {
      cancelled = true;
    };
  }, [open, userId, offers.marketing]);

  const isVerifiedStarred = localStarStatus === "starred";
  const canDirectStar =
    !isVerifiedStarred && probeGrant !== null && hasDirectGithubStarBridge();

  const handleDirectStar = async () => {
    if (starring || isVerifiedStarred || !probeGrant) return;
    const activeUserId = useAuthStore.getState().user?.id ?? null;
    const activeGrant = probeGrant;
    setStarring(true);
    try {
      const ok = await starDirectGithubRepo(activeGrant);
      // Discard stale completions if the menu unmounted or another account
      // signed in while the request was in flight: never credit the new user
      // and never open an external browser tab on their behalf.
      if (!mountedRef.current || (useAuthStore.getState().user?.id ?? null) !== activeUserId) {
        return;
      }
      if (ok) {
        setProbeGrant(null);
        markStarPromptStarred().catch((err) => logger.warn("failed to record confirmed star", err));
        return;
      }
      setProbeGrant(null);
      openExternal(MULTICA_GITHUB_URL);
      setOpen(false);
    } finally {
      if (mountedRef.current) {
        setStarring(false);
      }
    }
  };
  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <TooltipHint label={t(($) => $.help.trigger)} side="right">
          <DropdownMenuTrigger
            ref={triggerRef}
            aria-label={t(($) => $.help.trigger)}
            className={RAIL_ICON_BUTTON_CLASS}
          >
            <CircleHelp />
          </DropdownMenuTrigger>
        </TooltipHint>
        <DropdownMenuContent
          align="end"
          side="right"
          sideOffset={8}
          className="min-w-40 max-w-56"
        >
          {deploymentOffers().desktopApp && !desktop && (
            <>
              <DropdownMenuItem
                render={
                  <a
                    href={DOWNLOAD_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                  />
                }
              >
                <Download className="h-3.5 w-3.5" />
                {t(($) => $.help.download_desktop)}
                <ArrowUpRight className="size-3 translate-y-px text-faint-foreground" />
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem onClick={() => setFeatureMap({ mounted: true, open: true })}>
            <Compass className="h-3.5 w-3.5" />
            {t(($) => $.help.feature_map)}
          </DropdownMenuItem>
          <DropdownMenuItem
            render={
              <a
                href={`${DOCS_URL}${docsLocalePrefix(i18n.language)}`}
                target="_blank"
                rel="noopener noreferrer"
              />
            }
          >
            <BookOpen className="h-3.5 w-3.5" />
            {t(($) => $.help.docs)}
            <ArrowUpRight className="size-3 translate-y-px text-faint-foreground" />
          </DropdownMenuItem>
          {whatsNew.available && (
            <DropdownMenuItem onClick={whatsNew.show}>
              <Megaphone className="h-3.5 w-3.5" />
              {t(($) => $.whats_new.trigger)}
              {whatsNew.newestUnread && (
                <span
                  data-slot="whats-new-tag"
                  className="ml-auto text-caption font-medium text-brand tabular-nums"
                >
                  {`v${whatsNew.newestUnread}`}
                </span>
              )}
            </DropdownMenuItem>
          )}
          {offers.marketing && (
            <>
          <DropdownMenuItem
            render={
              <a
                href={CHANGELOG_URL}
                target="_blank"
                rel="noopener noreferrer"
              />
            }
          >
            <History className="h-3.5 w-3.5" />
            {t(($) => $.help.changelog)}
            <ArrowUpRight className="size-3 translate-y-px text-faint-foreground" />
          </DropdownMenuItem>
          <DropdownMenuItem
            render={
              <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" />
            }
          >
            <DiscordIcon className="h-3.5 w-3.5" />
            {t(($) => $.help.discord)}
            <ArrowUpRight className="size-3 translate-y-px text-faint-foreground" />
          </DropdownMenuItem>
          {isVerifiedStarred ? (
            <DropdownMenuItem
              render={
                <a href={MULTICA_GITHUB_URL} target="_blank" rel="noopener noreferrer" />
              }
            >
              <Star className="h-3.5 w-3.5 fill-brand text-brand" />
              {t(($) => $.help.starred_on_github)}
              <Check aria-hidden="true" className="ml-auto size-3.5 shrink-0 text-success" />
            </DropdownMenuItem>
          ) : canDirectStar ? (
            <DropdownMenuItem
              closeOnClick={false}
              disabled={starring}
              onClick={(event) => {
                event.preventDefault();
                void handleDirectStar();
              }}
            >
              {starring ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
              ) : (
                <GitHubIcon className="h-3.5 w-3.5" />
              )}
              {starring ? t(($) => $.star_prompt.starring) : t(($) => $.help.star_on_github)}
              {typeof stars === "number" && !starring && (
                <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-caption whitespace-nowrap text-muted-foreground tabular-nums">
                  <Star aria-hidden="true" className="size-3" />
                  {formatStarCount(stars)}
                </span>
              )}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              render={
                <a href={MULTICA_GITHUB_URL} target="_blank" rel="noopener noreferrer" />
              }
            >
              <GitHubIcon className="h-3.5 w-3.5" />
              {t(($) => $.help.star_on_github)}
              {typeof stars === "number" ? (
                <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-caption whitespace-nowrap text-muted-foreground tabular-nums">
                  <Star aria-hidden="true" className="size-3" />
                  {formatStarCount(stars)}
                </span>
              ) : (
                <ArrowUpRight className="size-3 translate-y-px text-faint-foreground" />
              )}
            </DropdownMenuItem>
          )}
            </>
          )}
          <DropdownMenuItem
            onClick={() => useModalStore.getState().open("feedback")}
          >
            {feedbackHubFlag ? (
              <FeedbackItemContent />
            ) : (
              <>
                <MessageCircle className="h-3.5 w-3.5" />
                {t(($) => $.help.feedback)}
              </>
            )}
          </DropdownMenuItem>
          {serverVersion && (
            <>
              <DropdownMenuSeparator />
              {/* DropdownMenuLabel renders Base UI's Menu.GroupLabel, which reads
                  a Menu.Group context and throws if it has no Group ancestor. It
                  must always be wrapped in a DropdownMenuGroup — without it the
                  Help menu crashes the whole app on open (no error boundary sits
                  above the rail). */}
              <DropdownMenuGroup>
                <DropdownMenuLabel className="font-normal break-words">
                  {t(($) => $.help.server_version, { version: serverVersion })}
                </DropdownMenuLabel>
              </DropdownMenuGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <WhatsNewMenuPanel panel={whatsNew} anchor={triggerRef} />
      {featureMap.mounted && (
        <FeatureMapDialog
          open={featureMap.open}
          onOpenChange={(next) => setFeatureMap((prev) => ({ ...prev, open: next }))}
          onNavigate={() => sidebar?.setOpenMobile(false)}
        />
      )}
    </>
  );
}

/**
 * The feedback item's icon and label with the hub's flag on: named after the
 * hub, with the rail footer's Megaphone, when a plain open goes there (not for
 * guests). Mounted only with the flag on, so Help asks about the workspace and
 * role only then.
 */
function FeedbackItemContent() {
  const { t } = useT("layout");
  const hubEntry = useFeedbackHubEntry();
  if (!hubEntry) {
    return (
      <>
        <MessageCircle className="h-3.5 w-3.5" />
        {t(($) => $.help.feedback)}
      </>
    );
  }
  return (
    <>
      <Megaphone className="h-3.5 w-3.5" />
      {t(($) => $.help.feedback_hub)}
    </>
  );
}
