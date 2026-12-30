// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createI18n } from "@multica/core/i18n/react";
import { paths } from "@multica/core/paths";
import {
  BILLING_WORKSPACE_SUBSCRIPTIONS_FLAG,
  EXPERIENCE_FEEDBACK_V1_FLAG,
  PLATFORM_ADMIN_GATE_FLAG,
  PLUGINS_V1_FLAG,
} from "@multica/core/feature-flags";
import type { MemberRole } from "@multica/core/types";
import { RESOURCES } from "../locales";
import { BOARDS_BUNDLES, BOARDS_NAMESPACE } from "../boards/i18n";
import enCopy from "../locales/en/feature-map.json";
import zhHansCopy from "../locales/zh-Hans/feature-map.json";
import {
  FEATURE_ENTRIES,
  FEATURE_SECTIONS,
  FEATURE_SPACES,
  activeFeature,
  featureEntry,
  featureEntriesInSection,
  featureHref,
  isAdminFeature,
  isFeatureActive,
  isFeatureVisible,
  visibleFeatures,
  type FeatureCapability,
  type FeatureId,
  type FeatureLabelRef,
  type FeatureViewer,
} from "./registry";
import { splitFeatureKeywords } from "./use-feature-entries";
import { GUEST_SECTIONS, isGuestSection } from "../layout/guest-sections";

const ws = paths.workspace("acme");

function i18nFor(lng: "en" | "zh-Hans") {
  const i18n = createI18n(lng, RESOURCES);
  i18n.addResourceBundle("en", BOARDS_NAMESPACE, BOARDS_BUNDLES.en, true, true);
  i18n.addResourceBundle("zh-Hans", BOARDS_NAMESPACE, BOARDS_BUNDLES["zh-Hans"], true, true);
  return i18n;
}

function resolve(lng: "en" | "zh-Hans", ref: FeatureLabelRef): string {
  const i18n = i18nFor(lng);
  // The selector is typed per namespace; the runtime call is the same for all.
  return i18n.t(ref.key as never, { ns: ref.ns, lng }) as unknown as string;
}

const ALL_CAPABILITIES: ReadonlySet<FeatureCapability> = new Set([
  "boards",
  "password-auth",
  "voice-input",
  "connected-apps",
]);

function viewer(role: MemberRole | null, overrides: Partial<FeatureViewer> = {}): FeatureViewer {
  return {
    role,
    flags: {
      [EXPERIENCE_FEEDBACK_V1_FLAG]: true,
      [PLUGINS_V1_FLAG]: true,
      [BILLING_WORKSPACE_SUBSCRIPTIONS_FLAG]: true,
    },
    capabilities: ALL_CAPABILITIES,
    ...overrides,
  };
}

const ids = (entries: readonly { id: FeatureId }[]) => entries.map((item) => item.id);

function locate(href: string): { pathname: string; searchParams: URLSearchParams } {
  const url = new URL(href, "https://example.test");
  return { pathname: url.pathname, searchParams: url.searchParams };
}

describe("feature registry", () => {
  it("has unique ids", () => {
    const all = ids(FEATURE_ENTRIES);
    expect(new Set(all).size).toBe(all.length);
  });

  it("places every entry in a known section of its own space", () => {
    for (const item of FEATURE_ENTRIES) {
      const section = FEATURE_SECTIONS.find((candidate) => candidate.id === item.section);
      expect(section, item.id).toBeDefined();
      expect(section!.space, item.id).toBe(item.space);
    }
    for (const section of FEATURE_SECTIONS) {
      expect(FEATURE_SPACES.some((space) => space.id === section.space), section.id).toBe(true);
    }
  });

  it("has a name in English and Simplified Chinese for every entry, section and space", () => {
    const refs = [
      ...FEATURE_ENTRIES.map((item) => [item.id, item.label] as const),
      ...FEATURE_SECTIONS.map((item) => [`section:${item.id}`, item.label] as const),
      ...FEATURE_SPACES.map((item) => [`space:${item.id}`, item.label] as const),
    ];
    for (const [id, ref] of refs) {
      const en = resolve("en", ref);
      const zh = resolve("zh-Hans", ref);
      expect(en.trim(), id).not.toBe("");
      expect(zh.trim(), id).not.toBe("");
      // A missing key comes back as its path.
      expect(en, id).not.toMatch(/^[\w-]+(\.[\w-]+)+$/);
      expect(zh, id).not.toMatch(/^[\w-]+(\.[\w-]+)+$/);
    }
  });

  it("has a purpose and keywords in English and Simplified Chinese for every entry", () => {
    const enEntries = enCopy.entries as Record<string, { purpose: string; keywords: string }>;
    const zhEntries = zhHansCopy.entries as Record<string, { purpose: string; keywords: string }>;
    for (const item of FEATURE_ENTRIES) {
      const en = enEntries[item.id];
      const zh = zhEntries[item.id];
      expect(en?.purpose.trim(), item.id).toBeTruthy();
      expect(zh?.purpose.trim(), item.id).toBeTruthy();
      expect(splitFeatureKeywords(en!.keywords).length, item.id).toBeGreaterThan(0);
      expect(splitFeatureKeywords(zh!.keywords).length, item.id).toBeGreaterThan(0);
      // The Chinese purpose is a translation, not a copy of the English.
      expect(zh!.purpose, item.id).toMatch(/[\u4e00-\u9fff]/);
    }
    // No copy for entries that do not exist.
    expect(Object.keys(enEntries).sort()).toEqual(ids(FEATURE_ENTRIES).sort());
    expect(Object.keys(zhEntries).sort()).toEqual(ids(FEATURE_ENTRIES).sort());
  });

  it("lists each entry's current English and Chinese names among its keywords", () => {
    const missing: string[] = [];
    for (const item of FEATURE_ENTRIES) {
      const keywords = [
        ...splitFeatureKeywords(enCopy.entries[item.id].keywords),
        ...splitFeatureKeywords(zhHansCopy.entries[item.id].keywords),
      ].map((keyword) => keyword.toLowerCase());
      for (const lng of ["en", "zh-Hans"] as const) {
        const name = resolve(lng, item.label);
        if (!keywords.includes(name.toLowerCase())) missing.push(`${item.id} (${lng}): ${name}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("keeps every legacy or alternative name searchable", () => {
    const legacy: Partial<Record<FeatureId, string[]>> = {
      boards_efficiency: ["任务看板", "Task board", "协作看板", "Collaboration boards"],
      boards_missions: ["主任务", "Parent tasks"],
      boards_agents: ["智能体关系协同", "Agent relationships"],
      boards_squads: ["小队视角", "Squad view"],
      boards_tasks: ["任务视角", "Task view"],
      boards_pipeline: ["流水线看板", "Pipeline board"],
      boards_code_activity: ["代码仓", "Repositories", "Repos"],
      boards_usage: ["Token 消耗", "Token usage"],
      boards_overview: ["总览"],
      boards_workbench: ["个人工作台"],
      boards_delivery: ["项目交付"],
      boards_ops: ["运维看板"],
      boards_servers: ["服务器"],
      chat_history: ["全部聊天记录", "All chat history"],
      settings_code: ["代码", "Code"],
      settings_servers: ["服务器", "Servers"],
      team_agents: ["共享智能体", "Shared agents", "个人副本", "Personal copy"],
    };
    for (const [id, names] of Object.entries(legacy) as [FeatureId, string[]][]) {
      const keywords = [
        ...splitFeatureKeywords(enCopy.entries[id].keywords),
        ...splitFeatureKeywords(zhHansCopy.entries[id].keywords),
      ].map((keyword) => keyword.toLowerCase());
      for (const name of names) expect(keywords, `${id}: ${name}`).toContain(name.toLowerCase());
    }
  });

  it("leaves the bare Collaboration section name to the Boards panel section", () => {
    const keywords = [
      ...splitFeatureKeywords(enCopy.entries.boards_efficiency.keywords),
      ...splitFeatureKeywords(zhHansCopy.entries.boards_efficiency.keywords),
    ].map((keyword) => keyword.toLowerCase());
    expect(keywords).not.toContain("collaboration");
    expect(keywords).not.toContain("协作");
  });

  it("resolves every href to a workspace route that lights its own entry", () => {
    for (const item of FEATURE_ENTRIES) {
      const href = featureHref(item, ws);
      expect(href.startsWith("/acme/"), item.id).toBe(true);
      const { pathname, searchParams } = locate(href);
      expect(isFeatureActive(item, ws, pathname, searchParams), item.id).toBe(true);
      expect(activeFeature(FEATURE_ENTRIES, ws, pathname, searchParams)?.id, item.id).toBe(item.id);
    }
  });

  it("links the Boards rows to the agreed targets", () => {
    const hrefs = Object.fromEntries(
      FEATURE_ENTRIES.filter((item) => item.space === "boards").map((item) => [item.id, featureHref(item, ws)]),
    );
    expect(hrefs).toEqual({
      boards_platform_admin: "/acme/boards?view=platform",
      boards_ai_delivery: "/acme/boards?view=ai-delivery",
      boards_silicon: "/acme/boards?view=silicon",
      boards_overview: "/acme/overview",
      boards_workbench: "/acme/boards?view=workbench",
      boards_delivery: "/acme/boards?view=delivery",
      boards_efficiency: "/acme/boards",
      boards_missions: "/acme/overview?board=missions",
      boards_agents: "/acme/overview?board=agents",
      boards_squads: "/acme/overview?board=squads",
      boards_tasks: "/acme/overview?board=tasks",
      boards_pipeline: "/acme/boards?view=pipeline",
      boards_code_activity: "/acme/repositories",
      boards_ops: "/acme/boards?view=ops",
      boards_servers: "/acme/servers",
      boards_usage: "/acme/overview?board=usage",
    });
  });

  it("names the Boards rows and sections as agreed", () => {
    const rows = FEATURE_ENTRIES.filter((item) => item.space === "boards").map((item) => [
      item.id,
      resolve("en", item.label),
      resolve("zh-Hans", item.label),
    ]);
    expect(rows).toEqual([
      ["boards_platform_admin", "Platform admin", "平台管理"],
      ["boards_ai_delivery", "AI delivery board", "AI 协同交付看板"],
      ["boards_silicon", "Silicon board", "硅基人看板"],
      ["boards_overview", "Workspace overview", "工作区总览"],
      ["boards_workbench", "My workbench", "个人工作台"],
      ["boards_delivery", "Project delivery", "项目交付"],
      ["boards_efficiency", "Delivery efficiency", "交付效率"],
      ["boards_missions", "Task breakdown", "任务拆解"],
      ["boards_agents", "Agent collaboration", "智能体协作"],
      ["boards_squads", "Squad activity", "小队动态"],
      ["boards_tasks", "Task timeline", "任务时间线"],
      ["boards_pipeline", "Code pipeline", "代码流水线"],
      ["boards_code_activity", "Code activity", "代码活动"],
      ["boards_ops", "Ops board", "运维看板"],
      ["boards_servers", "Servers", "服务器"],
      ["boards_usage", "Usage & cost", "用量与成本"],
    ]);
    const sections = FEATURE_SECTIONS.filter((section) => section.space === "boards").map((section) => [
      resolve("en", section.label),
      resolve("zh-Hans", section.label),
    ]);
    expect(sections).toEqual([
      ["Platform", "平台"],
      ["Overview", "概览"],
      ["Delivery", "交付"],
      ["Collaboration", "协作"],
      ["Engineering & ops", "研发与运维"],
      ["Usage", "用量"],
    ]);
  });

  it("orders the Boards sections and rows as the panel shows them", () => {
    const boards = FEATURE_SECTIONS.filter((section) => section.space === "boards").map((section) => [
      section.id,
      ids(featureEntriesInSection(section.id)),
    ]);
    expect(boards).toEqual([
      ["boards_platform", ["boards_platform_admin", "boards_ai_delivery", "boards_silicon"]],
      ["boards_overview", ["boards_overview", "boards_workbench"]],
      ["boards_delivery", ["boards_delivery", "boards_efficiency", "boards_missions"]],
      ["boards_collaboration", ["boards_agents", "boards_squads", "boards_tasks"]],
      ["boards_engineering", ["boards_pipeline", "boards_code_activity", "boards_ops", "boards_servers"]],
      ["boards_usage", ["boards_usage"]],
    ]);
  });

  it("lights detail and legacy routes on their row", () => {
    const at = (href: string) => {
      const { pathname, searchParams } = locate(href);
      return activeFeature(FEATURE_ENTRIES, ws, pathname, searchParams)?.id ?? null;
    };
    expect(at(ws.repositoryDetail("r1"))).toBe("boards_code_activity");
    expect(at(ws.repositoryActivity("r1", "a1"))).toBe("boards_code_activity");
    expect(at(ws.serverDetail("s1"))).toBe("boards_servers");
    expect(at(`${ws.overview()}?board=unknown`)).toBe("boards_overview");
    expect(at(`${ws.overview()}?board=agents&scope=global`)).toBe("boards_agents");
    expect(at(`${ws.boards()}?view=agents`)).toBe("boards_efficiency");
    expect(at(`${ws.boards()}?tab=list`)).toBe("boards_efficiency");
    expect(at(`${ws.settings()}/servers`)).toBe("settings_servers");
    expect(at(`${ws.settings()}?tab=tokens`)).toBe("settings_access");
    expect(at(`${ws.settings()}?tab=multica-mcp`)).toBe("settings_access");
    expect(at(`${ws.settings()}?tab=labels`)).toBe("settings_taxonomy");
    expect(at(`${ws.settings()}?tab=properties`)).toBe("settings_taxonomy");
    expect(at(ws.chatHistory())).toBe("chat_history");
    expect(at(ws.chatSession("c1"))).toBe("chat");
    expect(at(`${ws.issues()}/MUL-1`)).toBeNull();
  });

  it("splits the workspace's connections into Integrations and Infrastructure", () => {
    const sections = FEATURE_SECTIONS.filter((section) => section.space === "settings").map((section) => [
      section.id,
      resolve("en", section.label),
      resolve("zh-Hans", section.label),
      ids(featureEntriesInSection(section.id)),
    ]);
    expect(sections.slice(-3)).toEqual([
      [
        "settings_integrations",
        "Integrations",
        "集成",
        ["settings_code", "settings_channels", "settings_welink_notify", "settings_mcp", "settings_plugins"],
      ],
      ["settings_infrastructure", "Infrastructure", "基础设施", ["settings_self_hosted", "settings_relays", "settings_servers"]],
      ["settings_device", "This device", "本设备", ["settings_voice_input"]],
    ]);
  });

  it("names the renamed Settings tabs as agreed", () => {
    const names = (["settings_code", "settings_servers", "settings_self_hosted"] as const).map(
      (id) => [id, resolve("en", featureEntry(id).label), resolve("zh-Hans", featureEntry(id).label)],
    );
    expect(names).toEqual([
      ["settings_code", "Code repositories", "代码仓库"],
      ["settings_servers", "Server connections", "服务器连接"],
      ["settings_self_hosted", "Self-hosted cloud", "自托管云端"],
    ]);
  });

  it("gives every Settings tab its own icon", () => {
    const settings = FEATURE_ENTRIES.filter((item) => item.space === "settings");
    expect(new Set(settings.map((item) => item.icon)).size).toBe(settings.length);
    // Boards' Servers read-out keeps the server glyph; managing the
    // connections in Settings uses a different one.
    expect(featureEntry("settings_servers").icon).not.toBe(featureEntry("boards_servers").icon);
  });
});

describe("visibleFeatures", () => {
  it("shows admin-only entries to owners and admins only", () => {
    for (const role of ["owner", "admin"] as const) {
      expect(ids(visibleFeatures(viewer(role)))).toEqual(expect.arrayContaining(["chat_history", "settings_relays"]));
    }
    for (const role of ["member", null] as const) {
      const visible = ids(visibleFeatures(viewer(role)));
      expect(visible).not.toContain("chat_history");
      // Admin-managed pages stay reachable; members see them read-only.
      expect(visible).toEqual(expect.arrayContaining(["settings_members", "settings_relays", "settings_servers"]));
    }
  });

  it("shows everything to an admin with every flag and capability", () => {
    expect(ids(visibleFeatures(viewer("admin")))).toEqual(ids(FEATURE_ENTRIES));
  });

  it("hides flagged entries while their flag is off", () => {
    const visible = ids(visibleFeatures(viewer("admin", { flags: {} })));
    expect(visible).not.toContain("feedback");
    expect(visible).not.toContain("settings_plugins");
    expect(visible).not.toContain("settings_billing");
    expect(visible).toContain("settings_mcp");
  });

  it("shows the platform boards to everyone while the gate is off and to platform administrators only while it is on", () => {
    for (const id of ["boards_platform_admin", "boards_ai_delivery", "boards_silicon"] as const) {
      const entry = featureEntry(id);
      expect(isFeatureVisible(entry, viewer("member"))).toBe(true);
      expect(isFeatureVisible(entry, viewer("member", { flags: { [PLATFORM_ADMIN_GATE_FLAG]: true } }))).toBe(false);
      expect(
        isFeatureVisible(
          entry,
          viewer("member", { flags: { [PLATFORM_ADMIN_GATE_FLAG]: true }, platformAdmin: true }),
        ),
      ).toBe(true);
    }
  });

  it("hides entries whose platform capability is missing", () => {
    const visible = ids(visibleFeatures(viewer("admin", { capabilities: new Set() })));
    expect(visible).not.toContain("boards_overview");
    expect(visible).not.toContain("boards_pipeline");
    expect(visible).not.toContain("settings_voice_input");
    expect(visible).not.toContain("settings_change_password");
    expect(visible).not.toContain("team_apps");
    // Their own routes, not boards: still reachable.
    expect(visible).toContain("boards_code_activity");
    expect(visible).toContain("boards_servers");
  });

  it("gives guests their own issues and personal settings only", () => {
    const visible = visibleFeatures(viewer("guest"));
    expect(visible.every((item) => item.guest)).toBe(true);
    expect(ids(visible)).toContain("work_my_issues");
    expect(ids(visible)).not.toContain("work_views");
    expect(ids(visible)).toContain("settings_profile");
    expect(ids(visible)).not.toContain("boards_overview");
    expect(ids(visible)).not.toContain("settings_members");
  });

  it("shows guests exactly the sections the dashboard guard lets them open", () => {
    const ws = paths.workspace("acme");
    const segment = (item: (typeof FEATURE_ENTRIES)[number]) => featureHref(item, ws).split(/[/?]/)[2] ?? "";
    const guestSegments = new Set(visibleFeatures(viewer("guest")).map(segment));
    expect([...guestSegments].sort()).toEqual([...GUEST_SECTIONS].sort());
    // Nothing a guest is sent away from is listed for them.
    for (const item of visibleFeatures(viewer("guest"))) expect(isGuestSection(segment(item))).toBe(true);
  });

  it("tags admin entries", () => {
    const tagged = ids(FEATURE_ENTRIES.filter(isAdminFeature));
    expect(tagged).toEqual(
      expect.arrayContaining(["chat_history", "settings_relays", "settings_members", "settings_servers"]),
    );
    expect(tagged).not.toContain("settings_profile");
  });
});
