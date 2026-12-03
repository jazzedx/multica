#!/usr/bin/env python3
"""Review Board（https://rb.poissonsoft.com）域账号登录与会话校验。

优先调用本机 `rbt login`（写入 ~/.rbtools-cookies，供后续 rbt post / devops_cicd merge 复用）；
也可用 Web API `/api/session/` 校验已有 cookie，或 `/api/` + HTTP Basic 探测连通。
密码只经 VERTEX_DOMAIN_* / RB_* / DEVOPS_* 环境变量传入，不打印、不落盘。
"""

from __future__ import annotations

import argparse
import http.cookiejar
import json
import os
import ssl
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Optional

from credentials import domain_password, domain_user, require_domain_credentials, review_board_url

HTTP_TIMEOUT = 60
COOKIE_PATH = Path.home() / ".rbtools-cookies"


class CliError(Exception):
    pass


def _session(base: str, cookies: Optional[http.cookiejar.MozillaCookieJar] = None):
    jar = cookies or http.cookiejar.MozillaCookieJar()
    opener = urllib.request.build_opener(
        urllib.request.HTTPCookieProcessor(jar),
        urllib.request.HTTPSHandler(context=ssl.create_default_context()),
    )
    return opener, jar


def api_get(base: str, path: str, user: Optional[str] = None, password: Optional[str] = None,
            cookies: Optional[http.cookiejar.MozillaCookieJar] = None) -> dict:
    url = f"{base.rstrip('/')}{path}"
    opener, _ = _session(base, cookies)
    req = urllib.request.Request(url, method="GET")
    req.add_header("Accept", "application/json")
    if user and password:
        import base64
        token = base64.b64encode(f"{user}:{password}".encode()).decode()
        req.add_header("Authorization", f"Basic {token}")
    try:
        with opener.open(req, timeout=HTTP_TIMEOUT) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read()[:300].decode(errors="replace")
        raise CliError(f"GET {path} HTTP {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise CliError(f"GET {path} 网络错误: {exc.reason}") from exc


def load_cookies() -> Optional[http.cookiejar.MozillaCookieJar]:
    if not COOKIE_PATH.is_file():
        return None
    jar = http.cookiejar.MozillaCookieJar(str(COOKIE_PATH))
    try:
        jar.load(ignore_discard=True, ignore_expires=True)
    except OSError:
        return None
    return jar


def cmd_whoami(args: argparse.Namespace) -> int:
    base = review_board_url(args.review_board_url)
    jar = load_cookies()
    if jar is not None:
        try:
            data = api_get(base, "/api/session/", cookies=jar)
            session = data.get("session") or data
            user = ((session.get("links") or {}).get("user") or {}).get("title") or session.get("user")
            if user:
                print(json.dumps({"ok": True, "review_board": base, "user": user, "via": "cookies"}, ensure_ascii=False))
                return 0
        except CliError:
            pass

    user, password = require_domain_credentials(args.user, None)
    data = api_get(base, "/api/session/", user=user, password=password)
    session = data.get("session") or data
    title = ((session.get("links") or {}).get("user") or {}).get("title") or session.get("user") or user
    print(json.dumps({"ok": True, "review_board": base, "user": title, "via": "basic"}, ensure_ascii=False))
    return 0


def cmd_login(args: argparse.Namespace) -> int:
    base = review_board_url(args.review_board_url)
    user, password = require_domain_credentials(args.user, None)
    env = os.environ.copy()
    # rbt 读取用户名/密码参数；勿把密码回显到命令行历史外的对话
    cmd = [
        args.rbt or "rbt",
        "login",
        "--server", base,
        "--username", user,
        "--password", password,
    ]
    try:
        completed = subprocess.run(cmd, capture_output=True, text=True, check=False, env=env)
    except FileNotFoundError as exc:
        raise CliError("未找到 rbt 命令，请先安装 RBTools") from exc
    if completed.returncode != 0:
        err = (completed.stderr or completed.stdout or "").strip()
        raise CliError(f"rbt login 失败: {err or completed.returncode}")
    # 再读 session 确认
    jar = load_cookies()
    if jar is None:
        raise CliError("rbt login 已执行，但未找到 ~/.rbtools-cookies")
    data = api_get(base, "/api/session/", cookies=jar)
    session = data.get("session") or data
    title = ((session.get("links") or {}).get("user") or {}).get("title") or user
    print(json.dumps({"ok": True, "review_board": base, "user": title, "via": "rbt-login"}, ensure_ascii=False))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--user", help="域账号，默认 VERTEX_DOMAIN_USER / DEVOPS_USER")
    parser.add_argument("--review-board-url", help="Review Board 地址，默认 https://rb.poissonsoft.com")
    parser.add_argument("--rbt", help="rbt 可执行文件路径，默认 PATH 中的 rbt")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("whoami", help="用已有 cookie 或域账号校验当前 Review Board 会话")
    sub.add_parser("login", help="执行 rbt login 写入 ~/.rbtools-cookies")

    args = parser.parse_args()
    # 密码只从环境变量读取；login 子命令同样走 require_domain_credentials
    _ = domain_user(args.user)
    _ = domain_password()
    try:
        if args.cmd == "whoami":
            return cmd_whoami(args)
        if args.cmd == "login":
            return cmd_login(args)
        raise CliError(f"未知命令 {args.cmd}")
    except (CliError, RuntimeError) as exc:
        print(f"错误: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
