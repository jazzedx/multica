#!/usr/bin/env python3
"""Publish and verify the Vertex Multica skills, agents, squad and repo binding."""

import argparse
import json
import os
from pathlib import Path
import stat
import sys
from urllib.error import HTTPError
from urllib.parse import urlsplit
from uuid import UUID
from urllib.request import HTTPRedirectHandler, Request, build_opener

PROJECT = Path(__file__).resolve().parents[1]
SKILLS = PROJECT / "skills-src"
MARKER = "vertex-dev-harness-multica"
SHARED_MARKER = f"<!-- {MARKER}:shared-native -->"
RUNTIME_FIELDS = ("runtime_id", "model", "thinking_level", "max_concurrent_tasks", "service_tier")
IDENTITY = (
    "以请求人自己的泊松域账号操作。ONES / Confluence / SonarQube 已配置为 Multica 应用并绑定到本智能体，"
    "DevOps、RBT 也通过 Multica 应用连接，不再使用工作区中转 MCP 服务（ones、ones-plus、confluence、sonarqube）："
    "先调用 `apps_list` 查看已绑定的应用与连接状态，用 `apps_search_tools` 按意图查找工具，"
    "用 `apps_get_tool` 读取入参定义，再用 `apps_run_tool` 执行；在私聊或工单任务中只传查询条件，不索取凭据。"
    "应用未绑定、账号未连接或调用失败时报告具体阻塞（应用名与缺失的工具能力）；"
    "账号未连接时用 `apps_request_connection` 发起连接并结束本轮，等待连接完成后的新运行。"
    "只向请求者返回该账号有权查看的结果；日志与回复不复制密码或令牌。"
)

MCP_SERVER_NAMES = {
    "ones": "99352c9b-d2cc-4dd6-a263-d83f0373b59d",
    "ones-plus": "176546b9-3a18-44b3-aa82-180f3cdd2b16",
    "confluence": "f762a96f-9a16-40fd-ad86-0c3bf1fd2ab2",
    "sonarqube": "977f3d5d-8992-449b-8d53-9fdba0a9fb22",
}
REMOVED_SKILLS = frozenset(
    {
        "ones-mcp",
        "ones-mcp-plus",
        "confluence-mcp",
        "sonarqube-mcp",
        "vertex-dev-management",
        "vertex-code-sync",
        "poissonsoft-devops",
        "vertex-env-mangement",
    }
)
REMOVED_AGENTS = frozenset({"代码同步智能体"})


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Multica:
    def __init__(self, url, workspace, token):
        self.url = url.rstrip("/")
        self.headers = {"Authorization": f"Bearer {token}", "X-Workspace-Slug": workspace}
        self.opener = build_opener(NoRedirect())

    def request(self, method, path, body=None):
        headers = dict(self.headers)
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body, ensure_ascii=False).encode()
        request = Request(self.url + path, data=data, headers=headers, method=method)
        try:
            with self.opener.open(request, timeout=30) as response:
                raw = response.read()
                return json.loads(raw) if raw else None
        except HTTPError as exc:
            # The native tools are independent of Connected Apps. Its explicit
            # feature-disabled response means no legacy apps overlay is active.
            if method == "GET" and path.endswith("/apps") and exc.code == 403:
                try:
                    detail = json.loads(exc.read(4096))
                except (ValueError, UnicodeError):
                    detail = None
                if isinstance(detail, dict) and detail.get("code") == "apps_not_configured":
                    return {"apps": []}
            raise RuntimeError(f"{method} {path}: HTTP {exc.code}") from None


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def indexed(items, key="name"):
    result = {}
    for item in items:
        value = item[key]
        if value in result:
            raise RuntimeError(f"服务存在重复的 {key} {value}，无法安全识别发布目标")
        result[value] = item
    return result


def read_token(secret_file):
    if secret_file:
        with os.fdopen(os.open(secret_file, os.O_RDONLY | os.O_NOFOLLOW)) as handle:
            info = os.fstat(handle.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise RuntimeError("个人令牌文件必须是本人拥有且仅本人可读的常规文件")
            token = handle.read().strip()
    else:
        token = os.environ.get("MULTICA_TOKEN", "").strip()
    if not token or any(ch.isspace() for ch in token):
        raise RuntimeError("请使用 MULTICA_TOKEN 或 --token-file 提供个人令牌")
    return token


def skill_source(name):
    directory = SKILLS / name
    if not (directory / "SKILL.md").is_file():
        raise RuntimeError(f"技能目录不存在或缺 SKILL.md：{name}")
    files = []
    # Personal query implementations are used by the server-side broker only.
    attachments = sorted(directory.rglob("*"))
    for path in attachments:
        if path.is_file() and not path.is_symlink() and path.name != "SKILL.md":
            rel = path.relative_to(directory)
            if "__pycache__" in rel.parts or rel.parts[0] not in {"references", "scripts", "assets"}:
                continue
            files.append({"path": rel.as_posix(), "content": path.read_text(encoding="utf-8")})
    content = (directory / "SKILL.md").read_text(encoding="utf-8")
    _, frontmatter, body = content.split("---", 2)
    if f"\nname: {name}\n" not in frontmatter:
        raise RuntimeError(f"技能名与目录不一致：{name}")
    description = " ".join(frontmatter.split("\ndescription:", 1)[1].split("\nmetadata:", 1)[0].split())
    description = description.removeprefix(">-").strip()
    return dict(name=name, description=description, content=content, files=files)


def ensure_project_config(skill):
    """Keep the published profile identical to the repository copy."""
    if skill["name"] != "vertex-dev-harness":
        return
    profile = (PROJECT / "profiles/vertex-multica.md").read_text(encoding="utf-8")
    targets = {file["path"]: file for file in skill["files"]}
    if "assets/vertex-multica-profile.md" not in targets:
        skill["files"].append({"path": "assets/vertex-multica-profile.md", "content": profile})
    else:
        targets["assets/vertex-multica-profile.md"]["content"] = profile


def load_skill(name, protocol):
    skill = skill_source(name)
    if name == "vertex-dev-harness":
        targets = {file["path"]: file for file in skill["files"]}
        protocol_file = {"path": "references/multica-harness-protocol.md", "content": protocol}
        if "references/multica-harness-protocol.md" in targets:
            targets["references/multica-harness-protocol.md"]["content"] = protocol
        else:
            skill["files"].append(protocol_file)
        ensure_project_config(skill)
    return skill


def skill_content(skill):
    return (
        skill.get("description", ""), skill.get("content", ""),
        {file["path"]: file["content"] for file in skill.get("files") or []},
    )


def publish_skills(api, specs, apply):
    existing = indexed(api.request("GET", "/api/skills"))
    ids = {}
    for name, desired in specs.items():
        entry = existing.get(name)
        if entry:
            path = f"/api/skills/{entry['id']}"
            current = api.request("GET", path)
            if skill_content(current) != skill_content(desired):
                if not apply or (current.get("config") or {}).get("managed_by") != MARKER:
                    raise RuntimeError(f"技能 {name} 内容与本地不一致，请核对发布归属")
                api.request("PUT", path, {**desired, "base_revision": current["revision"]})
        elif apply:
            entry = api.request("POST", "/api/skills", {**desired, "config": {"managed_by": MARKER}})
            path = f"/api/skills/{entry['id']}"
        else:
            raise RuntimeError(f"技能尚未发布：{name}")
        if skill_content(api.request("GET", path)) != skill_content(desired):
            raise RuntimeError(f"技能读回失败：{name}")
        ids[name] = entry["id"]
        print(f"技能 {name} · {len(desired['files'])} 个附件 · {entry['id']}", flush=True)
    return ids


def agent_instructions(role, protocol):
    instructions = (
        f"<!-- {MARKER} -->\n{role['instructions']}\n\n"
        "从 vertex-dev-harness 的附件读取 Multica Harness 协议及项目配置。"
        "以本次工单或会话的请求者为准核对授权和身份。\n\n"
        f"{IDENTITY}"
    )
    if role["role"] == "leader":
        instructions += f"\n\n{protocol}"
    return instructions


def publish_mcp_bindings(api, workspace_id, roles, agents, apply):
    """Clear legacy relay MCP bindings; site apps (ones, confluence, sonarqube, devops, rbt) replace them."""
    library = indexed(api.request("GET", f"/api/workspaces/{workspace_id}/mcp-servers"), "name")
    for role in roles:
        desired_names = role.get("mcp_servers") or []
        agent_id = agents[role["name"]]
        base = f"/api/agents/{agent_id}/mcp-servers"
        current = {item["name"]: item for item in api.request("GET", base)}
        want_names = set(desired_names)
        for name in desired_names:
            if name not in library:
                raise RuntimeError(f"工作区未配置 MCP 服务器：{name}")
        if apply:
            for name, item in list(current.items()):
                if name not in want_names:
                    api.request("DELETE", f"{base}/{item['id']}")
            for name in desired_names:
                if name not in current:
                    api.request("POST", base, {"server_id": library[name]["id"]})
                elif not current[name].get("enabled", True):
                    api.request("PUT", f"{base}/{library[name]['id']}/enabled", {"enabled": True})
        observed = {item["name"]: item for item in api.request("GET", base)}
        if set(observed) != want_names or any(not observed[n].get("enabled", True) for n in want_names):
            raise RuntimeError(f"智能体 {role['name']} MCP 绑定读回失败")
        print(f"旧 MCP 绑定 {role['name']} · {', '.join(desired_names) or '无'}", flush=True)


def archive_removed_skills(api, apply, *, expect_absent=False):
    existing = indexed(api.request("GET", "/api/skills"))
    for name in sorted(REMOVED_SKILLS):
        entry = existing.get(name)
        if entry is None:
            if expect_absent:
                continue
            continue
        managed = (entry.get("config") or {}).get("managed_by") == MARKER
        if not managed:
            raise RuntimeError(f"技能 {name} 非本发布包管理，请手工处理")
        if expect_absent:
            raise RuntimeError(f"技能 {name} 仍存在于工作区，应已删除")
        if apply:
            api.request("DELETE", f"/api/skills/{entry['id']}")
            print(f"已删除技能 {name}", flush=True)
        else:
            raise RuntimeError(f"计划删除技能：{name}（使用 apply 执行）")


def archive_removed_agents(api, apply, *, expect_absent=False):
    for agent in api.request("GET", "/api/agents"):
        if agent.get("archived_at") or agent["name"] not in REMOVED_AGENTS:
            continue
        if not agent.get("instructions", "").startswith(f"<!-- {MARKER} -->"):
            raise RuntimeError(f"智能体 {agent['name']} 非本发布包管理，请手工处理")
        if expect_absent:
            raise RuntimeError(f"智能体 {agent['name']} 仍未归档")
        if not apply:
            raise RuntimeError(f"计划归档智能体：{agent['name']}（使用 apply 执行）")
        api.request("POST", f"/api/agents/{agent['id']}/archive")
        print(f"已归档智能体 {agent['name']}", flush=True)


def publish_agents(api, roles, skills, settings, protocol, apply, keep_settings=False):
    existing = indexed([agent for agent in api.request("GET", "/api/agents") if not agent.get("archived_at")])
    agents = {}
    for role in roles:
        name = role["name"]
        skill_ids = [skills[skill] for skill in role["skills"]]
        full = dict(
            name=name, description=role["description"], instructions=agent_instructions(role, protocol),
            permission_mode="private", invocation_targets=[], visibility="private", **settings,
        )
        desired = {key: full[key] for key in ("name", "description", "instructions")} if keep_settings else full
        agent = existing.get(name)
        if agent is None and apply:
            agent = api.request("POST", "/api/agents", {**full, "skill_ids": skill_ids})
        if agent is None:
            raise RuntimeError(f"智能体尚未创建：{name}")
        path = f"/api/agents/{agent['id']}"
        agent = api.request("GET", path)
        changes = {key: value for key, value in desired.items() if agent.get(key) != value}
        enabled = {item["id"] for item in agent.get("skills") or [] if item.get("enabled", True)}
        if apply and (changes or enabled != set(skill_ids)):
            if not agent.get("instructions", "").startswith(f"<!-- {MARKER} -->"):
                raise RuntimeError(f"同名智能体 {name} 归属其他流程")
            if changes:
                api.request("PUT", path, changes)
            if enabled != set(skill_ids):
                api.request("PUT", f"{path}/skills", {"skill_ids": skill_ids})
        agent = api.request("GET", path)
        if any(agent.get(key) != value for key, value in desired.items()) or set(skill_ids) != {
            item["id"] for item in agent.get("skills") or [] if item.get("enabled", True)
        }:
            raise RuntimeError(f"智能体读回配置不匹配：{name}")
        agents[name] = agent["id"]
        print(f"智能体 {name} · {len(skill_ids)} 个技能 · {agent['id']}", flush=True)
    return agents


def publish_squad(api, squad, roles, agents, protocol, apply):
    desired = dict(name=squad["name"], description=squad["description"], leader_id=agents[squad["leader"]])
    existing = indexed([item for item in api.request("GET", "/api/squads") if not item.get("archived_at")])
    entry = existing.get(squad["name"])
    if entry is None and apply:
        entry = api.request("POST", "/api/squads", desired)
    if entry is None or entry.get("leader_id") != desired["leader_id"]:
        raise RuntimeError("小队或其队长与本地配置不匹配")
    path = f"/api/squads/{entry['id']}"
    desired.update(instructions=protocol, handoff_mode="leader")
    entry = api.request("GET", path)
    if apply and any(entry.get(key) != value for key, value in desired.items()):
        api.request("PUT", path, desired)
    entry = api.request("GET", path)
    if any(entry.get(key) != value for key, value in desired.items()):
        raise RuntimeError("小队配置读回失败")
    member_path = f"{path}/members"
    expected = {agents[role["name"]]: role["role"] for role in roles}
    members = {item["member_id"]: item for item in api.request("GET", member_path) if item["member_type"] == "agent"}
    if apply:
        for member_id, role in expected.items():
            member = members.get(member_id)
            body = {"member_type": "agent", "member_id": member_id, "role": role}
            if member is None:
                api.request("POST", member_path, body)
            elif member["role"] != role:
                api.request("PATCH", f"{member_path}/role", body)
        for member_id in members.keys() - expected.keys():
            api.request("DELETE", member_path, {"member_type": "agent", "member_id": member_id})
    members = api.request("GET", member_path)
    if any(item["member_type"] != "agent" for item in members) or {item["member_id"]: item["role"] for item in members} != expected:
        raise RuntimeError("小队成员读回失败")
    print(f"小队 {squad['name']} · {len(members)} 名智能体 · {entry['id']}")


def bind_repo(api, workspace, development, apply):
    path = f"/api/workspaces/{workspace['id']}"
    instance = development["gitea"].rstrip("/")
    connections = api.request("GET", f"{path}/vcs/connections")["connections"]
    if not any(item["provider"] == "gitea" and item["instance_url"].rstrip("/") == instance for item in connections):
        raise RuntimeError("找不到目标 Gitea 实例的现有 Multica 连接")
    repository = development["repository"]
    repo_key = repository.removesuffix(".git")
    repos = api.request("GET", path).get("repos") or []
    if apply and not any(repo["url"].removesuffix(".git") == repo_key for repo in repos):
        api.request("PATCH", path, {"repos": [*repos, {"url": repository, "description": "Vertex Harness Gitea 聚合代码仓"}]})
    observed = api.request("GET", path)["repos"]
    if not any(repo["url"].removesuffix(".git") == repo_key for repo in observed):
        raise RuntimeError("目标 Gitea 仓库尚未绑定")
    print(f"仓库已绑定 · {repository}")


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def private_access(agent):
    return (agent.get("permission_mode") == "private" and agent.get("visibility") == "private"
            and agent.get("invocation_targets") == [])


def shared_origin(url):
    origin = urlsplit(url)
    local = origin.hostname in {"localhost", "127.0.0.1", "::1"}
    require(origin.hostname and (origin.scheme == "https" or (local and origin.scheme == "http"))
            and not (origin.username or origin.password or origin.query or origin.fragment)
            and origin.path in {"", "/"}, "共享发布需要可信 HTTPS 源站，或通过加密隧道访问的回环入口")
    return url.rstrip("/")


def check_shared_runtime(api, reference, runtime_id, owner, workspace, agents, leader):
    runtimes = indexed(api.request("GET", "/api/runtimes"), "id")
    target = runtimes[runtime_id]
    require(target.get("owner_id") == owner and target.get("workspace_id") == workspace
            and target.get("visibility") == "private" and target.get("shared_with") in (None, [])
            and target.get("status") == "online" and target.get("daemon_id"),
            "共享队长需要本人拥有的在线专用 daemon；运行时绑定权限设为 Only me")
    private = runtimes[reference["runtime_id"]]
    require(reference["runtime_id"] != runtime_id and private.get("daemon_id")
            and private["daemon_id"] != target["daemon_id"], "专用 daemon 必须与私有基准运行时分离")
    same_daemon = {row["id"] for row in runtimes.values() if row.get("daemon_id") == target["daemon_id"]}
    require(all(agent["id"] == leader["id"] or agent.get("runtime_id") not in same_daemon for agent in agents),
            "该专用 daemon 已绑定其他智能体")


def check_clean_leader(api, path, leader):
    require(leader.get("has_custom_env") is False and leader.get("custom_env_key_count") == 0
            and leader.get("mcp_config_redacted") is False and not leader.get("custom_args_redacted")
            and not leader.get("composio_toolkit_allowlist_redacted")
            and leader["custom_args"] in (None, []) and leader["runtime_config"] in (None, {})
            and leader["mcp_config"] in (None, {}, {"mcpServers": {}})
            and not leader.get("composio_toolkit_allowlist"),
            "请在队长执行设置中先移除个人环境变量、自定义参数、MCP、应用与运行配置，并确认可读状态")
    require(api.request("GET", path + "/apps")["apps"] == [], "请先移除队长现有的 Connected Apps 绑定")


def shared_publish(api, args, config, roles, protocol, owner, workspace, reference):
    require(api.request("GET", "/api/poisson/health").get("configured") is True,
            "Multica 原生泊松域账号功能尚未配置")
    shared = SHARED_MARKER + "\n" + (PROJECT / "shared/leader.md").read_text(encoding="utf-8").strip()
    roster = indexed([row for row in api.request("GET", "/api/agents") if not row.get("archived_at")])
    role = next(role for role in roles if role["role"] == "leader")
    path = "/api/agents/" + roster[role["name"]]["id"]
    leader = api.request("GET", path)
    require(leader["owner_id"] == owner and leader["workspace_id"] == workspace
            and leader["id"] != reference["id"] and not leader.get("system_key"), "队长归属与发布目标不符")
    require(leader["instructions"].startswith(SHARED_MARKER) or
            leader["instructions"] == agent_instructions(role, protocol), "请核对现有队长指令及发布归属")
    require(all(skill["name"] in role["skills"] for skill in leader["skills"]), "队长绑定了清单外的技能")
    check_clean_leader(api, path, leader)
    check_shared_runtime(api, reference, args.isolated_runtime, owner, workspace, roster.values(), leader)
    for member in roles:
        if member != role:
            worker = roster[member["name"]]
            require(private_access(worker) and worker["owner_id"] == owner
                    and worker["instructions"].startswith(f"<!-- {MARKER} -->"), "请先核对全部队员的私有权限和归属")
    squad = indexed([row for row in api.request("GET", "/api/squads") if not row.get("archived_at")])[config["squad"]["name"]]
    squad_path = "/api/squads/" + squad["id"]
    squad = api.request("GET", squad_path)
    require(squad["leader_id"] == leader["id"] and squad["handoff_mode"] == "leader"
            and (squad["instructions"] == protocol or squad["instructions"].startswith(SHARED_MARKER)),
            "小队指令、交接模式或队长不符合配置")
    members = api.request("GET", squad_path + "/members")
    require(all(item["member_type"] == "agent" for item in members)
            and {item["member_id"]: item["role"] for item in members} ==
            {roster[member["name"]]["id"]: member["role"] for member in roles}, "请核对小队八个角色")
    desired = {"instructions": shared, "runtime_id": args.isolated_runtime, "tool_details_visibility": "restricted"}
    changes = {key: value for key, value in desired.items() if leader[key] != value}
    needs_stage = bool(changes or leader["skills"] or squad["instructions"] != shared)
    private = private_access(leader)
    targets = leader["invocation_targets"]
    workspace_target = [{"target_type": "workspace", "target_id": workspace}]
    pilot = (len(targets) == 2 and all(item["target_type"] == "member" for item in targets)
             and len({item["target_id"] for item in targets}) == 2 and all(item["target_id"] != owner for item in targets))
    require(private or (leader["permission_mode"] == "public_to" and (pilot or targets == workspace_target)),
            "现有调用范围不属于共享发布配置")
    if needs_stage:
        require(private and args.mode == "shared-stage", "请先将队长设为 Only me，再用 shared-stage 配置并核验")
        if changes:
            api.request("PUT", path, changes)
        if leader["skills"]:
            api.request("PUT", path + "/skills", {"skill_ids": []})
        if squad["instructions"] != shared:
            api.request("PUT", squad_path, {"instructions": shared})
    current = api.request("GET", path)
    require(all(current[key] == value for key, value in desired.items()) and current["skills"] == []
            and api.request("GET", squad_path)["instructions"] == shared and current["invocation_targets"] == targets
            and current["permission_mode"] == leader["permission_mode"], "共享配置或调用范围读回失败")
    check_clean_leader(api, path, current)
    if args.mode == "shared-pilot":
        nominated = args.member or []
        require(len(nominated) == len(set(nominated)) == 2 and owner not in nominated, "请选择两名不同于队长所有者的成员")
        members = api.request("GET", f"/api/workspaces/{workspace}/members")
        require(set(nominated) <= {row["user_id"] for row in members if row["role"] in ("member", "admin", "owner")},
                "试用者必须是此工作区的成员")
        wanted = [{"target_type": "member", "target_id": uid} for uid in sorted(nominated)]
        require(private or (pilot and sorted(targets, key=lambda t: t["target_id"]) == wanted), "请核对已有共享范围")
    elif args.mode == "shared-open":
        require(args.e2e_verified, "请完成真实双用户隔离验收，再使用 --e2e-verified 开放队长")
        wanted = workspace_target
    else:
        print(f"共享队长已核验 · {current['permission_mode']} · {len(targets)} 个调用目标")
        return
    if sorted(targets, key=lambda t: t["target_id"]) != wanted:
        api.request("PUT", path, {"permission_mode": "public_to", "invocation_targets": wanted})
    observed = api.request("GET", path)
    require(observed["permission_mode"] == "public_to" and
            sorted(observed["invocation_targets"], key=lambda t: t["target_id"]) == wanted, "调用权限读回失败")
    print(f"共享队长已核验 · public_to · {len(wanted)} 个调用目标")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("plan", "apply", "verify", "shared-stage", "shared-verify", "shared-pilot", "shared-open"), nargs="?", default="plan")
    parser.add_argument("--token-file", type=Path)
    parser.add_argument("--url", help="Multica API origin")
    parser.add_argument("--isolated-runtime", type=lambda value: str(UUID(value)), metavar="UUID",
                        help="operator-verified clean dedicated daemon/runtime (see README)")
    parser.add_argument("--member", action="append", type=lambda value: str(UUID(value)), help="pilot member user UUID; supply twice")
    parser.add_argument("--e2e-verified", action="store_true", help="confirm real two-user isolation tests on this deployment")
    parser.add_argument("--keep-settings", action="store_true",
                        help="apply/verify: keep existing agents' invocation access and runtime settings")
    args = parser.parse_args()
    is_shared = args.mode.startswith("shared-")
    if is_shared != bool(args.isolated_runtime):
        parser.error("shared-* modes require --isolated-runtime")
    if (args.member and args.mode != "shared-pilot") or (args.e2e_verified and args.mode != "shared-open"):
        parser.error("--member is for shared-pilot; --e2e-verified is for shared-open")
    if args.keep_settings and args.mode not in ("apply", "verify"):
        parser.error("--keep-settings is for apply and verify")
    config = read_json(PROJECT / "multica.json")
    roles = read_json(PROJECT / "agents/roles.json")
    protocol = (PROJECT / "harness-protocol.md").read_text(encoding="utf-8").strip()
    if not is_shared:
        skill_names = {name for role in roles for name in role["skills"]} - REMOVED_SKILLS
        specs = {name: load_skill(name, protocol) for name in sorted(skill_names)}
    if args.mode == "plan":
        print(f"{config['workspace']} / {config['squad']['name']} · {len(roles)} 个智能体 · {len(specs)} 个技能")
        for name, spec in specs.items():
            print(f"  {name}: {len(spec['files'])} 个附件")
        return
    url = args.url or config["url"]
    api = Multica(shared_origin(url) if is_shared else url, config["workspace"], read_token(args.token_file))
    user = api.request("GET", "/api/me")
    workspace = indexed(api.request("GET", "/api/workspaces"), "slug")[config["workspace"]]
    baseline = api.request("GET", f"/api/agents/{config['reference_agent_id']}")
    if baseline["name"] != config["reference_agent"]:
        raise RuntimeError("基准智能体与配置中的名称不匹配")
    settings = {key: baseline[key] for key in RUNTIME_FIELDS}
    if not settings["runtime_id"] or not settings["model"]:
        raise RuntimeError("基准智能体缺少运行时或模型")
    runtime = indexed(api.request("GET", "/api/runtimes"), "id")[settings["runtime_id"]]
    if baseline["owner_id"] != user["id"] or runtime.get("owner_id") != user["id"]:
        raise RuntimeError("基准智能体和运行时必须由发布者本人拥有")
    if is_shared:
        shared_publish(api, args, config, roles, protocol, user["id"], workspace["id"], baseline)
        return
    # Check before mutating any skill or squad. A member-scoped leader's
    # legacy visibility is also "private"; only permission_mode is authoritative.
    managed_names = {role["name"] for role in roles}
    for agent in api.request("GET", "/api/agents"):
        if agent.get("archived_at") or agent["name"] not in managed_names:
            continue
        require(not agent["instructions"].startswith(SHARED_MARKER), "已有共享队长，请使用 shared-verify 核对")
        require(args.keep_settings or private_access(agent),
                "已有非私有智能体，私有发布已停止；保留现有调用权限请加 --keep-settings")
    for squad in api.request("GET", "/api/squads"):
        if squad["name"] == config["squad"]["name"] and not squad.get("archived_at"):
            current = api.request("GET", f"/api/squads/{squad['id']}")
            require(not current["instructions"].startswith(SHARED_MARKER), "已有共享小队协议，请使用 shared-verify 核对")
    apply = args.mode == "apply"
    ids = publish_skills(api, specs, apply)
    agents = publish_agents(api, roles, ids, settings, protocol, apply, args.keep_settings)
    publish_mcp_bindings(api, workspace["id"], roles, agents, apply)
    if args.mode == "verify":
        archive_removed_skills(api, False, expect_absent=True)
    elif apply:
        archive_removed_skills(api, True)
    publish_squad(api, config["squad"], roles, agents, protocol, apply)
    archive_removed_agents(api, apply, expect_absent=args.mode == "verify")
    bind_repo(api, workspace, config["development"], apply)


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
