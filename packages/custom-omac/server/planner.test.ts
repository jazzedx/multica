// @vitest-environment node

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createDraftBlueprint, finalizeWishPlan, type WishPlanRequest } from "../model.ts";
import { loadConfig, type BridgeConfig } from "./config.ts";
import {
  createPlanner,
  LocalWishPlanner,
  OpenAiCompatibleWishPlanner,
  PlannerError,
} from "./planner.ts";

function plannerConfig(overrides: Partial<BridgeConfig> = {}): BridgeConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    workspaceDir: "/tmp/workspace",
    omacDir: "/tmp/workspace/.omac",
    multicaTimeoutMs: 5_000,
    allowedOrigins: [],
    plannerBaseUrl: "http://planner.test/v1",
    plannerApiKey: "secret-key",
    plannerModel: "planner-model",
    plannerTimeoutMs: 1_000,
    ...overrides,
  };
}

function completion(content: string, status = 200): Response {
  return new Response(JSON.stringify({
    choices: [{ message: { content } }],
  }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const firstRequest: WishPlanRequest = {
  blueprint: null,
  wish: "实现交付控制台",
  attachments: [{ kind: "repo", path: "src/app.tsx" }],
  history: [],
};

describe("OpenAiCompatibleWishPlanner", () => {
  it("calls an OpenAI-compatible endpoint and parses a fenced blueprint JSON reply", async () => {
    const draft = createDraftBlueprint("实现交付控制台", firstRequest.attachments);
    const replyPayload = { blueprint: draft, reply: "已拆分为实现与评审任务" };
    const fetchMock = vi.fn().mockResolvedValue(
      completion(`\`\`\`json\n${JSON.stringify(replyPayload)}\n\`\`\``),
    );
    const planner = new OpenAiCompatibleWishPlanner(plannerConfig(), fetchMock as unknown as typeof fetch);

    const result = await planner.plan(firstRequest);
    expect(result.reply).toBe("已拆分为实现与评审任务");
    expect(result.blueprint.tasks.map((task) => task.id)).toEqual(["TASK-1", "TASK-2"]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://planner.test/v1/chat/completions");
    const headers = new Headers(init.headers);
    expect(headers.get("Authorization")).toBe("Bearer secret-key");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: "planner-model", stream: false });
    expect(body.messages[0]).toMatchObject({ role: "system" });
    const userPayload = JSON.parse(body.messages[1].content);
    expect(userPayload).toMatchObject({
      wish: "实现交付控制台",
      feedback: null,
      blueprint: null,
      attachments: firstRequest.attachments,
      history: [],
      requirementContext: null,
    });
  });

  it("forwards requirement context to the model planner payload", async () => {
    const draft = createDraftBlueprint("实现交付控制台");
    const fetchMock = vi.fn().mockResolvedValue(
      completion(JSON.stringify({ blueprint: draft, reply: "已结合需求拆解" })),
    );
    const planner = new OpenAiCompatibleWishPlanner(plannerConfig(), fetchMock as unknown as typeof fetch);
    const requirementContext = {
      id: "REQ-0241",
      issueId: "issue-uuid-1",
      title: "跨端消息已读同步",
      issueContent: "需求正文",
      prdDocId: "doc-1",
      prdTitle: "PRD",
      prdContent: "PRD 正文",
      openQuestions: [{ question: "支付方式？", blocking: true }],
    };

    await planner.plan({ ...firstRequest, requirementContext });
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1].body));
    expect(JSON.parse(body.messages[1].content).requirementContext).toEqual(requirementContext);
    expect(body.messages[0].content).toContain("requirementContext");
  });

  it("repairs an invalid first response once and fails after two invalid replies", async () => {
    const draft = createDraftBlueprint("实现交付控制台");
    const valid = JSON.stringify({ blueprint: draft, reply: "修复后的蓝图" });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(completion("not json"))
      .mockResolvedValueOnce(completion(valid));
    const planner = new OpenAiCompatibleWishPlanner(plannerConfig(), fetchMock as unknown as typeof fetch);

    await expect(planner.plan(firstRequest)).resolves.toMatchObject({ reply: "修复后的蓝图" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const repairBody = JSON.parse(String(fetchMock.mock.calls[1]![1].body));
    expect(repairBody.messages).toHaveLength(4);
    expect(repairBody.messages[3].content).toContain("上一次输出无效");

    const badFetch = vi.fn().mockImplementation(() => completion("still not json"));
    const badPlanner = new OpenAiCompatibleWishPlanner(plannerConfig(), badFetch as unknown as typeof fetch);
    const failure = badPlanner.plan(firstRequest);
    await expect(failure).rejects.toBeInstanceOf(PlannerError);
    await expect(failure).rejects.toMatchObject({ code: "invalid_plan" });
    expect(badFetch).toHaveBeenCalledTimes(2);
  });

  it("reports upstream HTTP failures and aborts timeouts", async () => {
    const upstreamFetch = vi.fn().mockResolvedValue(new Response("gateway down", { status: 500 }));
    const upstreamPlanner = new OpenAiCompatibleWishPlanner(
      plannerConfig(),
      upstreamFetch as unknown as typeof fetch,
    );
    const upstreamFailure = upstreamPlanner.plan(firstRequest);
    await expect(upstreamFailure).rejects.toMatchObject({ code: "upstream" });
    await expect(upstreamFailure).rejects.toThrow(/HTTP 500/);

    const slowFetch = vi.fn().mockImplementation((_url, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }));
    const slowPlanner = new OpenAiCompatibleWishPlanner(
      plannerConfig({ plannerTimeoutMs: 5 }),
      slowFetch as unknown as typeof fetch,
    );
    const timeoutFailure = slowPlanner.plan(firstRequest);
    await expect(timeoutFailure).rejects.toMatchObject({ code: "timeout" });
    await expect(timeoutFailure).rejects.toThrow(/超过 5ms/);
  });

  it("rejects invalid completion envelopes as invalid responses", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    const planner = new OpenAiCompatibleWishPlanner(plannerConfig(), fetchMock as unknown as typeof fetch);

    await expect(planner.plan(firstRequest)).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("accepts open questions and conflicts returned by the model", async () => {
    const draft = createDraftBlueprint("导出能力");
    const replyPayload = {
      blueprint: {
        ...draft,
        openQuestions: [
          { id: "Q-1", question: "导出格式？", blocking: true, assumption: "", owner: "" },
        ],
        conflicts: [
          { id: "C-1", term: "导出", conflict: "与 GLOSSARY 不一致", blocking: true, resolution: "" },
        ],
      },
      reply: "发现阻塞问题与冲突",
    };
    const fetchMock = vi.fn().mockResolvedValue(completion(JSON.stringify(replyPayload)));
    const planner = new OpenAiCompatibleWishPlanner(plannerConfig(), fetchMock as unknown as typeof fetch);

    const result = await planner.plan({ ...firstRequest, wish: "导出能力", attachments: [] });
    expect(result.blueprint.openQuestions).toEqual(replyPayload.blueprint.openQuestions);
    expect(result.blueprint.conflicts).toEqual(replyPayload.blueprint.conflicts);
  });

  it("inlines bounded uploaded text attachments and domain docs while keeping repo attachments path-only", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "omac-planner-"));
    try {
      const omacDir = path.join(root, ".omac");
      const attachmentsDir = path.join(omacDir, "attachments");
      await mkdir(attachmentsDir, { recursive: true });
      await mkdir(path.join(root, "docs", "adr"), { recursive: true });
      await writeFile(path.join(attachmentsDir, "uploaded-notes.txt"), "上传的正文内容", "utf8");
      await writeFile(path.join(attachmentsDir, "uploaded-large.md"), "a".repeat(70 * 1024), "utf8");
      await writeFile(path.join(root, "secret.txt"), "不应读取的越界内容", "utf8");
      await writeFile(path.join(root, "src-app.tsx"), "不应读取的仓库文件内容", "utf8");
      await writeFile(path.join(root, "GLOSSARY.md"), "术语表：交付看台", "utf8");
      await writeFile(path.join(root, "docs", "adr", "0001-state.md"), "ADR：单一事实来源", "utf8");
      await writeFile(path.join(root, "docs", "adr", "notes.txt"), "忽略非 Markdown", "utf8");

      const config = plannerConfig({ workspaceDir: root, omacDir });
      const draft = createDraftBlueprint("读取附件上下文");
      const fetchMock = vi.fn().mockResolvedValue(
        completion(JSON.stringify({ blueprint: draft, reply: "已读取上下文" })),
      );
      const planner = new OpenAiCompatibleWishPlanner(config, fetchMock as unknown as typeof fetch);
      const attachments = [
        { kind: "upload" as const, name: "notes.txt", mimeType: "text/plain", path: ".omac/attachments/uploaded-notes.txt" },
        { kind: "upload" as const, name: "large.md", mimeType: "text/markdown", path: ".omac/attachments/uploaded-large.md" },
        { kind: "upload" as const, name: "photo.png", mimeType: "image/png", path: ".omac/attachments/uploaded-notes.txt" },
        { kind: "upload" as const, name: "escape.txt", mimeType: "text/plain", path: "secret.txt" },
        { kind: "repo" as const, path: "src-app.tsx" },
      ];

      await planner.plan({
        blueprint: null,
        wish: "读取附件上下文",
        attachments,
        history: [],
      });

      const body = JSON.parse(String(fetchMock.mock.calls[0]![1].body));
      const userPayload = JSON.parse(body.messages[1].content);
      expect(userPayload.attachments).toEqual(attachments);
      expect(userPayload.attachmentContents).toHaveLength(2);
      expect(userPayload.attachmentContents[0]).toEqual({
        name: "notes.txt",
        path: ".omac/attachments/uploaded-notes.txt",
        mimeType: "text/plain",
        content: "上传的正文内容",
        truncated: false,
      });
      expect(userPayload.attachmentContents[1]).toMatchObject({ name: "large.md", truncated: true });
      expect(userPayload.attachmentContents[1].content).toHaveLength(64 * 1024);
      expect(userPayload.attachmentContents.map((item: { name: string }) => item.name))
        .not.toContain("photo.png");
      expect(userPayload.attachmentContents.map((item: { name: string }) => item.name))
        .not.toContain("escape.txt");
      expect(userPayload.domainDocs).toEqual([
        { path: "GLOSSARY.md", content: "术语表：交付看台", truncated: false },
        { path: "docs/adr/0001-state.md", content: "ADR：单一事实来源", truncated: false },
      ]);
      const serialized = body.messages[1].content as string;
      expect(serialized).not.toContain("不应读取的越界内容");
      expect(serialized).not.toContain("不应读取的仓库文件内容");
      expect(serialized).not.toContain("忽略非 Markdown");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("parses uploaded PDF text and image metadata into bounded planner materials", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "omac-materials-"));
    try {
      const omacDir = path.join(root, ".omac");
      const attachmentsDir = path.join(omacDir, "attachments");
      await mkdir(attachmentsDir, { recursive: true });
      const pdfContent = "BT (PDF text body) Tj ET";
      await writeFile(
        path.join(attachmentsDir, "spec.pdf"),
        Buffer.from(
          `%PDF-1.4\n1 0 obj << /Length ${pdfContent.length} >>\nstream\n${pdfContent}\nendstream\n%%EOF`,
          "latin1",
        ),
      );
      const png = Buffer.alloc(24);
      Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(png, 0);
      png.writeUInt32BE(640, 16);
      png.writeUInt32BE(480, 20);
      await writeFile(path.join(attachmentsDir, "mock.png"), png);
      await writeFile(path.join(attachmentsDir, "notes.txt"), "文本材料", "utf8");

      const config = plannerConfig({ workspaceDir: root, omacDir });
      const draft = createDraftBlueprint("多模态材料");
      const fetchMock = vi.fn().mockResolvedValue(
        completion(JSON.stringify({ blueprint: draft, reply: "已解析材料" })),
      );
      const planner = new OpenAiCompatibleWishPlanner(config, fetchMock as unknown as typeof fetch);
      await planner.plan({
        blueprint: null,
        wish: "多模态材料",
        attachments: [
          { kind: "upload", name: "spec.pdf", mimeType: "application/pdf", path: ".omac/attachments/spec.pdf" },
          { kind: "upload", name: "mock.png", mimeType: "image/png", path: ".omac/attachments/mock.png" },
          { kind: "upload", name: "notes.txt", mimeType: "text/plain", path: ".omac/attachments/notes.txt" },
        ],
        history: [],
      });

      const body = JSON.parse(String(fetchMock.mock.calls[0]![1].body));
      const payload = JSON.parse(body.messages[1].content);
      expect(payload.attachmentContents).toHaveLength(1);
      expect(payload.attachmentContents[0]).toMatchObject({ name: "notes.txt", content: "文本材料" });
      expect(payload.attachmentMaterials).toEqual([
        {
          name: "spec.pdf",
          path: ".omac/attachments/spec.pdf",
          mimeType: "application/pdf",
          kind: "pdf",
          status: "parsed",
          truncated: false,
          content: "PDF text body",
        },
        {
          name: "mock.png",
          path: ".omac/attachments/mock.png",
          mimeType: "image/png",
          kind: "image",
          status: "metadata_only",
          truncated: false,
          width: 640,
          height: 480,
        },
        {
          name: "notes.txt",
          path: ".omac/attachments/notes.txt",
          mimeType: "text/plain",
          kind: "text",
          status: "parsed",
          truncated: false,
        },
      ]);
      expect(body.messages[0].content).toContain("attachmentMaterials");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("LocalWishPlanner and planner configuration", () => {
  it("creates a baseline on the first turn and refreshes tasks on later feedback", async () => {
    const planner = new LocalWishPlanner();
    const first = await planner.plan({
      blueprint: null,
      wish: "实现交付控制台",
      attachments: [],
      history: [],
    });
    expect(first.blueprint.tasks).toHaveLength(2);
    expect(first.reply).toContain("本地基线");

    const result = finalizeWishPlan(firstRequest, first, "local");
    const secondInput: WishPlanRequest = {
      blueprint: result.blueprint,
      wish: "实现交付控制台",
      feedback: "弱网下最多重试 3 次",
      attachments: [],
      history: [
        { role: "user", content: "实现交付控制台" },
        { role: "assistant", content: first.reply },
      ],
    };
    const second = await planner.plan(secondInput);
    expect(second.blueprint.tasks.map((task) => task.id)).toEqual(["TASK-1", "TASK-2", "TASK-3"]);
    expect(second.blueprint.tasks.at(-1)?.acceptance).toEqual(["弱网下最多重试 3 次"]);
    expect(second.reply).toContain("新增 TASK-3");
    expect(second.reply).toContain("更新 TASK-2");

    const unchanged = finalizeWishPlan(secondInput, second, "local");
    expect(unchanged.changes).toEqual({ added: ["TASK-3"], updated: ["TASK-2"], removed: [] });
    expect(unchanged.blueprint.version).toBe(2);
  });

  it("builds local tasks from uploaded text headings instead of the generic baseline", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "omac-local-planner-"));
    try {
      const omacDir = path.join(root, ".omac");
      const attachmentsDir = path.join(omacDir, "attachments");
      await mkdir(attachmentsDir, { recursive: true });
      await writeFile(
        path.join(attachmentsDir, "manual.md"),
        "# 操作入门\n\n## 第 0 步 · 开始之前\n\n## 第 1 步 · 建项目与方案\n\n### 1.1 录入参数\n",
        "utf8",
      );
      await writeFile(path.join(attachmentsDir, "notes.txt"), "第一段说明\n1. 准备环境\n2. 导入数据\n", "utf8");
      await writeFile(path.join(root, "secret.md"), "## 不应读取", "utf8");
      const config = plannerConfig({ workspaceDir: root, omacDir });
      const planner = new LocalWishPlanner(config);

      const draft = await planner.plan({
        blueprint: null,
        wish: "文件内容梳理",
        attachments: [
          {
            kind: "upload",
            name: "manual.md",
            mimeType: "text/markdown",
            path: ".omac/attachments/manual.md",
          },
          {
            kind: "upload",
            name: "notes.txt",
            mimeType: "text/plain",
            path: ".omac/attachments/notes.txt",
          },
          {
            kind: "upload",
            name: "secret.md",
            mimeType: "text/markdown",
            path: "secret.md",
          },
        ],
        history: [],
      });

      expect(draft.blueprint.tasks.map((task) => task.title)).toEqual([
        "梳理并落实「第 0 步 · 开始之前」",
        "梳理并落实「第 1 步 · 建项目与方案」",
        "梳理并落实「1. 准备环境」",
        "梳理并落实「2. 导入数据」",
        "验证交付证据",
      ]);
      expect(draft.blueprint.tasks.at(-1)).toMatchObject({
        role: "Reviewer",
        deps: ["TASK-1", "TASK-2", "TASK-3", "TASK-4"],
      });
      expect(draft.reply).toContain("已读取 2 个上传附件");
      expect(JSON.stringify(draft.blueprint)).not.toContain("不应读取");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("falls back to one local task per upload when the text has no headings", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "omac-local-planner-"));
    try {
      const omacDir = path.join(root, ".omac");
      const attachmentsDir = path.join(omacDir, "attachments");
      await mkdir(attachmentsDir, { recursive: true });
      await writeFile(path.join(attachmentsDir, "notes.txt"), "一段没有标题的说明文字。\n", "utf8");
      const planner = new LocalWishPlanner(plannerConfig({ workspaceDir: root, omacDir }));

      const draft = await planner.plan({
        blueprint: null,
        wish: "根据附件整理任务",
        attachments: [
          {
            kind: "upload",
            name: "notes.txt",
            mimeType: "text/plain",
            path: ".omac/attachments/notes.txt",
          },
        ],
        history: [],
      });

      expect(draft.blueprint.tasks.map((task) => task.title)).toEqual([
        "梳理并落实「notes.txt」",
        "验证交付证据",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("maps requirement open questions into the local baseline blueprint", async () => {
    const planner = new LocalWishPlanner();
    const draft = await planner.plan({
      blueprint: null,
      wish: "实现交付控制台",
      attachments: [],
      history: [],
      requirementContext: {
        id: "REQ-0241",
        title: "跨端消息已读同步",
        issueContent: "需求正文",
        prdContent: "",
        openQuestions: [
          { question: "支付方式？", blocking: true },
          { question: "文案语气？", blocking: false },
          { question: "支付方式？", blocking: false },
        ],
      },
    });

    expect(draft.blueprint.openQuestions).toEqual([
      { id: "Q-1", question: "支付方式？", blocking: true, assumption: "", owner: "" },
      { id: "Q-2", question: "文案语气？", blocking: false, assumption: "", owner: "" },
    ]);
  });

  it("selects a model planner only when base URL and model are configured", () => {
    expect(createPlanner(plannerConfig())).toBeInstanceOf(OpenAiCompatibleWishPlanner);
    expect(createPlanner(plannerConfig({ plannerBaseUrl: undefined }))).toBeUndefined();
    expect(createPlanner(plannerConfig({ plannerModel: undefined }))).toBeUndefined();

    const config = loadConfig({
      OMAC_PLANNER_BASE_URL: "http://127.0.0.1:8000/v1",
      OMAC_PLANNER_API_KEY: "key",
      OMAC_PLANNER_MODEL: "model-a",
      OMAC_PLANNER_TIMEOUT_MS: "45000",
      MULTICA_PARENT_ISSUE_ID: "MUL-123",
    });
    expect(config.plannerBaseUrl).toBe("http://127.0.0.1:8000/v1");
    expect(config.plannerApiKey).toBe("key");
    expect(config.plannerModel).toBe("model-a");
    expect(config.plannerTimeoutMs).toBe(45_000);
    expect(config.multicaParentIssueId).toBe("MUL-123");
    expect(() => loadConfig({ OMAC_PLANNER_TIMEOUT_MS: "0" })).toThrow(/OMAC_PLANNER_TIMEOUT_MS/);
  });
});
