# 状态流转图：需求 PRD「9.4 状态流转」、概要设计「5.4 状态与生命周期」。圆角框是状态，连线上写触发条件；异常与回退用虚线或颜色区分。
grid(
    "一次预约的状态流转",
    nodes=[
        {"id": "start", "col": 0, "row": 0, "shape": "start"},
        {"id": "pending", "col": 1, "row": 0, "text": "待审批", "shape": "round", "kind": "yellow"},
        {"id": "booked", "col": 2, "row": 0, "text": "已预约", "shape": "round", "kind": "blue"},
        {"id": "using", "col": 3, "row": 0, "text": "使用中", "shape": "round", "kind": "teal"},
        {"id": "finished", "col": 4, "row": 0, "text": "已结束", "shape": "round", "kind": "green"},
        {"id": "rejected", "col": 1, "row": 1, "text": "未通过", "shape": "round", "kind": "red"},
        {"id": "cancelled", "col": 2, "row": 1, "text": "已取消", "shape": "round", "kind": "gray"},
        {"id": "released", "col": 3, "row": 1, "text": "已释放", "shape": "round", "kind": "orange"},
    ],
    links=[
        ("start", "pending", "提交"), ("pending", "booked", "批准"), ("booked", "using", "签到"), ("using", "finished", "到点结束"),
        ("pending", "rejected", "驳回", "red"), ("booked", "cancelled", "预约人取消", "dash"), ("booked", "released", "15 分钟无人签到", "direct orange"),
        ("start", "booked", "不需要审批时直接预约", "up"),
    ],
    row_h=124,
    legend=[(("line", "#4A5A70", None), "正常流转"), (("line", "#4A5A70", "6 4"), "人为取消"), (("line", "#D9731F", None), "超时释放"), (("line", "#C0392B", None), "驳回")],
)
