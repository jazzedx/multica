#!/usr/bin/env python3
"""Review Board（https://rb.poissonsoft.com）域账号登录与会话校验。

优先调用本机 `rbt login`（写入 ~/.rbtools-cookies，供后续 rbt post / devops_cicd merge 复用）；
若未安装 RBTools，则用 Web API `PUT /api/session/` 建立会话并写入同一 cookie 文件。
也可用 `/api/session/` + cookie 或 HTTP Basic 校验身份。
密码只经 VERTEX_DOMAIN_* / RB_* / DEVOPS_* 环境变量传入，不打印、不落盘。
"""

from __future__ import annotations

import argparse
import base64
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


def _opener(cookies: Optional[http.cookiejar.MozillaCookieJar] = None):
    jar = cookies if cookies is not None else http.cookiejar.MozillaCookieJar()
    opener = urllib.request.build_opener(
        urllib.request.HTTPCookieProcessor(jar),
        urllib.request.HTTPSHandler(context=ssl.create_default_context()),
    )
    return opener, jar


def api_request(
    base: str,
    path: str,
    method: str = "GET",
    user: Optional[str] = None,
    password: Optional[str] = None,
    cookies: Optional[http.cookiejar.MozillaCookieJar] = None,
    body: Optional[dict] = None,
) -> tuple[dict, http.cookiejar.MozillaCookieJar]:
    url = f"{base.rstrip('/')}{path}"
    opener, jar = _opener(cookies)
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Accept", "application/json")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if user and password:
        token = base64.b64encode(f"{user}:{password}".encode()).decode()
        req.add_header("Authorization", f"Basic {token}")
    try:
        with opener.open(req, timeout=HTTP_TIMEOUT) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as exc:
        detail = exc.read()[:300].decode(errors="replace")
        raise CliError(f"{method} {path} HTTP {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise CliError(f"{method} {path} 网络错误: {exc.reason}") from exc
    payload = json.loads(raw.decode("utf-8")) if raw else {}
    return payload, jar


def api_get(base: str, path: str, user: Optional[str] = None, password: Optional[str] = None,
            cookies: Optional[http.cookiejar.MozillaCookieJar] = None) -> dict:
    data, _ = api_request(base, path, "GET", user=user, password=password, cookies=cookies)
    return data


def load_cookies() -> Optional[http.cookiejar.MozillaCookieJar]:
    if not COOKIE_PATH.is_file():
        return None
    jar = http.cookiejar.MozillaCookieJar(str(COOKIE_PATH))
    try:
        jar.load(ignore_discard=True, ignore_expires=True)
    except OSError:
        return None
    return jar


def save_cookies(jar: http.cookiejar.MozillaCookieJar) -> None:
    jar.save(str(COOKIE_PATH), ignore_discard=True, ignore_expires=True)
    try:
        os.chmod(COOKIE_PATH, 0o600)
    except OSError:
        pass


def session_user(data: dict, fallback: Optional[str] = None) -> str:
    session = data.get("session") or data
    title = ((session.get("links") or {}).get("user") or {}).get("title") or session.get("user")
    return title or fallback or ""


def cmd_whoami(args: argparse.Namespace) -> int:
    base = review_board_url(args.review_board_url)
    jar = load_cookies()
    if jar is not None:
        try:
            data = api_get(base, "/api/session/", cookies=jar)
            user = session_user(data)
            if user:
                print(json.dumps({"ok": True, "review_board": base, "user": user, "via": "cookies"}, ensure_ascii=False))
                return 0
        except CliError:
            pass

    user, password = require_domain_credentials(args.user, None)
    data = api_get(base, "/api/session/", user=user, password=password)
    title = session_user(data, user)
    print(json.dumps({"ok": True, "review_board": base, "user": title, "via": "basic"}, ensure_ascii=False))
    return 0


def _login_via_api(base: str, user: str, password: str) -> dict:
    jar = http.cookiejar.MozillaCookieJar(str(COOKIE_PATH))
    # Review Board: PUT /api/session/ with username/password establishes a cookie session.
    data, jar = api_request(
        base,
        "/api/session/",
        method="PUT",
        cookies=jar,
        body={"username": user, "password": password},
    )
    save_cookies(jar)
    title = session_user(data, user)
    if not title:
        # confirm with cookie-backed GET
        data = api_get(base, "/api/session/", cookies=jar)
        title = session_user(data, user)
    if not title:
        raise CliError("Review Board API 登录未返回用户身份")
    return {"ok": True, "review_board": base, "user": title, "via": "api-session"}


def cmd_login(args: argparse.Namespace) -> int:
    base = review_board_url(args.review_board_url)
    user, password = require_domain_credentials(args.user, None)
    env = os.environ.copy()
    cmd = [
        args.rbt or "rbt",
        "login",
        "--server", base,
        "--username", user,
        "--password", password,
    ]
    try:
        completed = subprocess.run(cmd, capture_output=True, text=True, check=False, env=env)
    except FileNotFoundError:
        result = _login_via_api(base, user, password)
        print(json.dumps(result, ensure_ascii=False))
        return 0

    if completed.returncode != 0:
        # RBTools 不可用或失败时回退 API 会话
        try:
            result = _login_via_api(base, user, password)
            print(json.dumps(result, ensure_ascii=False))
            return 0
        except CliError as exc:
            err = (completed.stderr or completed.stdout or "").strip()
            raise CliError(f"rbt login 失败且 API 回退失败: {err or completed.returncode}; {exc}") from exc

    jar = load_cookies()
    if jar is None:
        result = _login_via_api(base, user, password)
        print(json.dumps(result, ensure_ascii=False))
        return 0
    data = api_get(base, "/api/session/", cookies=jar)
    title = session_user(data, user)
    print(json.dumps({"ok": True, "review_board": base, "user": title, "via": "rbt-login"}, ensure_ascii=False))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--user", help="域账号，默认 VERTEX_DOMAIN_USER / DEVOPS_USER")
    parser.add_argument("--review-board-url", help="Review Board 地址，默认 https://rb.poissonsoft.com")
    parser.add_argument("--rbt", help="rbt 可执行文件路径，默认 PATH 中的 rbt")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("whoami", help="用已有 cookie 或域账号校验当前 Review Board 会话")
    sub.add_parser("login", help="登录并写入 ~/.rbtools-cookies（优先 rbt，否则 Web API）")

    args = parser.parse_args()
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
