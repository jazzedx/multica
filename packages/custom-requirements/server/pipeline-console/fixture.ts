// Generated from pipeline/state (run-m1-196 real evidence); do not hand-edit.
export const DEMO_STATE: unknown = {
  "version": 1,
  "run": "run-m1-196",
  "root_issue": "01a292cf-2cb4-72d4-81ad-0a178bbab744",
  "project": "流水线定制",
  "workflow": "线性研发流水线",
  "created_at": "2026-12-20T10:52:00.000Z",
  "updated_at": "2026-12-20T11:22:19.759Z",
  "last_sync_at": "2026-12-20T11:22:19.759Z",
  "issues": {
    "01a292cf-2cb4-72d4-81ad-0a178bbab744": {
      "id": "01a292cf-2cb4-72d4-81ad-0a178bbab744",
      "identifier": "MULT-196",
      "title": "M1 单节点闭环试点：实现 → 独立评审 → 合并 + 有界返工与升级",
      "status": "in_progress",
      "status_category": "in_progress",
      "assignee_id": "5e885f01-8d0b-40f5-8ac7-5e3e2df19c3d",
      "assignee_type": "agent",
      "parent_issue_id": "01a292ce-9a04-78e4-8c06-5b1de2ea456e",
      "blocked_by": [
        "01a292cf-1217-7a74-a78d-f03c2d8e8401"
      ],
      "revision": 11,
      "updated_at": "2026-12-20T11:15:05Z"
    },
    "01a29313-8f27-7566-8f67-69fa04edf11d": {
      "id": "01a29313-8f27-7566-8f67-69fa04edf11d",
      "identifier": "MULT-199",
      "title": "M1 试点真实实现节点：docs/branch-naming.md 提交信息前缀规范（MULT-196）",
      "status": "done",
      "status_category": "done",
      "assignee_id": "5e885f01-8d0b-40f5-8ac7-5e3e2df19c3d",
      "assignee_type": "agent",
      "parent_issue_id": "01a292cf-2cb4-72d4-81ad-0a178bbab744",
      "blocked_by": [],
      "revision": 6,
      "updated_at": "2026-12-20T11:22:08Z"
    },
    "01a29313-c2e6-7db1-80b0-e1d7c26b3271": {
      "id": "01a29313-c2e6-7db1-80b0-e1d7c26b3271",
      "identifier": "MULT-200",
      "title": "M1 试点下游节点：演示下游依赖改接到 fix 节点（MULT-196）",
      "status": "done",
      "status_category": "done",
      "assignee_id": null,
      "assignee_type": null,
      "parent_issue_id": "01a292cf-2cb4-72d4-81ad-0a178bbab744",
      "blocked_by": [
        "01a29316-b308-7dc2-8681-bcc96628206d"
      ],
      "revision": 4,
      "updated_at": "2026-12-20T11:22:10Z"
    },
    "01a29313-cb4a-7168-97f8-1e65d7c1269a": {
      "id": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
      "identifier": "MULT-201",
      "title": "M1 演练节点：重试超限退出码 20 升级（不改真实代码）",
      "status": "blocked",
      "status_category": "blocked",
      "assignee_id": null,
      "assignee_type": null,
      "parent_issue_id": "01a292cf-2cb4-72d4-81ad-0a178bbab744",
      "blocked_by": [
        "01a29316-b308-7dc2-8681-bcc96628206d"
      ],
      "revision": 11,
      "updated_at": "2026-12-20T11:22:12Z"
    },
    "01a29316-b308-7dc2-8681-bcc96628206d": {
      "id": "01a29316-b308-7dc2-8681-bcc96628206d",
      "identifier": "MULT-202",
      "title": "修复 MULT-199 门禁失败 #1",
      "status": "done",
      "status_category": "done",
      "assignee_id": "5e885f01-8d0b-40f5-8ac7-5e3e2df19c3d",
      "assignee_type": "agent",
      "parent_issue_id": "01a292cf-2cb4-72d4-81ad-0a178bbab744",
      "blocked_by": [],
      "revision": 6,
      "updated_at": "2026-12-20T11:22:09Z"
    },
    "01a2931a-5218-7d8f-abfe-2de86ae1bf2c": {
      "id": "01a2931a-5218-7d8f-abfe-2de86ae1bf2c",
      "identifier": "MULT-203",
      "title": "修复 MULT-201 门禁失败 #1",
      "status": "cancelled",
      "status_category": "cancelled",
      "assignee_id": null,
      "assignee_type": null,
      "parent_issue_id": "01a292cf-2cb4-72d4-81ad-0a178bbab744",
      "blocked_by": [
        "01a29316-b308-7dc2-8681-bcc96628206d"
      ],
      "revision": 3,
      "updated_at": "2026-12-20T11:22:13Z"
    },
    "01a2931a-c57c-7c8a-977d-9d0517f39c88": {
      "id": "01a2931a-c57c-7c8a-977d-9d0517f39c88",
      "identifier": "MULT-204",
      "title": "修复 MULT-201 门禁失败 #2",
      "status": "cancelled",
      "status_category": "cancelled",
      "assignee_id": null,
      "assignee_type": null,
      "parent_issue_id": "01a292cf-2cb4-72d4-81ad-0a178bbab744",
      "blocked_by": [
        "01a29316-b308-7dc2-8681-bcc96628206d"
      ],
      "revision": 3,
      "updated_at": "2026-12-20T11:22:14Z"
    }
  },
  "drift": [
    {
      "at": "2026-12-20T10:51:33.789Z",
      "issue_id": "01a292cf-2cb4-72d4-81ad-0a178bbab744",
      "field": "created",
      "before": null,
      "after": "blocked"
    },
    {
      "at": "2026-12-20T10:51:33.789Z",
      "issue_id": "01a29313-8f27-7566-8f67-69fa04edf11d",
      "field": "created",
      "before": null,
      "after": "todo"
    },
    {
      "at": "2026-12-20T10:51:33.789Z",
      "issue_id": "01a29313-c2e6-7db1-80b0-e1d7c26b3271",
      "field": "created",
      "before": null,
      "after": "todo"
    },
    {
      "at": "2026-12-20T10:51:33.789Z",
      "issue_id": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
      "field": "created",
      "before": null,
      "after": "todo"
    },
    {
      "at": "2026-12-20T10:52:56.456Z",
      "issue_id": "01a29313-c2e6-7db1-80b0-e1d7c26b3271",
      "field": "blocked_by",
      "before": [],
      "after": [
        "01a29313-8f27-7566-8f67-69fa04edf11d"
      ]
    },
    {
      "at": "2026-12-20T10:53:34.624Z",
      "issue_id": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
      "field": "blocked_by",
      "before": [],
      "after": [
        "01a29313-8f27-7566-8f67-69fa04edf11d"
      ]
    },
    {
      "at": "2026-12-20T11:22:19.759Z",
      "issue_id": "01a292cf-2cb4-72d4-81ad-0a178bbab744",
      "field": "status",
      "before": "blocked",
      "after": "in_progress"
    },
    {
      "at": "2026-12-20T11:22:19.759Z",
      "issue_id": "01a292cf-2cb4-72d4-81ad-0a178bbab744",
      "field": "status_category",
      "before": "blocked",
      "after": "in_progress"
    },
    {
      "at": "2026-12-20T11:22:19.759Z",
      "issue_id": "01a29313-8f27-7566-8f67-69fa04edf11d",
      "field": "status",
      "before": "todo",
      "after": "done"
    },
    {
      "at": "2026-12-20T11:22:19.759Z",
      "issue_id": "01a29313-8f27-7566-8f67-69fa04edf11d",
      "field": "status_category",
      "before": "todo",
      "after": "done"
    },
    {
      "at": "2026-12-20T11:22:19.759Z",
      "issue_id": "01a29313-c2e6-7db1-80b0-e1d7c26b3271",
      "field": "status",
      "before": "todo",
      "after": "done"
    },
    {
      "at": "2026-12-20T11:22:19.759Z",
      "issue_id": "01a29313-c2e6-7db1-80b0-e1d7c26b3271",
      "field": "status_category",
      "before": "todo",
      "after": "done"
    },
    {
      "at": "2026-12-20T11:22:19.759Z",
      "issue_id": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
      "field": "status",
      "before": "todo",
      "after": "blocked"
    },
    {
      "at": "2026-12-20T11:22:19.759Z",
      "issue_id": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
      "field": "status_category",
      "before": "todo",
      "after": "blocked"
    },
    {
      "at": "2026-12-20T11:22:19.759Z",
      "issue_id": "01a29316-b308-7dc2-8681-bcc96628206d",
      "field": "status",
      "before": "todo",
      "after": "done"
    },
    {
      "at": "2026-12-20T11:22:19.759Z",
      "issue_id": "01a29316-b308-7dc2-8681-bcc96628206d",
      "field": "status_category",
      "before": "todo",
      "after": "done"
    },
    {
      "at": "2026-12-20T11:22:19.759Z",
      "issue_id": "01a2931a-5218-7d8f-abfe-2de86ae1bf2c",
      "field": "status",
      "before": "todo",
      "after": "cancelled"
    },
    {
      "at": "2026-12-20T11:22:19.759Z",
      "issue_id": "01a2931a-5218-7d8f-abfe-2de86ae1bf2c",
      "field": "status_category",
      "before": "todo",
      "after": "cancelled"
    },
    {
      "at": "2026-12-20T11:22:19.759Z",
      "issue_id": "01a2931a-c57c-7c8a-977d-9d0517f39c88",
      "field": "status",
      "before": "todo",
      "after": "cancelled"
    },
    {
      "at": "2026-12-20T11:22:19.759Z",
      "issue_id": "01a2931a-c57c-7c8a-977d-9d0517f39c88",
      "field": "status_category",
      "before": "todo",
      "after": "cancelled"
    }
  ],
  "nodes": {
    "01a29313-8f27-7566-8f67-69fa04edf11d": {
      "node_id": "01a29313-8f27-7566-8f67-69fa04edf11d",
      "issue_id": "01a29313-8f27-7566-8f67-69fa04edf11d",
      "identifier": "MULT-199",
      "title": "M1 试点真实实现节点：docs/branch-naming.md 提交信息前缀规范（MULT-196）",
      "kind": "task",
      "fix_of": null,
      "deps": [],
      "status": "passed",
      "retries": 1,
      "attempts": [
        {
          "attempt": 1,
          "gate_hash": "9782516bb17ac3a0251e207edd134da61d5d0d0d7d79cbaf45884e00bbaeac38",
          "verdict": "fail",
          "reason": "independent_review: reviewer reviewer-qa is independent; verdict=reject",
          "evidence_path": "evidence/run-m1-196/01a29313-8f27-7566-8f67-69fa04edf11d/3.json",
          "fix_node_id": "01a29316-b308-7dc2-8681-bcc96628206d",
          "at": "2026-12-20T10:54:24.250Z"
        }
      ],
      "evidence_seq": 3,
      "last_gate_hash": "9782516bb17ac3a0251e207edd134da61d5d0d0d7d79cbaf45884e00bbaeac38",
      "last_gate_verdict": "fail",
      "handled_gate_hash": "9782516bb17ac3a0251e207edd134da61d5d0d0d7d79cbaf45884e00bbaeac38",
      "dispatched_at": "2026-12-20T10:53:07.266Z",
      "merge_commit": null,
      "merge_pr_url": null,
      "updated_at": "2026-12-20T10:54:24.250Z"
    },
    "01a29313-c2e6-7db1-80b0-e1d7c26b3271": {
      "node_id": "01a29313-c2e6-7db1-80b0-e1d7c26b3271",
      "issue_id": "01a29313-c2e6-7db1-80b0-e1d7c26b3271",
      "identifier": "MULT-200",
      "title": "M1 试点下游节点：演示下游依赖改接到 fix 节点（MULT-196）",
      "kind": "task",
      "fix_of": null,
      "deps": [
        "01a29316-b308-7dc2-8681-bcc96628206d"
      ],
      "status": "passed",
      "retries": 0,
      "attempts": [],
      "evidence_seq": 0,
      "last_gate_hash": null,
      "last_gate_verdict": null,
      "handled_gate_hash": null,
      "dispatched_at": null,
      "merge_commit": null,
      "merge_pr_url": null,
      "updated_at": "2026-12-20T10:54:24.250Z"
    },
    "01a29313-cb4a-7168-97f8-1e65d7c1269a": {
      "node_id": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
      "issue_id": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
      "identifier": "MULT-201",
      "title": "M1 演练节点：重试超限退出码 20 升级（不改真实代码）",
      "kind": "task",
      "fix_of": null,
      "deps": [
        "01a29316-b308-7dc2-8681-bcc96628206d"
      ],
      "status": "blocked",
      "retries": 3,
      "attempts": [
        {
          "attempt": 1,
          "gate_hash": "aa5df528b86a9034a0606c0f4f716cc87d7cd7a6054ec70df9a7fb79f04fba42",
          "verdict": "fail",
          "reason": "independent_review: reviewer reviewer-qa is independent; verdict=reject",
          "evidence_path": "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/3.json",
          "fix_node_id": "01a2931a-5218-7d8f-abfe-2de86ae1bf2c",
          "at": "2026-12-20T10:58:19.633Z"
        },
        {
          "attempt": 2,
          "gate_hash": "c0675964d53f38c4c24c273d9899aa5cda8af8a9c84d24fc1551671ba718442f",
          "verdict": "fail",
          "reason": "independent_review: reviewer reviewer-qa is independent; verdict=reject",
          "evidence_path": "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/5.json",
          "fix_node_id": "01a2931a-c57c-7c8a-977d-9d0517f39c88",
          "at": "2026-12-20T10:58:47.697Z"
        },
        {
          "attempt": 3,
          "gate_hash": "62e04bc37f45e27e30c8972cb077b56b6430fc5a5d62a9eefb0cc10491621e02",
          "verdict": "fail",
          "reason": "independent_review: reviewer reviewer-qa is independent; verdict=reject",
          "evidence_path": "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/7.json",
          "fix_node_id": null,
          "at": "2026-12-20T10:59:25.457Z"
        }
      ],
      "evidence_seq": 7,
      "last_gate_hash": "62e04bc37f45e27e30c8972cb077b56b6430fc5a5d62a9eefb0cc10491621e02",
      "last_gate_verdict": "fail",
      "handled_gate_hash": "62e04bc37f45e27e30c8972cb077b56b6430fc5a5d62a9eefb0cc10491621e02",
      "dispatched_at": null,
      "merge_commit": null,
      "merge_pr_url": null,
      "updated_at": "2026-12-20T10:59:25.457Z"
    },
    "01a29316-b308-7dc2-8681-bcc96628206d": {
      "node_id": "01a29316-b308-7dc2-8681-bcc96628206d",
      "issue_id": "01a29316-b308-7dc2-8681-bcc96628206d",
      "identifier": "MULT-202",
      "title": "修复 MULT-199 门禁失败 #1",
      "kind": "fix",
      "fix_of": "01a29313-8f27-7566-8f67-69fa04edf11d",
      "deps": [],
      "status": "passed",
      "retries": 0,
      "attempts": [],
      "evidence_seq": 3,
      "last_gate_hash": "d501af783bf096d852db283ef7a7d1bb08607087f82f4e34cefcabd4b81e6af8",
      "last_gate_verdict": "pass",
      "handled_gate_hash": "d501af783bf096d852db283ef7a7d1bb08607087f82f4e34cefcabd4b81e6af8",
      "dispatched_at": "2026-12-20T10:54:24.250Z",
      "merge_commit": "165d914362f3805f9fbfa93f98c1c79b9ebaf150",
      "merge_pr_url": "https://gl.poissonsoft.com/yf26003/ps-harness-platform/-/merge_requests/93",
      "updated_at": "2026-12-20T10:57:33.482Z"
    },
    "01a2931a-5218-7d8f-abfe-2de86ae1bf2c": {
      "node_id": "01a2931a-5218-7d8f-abfe-2de86ae1bf2c",
      "issue_id": "01a2931a-5218-7d8f-abfe-2de86ae1bf2c",
      "identifier": "MULT-203",
      "title": "修复 MULT-201 门禁失败 #1",
      "kind": "fix",
      "fix_of": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
      "deps": [
        "01a29316-b308-7dc2-8681-bcc96628206d"
      ],
      "status": "cancelled",
      "retries": 0,
      "attempts": [],
      "evidence_seq": 0,
      "last_gate_hash": null,
      "last_gate_verdict": null,
      "handled_gate_hash": null,
      "dispatched_at": null,
      "merge_commit": null,
      "merge_pr_url": null,
      "updated_at": "2026-12-20T10:58:19.633Z"
    },
    "01a2931a-c57c-7c8a-977d-9d0517f39c88": {
      "node_id": "01a2931a-c57c-7c8a-977d-9d0517f39c88",
      "issue_id": "01a2931a-c57c-7c8a-977d-9d0517f39c88",
      "identifier": "MULT-204",
      "title": "修复 MULT-201 门禁失败 #2",
      "kind": "fix",
      "fix_of": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
      "deps": [
        "01a29316-b308-7dc2-8681-bcc96628206d"
      ],
      "status": "cancelled",
      "retries": 0,
      "attempts": [],
      "evidence_seq": 0,
      "last_gate_hash": null,
      "last_gate_verdict": null,
      "handled_gate_hash": null,
      "dispatched_at": null,
      "merge_commit": null,
      "merge_pr_url": null,
      "updated_at": "2026-12-20T10:58:47.697Z"
    }
  },
  "dispatch": {
    "01a29313-8f27-7566-8f67-69fa04edf11d": {
      "issue_id": "01a29313-8f27-7566-8f67-69fa04edf11d",
      "agent_id": "5e885f01-8d0b-40f5-8ac7-5e3e2df19c3d",
      "at": "2026-12-20T10:53:07.266Z",
      "idempotency_key": "pipeline:run-m1-196:01a29313-8f27-7566-8f67-69fa04edf11d:dispatch"
    },
    "01a29316-b308-7dc2-8681-bcc96628206d": {
      "issue_id": "01a29316-b308-7dc2-8681-bcc96628206d",
      "agent_id": "5e885f01-8d0b-40f5-8ac7-5e3e2df19c3d",
      "at": "2026-12-20T10:54:24.250Z",
      "idempotency_key": "pipeline:run-m1-196:01a29316-b308-7dc2-8681-bcc96628206d:dispatch"
    }
  },
  "wakeups": {},
  "escalations": [
    {
      "node_id": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
      "reason": "independent_review: reviewer reviewer-qa is independent; verdict=reject",
      "at": "2026-12-20T10:59:25.457Z"
    }
  ]
};
export const DEMO_WORKFLOW_YAML = "workflow:\n  id: da89fee1-c56e-4bed-9268-c93983a65692\n  name: 线性研发流水线\n  project_id: 547ea1d9-d4e3-4041-aa40-bd6db8275770\n  project_name: 线性研发流水线\nstatuses:\n  todo:\n    station: 待办\n    handler_type: none\n    next_status_key: flow_design\n    confirm_before_advance: false\n    skippable: false\n    manual_gate: false\n    evidence_required: []\n    evidence_format: 无需证据；负责人确认后进入方案设计。\n  flow_design:\n    station: 方案设计\n    handler_type: agent\n    handler_id: b7cf74dd-afb8-434f-82db-0afc77308232\n    next_status_key: flow_design_review\n    confirm_before_advance: true\n    skippable: true\n    manual_gate: false\n    evidence_required:\n      - implementation\n    evidence_format: \"implementation：node_id、author、commit、changed_files[]、commands[{cmd, exit_code, stdout_hash, tail}]、contract_refs[]；stdout_hash 为 tail 的 UTF-8 sha256。证据写入 pipeline/state 分支 evidence/<run>/<node>/<seq>.json，只追加并带 prev_hash/hash 哈希链；在 issue 评论中贴出证据路径与哈希。\"\n  flow_design_review:\n    station: 方案确认\n    handler_type: member\n    handler_id: 30dc0192-201a-4ca2-8435-622c1fd8ae24\n    next_status_key: flow_dev\n    back_status_key: flow_design\n    confirm_before_advance: false\n    skippable: false\n    manual_gate: true\n    evidence_required:\n      - review\n      - gate\n    evidence_format: \"人工签认评论模板（结论：确认/退回、签认人、门禁条件逐项勾选、证据引用）+ gate 报告（checks[]、verdict、evidence_hashes[]、timestamp）。\"\n  flow_dev:\n    station: 开发中\n    handler_type: agent\n    handler_id: abe90ca8-bc70-4190-9d54-b7c21f5c9c21\n    next_status_key: flow_self_review\n    back_status_key: flow_design\n    confirm_before_advance: true\n    skippable: false\n    manual_gate: false\n    evidence_required:\n      - implementation\n      - review\n    evidence_format: \"implementation（提交、变更文件、自测命令与 stdout_hash）+ review（reviewer != author、verdict approve|reject、findings[]）；证据写入 pipeline/state 分支 evidence/<run>/<node>/<seq>.json，只追加并带 prev_hash/hash 哈希链；在 issue 评论中贴出证据路径与哈希。\"\n  flow_self_review:\n    station: AI 代码自审\n    handler_type: agent\n    handler_id: 30dc0192-201a-4ca2-8435-622c1fd8ae24\n    next_status_key: flow_test\n    back_status_key: flow_dev\n    confirm_before_advance: false\n    skippable: true\n    manual_gate: false\n    evidence_required:\n      - review\n    evidence_format: \"自动化技术门禁：检查代码规范、Diff 覆盖率、安全漏洞，不通过直接打回开发中。\"\n  flow_test:\n    station: 业务验证\n    handler_type: agent\n    handler_id: 284b9e93-92da-4216-8018-7d953ec1fe55\n    next_status_key: flow_review\n    back_status_key: flow_dev\n    confirm_before_advance: true\n    skippable: true\n    manual_gate: false\n    evidence_required:\n      - implementation\n      - review\n    evidence_format: \"implementation（测试命令、exit_code、stdout_hash、tail）+ review（verdict、findings[]）；证据写入 pipeline/state 分支 evidence/<run>/<node>/<seq>.json，只追加并带 prev_hash/hash 哈希链；在 issue 评论中贴出证据路径与哈希。\"\n  flow_review:\n    station: 人工验收\n    handler_type: member\n    handler_id: 30dc0192-201a-4ca2-8435-622c1fd8ae24\n    next_status_key: flow_merge\n    back_status_key: flow_test\n    confirm_before_advance: false\n    skippable: true\n    manual_gate: true\n    evidence_required:\n      - review\n      - gate\n    evidence_format: \"人工评审评论模板（结论：确认/退回、签认人、门禁条件逐项勾选、证据引用）+ gate 报告（checks[]、verdict、evidence_hashes[]、timestamp）。\"\n  flow_merge:\n    station: 待合并/批量发版\n    handler_type: agent\n    handler_id: 6b120b93-056f-461a-8c0d-ee0b1d1a694f\n    next_status_key: done\n    back_status_key: flow_review\n    confirm_before_advance: true\n    skippable: false\n    manual_gate: false\n    evidence_required:\n      - gate\n      - implementation\n    evidence_format: \"gate（checks[]、verdict pass、evidence_hashes[]、timestamp）+ 合并结果证据（commit、变更文件、合并命令）；证据写入 pipeline/state 分支 evidence/<run>/<node>/<seq>.json，只追加并带 prev_hash/hash 哈希链；在 issue 评论中贴出证据路径与哈希。\"\n  flow_blocked:\n    station: 阻塞/需介入\n    handler_type: member\n    handler_id: 30dc0192-201a-4ca2-8435-622c1fd8ae24\n    next_status_key: flow_dev\n    back_status_key: flow_design\n    confirm_before_advance: false\n    skippable: false\n    manual_gate: false\n    evidence_required: []\n    evidence_format: \"异常处理出口：连续失败或需要人工介入时由人工把 issue 移到本列。\"\n  done:\n    station: 已完成\n    handler_type: none\n    confirm_before_advance: false\n    skippable: false\n    manual_gate: false\n    evidence_required: []\n    evidence_format: \"流程完成，证据链保留在 pipeline/state 分支。\"\n  cancelled:\n    station: 已取消\n    handler_type: none\n    confirm_before_advance: false\n    skippable: false\n    manual_gate: false\n    evidence_required: []\n    evidence_format: 流程取消。\nevidence:\n  types:\n    - implementation\n    - review\n    - gate\n  chain: \"prev_hash + hash (sha256 of canonical JSON)\"\n  path: \"evidence/<run>/<node>/<seq>.json\"\nreview_comment_template: \"## 人工门禁签认\\n- 结论：确认 / 退回\\n- 签认人：<姓名>\\n- 门禁条件：\\n  - [ ] schema 校验通过\\n  - [ ] 独立评审通过（review.reviewer != implementation.author 且 verdict = approve）\\n  - [ ] 实现声明的命令 exit_code 全为 0 且 stdout_hash 可复核\\n  - [ ] CI 结论为绿（若可获取）\\n  - [ ] changed_files 在路径白名单内\\n  - [ ] 必需证据齐全\\n- 证据引用：<evidence/<run>/<node>/<seq>.json>（hash: <sha256>）\"\nmanual_gate_wait: \"multica issue wakeup create <issue> --event comment.created --filter-actor-type member --filter-actor-id <member-id>\"\n";
export const DEMO_EVIDENCE: Record<string, unknown> = {
  "evidence/run-m1-196/01a29313-8f27-7566-8f67-69fa04edf11d/1.json": {
    "type": "implementation",
    "node_id": "01a29313-8f27-7566-8f67-69fa04edf11d",
    "author": "developer-bot",
    "commit": "b0728589a",
    "changed_files": [
      "docs/branch-naming.md",
      "packages/custom-omac/server/pipeline/README.md",
      "packages/custom-omac/server/pipeline/cli.test.ts",
      "packages/custom-omac/server/pipeline/cli.ts",
      "packages/custom-omac/server/pipeline/engine.test.ts",
      "packages/custom-omac/server/pipeline/engine.ts",
      "packages/custom-omac/server/pipeline/fixtures/json-schema/evidence_record.json",
      "packages/custom-omac/server/pipeline/fixtures/json-schema/merge.json",
      "packages/custom-omac/server/pipeline/merge.test.ts",
      "packages/custom-omac/server/pipeline/multica-cli.test.ts",
      "packages/custom-omac/server/pipeline/multica-cli.ts",
      "packages/custom-omac/server/pipeline/schemas.test.ts",
      "packages/custom-omac/server/pipeline/schemas.ts",
      "packages/custom-omac/server/pipeline/test-support.ts"
    ],
    "commands": [
      {
        "cmd": "git diff --check",
        "exit_code": 0,
        "stdout_hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "tail": ""
      },
      {
        "cmd": "node scripts/check-branch-name.mjs xuhaibo/fea_196",
        "exit_code": 0,
        "stdout_hash": "22f3f0c7765ddccd51a90cdf99abefb3783a8a0ed82501e681474210ccb105cc",
        "tail": "Branch name `xuhaibo/fea_196` conforms to the naming specification."
      }
    ],
    "contract_refs": [
      "MULT-196#范围1",
      "MULT-196#候选A",
      "docs/branch-naming.md"
    ],
    "prev_hash": "0000000000000000000000000000000000000000000000000000000000000000",
    "hash": "7f853628b1ff14dacdb63cafe2541ffd0b88b2dbb1c424e736e7cfcc18321d75"
  },
  "evidence/run-m1-196/01a29313-8f27-7566-8f67-69fa04edf11d/2.json": {
    "type": "review",
    "node_id": "01a29313-8f27-7566-8f67-69fa04edf11d",
    "reviewer": "reviewer-qa",
    "author": "developer-bot",
    "verdict": "reject",
    "findings": [
      {
        "id": "F-1",
        "severity": "major",
        "message": "提交信息前缀规范只列出 docs/feat/fix 示例，未说明 chore/revert 等任意类型与 squash 合并提交同样必须带 MULT-<编号> 前缀；请补充完整说明与本地核对命令。",
        "file": "docs/branch-naming.md"
      }
    ],
    "prev_hash": "7f853628b1ff14dacdb63cafe2541ffd0b88b2dbb1c424e736e7cfcc18321d75",
    "hash": "f823cce1b9604d21a255f2cc38229b818e153cdb2109a77c6dcd4136aca0ca69"
  },
  "evidence/run-m1-196/01a29313-8f27-7566-8f67-69fa04edf11d/3.json": {
    "type": "gate",
    "node_id": "01a29313-8f27-7566-8f67-69fa04edf11d",
    "checks": [
      {
        "id": "schema",
        "passed": true,
        "detail": "all records match the evidence schema"
      },
      {
        "id": "evidence_chain",
        "passed": true,
        "detail": "hash chain valid"
      },
      {
        "id": "required_evidence",
        "passed": true,
        "detail": "required evidence present: implementation, review"
      },
      {
        "id": "independent_review",
        "passed": false,
        "detail": "reviewer reviewer-qa is independent; verdict=reject"
      },
      {
        "id": "commands",
        "passed": true,
        "detail": "2 command(s) exited 0 with verified stdout_hash"
      },
      {
        "id": "ci",
        "passed": true,
        "detail": "CI status=success"
      },
      {
        "id": "changed_files",
        "passed": true,
        "detail": "14 changed file(s) within allowlist"
      }
    ],
    "verdict": "fail",
    "evidence_hashes": [
      "7f853628b1ff14dacdb63cafe2541ffd0b88b2dbb1c424e736e7cfcc18321d75",
      "f823cce1b9604d21a255f2cc38229b818e153cdb2109a77c6dcd4136aca0ca69"
    ],
    "timestamp": "2026-12-20T10:54:14.137Z",
    "prev_hash": "f823cce1b9604d21a255f2cc38229b818e153cdb2109a77c6dcd4136aca0ca69",
    "hash": "9782516bb17ac3a0251e207edd134da61d5d0d0d7d79cbaf45884e00bbaeac38"
  },
  "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/1.json": {
    "type": "implementation",
    "node_id": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
    "author": "developer-bot",
    "commit": "74f0447",
    "changed_files": [
      "packages/custom-omac/server/pipeline/schemas.ts",
      "packages/custom-omac/server/pipeline/gate.ts"
    ],
    "commands": [
      {
        "cmd": "pnpm --filter @multica/custom-omac test",
        "exit_code": 0,
        "stdout_hash": "d1fc48b8c8e30dc62e94e3b1a2014b3b41a493333de466d90654884ff6757e73",
        "tail": "Test Files  1 passed (1)\nTests  3 passed (3)"
      },
      {
        "cmd": "pnpm --filter @multica/custom-omac typecheck",
        "exit_code": 0,
        "stdout_hash": "9d27cce783cd4fa287b03ac3438553d9b0b42aea019ae48aef68f0b84aed4b9a",
        "tail": "tsc --noEmit: 0 errors"
      }
    ],
    "contract_refs": [
      "MULT-196#验收标准-重试超限",
      "MULT-196#演练节点：不动真实代码"
    ],
    "prev_hash": "0000000000000000000000000000000000000000000000000000000000000000",
    "hash": "b25636109cd3e6ebd4c316dcd75e48be7e0c5a3dbe6d2bb3d3d77441f6ea8979"
  },
  "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/2.json": {
    "type": "review",
    "node_id": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
    "reviewer": "reviewer-qa",
    "author": "developer-bot",
    "verdict": "reject",
    "findings": [
      {
        "id": "DR-1",
        "severity": "blocking",
        "message": "演练第 1 次拒绝：独立评审未通过，触发有界返工计数。"
      }
    ],
    "prev_hash": "b25636109cd3e6ebd4c316dcd75e48be7e0c5a3dbe6d2bb3d3d77441f6ea8979",
    "hash": "d8551dbdd4705ee3b63fb680e41ce618aa5cdcfcee5579f9d24e174ea6fb3bc3"
  },
  "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/3.json": {
    "type": "gate",
    "node_id": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
    "checks": [
      {
        "id": "schema",
        "passed": true,
        "detail": "all records match the evidence schema"
      },
      {
        "id": "evidence_chain",
        "passed": true,
        "detail": "hash chain valid"
      },
      {
        "id": "required_evidence",
        "passed": true,
        "detail": "required evidence present: implementation, review"
      },
      {
        "id": "independent_review",
        "passed": false,
        "detail": "reviewer reviewer-qa is independent; verdict=reject"
      },
      {
        "id": "commands",
        "passed": true,
        "detail": "2 command(s) exited 0 with verified stdout_hash"
      },
      {
        "id": "ci",
        "passed": true,
        "detail": "CI status=success"
      },
      {
        "id": "changed_files",
        "passed": true,
        "detail": "2 changed file(s) within allowlist"
      }
    ],
    "verdict": "fail",
    "evidence_hashes": [
      "b25636109cd3e6ebd4c316dcd75e48be7e0c5a3dbe6d2bb3d3d77441f6ea8979",
      "d8551dbdd4705ee3b63fb680e41ce618aa5cdcfcee5579f9d24e174ea6fb3bc3"
    ],
    "timestamp": "2026-12-20T10:58:14.521Z",
    "prev_hash": "d8551dbdd4705ee3b63fb680e41ce618aa5cdcfcee5579f9d24e174ea6fb3bc3",
    "hash": "aa5df528b86a9034a0606c0f4f716cc87d7cd7a6054ec70df9a7fb79f04fba42"
  },
  "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/4.json": {
    "type": "review",
    "node_id": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
    "reviewer": "reviewer-qa",
    "author": "developer-bot",
    "verdict": "reject",
    "findings": [
      {
        "id": "DR-2",
        "severity": "blocking",
        "message": "演练第 2 次拒绝：修复后仍不满足门禁条件，继续返工尝试。"
      }
    ],
    "prev_hash": "aa5df528b86a9034a0606c0f4f716cc87d7cd7a6054ec70df9a7fb79f04fba42",
    "hash": "63ee0a5a9665e3e61478c7463f7833808743dcc3320be525a0ae75d940090eb2"
  },
  "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/5.json": {
    "type": "gate",
    "node_id": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
    "checks": [
      {
        "id": "schema",
        "passed": true,
        "detail": "all records match the evidence schema"
      },
      {
        "id": "evidence_chain",
        "passed": true,
        "detail": "hash chain valid"
      },
      {
        "id": "required_evidence",
        "passed": true,
        "detail": "required evidence present: implementation, review"
      },
      {
        "id": "independent_review",
        "passed": false,
        "detail": "reviewer reviewer-qa is independent; verdict=reject"
      },
      {
        "id": "commands",
        "passed": true,
        "detail": "2 command(s) exited 0 with verified stdout_hash"
      },
      {
        "id": "ci",
        "passed": true,
        "detail": "CI status=success"
      },
      {
        "id": "changed_files",
        "passed": true,
        "detail": "2 changed file(s) within allowlist"
      }
    ],
    "verdict": "fail",
    "evidence_hashes": [
      "b25636109cd3e6ebd4c316dcd75e48be7e0c5a3dbe6d2bb3d3d77441f6ea8979",
      "63ee0a5a9665e3e61478c7463f7833808743dcc3320be525a0ae75d940090eb2"
    ],
    "timestamp": "2026-12-20T10:58:41.553Z",
    "prev_hash": "63ee0a5a9665e3e61478c7463f7833808743dcc3320be525a0ae75d940090eb2",
    "hash": "c0675964d53f38c4c24c273d9899aa5cda8af8a9c84d24fc1551671ba718442f"
  },
  "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/6.json": {
    "type": "review",
    "node_id": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
    "reviewer": "reviewer-qa",
    "author": "developer-bot",
    "verdict": "reject",
    "findings": [
      {
        "id": "DR-3",
        "severity": "blocking",
        "message": "演练第 3 次拒绝：重试次数超过 max_retries=2，应升级人工并以退出码 20 结束。"
      }
    ],
    "prev_hash": "c0675964d53f38c4c24c273d9899aa5cda8af8a9c84d24fc1551671ba718442f",
    "hash": "5f943578b0fd60c4f557402ab6c3a8a8aa9e118314f14788a7fa8302208dc96a"
  },
  "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/7.json": {
    "type": "gate",
    "node_id": "01a29313-cb4a-7168-97f8-1e65d7c1269a",
    "checks": [
      {
        "id": "schema",
        "passed": true,
        "detail": "all records match the evidence schema"
      },
      {
        "id": "evidence_chain",
        "passed": true,
        "detail": "hash chain valid"
      },
      {
        "id": "required_evidence",
        "passed": true,
        "detail": "required evidence present: implementation, review"
      },
      {
        "id": "independent_review",
        "passed": false,
        "detail": "reviewer reviewer-qa is independent; verdict=reject"
      },
      {
        "id": "commands",
        "passed": true,
        "detail": "2 command(s) exited 0 with verified stdout_hash"
      },
      {
        "id": "ci",
        "passed": true,
        "detail": "CI status=success"
      },
      {
        "id": "changed_files",
        "passed": true,
        "detail": "2 changed file(s) within allowlist"
      }
    ],
    "verdict": "fail",
    "evidence_hashes": [
      "b25636109cd3e6ebd4c316dcd75e48be7e0c5a3dbe6d2bb3d3d77441f6ea8979",
      "5f943578b0fd60c4f557402ab6c3a8a8aa9e118314f14788a7fa8302208dc96a"
    ],
    "timestamp": "2026-12-20T10:59:14.482Z",
    "prev_hash": "5f943578b0fd60c4f557402ab6c3a8a8aa9e118314f14788a7fa8302208dc96a",
    "hash": "62e04bc37f45e27e30c8972cb077b56b6430fc5a5d62a9eefb0cc10491621e02"
  },
  "evidence/run-m1-196/01a29316-b308-7dc2-8681-bcc96628206d/1.json": {
    "type": "implementation",
    "node_id": "01a29316-b308-7dc2-8681-bcc96628206d",
    "author": "developer-bot",
    "commit": "7234d06fc",
    "changed_files": [
      "docs/branch-naming.md"
    ],
    "commands": [
      {
        "cmd": "git diff --check",
        "exit_code": 0,
        "stdout_hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "tail": ""
      },
      {
        "cmd": "git log -1 --format=%s",
        "exit_code": 0,
        "stdout_hash": "4d22c2179cd7fe75cc54299dc2989a2713fc3520570a4b4c0de17348bf2c28a7",
        "tail": "MULT-196 docs(branch-naming): 补充所有提交类型与 squash 合并提交的前缀说明"
      },
      {
        "cmd": "node scripts/check-branch-name.mjs xuhaibo/fea_196",
        "exit_code": 0,
        "stdout_hash": "22f3f0c7765ddccd51a90cdf99abefb3783a8a0ed82501e681474210ccb105cc",
        "tail": "Branch name `xuhaibo/fea_196` conforms to the naming specification."
      }
    ],
    "contract_refs": [
      "MULT-196#范围3",
      "MULT-196#候选A",
      "docs/branch-naming.md"
    ],
    "prev_hash": "0000000000000000000000000000000000000000000000000000000000000000",
    "hash": "2660f1d628f75f93b4bf223e189e91f819e6a91c3651bcdce8ac3fee1fc1db6c"
  },
  "evidence/run-m1-196/01a29316-b308-7dc2-8681-bcc96628206d/2.json": {
    "type": "review",
    "node_id": "01a29316-b308-7dc2-8681-bcc96628206d",
    "reviewer": "reviewer-qa",
    "author": "developer-bot",
    "verdict": "approve",
    "findings": [
      {
        "id": "F-1",
        "severity": "info",
        "message": "已补充 chore/revert 示例、任意提交类型与 squash 合并提交均需前缀的说明及本地核对命令，finding 关闭。",
        "file": "docs/branch-naming.md"
      }
    ],
    "prev_hash": "2660f1d628f75f93b4bf223e189e91f819e6a91c3651bcdce8ac3fee1fc1db6c",
    "hash": "1041d2f3fab82b120eb4b8f36b071df1d8e3626ef93271dbd7f4b4c9990499f0"
  },
  "evidence/run-m1-196/01a29316-b308-7dc2-8681-bcc96628206d/3.json": {
    "type": "gate",
    "node_id": "01a29316-b308-7dc2-8681-bcc96628206d",
    "checks": [
      {
        "id": "schema",
        "passed": true,
        "detail": "all records match the evidence schema"
      },
      {
        "id": "evidence_chain",
        "passed": true,
        "detail": "hash chain valid"
      },
      {
        "id": "required_evidence",
        "passed": true,
        "detail": "required evidence present: implementation, review"
      },
      {
        "id": "independent_review",
        "passed": true,
        "detail": "reviewer reviewer-qa approved work by developer-bot"
      },
      {
        "id": "commands",
        "passed": true,
        "detail": "3 command(s) exited 0 with verified stdout_hash"
      },
      {
        "id": "ci",
        "passed": true,
        "detail": "CI status=success"
      },
      {
        "id": "changed_files",
        "passed": true,
        "detail": "1 changed file(s) within allowlist"
      }
    ],
    "verdict": "pass",
    "evidence_hashes": [
      "2660f1d628f75f93b4bf223e189e91f819e6a91c3651bcdce8ac3fee1fc1db6c",
      "1041d2f3fab82b120eb4b8f36b071df1d8e3626ef93271dbd7f4b4c9990499f0"
    ],
    "timestamp": "2026-12-20T10:55:15.255Z",
    "prev_hash": "1041d2f3fab82b120eb4b8f36b071df1d8e3626ef93271dbd7f4b4c9990499f0",
    "hash": "d501af783bf096d852db283ef7a7d1bb08607087f82f4e34cefcabd4b81e6af8"
  },
  "evidence/run-m1-196/01a29316-b308-7dc2-8681-bcc96628206d/4.json": {
    "type": "merge",
    "node_id": "01a29316-b308-7dc2-8681-bcc96628206d",
    "merged_by": "pipeline-bot",
    "strategy": "squash",
    "commit": "165d914362f3805f9fbfa93f98c1c79b9ebaf150",
    "source_branch": "xuhaibo/fea_196",
    "target_branch": "pipeline/m1-target-196",
    "pr_url": "https://gl.poissonsoft.com/yf26003/ps-harness-platform/-/merge_requests/93",
    "changed_files": [
      "docs/branch-naming.md",
      "packages/custom-omac/server/pipeline/README.md",
      "packages/custom-omac/server/pipeline/cli.test.ts",
      "packages/custom-omac/server/pipeline/cli.ts",
      "packages/custom-omac/server/pipeline/engine.test.ts",
      "packages/custom-omac/server/pipeline/engine.ts",
      "packages/custom-omac/server/pipeline/fixtures/json-schema/evidence_record.json",
      "packages/custom-omac/server/pipeline/fixtures/json-schema/merge.json",
      "packages/custom-omac/server/pipeline/merge.test.ts",
      "packages/custom-omac/server/pipeline/multica-cli.test.ts",
      "packages/custom-omac/server/pipeline/multica-cli.ts",
      "packages/custom-omac/server/pipeline/schemas.test.ts",
      "packages/custom-omac/server/pipeline/schemas.ts",
      "packages/custom-omac/server/pipeline/test-support.ts"
    ],
    "prev_hash": "d501af783bf096d852db283ef7a7d1bb08607087f82f4e34cefcabd4b81e6af8",
    "hash": "6bacb3239f1b746a39e52e61625d4a471c260ad9c0014d81a8f650b7a3996ac4"
  }
};

export const DEMO_FILE_TIMES: Record<string, string> = {
  "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/7.json": "2026-12-20T18:59:18+08:00",
  "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/6.json": "2026-12-20T18:59:10+08:00",
  "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/5.json": "2026-12-20T18:58:45+08:00",
  "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/4.json": "2026-12-20T18:58:38+08:00",
  "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/3.json": "2026-12-20T18:58:17+08:00",
  "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/2.json": "2026-12-20T18:58:12+08:00",
  "evidence/run-m1-196/01a29313-cb4a-7168-97f8-1e65d7c1269a/1.json": "2026-12-20T18:58:09+08:00",
  "evidence/run-m1-196/01a29316-b308-7dc2-8681-bcc96628206d/4.json": "2026-12-20T18:57:39+08:00",
  "evidence/run-m1-196/01a29316-b308-7dc2-8681-bcc96628206d/3.json": "2026-12-20T18:55:17+08:00",
  "evidence/run-m1-196/01a29316-b308-7dc2-8681-bcc96628206d/2.json": "2026-12-20T18:55:12+08:00",
  "evidence/run-m1-196/01a29316-b308-7dc2-8681-bcc96628206d/1.json": "2026-12-20T18:55:10+08:00",
  "evidence/run-m1-196/01a29313-8f27-7566-8f67-69fa04edf11d/3.json": "2026-12-20T18:54:16+08:00",
  "evidence/run-m1-196/01a29313-8f27-7566-8f67-69fa04edf11d/2.json": "2026-12-20T18:54:11+08:00",
  "evidence/run-m1-196/01a29313-8f27-7566-8f67-69fa04edf11d/1.json": "2026-12-20T18:54:08+08:00"
};
