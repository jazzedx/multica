import { describe, expect, it } from "vitest";
import type { FlowConfig, FlowStep } from "./contract";
import type { AnalysisPackage } from "./mika-analysis";
import {
  PRODUCT_SUMMARY_LIMIT,
  buildStageProducts,
  chatProductFeed,
  groupProductsByTask,
  kindOfAttachment,
  productCardHasFullText,
  productCardSummary,
  productCommentText,
  productsOfStage,
  pullRequestStateLabel,
  type StageTask,
} from "./stage-products";

const PKG: AnalysisPackage = {
  goal: "支持供应商资质线上审核",
  scope: ["供应商自助上传资质"],
  exclusions: ["不对接工商外部 API"],
  deliverables: ["资质审核页面"],
  acceptance: ["上传后可在线复核"],
  openQuestions: ["黑名单是否一期接入"],
};

function config(): FlowConfig {
  const ids = ["stage_1", "stage_2", "stage_3", "stage_4", "stage_5", "stage_6", "stage_7", "stage_8"];
  const steps: FlowStep[] = ids.map((id, index) => ({
    id,
    order: index + 1,
    title: `真实阶段 ${index + 1}`,
    summary: "",
    handler: { kind: "agent", id: `agent-${index + 1}` },
    role: null,
    expectedOutputs: [],
    assistants: [],
  }));
  return {
    steps,
    gates: [{ id: "stage_6_review", title: "人工审核", summary: "", afterStep: "stage_6", unlocks: ["stage_7", "stage_8"] }],
  };
}

const TASKS: StageTask[] = [
  { id: "child-1", identifier: "MULT-101", title: "登录", status: "in_progress", href: "/issues/child-1" },
  { id: "child-2", identifier: "MULT-102", title: "导出", status: "done", href: "/issues/child-2" },
];

function build() {
  return buildStageProducts({
    config: config(),
    tasks: TASKS,
    dispatchTasks: [
      { childIssueId: "child-1", sourceStep: "stage_3" },
      { childIssueId: "child-2", sourceStep: "stage_4" },
    ],
    artifacts: [
      { step: "stage_2", title: "架构设计文档", docId: "doc-1" },
      { step: "stage_8", title: "复盘纪要", docId: "doc-8" },
    ],
    rootAttachments: [{ id: "a1", filename: "需求访谈.png", created_at: "2026-12-19T05:00:00Z", download_url: "/att/a1" }],
    rootComments: [
      { id: "c0", content: "/note 机器记录", created_at: "2026-12-19T05:01:00Z" },
      { id: "c1", content: "请查看需求说明\n第二行", created_at: "2026-12-19T05:02:00Z" },
      { id: "c2", content: "<!-- workbench:chat role=user --> 问答", created_at: "2026-12-19T05:03:00Z" },
    ],
    rootPullRequests: [{ id: "pr0", number: 9, title: "根需求 MR", state: "open", html_url: "https://gl/mr/9", pr_updated_at: "2026-12-19T05:05:00Z" }],
    taskSources: {
      "child-1": {
        attachments: [
          { id: "a2", filename: "自测记录.md", created_at: "2026-12-19T05:10:00Z", download_url: "/att/a2" },
          { id: "a3", filename: "登录测试报告.xlsx", created_at: "2026-12-19T05:11:00Z", download_url: "/att/a3" },
          { id: "a4", filename: "fix.diff", created_at: "2026-12-19T05:12:00Z", download_url: "/att/a4" },
        ],
        comments: [
          { id: "tc1", content: "自测完成，等待测试", created_at: "2026-12-19T05:13:00Z" },
          { id: "tc2", content: "/note 隐藏记录", created_at: "2026-12-19T05:14:00Z" },
        ],
        pullRequests: [
          { id: "pr1", number: 12, title: "登录实现", state: "merged", html_url: "https://gl/mr/12", merged_at: "2026-12-19T05:15:00Z" },
        ],
      },
      "child-2": {
        comments: [{ id: "tc3", content: "测试通过", created_at: "2026-12-19T05:20:00Z" }],
      },
    },
    returns: [{ fromStep: "stage_6", toStep: "stage_3", open: true }],
    analysis: { pkg: PKG, confirmed: true },
    docHref: (docId) => `/docs/${docId}`,
    taskHref: (taskId) => `/issues/${taskId}`,
  });
}

describe("stage products", () => {
  it("附件类型判断与 PR 状态文案", () => {
    expect(kindOfAttachment("截图.png")).toBe("image");
    expect(kindOfAttachment("登录测试报告.xlsx")).toBe("test_report");
    expect(kindOfAttachment("fix.diff")).toBe("code");
    expect(kindOfAttachment("说明.md")).toBe("attachment");
    expect(pullRequestStateLabel("merged")).toBe("已合并");
    expect(pullRequestStateLabel("open")).toBe("打开");
    expect(pullRequestStateLabel("closed")).toBe("已关闭");
    expect(pullRequestStateLabel("draft")).toBe("草稿");
  });

  it("评论产物过滤 /note 与工作台标记，只保留真实可见评论", () => {
    expect(productCommentText("/note 记录")).toBeNull();
    expect(productCommentText("<!-- workbench:chat role=user --> 问答")).toBeNull();
    expect(productCommentText("<!-- collab:handoff dispatch_key=x -->")).toBeNull();
    expect(productCommentText("  真实评论  ")).toBe("真实评论");
    expect(productCommentText("")).toBeNull();
  });

  it("需求分析/拆分阶段来自真实分析包、Issue 附件与评论", () => {
    const products = productsOfStage(build(), "analysis");
    expect(products.find((product) => product.id === "analysis:package")).toMatchObject({
      kind: "analysis",
      title: "需求分析结果",
      meta: "已确认",
      source: "analysis",
      analysis: PKG,
    });
    expect(products.find((product) => product.id === "attachment:root:a1")).toMatchObject({
      kind: "image",
      title: "需求访谈.png",
      href: "/att/a1",
      source: "attachment",
      versionOrTime: "2026-12-19 05:00",
    });
    const comment = products.find((product) => product.id === "comment:root:c1");
    expect(comment).toMatchObject({
      kind: "record",
      title: "请查看需求说明",
      source: "comment",
      description: "请查看需求说明\n第二行",
    });
    expect(products.some((product) => product.id.includes("c0"))).toBe(false);
    expect(products.some((product) => product.id.includes("c2"))).toBe(false);
  });

  it("登记 Doc 按真实步骤映射到开发方案设计与复盘阶段", () => {
    const products = build();
    expect(productsOfStage(products, "design")).toEqual([
      expect.objectContaining({
        id: "doc:stage_2:doc-1",
        kind: "document",
        title: "架构设计文档",
        href: "/docs/doc-1",
        docId: "doc-1",
        source: "doc",
      }),
    ]);
    expect(productsOfStage(products, "retro")).toEqual([
      expect.objectContaining({ id: "doc:stage_8:doc-8", title: "复盘纪要", href: "/docs/doc-8" }),
    ]);
  });

  it("拆分任务的附件、评论、MR 归到该任务对应阶段，并携带所属拆分任务", () => {
    const develop = productsOfStage(build(), "develop");
    expect(develop.map((product) => [product.id, product.kind, product.taskLabel])).toEqual([
      ["attachment:child-1:a2", "attachment", "MULT-101 登录"],
      ["attachment:child-1:a3", "test_report", "MULT-101 登录"],
      ["attachment:child-1:a4", "code", "MULT-101 登录"],
      ["comment:child-1:tc1", "record", "MULT-101 登录"],
      ["mr:child-1:pr1", "mr", "MULT-101 登录"],
    ]);
    expect(develop.find((product) => product.id === "comment:child-1:tc1")).toMatchObject({
      title: "自测完成，等待测试",
      source: "comment",
      versionOrTime: "2026-12-19 05:13",
    });
    expect(develop.some((product) => product.id.includes("tc2"))).toBe(false);

    const test = productsOfStage(build(), "test");
    expect(test).toEqual([
      expect.objectContaining({
        id: "comment:child-2:tc3",
        kind: "record",
        title: "测试通过",
        taskLabel: "MULT-102 导出",
      }),
    ]);
  });

  it("MR 在开发阶段出现，同时汇总到打回或者合并上线并带合并状态", () => {
    const products = build();
    expect(productsOfStage(products, "release").filter((product) => product.kind === "mr")).toEqual([
      expect.objectContaining({ id: "mr:root:pr0", title: "!9 根需求 MR", meta: "打开", href: "https://gl/mr/9" }),
      expect.objectContaining({
        id: "mr:child-1:pr1:release",
        title: "!12 登录实现",
        meta: "已合并",
        href: "https://gl/mr/12",
        taskLabel: "MULT-101 登录",
        versionOrTime: "2026-12-19 05:15",
      }),
    ]);
    expect(productsOfStage(products, "develop").filter((product) => product.kind === "mr")).toHaveLength(1);
  });

  it("真实退回事实生成打回记录并进入打回或者合并上线阶段", () => {
    const release = productsOfStage(build(), "release");
    expect(release.find((product) => product.source === "return")).toMatchObject({
      title: "打回记录：人工审核 → 开发",
      meta: "修改中",
      kind: "record",
    });
  });

  it("按拆分任务筛选与分组：全部任务按任务分组，单任务只留该任务产物", () => {
    const products = build();
    const developAll = productsOfStage(products, "develop");
    const groups = groupProductsByTask(developAll);
    expect(groups.map((group) => group.taskLabel)).toEqual(["MULT-101 登录"]);
    expect(groups[0]?.products).toHaveLength(5);

    expect(productsOfStage(products, "develop", "child-2")).toEqual([]);
    expect(productsOfStage(products, "test", "child-2")).toHaveLength(1);
    expect(productsOfStage(products, "test", "all")).toHaveLength(1);

    const analysis = groupProductsByTask(productsOfStage(products, "analysis"));
    expect(analysis.map((group) => group.taskId)).toEqual([null]);
  });

  it("打回完成后记录状态为已完成；没有数据时返回空数组，不编造产物", () => {
    const empty = buildStageProducts({
      config: config(),
      tasks: [],
      dispatchTasks: [],
      artifacts: [],
      rootAttachments: [],
      taskSources: {},
      docHref: () => null,
      taskHref: () => null,
    });
    expect(empty).toEqual([]);
    const returned = buildStageProducts({
      config: config(),
      tasks: [],
      dispatchTasks: [],
      artifacts: [],
      rootAttachments: [],
      taskSources: {},
      returns: [{ fromStep: "stage_6", toStep: "stage_3", open: false }],
      docHref: () => null,
      taskHref: () => null,
    });
    expect(returned[0]).toMatchObject({ title: "打回记录：人工审核 → 开发", meta: "已完成" });
  });

  it("聊天产物流去重阶段汇总副本，保留原始产物与顺序", () => {
    const feed = chatProductFeed(build());
    const ids = feed.map((product) => product.id);
    expect(ids).toContain("mr:child-1:pr1");
    expect(ids).not.toContain("mr:child-1:pr1:release");
    expect(ids).toContain("analysis:package");
    expect(ids).toContain("attachment:child-1:a2");
    expect(feed.find((product) => product.id === "mr:child-1:pr1")).toMatchObject({
      title: "!12 登录实现",
      meta: "已合并",
    });
  });

  it("产物卡片摘要：长文本截断折叠，短文本原样，文档/分析/长文可展开全文", () => {
    const longText = "很长的产物说明".repeat(20);
    const long = build().find((product) => product.id === "analysis:package")!;
    const longProduct = { ...long, description: longText };
    expect(productCardSummary(longProduct)).toBe(`${longText.slice(0, PRODUCT_SUMMARY_LIMIT)}…`);
    expect(productCardHasFullText(longProduct)).toBe(true);

    const shortProduct = { ...long, description: "简短摘要", analysis: null, docId: null };
    expect(productCardSummary(shortProduct)).toBe("简短摘要");
    expect(productCardHasFullText(shortProduct)).toBe(false);

    expect(productCardSummary({ ...shortProduct, description: null, meta: "已确认" })).toBe("已确认");
    expect(productCardSummary({ ...shortProduct, description: null, meta: null })).toBe("已产出产物，点击查看详情");
    expect(productCardHasFullText({ ...shortProduct, description: null, docId: "doc-1" })).toBe(true);
    expect(productCardHasFullText({ ...shortProduct, description: null, analysis: PKG })).toBe(true);
  });

  it("真实作者：评论/附件/文档/分析/MR 按目录解析成员与 Agent 名称，不回落阶段处理者", () => {
    const products = buildStageProducts({
      config: config(),
      tasks: [{ id: "child-1", identifier: "MULT-101", title: "登录", status: "in_progress" }],
      dispatchTasks: [{ childIssueId: "child-1", sourceStep: "stage_3" }],
      artifacts: [
        {
          step: "stage_2",
          title: "架构设计文档",
          docId: "doc-1",
          author: { type: "agent", id: "agent-architect" },
        },
      ],
      rootAttachments: [
        {
          id: "a1",
          filename: "需求访谈.png",
          uploader_type: "member",
          uploader_id: "user-zhang",
        },
      ],
      rootComments: [
        {
          id: "c1",
          content: "请查看需求说明",
          author_type: "agent",
          author_id: "agent-writer",
        },
      ],
      rootPullRequests: [
        {
          id: "pr0",
          number: 9,
          title: "根需求 MR",
          state: "open",
          html_url: "https://gl/mr/9",
          author: { type: "member", id: "user-li" },
        },
      ],
      taskSources: {
        "child-1": {
          comments: [
            {
              id: "tc1",
              content: "自测完成",
              author_type: "agent",
              author_id: "agent-tester",
            },
          ],
        },
      },
      analysis: {
        pkg: PKG,
        confirmed: true,
        author: { type: "agent", id: "agent-mika" },
      },
      directory: {
        agents: [
          { id: "agent-architect", name: "Architect" },
          { id: "agent-writer", name: "文档助手" },
          { id: "agent-tester", name: "Tester" },
          { id: "agent-mika", name: "Mika" },
        ],
        members: [
          { id: "member-zhang", name: "张三", userId: "user-zhang" },
          { id: "member-li", name: "李四", userId: "user-li" },
        ],
        squads: [],
      },
      docHref: (docId) => `/docs/${docId}`,
      taskHref: (taskId) => `/issues/${taskId}`,
    });
    const byId = (id: string) => products.find((product) => product.id === id);
    expect(byId("analysis:package")?.author).toEqual({
      type: "agent",
      id: "agent-mika",
      name: "Mika",
    });
    expect(byId("doc:stage_2:doc-1")?.author).toMatchObject({ type: "agent", name: "Architect" });
    expect(byId("attachment:root:a1")?.author).toMatchObject({ type: "member", name: "张三" });
    expect(byId("comment:root:c1")?.author).toMatchObject({ type: "agent", name: "文档助手" });
    expect(byId("mr:root:pr0")?.author).toMatchObject({ type: "member", name: "李四" });
    expect(byId("comment:child-1:tc1")?.author).toMatchObject({ type: "agent", name: "Tester" });
  });
});
