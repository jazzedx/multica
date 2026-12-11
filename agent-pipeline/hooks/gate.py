#!/usr/bin/env python3
"""人机协作流水线门禁工具。

用法：
  python3 gate.py advance G3 [--note "确认人备注"]
      在 Hook 的 ask 得到人工批准后执行，写入门禁确认记录。
  python3 gate.py revoke G3
      撤销某道门禁（返工时使用）。
  python3 gate.py status
      查看 G1..G9 的确认状态。
"""

import argparse
import hashlib
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path


def project_dir():
    return Path(os.environ.get("CODEBUDDY_PROJECT_DIR") or os.getcwd())


def gates_dir():
    return project_dir() / "agent-pipeline" / "gates"


def timestamp():
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def sha256_file(path):
    digest = hashlib.sha256()
    digest.update(path.read_bytes())
    return digest.hexdigest()


def relative(path):
    try:
        return str(path.relative_to(project_dir())).replace("\\", "/")
    except ValueError:
        return str(path).replace("\\", "/")


def cmd_advance(gate, note):
    gate = gate.upper()
    gdir = gates_dir()
    gdir.mkdir(parents=True, exist_ok=True)
    checklist = gdir / ("%s.checklist.md" % gate)
    if not checklist.exists():
        print("[gate] 缺少 checklist: %s" % checklist, file=sys.stderr)
        return 2
    record = gdir / ("%s.json" % gate)
    payload = {
        "gate": gate,
        "confirmed": True,
        "confirmed_at": timestamp(),
        "confirmation": "human",
        "checklist": relative(checklist),
        "checklist_sha256": sha256_file(checklist),
        "note": note or "",
    }
    record.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print("[gate] %s 已确认，记录写入 %s" % (gate, relative(record)))
    return 0


def cmd_revoke(gate):
    gate = gate.upper()
    record = gates_dir() / ("%s.json" % gate)
    if record.exists():
        record.unlink()
        print("[gate] 已撤销 %s" % gate)
    else:
        print("[gate] %s 无记录" % gate)
    return 0


def cmd_status():
    gdir = gates_dir()
    for index in range(1, 10):
        gate = "G%d" % index
        record = gdir / ("%s.json" % gate)
        if not record.exists():
            print("%s\t未确认\t" % gate)
            continue
        try:
            payload = json.loads(record.read_text(encoding="utf-8"))
            print("%s\t已确认\t%s" % (gate, payload.get("confirmed_at", "")))
        except Exception:
            print("%s\t记录损坏\t" % gate)
    return 0


def main():
    parser = argparse.ArgumentParser(description="人机协作流水线门禁工具")
    sub = parser.add_subparsers(dest="cmd", required=True)
    advance = sub.add_parser("advance", help="人在 Hook 确认后写入门禁记录")
    advance.add_argument("gate", help="G1..G9")
    advance.add_argument("--note", default="", help="确认备注")
    revoke = sub.add_parser("revoke", help="撤销门禁记录")
    revoke.add_argument("gate")
    sub.add_parser("status", help="查看 G1..G9 状态")
    args = parser.parse_args()

    if args.cmd == "advance":
        return cmd_advance(args.gate, args.note)
    if args.cmd == "revoke":
        return cmd_revoke(args.gate)
    if args.cmd == "status":
        return cmd_status()
    return 1


if __name__ == "__main__":
    sys.exit(main())
