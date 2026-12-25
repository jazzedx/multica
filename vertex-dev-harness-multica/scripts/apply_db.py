#!/usr/bin/env python3
"""Apply Vertex Harness roles to the live Postgres (skills, agents, MCP)."""

import json
import subprocess
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT / "scripts"))
import publish as pub  # noqa: E402

WORKSPACE = "95b751b7-2d23-4b0e-8f9e-17c51cd80c1c"
RUNTIME = "d949e3ee-f18d-4d76-97bb-596cb70828ca"
MODEL = "wei-s/claude-opus-5-5"
MCP_IDS = pub.MCP_SERVER_NAMES


def psql(sql: str) -> None:
    proc = subprocess.run(
        ["docker", "exec", "-i", "multica-postgres-1", "psql", "-U", "multica", "-d", "multica", "-v", "ON_ERROR_STOP=1"],
        input=sql,
        text=True,
        capture_output=True,
    )
    if proc.returncode != 0:
        sys.stderr.write(proc.stderr)
        raise SystemExit(proc.returncode)


def esc(text: str) -> str:
    return text.replace("'", "''")


def main() -> None:
    roles = pub.read_json(PROJECT / "agents/roles.json")
    protocol = (PROJECT / "harness-protocol.md").read_text(encoding="utf-8").strip()
    lines = ["BEGIN;"]

    for name in sorted(pub.REMOVED_SKILLS):
        lines.append(
            f"DELETE FROM agent_skill WHERE skill_id IN (SELECT id FROM skill WHERE workspace_id = '{WORKSPACE}' AND name = '{name}');"
        )
        lines.append(f"DELETE FROM skill WHERE workspace_id = '{WORKSPACE}' AND name = '{name}';")

    agent_ids = {}
    for role in roles:
        name = role["name"]
        instr = pub.agent_instructions(role, protocol)
        desc = role["description"]
        lines.append(
            f"UPDATE agent SET runtime_id = '{RUNTIME}', model = '{MODEL}', "
            f"description = '{esc(desc)}', instructions = '{esc(instr)}', updated_at = now() "
            f"WHERE workspace_id = '{WORKSPACE}' AND name = '{esc(name)}' AND archived_at IS NULL;"
        )

    lines.append("COMMIT;")
    psql("\n".join(lines))

  # skill bindings + mcp via second transaction with agent id lookup
    lines = ["BEGIN;"]
    for role in roles:
        name = esc(role["name"])
        skill_names = role["skills"]
        skill_list = ", ".join(f"'{esc(s)}'" for s in skill_names)
        lines.append(
            f"""
DO $$
DECLARE aid uuid;
BEGIN
  SELECT id INTO aid FROM agent WHERE workspace_id = '{WORKSPACE}' AND name = '{name}' AND archived_at IS NULL;
  DELETE FROM agent_skill WHERE agent_id = aid AND skill_id NOT IN (
    SELECT id FROM skill WHERE workspace_id = '{WORKSPACE}' AND name IN ({skill_list})
  );
  INSERT INTO agent_skill (agent_id, skill_id, enabled)
  SELECT aid, s.id, true FROM skill s
  WHERE s.workspace_id = '{WORKSPACE}' AND s.name IN ({skill_list})
  ON CONFLICT (agent_id, skill_id) DO UPDATE SET enabled = true;
END $$;
"""
        )
        want = role.get("mcp_servers") or []
        want_ids = [MCP_IDS[n] for n in want]
        want_sql = ", ".join(f"'{i}'" for i in want_ids) or "NULL"
        lines.append(
            f"""
DO $$
DECLARE aid uuid;
BEGIN
  SELECT id INTO aid FROM agent WHERE workspace_id = '{WORKSPACE}' AND name = '{name}' AND archived_at IS NULL;
  DELETE FROM agent_mcp_server WHERE agent_id = aid"""
            + (f" AND server_id NOT IN ({want_sql})" if want_ids else "")
            + """;
  """
        )
        for sid in want_ids:
            lines.append(
                f"  INSERT INTO agent_mcp_server (agent_id, server_id, enabled) VALUES (aid, '{sid}', true) ON CONFLICT (agent_id, server_id) DO UPDATE SET enabled = true;"
            )
        lines.append("END $$;")

    lines.append(
        f"UPDATE squad SET instructions = '{esc(protocol)}', handoff_mode = 'leader', updated_at = now() "
        f"WHERE id = 'b63cfc86-e148-4bf2-ae73-9afe5dffbdce';"
    )
    lines.append("COMMIT;")
    psql("\n".join(lines))

    # Republish vertex-dev-harness skill content from repo (managed_by marker)
    specs = {name: pub.load_skill(name, protocol) for name in ["vertex-dev-harness"]}
    for skill_name, desired in specs.items():
        content = esc(desired["content"])
        desc = esc(desired["description"])
        psql(
            f"UPDATE skill SET description = '{desc}', content = '{content}', updated_at = now(), revision = revision + 1 "
            f"WHERE workspace_id = '{WORKSPACE}' AND name = '{skill_name}';"
        )
    print("Vertex Harness 数据库已同步（技能清理、智能体、MCP、小队协议）", flush=True)


if __name__ == "__main__":
    main()