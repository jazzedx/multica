#!/usr/bin/env python3
"""PreToolUse hook: 人机协作流水线的门禁守门人。

行为：
- 匹配 `gate.py advance G{n}`：若该门禁尚未确认，返回 permissionDecision=ask，
  把 checklist 展示给人；人批准后命令执行，由 gate.py 写入确认记录。
- 拦截对 agent-pipeline/gates/G{n}.json 的直接写入，强制走 gate.py。
- 其他工具调用一律放行。
"""

import json
import os
import re
import sys
from pathlib import Path

ADVANCE_RE = re.compile(r"gate\.py\s+advance\s+(G[1-9])\b", re.IGNORECASE)
DIRECT_WRITE_RE = re.compile(r"(^|/)agent-pipeline/gates/G[1-9]\.json$")
BARE_WRITE_RE = re.compile(r"^gates/G[1-9]\.json$")


def project_dir():
    return Path(os.environ.get("CODEBUDDY_PROJECT_DIR") or os.getcwd())


def gates_dir():
    return project_dir() / "agent-pipeline" / "gates"


def read_text(path):
    try:
        return path.read_text(encoding="utf-8")
    except Exception:
        return ""


def emit(payload):
    print(json.dumps(payload, ensure_ascii=False))
    return 0


def allow():
    return emit({"continue": True})


def ask(reason):
    return emit(
        {
            "continue": True,
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "ask",
                "permissionDecisionReason": reason,
            },
        }
    )


def deny(reason):
    return emit(
        {
            "continue": True,
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": reason,
            },
        }
    )


def handle_direct_write(tool_input):
    target = str(tool_input.get("file_path") or tool_input.get("path") or "")
    normalized = target.replace("\\", "/")
    if DIRECT_WRITE_RE.search(normalized) or BARE_WRITE_RE.match(normalized):
        return deny("门禁记录只能由 gate.py advance 生成，禁止直接写入 gates/*.json。")
    return None


def handle_advance(gate):
    record = gates_dir() / ("%s.json" % gate)
    if record.exists():
        try:
            payload = json.loads(read_text(record) or "{}")
            if payload.get("confirmed") is True:
                return allow()
        except Exception:
            pass
        return ask("门禁 %s 的记录存在但未确认，请人工确认后再推进。" % gate)

    checklist = gates_dir() / ("%s.checklist.md" % gate)
    text = read_text(checklist).strip()
    if not text:
        return deny(
            "缺少 %s 的 checklist（%s）。请先由对应工位产出 checklist 再推进门禁。"
            % (gate, checklist)
        )
    if len(text) > 1200:
        text = text[:1200] + "\n…（已截断，完整内容见 gates/%s.checklist.md）" % gate
    reason = (
        "即将推进门禁 %s。请逐项核对以下 checklist，确认无误后批准；"
        "若有未通过项请拒绝，智能体会返工后重新提交。\n\n%s" % (gate, text)
    )
    return ask(reason)


def main():
    raw = sys.stdin.read()
    try:
        data = json.loads(raw) if raw.strip() else {}
    except Exception:
        return allow()

    tool = str(data.get("tool_name") or "")
    tool_input = data.get("tool_input") or {}
    if not isinstance(tool_input, dict):
        tool_input = {}

    if tool in ("Write", "Edit"):
        result = handle_direct_write(tool_input)
        return result if result is not None else allow()

    if tool != "Bash":
        return allow()

    command = str(tool_input.get("command") or "")
    match = ADVANCE_RE.search(command)
    if not match:
        return allow()
    return handle_advance(match.group(1).upper())


if __name__ == "__main__":
    sys.exit(main())
