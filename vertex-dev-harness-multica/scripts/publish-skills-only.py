#!/usr/bin/env python3
"""只同步 skills-src 里的技能定义到 Multica，不触碰共享智能体与小队的授权状态。

用法：MULTICA_TOKEN=xxx python3 scripts/publish-skills-only.py [plan|apply]
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import publish as P  # noqa: E402


def main() -> int:
    mode = sys.argv[1] if len(sys.argv) > 1 else "apply"
    config = P.read_json(P.PROJECT / "multica.json")
    roles = P.read_json(P.PROJECT / "agents" / "roles.json")
    protocol = (P.PROJECT / "harness-protocol.md").read_text(encoding="utf-8").strip()
    names = sorted({name for role in roles for name in role["skills"]})
    specs = {name: P.load_skill(name, protocol) for name in names}
    if mode == "plan":
        for name, spec in specs.items():
            print(f"  {name}: {len(spec['files'])} 个附件")
        return 0
    api = P.Multica(config["url"], config["workspace"], P.read_token(None))
    api.request("GET", "/api/me")
    P.publish_skills(api, specs, True)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (RuntimeError, OSError, ValueError, KeyError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
