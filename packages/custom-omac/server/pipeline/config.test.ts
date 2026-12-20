import { describe, expect, it } from "vitest";
import {
  defaultConfig,
  parseConfigYaml,
  serializeConfigYaml,
  type PipelineConfig,
} from "./config.ts";
import { parseYaml, stringifyYaml } from "./yaml-lite.ts";
import { workflowMapping, workflowMappingYaml } from "./workflow.ts";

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
    expect(parsed.max_retries).toBe(2);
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
      "station_7",
      "stage_4",
      "flow_review",
      "flow_merge",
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
    expect(statuses.flow_merge).toMatchObject({
      handler_type: "agent",
      next_status_key: "done",
    });
    expect(statuses.flow_design).toMatchObject({
      handler_type: "agent",
      next_status_key: "station_7",
      evidence_required: ["implementation"],
    });
    const yaml = workflowMappingYaml();
    const reparsed = parseYaml(yaml) as Record<string, unknown>;
    expect(reparsed.workflow).toMatchObject({ id: "da89fee1-c56e-4bed-9268-c93983a65692" });
    expect(String(reparsed.review_comment_template)).toContain("人工门禁签认");
  });

  it("exposes config type compatibility", () => {
    const config: PipelineConfig = defaultConfig();
    expect(config.gate.required_evidence).toEqual(["implementation", "review"]);
  });
});
