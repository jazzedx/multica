#!/usr/bin/env python3
"""泊松域账号与内网服务地址解析。

优先级（用户名 / 密码各自独立）：
1. Multica 运行时注入：VERTEX_DOMAIN_USER / VERTEX_DOMAIN_PASS
   （兼读 VERTEX_DOMAIN_PASSWORD；DSH bash 会 scrub 掉名字含 PASSWORD 的变量）
2. 服务专用：DEVOPS_*、GITLAB_*、RB_*
3. 通用别名：POISSON_DOMAIN_USER / POISSON_DOMAIN_PASS

禁止把密码写入对话、仓库、日志或会话缓存；缓存只存 token / cookie 摘要。
"""

from __future__ import annotations

import os
from typing import Optional

DEFAULT_DEVOPS_URL = "https://devops.poissonsoft.com"
DEFAULT_RB_URL = "https://rb.poissonsoft.com"
DEFAULT_GITLAB_URL = "https://gl.poissonsoft.com"

_USER_KEYS = (
    "VERTEX_DOMAIN_USER",
    "DEVOPS_USER",
    "GITLAB_USER",
    "RB_USER",
    "POISSON_DOMAIN_USER",
)
_PASSWORD_KEYS = (
    # DSH bash scrub strips names matching KEY|PASSWORD|SECRET|TOKEN; PASS is the scrub-safe alias.
    "VERTEX_DOMAIN_PASS",
    "VERTEX_DOMAIN_PASSWORD",
    "DEVOPS_PASSWORD",
    "GITLAB_PASSWORD",
    "RB_PASSWORD",
    "POISSON_DOMAIN_PASS",
    "POISSON_DOMAIN_PASSWORD",
)


def first_env(*keys: str) -> Optional[str]:
    for key in keys:
        value = os.environ.get(key)
        if value:
            return value
    return None


def domain_user(override: Optional[str] = None) -> Optional[str]:
    if override:
        return override
    return first_env(*_USER_KEYS)


def domain_password(override: Optional[str] = None) -> Optional[str]:
    if override:
        return override
    return first_env(*_PASSWORD_KEYS)


def require_domain_credentials(user: Optional[str] = None, password: Optional[str] = None) -> tuple[str, str]:
    resolved_user = domain_user(user)
    resolved_password = domain_password(password)
    if not resolved_user or not resolved_password:
        raise RuntimeError(
            "缺少泊松域账号：请设置 VERTEX_DOMAIN_USER / VERTEX_DOMAIN_PASS "
            "（Multica 在「个人设置 → 泊松域账号」绑定后由运行时注入；"
            "DSH bash 下请用 VERTEX_DOMAIN_PASS，勿依赖 VERTEX_DOMAIN_PASSWORD），"
            "或 DEVOPS_USER / DEVOPS_PASSWORD"
        )
    return resolved_user, resolved_password


def devops_url(override: Optional[str] = None) -> str:
    return (override or first_env("DEVOPS_URL") or DEFAULT_DEVOPS_URL).rstrip("/")


def review_board_url(override: Optional[str] = None) -> str:
    return (override or first_env("REVIEW_BOARD_URL", "RB_URL") or DEFAULT_RB_URL).rstrip("/")


def gitlab_url(override: Optional[str] = None) -> str:
    return (override or first_env("GITLAB_URL") or DEFAULT_GITLAB_URL).rstrip("/")


def export_devops_aliases() -> None:
    """把 VERTEX_DOMAIN_* 同步到 DEVOPS_*，供沿用旧脚本变量名的调用方使用。"""
    user = domain_user()
    password = domain_password()
    if user and not os.environ.get("DEVOPS_USER"):
        os.environ["DEVOPS_USER"] = user
    if password and not os.environ.get("DEVOPS_PASSWORD"):
        os.environ["DEVOPS_PASSWORD"] = password
    # Keep scrub-safe alias populated for nested tools.
    if password and not os.environ.get("VERTEX_DOMAIN_PASS"):
        os.environ["VERTEX_DOMAIN_PASS"] = password
    if not os.environ.get("DEVOPS_URL"):
        os.environ["DEVOPS_URL"] = DEFAULT_DEVOPS_URL
    if not os.environ.get("REVIEW_BOARD_URL"):
        os.environ["REVIEW_BOARD_URL"] = DEFAULT_RB_URL
