"use client";

import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useConfigStore } from "@multica/core/config";
import { platformAdminAccessOptions } from "@multica/core/company-usage";
import { PLATFORM_ADMIN_GATE_FLAG } from "@multica/core/feature-flags";
import { useCurrentMember } from "@multica/core/permissions";
import { useCurrentWorkspace, useWorkspacePaths, useWorkspaceSlug, type WorkspacePaths } from "@multica/core/paths";
import { useBoardsT } from "../boards/i18n";
import { useComposioAvailable } from "../common/use-composio-available";
import { useT } from "../i18n";
import { localVoiceAPI } from "../platform/local-voice";
import { isDesktopShell } from "../platform/local-directory";
import enCopy from "../locales/en/feature-map.json";
import zhHansCopy from "../locales/zh-Hans/feature-map.json";
import {
  FEATURE_ENTRIES,
  FEATURE_SECTIONS,
  FEATURE_SPACES,
  featureHref,
  isAdminFeature,
  visibleFeatures,
  type FeatureCapability,
  type FeatureEntry,
  type FeatureId,
  type FeatureLabelRef,
  type FeatureSection,
  type FeatureSpace,
  type FeatureSpaceId,
  type FeatureViewer,
} from "./registry";

/** An entry with its copy and href resolved for the current viewer and language. */
export interface ResolvedFeatureEntry extends Omit<FeatureEntry, "unavailableReason"> {
  /** The destination's existing label in the current language. */
  name: string;
  /** One line: what the screen answers or what you do there. */
  purpose: string;
  /**
   * Search terms: this language's keywords plus the English and Simplified
   * Chinese ones (legacy names included), so either language finds it.
   */
  keywords: string[];
  href: string;
  sectionLabel: string;
  spaceLabel: string;
  /** Members see it read-only or not at all; show an "Admin" tag. */
  adminTag: boolean;
  /** Resolved reason the entry cannot be opened, when the registry sets one. */
  unavailableReason?: string;
}

export interface ResolvedFeatureSection extends FeatureSection {
  name: string;
  entries: ResolvedFeatureEntry[];
}

export interface ResolvedFeatureSpace extends FeatureSpace {
  name: string;
  sections: ResolvedFeatureSection[];
}

/** Splits a keyword list written as "a, b, c" (ASCII or full-width commas). */
export function splitFeatureKeywords(value: string): string[] {
  return value
    .split(/[,，]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

const STATIC_KEYWORDS = (id: FeatureId): string[] => [
  ...splitFeatureKeywords(enCopy.entries[id].keywords),
  ...splitFeatureKeywords(zhHansCopy.entries[id].keywords),
];

/**
 * An entry's search keywords: the current language's plus the English and
 * Simplified Chinese ones (legacy names included), de-duplicated. The one
 * merge every registry-backed search uses (feature map, palette, Settings).
 */
export function useFeatureKeywords(): (id: FeatureId) => string[] {
  const { t } = useT("feature-map");
  return useCallback(
    (id: FeatureId) => [
      ...new Set([...splitFeatureKeywords(t(($) => $.entries[id].keywords)), ...STATIC_KEYWORDS(id)]),
    ],
    [t],
  );
}

/** Role, flags and platform capabilities of the current viewer. */
export function useFeatureViewer(): FeatureViewer {
  const wsId = useCurrentWorkspace()?.id ?? "";
  const { role } = useCurrentMember(wsId);
  const flags = useConfigStore((state) => state.featureFlags);
  const passwordAuth = useConfigStore((state) => state.passwordAuth);
  const connectedApps = useComposioAvailable();
  const voiceInput = localVoiceAPI() !== undefined;
  const boards = !isDesktopShell();
  const gateOn = flags?.[PLATFORM_ADMIN_GATE_FLAG] ?? false;
  const client = useContext(QueryClientContext);
  const [platformAdmin, setPlatformAdmin] = useState(false);
  // Only ask who the platform administrators are while the gate is on; with
  // the gate off the entry is visible to everyone and no request is made.
  useEffect(() => {
    if (!gateOn || !client) {
      setPlatformAdmin(false);
      return;
    }
    let alive = true;
    client
      .fetchQuery(platformAdminAccessOptions())
      .then((data) => {
        if (alive) setPlatformAdmin(data.is_platform_admin);
      })
      .catch(() => {
        if (alive) setPlatformAdmin(false);
      });
    return () => {
      alive = false;
    };
  }, [gateOn, client]);
  return useMemo(() => {
    const capabilities = new Set<FeatureCapability>();
    if (boards) capabilities.add("boards");
    if (passwordAuth) capabilities.add("password-auth");
    if (voiceInput) capabilities.add("voice-input");
    if (connectedApps) capabilities.add("connected-apps");
    return { role, flags: flags ?? {}, capabilities, platformAdmin };
  }, [role, flags, passwordAuth, voiceInput, connectedApps, boards, platformAdmin]);
}

/**
 * The current workspace's path builder, kept for as long as the workspace
 * slug stays the same. `useWorkspacePaths` builds a new object on every call,
 * so memos keyed on it would recompute on every render.
 */
export function useStableWorkspacePaths(): WorkspacePaths {
  const slug = useWorkspaceSlug();
  const p = useWorkspacePaths();
  // The builder is a pure function of the slug.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => p, [slug]);
}

/** Resolves a borrowed label in the current language. */
export function useFeatureLabel(): (ref: FeatureLabelRef) => string {
  const { t: tLayout } = useT("layout");
  const { t: tOverview } = useT("overview");
  const { t: tSettings } = useT("settings");
  const { t: tAuth } = useT("auth");
  const { t: tIssues } = useT("issues");
  const { t: tChat } = useT("chat");
  const { t: tFeatureMap } = useT("feature-map");
  const { t: tBoards } = useBoardsT();
  return useCallback(
    (ref: FeatureLabelRef): string => {
      switch (ref.ns) {
        case "layout":
          return tLayout(ref.key);
        case "overview":
          return tOverview(ref.key);
        case "boards":
          return tBoards(ref.key);
        case "settings":
          return tSettings(ref.key);
        case "auth":
          return tAuth(ref.key);
        case "issues":
          return tIssues(ref.key);
        case "chat":
          return tChat(ref.key);
        case "feature-map":
          return tFeatureMap(ref.key);
      }
    },
    [tLayout, tOverview, tBoards, tSettings, tAuth, tIssues, tChat, tFeatureMap],
  );
}

/**
 * Every entry the current viewer may open (role, guest access, flags and
 * platform applied), in display order, with name, purpose, keywords, href
 * and section/space names resolved. Pass `viewer` to resolve for someone
 * else (tests, previews).
 */
export function useFeatureEntries(options: { viewer?: FeatureViewer } = {}): ResolvedFeatureEntry[] {
  const currentViewer = useFeatureViewer();
  const viewer = options.viewer ?? currentViewer;
  const p = useStableWorkspacePaths();
  const resolveLabel = useFeatureLabel();
  const keywordsOf = useFeatureKeywords();
  const { t } = useT("feature-map");
  return useMemo(() => {
    const sectionNames = new Map(FEATURE_SECTIONS.map((section) => [section.id, resolveLabel(section.label)]));
    const spaceNames = new Map(FEATURE_SPACES.map((space) => [space.id, resolveLabel(space.label)]));
    return visibleFeatures(viewer, FEATURE_ENTRIES).map((item) => ({
      ...item,
      name: resolveLabel(item.label),
      purpose: t(($) => $.entries[item.id].purpose),
      keywords: keywordsOf(item.id),
      href: featureHref(item, p),
      sectionLabel: sectionNames.get(item.section) ?? "",
      spaceLabel: spaceNames.get(item.space) ?? "",
      adminTag: isAdminFeature(item),
      unavailableReason: item.unavailableReason ? resolveLabel(item.unavailableReason) : undefined,
    }));
  }, [viewer, p, resolveLabel, keywordsOf, t]);
}

/** Visible entries grouped by space and section; empty sections and spaces are left out. */
export function groupFeatureEntries(
  entries: readonly ResolvedFeatureEntry[],
  resolveLabel: (ref: FeatureLabelRef) => string,
): ResolvedFeatureSpace[] {
  return FEATURE_SPACES.map((space) => ({
    ...space,
    name: resolveLabel(space.label),
    sections: FEATURE_SECTIONS.filter((section) => section.space === space.id)
      .map((section) => ({
        ...section,
        name: resolveLabel(section.label),
        entries: entries.filter((item) => item.section === section.id),
      }))
      .filter((section) => section.entries.length > 0),
  })).filter((space) => space.sections.length > 0);
}

/** `useFeatureEntries` grouped by space and section. */
export function useFeatureSpaces(options: { viewer?: FeatureViewer } = {}): ResolvedFeatureSpace[] {
  const entries = useFeatureEntries(options);
  const resolveLabel = useFeatureLabel();
  return useMemo(() => groupFeatureEntries(entries, resolveLabel), [entries, resolveLabel]);
}

/** The sections of one space with their visible entries (the Boards panel's rows). */
export function useFeatureSections(
  space: FeatureSpaceId,
  options: { viewer?: FeatureViewer } = {},
): ResolvedFeatureSection[] {
  const spaces = useFeatureSpaces(options);
  return useMemo(() => spaces.find((item) => item.id === space)?.sections ?? [], [spaces, space]);
}
