#!/usr/bin/env python3
"""一次校验 GitLab / Review Board / DevOps 三套服务的域账号登录。

成功条件：三个服务都用 VERTEX_DOMAIN_*（或 DEVOPS_* 等别名）完成身份认证并回读当前用户。
仅 DNS/TCP/HTTPS 通但未登录，不算打通。不打印密码或 token。
"""

from __future__ import annotations

import argparse
import contextlib
import io
import json
import os
import sys
from typing import Any

# sibling imports when executed as a file path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from credentials import (  # noqa: E402
    DEFAULT_DEVOPS_URL,
    DEFAULT_GITLAB_URL,
    DEFAULT_RB_URL,
    domain_user,
    export_devops_aliases,
    require_domain_credentials,
)


def _run_gitlab() -> dict[str, Any]:
    from gitlab_api import GitLab

    client = GitLab()
    try:
        info = client.login()
        return {"ok": True, "service": "gitlab", "url": client.base, "user": info.get("username")}
    finally:
        client.close()


def _run_rbt() -> dict[str, Any]:
    import argparse as ap

    from rbt_auth import cmd_login, cmd_whoami

    ns = ap.Namespace(user=None, review_board_url=None, rbt=None)
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(io.StringIO()):
        code = cmd_whoami(ns)
    if code == 0:
        data = json.loads(buf.getvalue())
        if data.get("ok"):
            return {
                "ok": True,
                "service": "reviewboard",
                "url": data.get("review_board") or DEFAULT_RB_URL,
                "user": data.get("user"),
                "via": data.get("via"),
            }

    buf = io.StringIO()
    err = io.StringIO()
    with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(err):
        code = cmd_login(ns)
    raw = buf.getvalue().strip()
    if code != 0:
        raise RuntimeError((err.getvalue() or raw or "rbt login failed").splitlines()[-1][:300])
    data = json.loads(raw)
    return {
        "ok": True,
        "service": "reviewboard",
        "url": data.get("review_board") or DEFAULT_RB_URL,
        "user": data.get("user"),
        "via": data.get("via"),
    }


def _run_devops() -> dict[str, Any]:
    import devops_cicd as devops

    export_devops_aliases()
    devops.configure()
    api = devops.DevOps()
    api.login(force=True)
    api.verify()
    user = api.user
    user_name = None
    if devops.SESSION_FILE.is_file():
        cached = json.loads(devops.SESSION_FILE.read_text(encoding="utf-8"))
        user = cached.get("user") or user
        user_name = cached.get("user_name")
    return {
        "ok": True,
        "service": "devops",
        "url": devops.DEVOPS_WEB or DEFAULT_DEVOPS_URL,
        "user": user,
        "user_name": user_name,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json-only", action="store_true", help="只输出 JSON 汇总到 stdout")
    args = parser.parse_args()

    try:
        user, _password = require_domain_credentials()
    except RuntimeError as exc:
        summary = {
            "ok": False,
            "domain_user": domain_user(),
            "error": str(exc),
            "services": {
                "gitlab": {"ok": False, "error": "missing credentials"},
                "reviewboard": {"ok": False, "error": "missing credentials"},
                "devops": {"ok": False, "error": "missing credentials"},
            },
        }
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 2

    services: dict[str, Any] = {}
    errors: list[str] = []
    for name, fn in (("gitlab", _run_gitlab), ("reviewboard", _run_rbt), ("devops", _run_devops)):
        try:
            services[name] = fn()
        except Exception as exc:  # noqa: BLE001
            msg = str(exc).split("\n")[0][:300]
            services[name] = {"ok": False, "service": name, "error": msg}
            errors.append(f"{name}: {msg}")

    summary = {
        "ok": all(bool(item.get("ok")) for item in services.values()),
        "domain_user": user,
        "defaults": {
            "gitlab": DEFAULT_GITLAB_URL,
            "reviewboard": DEFAULT_RB_URL,
            "devops": DEFAULT_DEVOPS_URL,
        },
        "services": services,
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if not args.json_only:
        if summary["ok"]:
            print(
                "三套身份均已登录："
                f"GitLab={services['gitlab'].get('user')} "
                f"RBT={services['reviewboard'].get('user')} "
                f"DevOps={services['devops'].get('user')}",
                file=sys.stderr,
            )
        else:
            print("身份登录未全部通过：" + "; ".join(errors), file=sys.stderr)
    return 0 if summary["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
