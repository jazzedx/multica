"use client";

import { Bot, Code, Coins, GitMerge, Layers, Target, Users } from "@multica/ui/icons";
import type { IconComponent } from "@multica/ui/icons";

export const KPI_ICONS: Record<string, IconComponent> = {
  agents: Bot,
  code: Code,
  layers: Layers,
  merge: GitMerge,
  cost: Coins,
  target: Target,
  users: Users,
};
