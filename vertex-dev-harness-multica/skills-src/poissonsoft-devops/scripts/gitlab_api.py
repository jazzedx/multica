#!/usr/bin/env python3
"""GitLab（https://gl.poissonsoft.com）域账号连通与只读查询。

用密码模式换 OAuth token（与 Multica gitlab_sync 一致），校验当前用户，并可查询项目与分支 SHA。
凭证只经 VERTEX_DOMAIN_* / GITLAB_* / DEVOPS_* 环境变量，不写入缓存文件。
"""

from __future__ import annotations

import argparse
import json
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Optional

from credentials import domain_password, domain_user, gitlab_url, require_domain_credentials

HTTP_TIMEOUT = 60


class CliError(Exception):
    pass


def _request(url: str, method: str = "GET", headers: Optional[dict] = None,
             body: Optional[bytes] = None, form: Optional[dict] = None) -> tuple[int, Any]:
    data = body
    req_headers = dict(headers or {})
    if form is not None:
        data = urllib.parse.urlencode(form).encode()
        req_headers.setdefault("Content-Type", "application/x-www-form-urlencoded")
    req = urllib.request.Request(url, data=data, method=method)
    for key, value in req_headers.items():
        req.add_header(key, value)
    ctx = ssl.create_default_context()
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT, context=ctx) as resp:
            raw = resp.read()
            status = resp.status
    except urllib.error.HTTPError as exc:
        detail = exc.read()[:400].decode(errors="replace")
        raise CliError(f"{method} {url.split('?')[0]} HTTP {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise CliError(f"{method} {url.split('?')[0]} 网络错误: {exc.reason}") from exc
    if not raw:
        return status, None
    try:
        return status, json.loads(raw.decode("utf-8"))
    except ValueError as exc:
        raise CliError(f"{method} {url.split('?')[0]} 返回的不是 JSON") from exc


class GitLab:
    def __init__(self, base: Optional[str] = None, user: Optional[str] = None,
                 password: Optional[str] = None, scope: str = "read_api read_repository"):
        self.base = gitlab_url(base)
        self.user, self.password = require_domain_credentials(user, password)
        self.scope = scope
        self.token: Optional[str] = None
        self.username: Optional[str] = None

    def login(self) -> dict:
        _, data = _request(
            f"{self.base}/oauth/token",
            "POST",
            form={
                "grant_type": "password",
                "username": self.user,
                "password": self.password,
                "scope": self.scope,
            },
        )
        token = (data or {}).get("access_token")
        if not token:
            raise CliError("GitLab OAuth 未返回 access_token，请检查域账号权限")
        self.token = token
        me = self.api("GET", "/api/v4/user")
        self.username = me.get("username")
        if not self.username:
            raise CliError("GitLab /api/v4/user 未返回 username")
        return {"username": self.username, "id": me.get("id"), "name": me.get("name")}

    def close(self) -> None:
        if not self.token:
            return
        try:
            _request(f"{self.base}/oauth/revoke", "POST", form={"token": self.token})
        except CliError:
            pass
        self.token = None

    def api(self, method: str, path: str, params: Optional[dict] = None) -> Any:
        if not self.token:
            raise CliError("尚未登录 GitLab")
        url = f"{self.base}{path}"
        if params:
            url = f"{url}?{urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})}"
        _, data = _request(url, method, headers={"Authorization": f"Bearer {self.token}", "Accept": "application/json"})
        return data


def cmd_whoami(args: argparse.Namespace) -> int:
    client = GitLab(args.gitlab_url, args.user)
    try:
        info = client.login()
        print(json.dumps({"ok": True, "gitlab": client.base, **info}, ensure_ascii=False))
        return 0
    finally:
        client.close()


def cmd_project(args: argparse.Namespace) -> int:
    client = GitLab(args.gitlab_url, args.user)
    try:
        client.login()
        path = args.path.lstrip("/")
        encoded = urllib.parse.quote(path, safe="")
        project = client.api("GET", f"/api/v4/projects/{encoded}")
        branch = args.branch or project.get("default_branch")
        ref = None
        if branch:
            encoded_branch = urllib.parse.quote(branch, safe="")
            ref = client.api("GET", f"/api/v4/projects/{encoded}/repository/branches/{encoded_branch}")
        out = {
            "path_with_namespace": project.get("path_with_namespace"),
            "default_branch": project.get("default_branch"),
            "web_url": project.get("web_url"),
            "branch": branch,
            "commit": (ref or {}).get("commit", {}).get("id") if ref else None,
        }
        print(json.dumps(out, ensure_ascii=False))
        return 0
    finally:
        client.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--user", help="域账号，默认 VERTEX_DOMAIN_USER / DEVOPS_USER")
    parser.add_argument("--gitlab-url", help="GitLab 地址，默认 https://gl.poissonsoft.com")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("whoami", help="域账号登录并打印当前 GitLab 用户")

    project = sub.add_parser("project", help="查询项目与分支 HEAD")
    project.add_argument("path", help="项目路径，例如 group/project")
    project.add_argument("--branch", help="分支名，默认取项目 default_branch")

    args = parser.parse_args()
    try:
        if args.cmd == "whoami":
            return cmd_whoami(args)
        if args.cmd == "project":
            return cmd_project(args)
        raise CliError(f"未知命令 {args.cmd}")
    except (CliError, RuntimeError) as exc:
        print(f"错误: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
