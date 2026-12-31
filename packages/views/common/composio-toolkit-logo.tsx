"use client";

import { useEffect, useState } from "react";
import { cn } from "@multica/ui/lib/utils";
import { ConfluenceMark } from "../settings/components/confluence-mark";
import { DevOpsMark } from "../settings/components/devops-mark";
import { DingTalkMark } from "../settings/components/dingtalk-mark";
import { LarkMark } from "../settings/components/lark-mark";
import { MasterGoMark } from "../settings/components/mastergo-mark";
import { NexusMark } from "../settings/components/nexus-mark";
import { OnesMark } from "../settings/components/ones-mark";
import { ReviewBoardMark } from "../settings/components/review-board-mark";
import { SonarQubeMark } from "../settings/components/sonarqube-mark";
import { WELINK_LOGO_DATA_URI } from "../apps/components/welink-logo";

const COMPOSIO_LOGO_BASE_URL = "https://logos.composio.dev/api";

export function composioToolkitLogoUrl(slug: string, theme?: "dark") {
  const normalized = slug.trim().toLowerCase();
  if (!normalized) return "";
  const base = `${COMPOSIO_LOGO_BASE_URL}/${encodeURIComponent(normalized)}`;
  return theme === "dark" ? `${base}?theme=dark` : base;
}

function uniqueNonEmpty(values: Array<string | null | undefined>) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const normalized = value?.trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

export function ComposioToolkitLogo({
  slug,
  name,
  fallbackLogo,
  className,
}: {
  slug: string;
  name?: string;
  fallbackLogo?: string | null;
  className?: string;
}) {
  const normalizedSlug = slug.trim().toLowerCase();
  const label = name || slug;
  const initial = label.charAt(0).toUpperCase();
  const dynamicLightLogo = composioToolkitLogoUrl(slug);
  const dynamicDarkLogo = composioToolkitLogoUrl(slug, "dark");
  const lightSources = uniqueNonEmpty([fallbackLogo, dynamicLightLogo]);
  const darkSources = uniqueNonEmpty([dynamicDarkLogo, fallbackLogo, dynamicLightLogo]);
  const [failedLightSources, setFailedLightSources] = useState(0);
  const [failedDarkSources, setFailedDarkSources] = useState(0);

  useEffect(() => {
    setFailedLightSources(0);
    setFailedDarkSources(0);
  }, [slug, fallbackLogo]);

  if (normalizedSlug === "feishu") {
    return (
      <div
        className={cn(
          "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-brand/20 bg-brand/10 text-brand",
          className,
        )}
      >
        <LarkMark className="size-[62%]" />
      </div>
    );
  }

  // DingTalk's official app icon: the white wing mark on its blue tile. The
  // catalog has no logo URL for the native app, so without this branch the
  // card fell back to Composio's placeholder grid. The two stops are the
  // vendor's own tile gradient (dingtalk.com app icon), kept literal because
  // a third-party brand mark must not take the product's brand token.
  if (normalizedSlug === "dingtalk") {
    return (
      <div
        className={cn(
          "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[linear-gradient(180deg,#01B5FF_0%,#0065FF_100%)] text-white",
          className,
        )}
      >
        <DingTalkMark className="size-[84%]" />
      </div>
    );
  }

  // OpenConnector lists ones and confluence with no iconUrl, and the hosted
  // Composio logo endpoints return a placeholder grid for ones and Jira's
  // two-triangle mark for confluence — neither is the vendor's icon. Draw the
  // official marks locally so the common apps keep their real branding.
  if (normalizedSlug === "ones") {
    return (
      <div
        className={cn(
          "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-brand/20 bg-brand/10",
          className,
        )}
      >
        <OnesMark className="h-[66%] w-auto" />
      </div>
    );
  }

  if (normalizedSlug === "confluence") {
    return <ConfluenceMark className={cn("h-8 w-8 shrink-0", className)} />;
  }

  // MasterGo is a built-in remote MCP app with no logo URL in the catalog; the
  // Composio logo endpoint has no artwork for the slug either. Draw the
  // vendor's own mark so the card shows MasterGo's branding.
  if (normalizedSlug === "mastergo") {
    return (
      <div
        className={cn(
          "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-surface-border bg-surface",
          className,
        )}
      >
        <MasterGoMark className="h-[58%] w-auto" />
      </div>
    );
  }

  // The native site apps (RBT, SonarQube, Nexus, DevOps) carry no logo URL in
  // the catalog and the Composio logo endpoint has no artwork for their slugs,
  // returning a grey placeholder grid. Draw each product's own mark locally so
  // the apps directory shows the real branding: RBT uses Review Board's icon,
  // SonarQube SonarSource's, Nexus Sonatype's, and DevOps Poisson's logo.
  if (normalizedSlug === "rbt") {
    return <ReviewBoardMark className={cn("h-8 w-8 shrink-0 object-contain", className)} />;
  }

  if (normalizedSlug === "sonarqube") {
    return <SonarQubeMark className={cn("h-8 w-8 shrink-0 object-contain", className)} />;
  }

  if (normalizedSlug === "nexus") {
    return <NexusMark className={cn("h-8 w-8 shrink-0", className)} />;
  }

  if (normalizedSlug === "devops") {
    return <DevOpsMark className={cn("h-8 w-8 shrink-0 object-contain", className)} />;
  }

  // WeLink reuses the 256x256 "We" asset from VTX-503 (welink-logo.ts) so the
  // app directory, detail, agent settings, add dialog, task apps and binding
  // card all show the same sharp icon without a remote placeholder.
  if (normalizedSlug === "welink") {
    return (
      <img
        src={WELINK_LOGO_DATA_URI}
        alt=""
        className={cn("h-8 w-8 shrink-0 rounded-xs object-contain", className)}
      />
    );
  }

  const imgClassName = cn("h-8 w-8 shrink-0 rounded-xs bg-muted object-contain", className);
  const fallbackClassName = cn(
    "h-8 w-8 shrink-0 items-center justify-center rounded-xs bg-muted text-caption font-medium text-muted-foreground",
    className,
  );
  const lightSrc = lightSources[failedLightSources];
  const darkSrc = darkSources[failedDarkSources];

  return (
    <>
      {lightSrc ? (
        <img
          src={lightSrc}
          alt=""
          className={cn(imgClassName, "dark:hidden")}
          onError={() => setFailedLightSources((n) => n + 1)}
        />
      ) : (
        <div className={cn(fallbackClassName, "flex dark:hidden")}>{initial}</div>
      )}
      {darkSrc ? (
        <img
          src={darkSrc}
          alt=""
          className={cn(imgClassName, "hidden dark:block")}
          onError={() => setFailedDarkSources((n) => n + 1)}
        />
      ) : (
        <div className={cn(fallbackClassName, "hidden dark:flex")}>{initial}</div>
      )}
    </>
  );
}
