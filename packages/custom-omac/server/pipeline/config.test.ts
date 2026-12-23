import { describe, expect, it } from "vitest";
import {
  defaultConfig,
  parseConfigYaml,
  serializeConfigYaml,
  type PipelineConfig,
} from "./config.ts";
import { parseYaml, stringifyYaml } from "./yaml-lite.ts";
import {
  parseManualSignoff,
  workflowMapping,
  workflowMappingYaml,
} from "./workflow.ts";

describe("pipeline config and YAML codec", () => {
  it("round-trips the default config through YAML", () => {
    const config = defaultConfig({
      project: "流水线定制",
      workflow: "线性研发流水线",
      root_issue: "issue-1",
      max_parallel: 1,
      max_retries: 2,
      merge_strategy: "squash",
      agents: { "issue-1": "agent-dev", default: "agent-default" },
    });
    const yaml = serializeConfigYaml(config);
    expect(yaml).toContain("project: 流水线定制");
    expect(yaml).toContain("max_parallel: 1");
    expect(yaml).toContain("max_retries: 2");
    expect(yaml).toContain("merge_strategy: squash");
    expect(yaml).toContain("escalation_exit_code: 20");
    expect(yaml).toContain("evidence_schema_dir:");
    const parsed = parseConfigYaml(yaml);
    expect(parsed).toEqual(config);
  });

  it("fills defaults for omitted keys and enforces bounds", () => {
    const parsed = parseConfigYaml("project: demo\nworkflow: linear\n");
    expect(parsed.max_parallel).toBe(1);
    expect(parsed.max_retries).toBe(3);
    expect(parsed.merge_strategy).toBe("squash");
    expect(parsed.escalation_exit_code).toBe(20);
    expect(parsed.gate.rules.schema).toBe(true);
    expect(() => parseConfigYaml("max_parallel: 0\n")).toThrow();
    expect(() => parseConfigYaml("merge_strategy: fast-forward\n")).toThrow();
  });

  it("parses quoted strings, inline arrays, booleans, numbers and comments", () => {
    const value = parseYaml(
      [
        "# comment",
        "name: \"hello: world\"",
        "items: [a, \"b c\", 3]",
        "nested:",
        "  enabled: true",
        "  count: 2",
        "  note: null",
        "list:",
        "  - one",
        "  - two",
      ].join("\n"),
    );
    expect(value).toEqual({
      name: "hello: world",
      items: ["a", "b c", 3],
      nested: { enabled: true, count: 2, note: null },
      list: ["one", "two"],
    });
    expect(parseYaml(stringifyYaml(value))).toEqual(value);
  });

  it("writes the workflow mapping with stations, handlers, evidence and review template", () => {
    const mapping = workflowMapping() as Record<string, unknown>;
    const statuses = mapping.statuses as Record<string, Record<string, unknown>>;
    expect(Object.keys(statuses)).toEqual([
      "todo",
      "flow_design",
      "flow_design_review",
      "station_7",
      "flow_self_review",
      "stage_4",
      "flow_review",
      "flow_merge",
      "flow_blocked",
      "done",
      "cancelled",
    ]);
    expect(statuses.flow_review).toMatchObject({
      handler_type: "member",
      handler_id: "30dc0192-201a-4ca2-8435-622c1fd8ae24",
      next_status_key: "flow_merge",
      back_status_key: "stage_4",
      manual_gate: true,
    });
    expect(statuses.flow_design_review).toMatchObject({
      station: "方案确认",
      handler_type: "member",
      handler_id: "30dc0192-201a-4ca2-8435-622c1fd8ae24",
      next_status_key: "station_7",
      back_status_key: "flow_design",
      skippable: false,
      manual_gate: true,
      evidence_required: ["review", "gate"],
    });
    expect(statuses.flow_self_review).toMatchObject({
      station: "AI 代码自审",
      handler_type: "agent",
      next_status_key: "stage_4",
      back_status_key: "station_7",
      rework_status_key: "station_7",
      evidence_required: ["review"],
    });
    expect(statuses.flow_blocked).toMatchObject({
      station: "阻塞/需介入",
      handler_type: "member",
      next_status_key: "station_7",
      manual_gate: false,
    });
    expect(statuses.stage_4).toMatchObject({
      station: "业务验证",
      next_status_key: "flow_review",
      evidence_required: ["implementation"],
    });
    expect(statuses.flow_merge).toMatchObject({
      handler_type: "agent",
      next_status_key: "done",
    });
    expect(statuses.flow_design).toMatchObject({
      handler_type: "agent",
      next_status_key: "flow_design_review",
      evidence_required: ["implementation"],
    });
    const yaml = workflowMappingYaml();
    const reparsed = parseYaml(yaml) as Record<string, unknown>;
    expect(reparsed.workflow).toMatchObject({ id: "da89fee1-c56e-4bed-9268-c93983a65692" });
    expect(String(reparsed.review_comment_template)).toContain("人工门禁签认");
    expect(String(reparsed.signoff_verification)).toContain("流水线系统评论");
    expect(yaml).toContain("flow_design_review:");
  });

  it("exposes config type compatibility", () => {
    const config: PipelineConfig = defaultConfig();
    expect(config.gate.required_evidence).toEqual(["implementation", "review"]);
  });
});

describe("manual gate sign-off verification", () => {
  const MEMBER_ID = "30dc0192-201a-4ca2-8435-622c1fd8ae24";
  const signoff = (conclusion: string) =>
    [
      "## 人工门禁签认",
      `- 结论：${conclusion}`,
      "- 签认人：XHB",
      "- 门禁条件：",
      "  - [x] schema 校验通过",
      "- 证据引用：evidence/run/node/1.json（hash: abc）",
    ].join("\n");

  it("accepts an explicit human template comment from the member only", () => {
    expect(
      parseManualSignoff(
        { content: signoff("确认"), author_type: "member", author_id: MEMBER_ID },
        MEMBER_ID,
      ),
    ).toBe("confirm");
    expect(
      parseManualSignoff(
        { content: signoff("退回"), authorType: "member", authorId: MEMBER_ID },
        MEMBER_ID,
      ),
    ).toBe("return");
  });

  it("rejects pipeline system comments even when authored by the member", () => {
    const gatePass = [
      "## 门禁通过 / Gate passed",
      "- Node: MULT-223",
      "- Gate verdict: pass",
    ].join("\n");
    const dispatch = ["## 流水线派发 / Pipeline dispatch", "- Station: station_7"].join("\n");
    for (const content of [gatePass, dispatch]) {
      expect(
        parseManualSignoff(
          { content, author_type: "member", author_id: MEMBER_ID },
          MEMBER_ID,
        ),
      ).toBeNull();
    }
    expect(
      parseManualSignoff(
        {
          content: signoff("确认"),
          author_type: "member",
          author_id: MEMBER_ID,
          idempotency_key: "pipeline:run-mult-223:node:gate:abc",
        },
        MEMBER_ID,
      ),
    ).toBeNull();
  });

  it("rejects comments with no explicit conclusion, wrong author or placeholder template", () => {
    const base = { content: signoff("确认"), author_type: "member", author_id: MEMBER_ID };
    expect(parseManualSignoff({ ...base, author_id: "someone-else" }, MEMBER_ID)).toBeNull();
    expect(parseManualSignoff({ ...base, author_type: "agent" }, MEMBER_ID)).toBeNull();
    expect(parseManualSignoff({ ...base, content: "看起来不错" }, MEMBER_ID)).toBeNull();
    expect(
      parseManualSignoff(
        { ...base, content: "## 人工门禁签认\n- 结论：确认 / 退回" },
        MEMBER_ID,
      ),
    ).toBeNull();
  });
});
