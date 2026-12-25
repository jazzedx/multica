# 泳道流程图：需求 PRD「9.2 核心业务流程」、概要设计「8. 关键流程 / 时序」。一行一个角色，从左到右是时间顺序。
grid(
    "预约会议室的流程",
    nodes=[
        {"id": "start", "col": 0, "row": 0, "shape": "start"},
        {"id": "pick", "col": 1, "row": 0, "text": ["选择时间与人数"]},
        {"id": "choose", "col": 2, "row": 0, "text": ["选定会议室", "提交预约"]},
        {"id": "check", "col": 3, "row": 1, "text": "需要审批吗", "shape": "diamond"},
        {"id": "hold", "col": 4, "row": 1, "text": ["占用会议室", "写入日历"], "kind": "teal"},
        {"id": "done", "col": 4, "row": 0, "text": ["收到预约成功通知"], "kind": "green"},
        {"id": "approve", "col": 3, "row": 2, "text": ["部门负责人审批"], "kind": "purple"},
        {"id": "reject", "col": 2, "row": 2, "text": ["通知预约人", "预约未通过"], "kind": "red"},
    ],
    links=[
        ("start", "pick"), ("pick", "choose"), ("choose", "check"), ("check", "hold", "不需要"), ("hold", "done"),
        ("check", "approve", "需要"), ("approve", "hold", "同意", "green"), ("approve", "reject", "不同意", "red"),
    ],
    lanes=[("预约人", "blue", 1), ("预约服务", "teal", 1), ("审批人", "purple", 1)],
)
