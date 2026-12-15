import type { CSSProperties } from "react";
import {
  Archive,
  Brain,
  Code2,
  FileSearch,
  ListChecks,
  Package,
  Rocket,
  ShieldCheck,
  Users,
  type IconComponent,
} from "@multica/ui/icons";
import type { NodeIcon, NodeStatus, PhaseId } from "./model";

export const DELIVERY_COLORS = {
  page: "#060910",
  canvas: "#070c13",
  panel: "#080e16",
  surface: "#0a1019",
  raised: "#0c151f",
  node: "#0c141e",
  selectedNode: "#0d1620",
  candidate: "#0b121b",
  hover: "#142230",
  nodeHover: "#111e2a",
  selected: "#102631",
  border: "#1b2a3a",
  borderSoft: "#1b2a38",
  borderStrong: "#2c5063",
  heading: "#edf5fb",
  text: "#e8f0f8",
  body: "#b8c7d4",
  muted: "#718399",
  subtle: "#60768a",
  faint: "#415a6f",
  active: "#47d7ff",
  activeBright: "#75d9f2",
  success: "#52e0ad",
  successInk: "#07120e",
  warning: "#f7bf65",
  planning: "#a78bfa",
  return: "#d99a58",
  returnMuted: "#ad8154",
  path: "#3c7f96",
  pathLocked: "#3b5064",
  track: "#1c2a37",
  gate: "#17150f",
  gateBorder: "#b88a48",
  gateText: "#d8b67d",
  gateMuted: "#7b6b50",
  focus: "#8be7ff",
  metricTrack: "#294253",
  grid: "rgba(74,101,128,.08)",
  activeGlow: "rgba(71,215,255,.1)",
  eventGlow: "rgba(71,215,255,.5)",
  gateGlow: "rgba(247,191,101,.12)",
  shadow: "rgba(0,0,0,.2)",
} as const;

export const DELIVERY_THEME = Object.fromEntries(
  Object.entries(DELIVERY_COLORS).map(([name, value]) => [
    `--delivery-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
    value,
  ]),
) as CSSProperties;

export const NODE_ICONS: Record<NodeIcon, IconComponent> = {
  leader: Users,
  architect: Brain,
  developer: Code2,
  reviewer: ShieldCheck,
  qa: ListChecks,
  build: Package,
};

export const STATUS_COLORS: Record<NodeStatus, string> = {
  completed: DELIVERY_COLORS.success,
  running: DELIVERY_COLORS.active,
  waiting: DELIVERY_COLORS.warning,
  locked: DELIVERY_COLORS.muted,
};

export const PHASE_PRESENTATION: Record<PhaseId, { icon: IconComponent; color: string }> = {
  requirements: { icon: FileSearch, color: DELIVERY_COLORS.success },
  development: { icon: Code2, color: DELIVERY_COLORS.active },
  release: { icon: Rocket, color: DELIVERY_COLORS.warning },
  retrospective: { icon: Archive, color: DELIVERY_COLORS.planning },
};
