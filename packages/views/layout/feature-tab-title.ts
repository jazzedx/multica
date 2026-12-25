"use client";

import { useMemo } from "react";
import { paths, standalonePageIcon, type RouteIconName } from "@multica/core/paths";
import { FEATURE_ENTRIES, activeFeature, type FeatureEntry } from "../feature-map/registry";
import { useFeatureLabel } from "../feature-map/use-feature-entries";
import type { TabPresentationResult } from "./tab-presentation";

// Surfaces whose one route hosts several registry destinations, told apart
// by the query string (`/boards?view=…`, `/overview?board=…`). The generic
// page title would name them all alike.
const MULTI_BOARD_SEGMENTS = new Set(["boards", "overview"]);

function splitUrl(url: string): { pathname: string; searchParams: URLSearchParams } {
  const [beforeHash = ""] = url.split("#", 1);
  const queryIdx = beforeHash.indexOf("?");
  return queryIdx === -1
    ? { pathname: beforeHash, searchParams: new URLSearchParams() }
    : { pathname: beforeHash.slice(0, queryIdx), searchParams: new URLSearchParams(beforeHash.slice(queryIdx + 1)) };
}

/**
 * The feature registry entry that names a tab URL, for the surfaces the
 * generic tab subject cannot tell apart (board variants) or does not know
 * (standalone pages). Null for every other URL, which keeps its upstream
 * presentation.
 */
export function featureForTabUrl(url: string): FeatureEntry | null {
  const { pathname, searchParams } = splitUrl(url);
  const [slug, segment = ""] = pathname.split("/").filter(Boolean);
  if (!slug) return null;
  if (!MULTI_BOARD_SEGMENTS.has(segment) && !standalonePageIcon(pathname)) return null;
  return activeFeature(FEATURE_ENTRIES, paths.workspace(slug), pathname, searchParams);
}

export interface FeatureTabOverlay {
  title: string;
  /** Only for standalone pages, which have no tab icon of their own. */
  icon: RouteIconName | null;
}

/** The registry name (and, for standalone pages, icon) for a tab URL. */
export function useFeatureTab(url: string): FeatureTabOverlay | null {
  const label = useFeatureLabel();
  return useMemo(() => {
    const entry = featureForTabUrl(url);
    if (!entry) return null;
    return { title: label(entry.label), icon: standalonePageIcon(url) };
  }, [url, label]);
}

/** Applies a registry name over the generic presentation of the same URL. */
export function withFeatureTab(
  overlay: FeatureTabOverlay | null,
  result: TabPresentationResult,
): TabPresentationResult {
  if (!overlay) return result;
  return {
    ...result,
    title: overlay.title,
    titleResolved: true,
    visual: overlay.icon ? { kind: "icon", icon: overlay.icon } : result.visual,
  };
}
