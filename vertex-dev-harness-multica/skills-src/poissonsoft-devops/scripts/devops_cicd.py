#!/usr/bin/env python3
"""DevOps 流水线命令行：构建、构建并合入和日志查询。

DevOps 与 Review Board 地址依次取 --devops-url / --review-board-url、环境变量 DEVOPS_URL /
REVIEW_BOARD_URL、项目配置（.vdh/profile.md）头部的 devops_url / review_board_url；
都未指定时默认 https://devops.poissonsoft.com 与 https://rb.poissonsoft.com。
域账号优先读 Multica 注入的 VERTEX_DOMAIN_USER / VERTEX_DOMAIN_PASSWORD，其次 DEVOPS_USER /
DEVOPS_PASSWORD。默认用域账号密码调 POST /system/ad/login/ 换取 Bearer access_token。
也可设置 DEVOPS_ACCESS_TOKEN；浏览器授权码换 token 需 DEVOPS_SSO_BROWSER=1。
仅当响应无 token 且 DEVOPS_AUTH=legacy 时回退旧 AES 加密 uid。
会话缓存在 ~/.cache/ps-devops/session.json（权限 0600）；凭证只经环境变量或交互输入，不写入缓存。
写操作（build、merge、stop）默认只打印请求内容，加 --yes 才会真正提交。
"""

import argparse
import base64
import getpass
import http.cookiejar
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

from credentials import (
    DEFAULT_DEVOPS_URL,
    DEFAULT_RB_URL,
    domain_password,
    domain_user,
    export_devops_aliases,
)

DEVOPS_WEB = ""
DEVOPS_API = ""
RB_API = ""
PROFILE_ENV = "VDH_PROFILE"
PROFILE_PATH = Path(".vdh") / "profile.md"
# 旧版鉴权：前端曾用固定密钥对 uid 做 AES-128-ECB 加密后放进 Authorization 头（DEVOPS_AUTH=legacy）。
AUTH_KEY = b"absoietlj32fai12"
DEFAULT_SSO_CLIENT_ID = "MF1pQcdjTz04MzJAykQ66tUDO8Zeyrj3"
CACHE_DIR = Path.home() / ".cache" / "ps-devops"
SESSION_FILE = CACHE_DIR / "session.json"
SESSION_TTL = timedelta(hours=23)
SESSION_TTL_SSO = timedelta(days=7)
HTTP_TIMEOUT = 60

BUILD_STATUS = {0: "Waiting", 1: "Building", 2: "Success", 3: "Failure", 4: "BuildStop", 5: "Failure"}
STAGE_STATUS = {0: "Waiting", 1: "Running", 2: "Success", 3: "Failure"}
MERGE_RUN_STATUS = {0: "Waiting", 1: "Running", 2: "Success", 3: "Failed"}
BUILD_ACTION = {0: "Platform Build", 1: "Auto Build", 2: "Crontab Build", 3: "Build Deploy",
                4: "Script Build", 5: "Deploy Build", 6: "Merge Build", 7: "One-click Build"}
AI_LEVELS = ("blocker", "critical", "major", "minor", "info")


class CliError(Exception):
    pass


def log(msg):
    print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] {msg}", flush=True)


def find_profile(start):
    """与 vdh 相同的查找顺序：VDH_PROFILE、从 start 逐级向上的 .vdh/profile.md、~/.vdh/profile.md。"""
    if os.environ.get(PROFILE_ENV):
        return Path(os.environ[PROFILE_ENV]).expanduser().resolve()
    for directory in [start, *start.parents, Path.home()]:
        if (directory / PROFILE_PATH).is_file():
            return directory / PROFILE_PATH
    return None


def profile_field(start, key):
    """读取项目配置 YAML 头部的单行字段，没有时返回空字符串。"""
    path = find_profile(start)
    if path is None or not path.is_file():
        return ""
    head = re.match(r"---\r?\n(.*?)\r?\n---", path.read_text(encoding="utf-8"), re.S)
    field = head and re.search(rf"^{re.escape(key)}:[ \t]*(.*?)[ \t]*(?:[ \t]#.*)?$", head.group(1), re.M)
    return field.group(1).strip("'\"") if field else ""


def configure(devops_url=None, review_board_url=None, start=None):
    global DEVOPS_WEB, DEVOPS_API, RB_API
    start = start or Path.cwd()
    web = (devops_url or os.environ.get("DEVOPS_URL") or profile_field(start, "devops_url")
           or DEFAULT_DEVOPS_URL)
    rb = (review_board_url or os.environ.get("REVIEW_BOARD_URL") or profile_field(start, "review_board_url")
          or DEFAULT_RB_URL)
    DEVOPS_WEB = web.rstrip("/")
    DEVOPS_API = DEVOPS_WEB + "/api"
    RB_API = rb.rstrip("/") + "/api" if rb else ""


def _aes_ecb_b64(plain):
    try:
        from cryptography.hazmat.primitives import padding
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    except ImportError:
        out = subprocess.run(
            ["openssl", "enc", "-aes-128-ecb", "-K", AUTH_KEY.hex(), "-nosalt", "-base64", "-A"],
            input=plain.encode(), capture_output=True, check=False)
        if out.returncode != 0:
            raise CliError("需要 Python cryptography 包或 openssl 命令来生成 DevOps 认证头")
        return out.stdout.decode().strip()
    padder = padding.PKCS7(128).padder()
    data = padder.update(plain.encode()) + padder.finalize()
    enc = Cipher(algorithms.AES(AUTH_KEY), modes.ECB()).encryptor()
    return base64.b64encode(enc.update(data) + enc.finalize()).decode()


def _request(url, method="GET", params=None, body=None, headers=None, opener=None):
    if params:
        clean = {k: v for k, v in params.items() if v is not None}
        url = f"{url}?{urllib.parse.urlencode(clean)}"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Accept", "application/json")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with (opener.open if opener else urllib.request.urlopen)(req, timeout=HTTP_TIMEOUT) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as e:
        if e.code == 401:
            raise PermissionError(url) from e
        detail = e.read()[:300].decode(errors="replace")
        raise CliError(f"{method} {url.split('?')[0]} 返回 HTTP {e.code}: {detail}") from e
    except urllib.error.URLError as e:
        raise CliError(f"{method} {url.split('?')[0]} 网络错误: {e.reason}") from e
    try:
        return json.loads(raw.decode("utf-8"))
    except ValueError as e:
        raise CliError(f"{method} {url.split('?')[0]} 返回的不是 JSON") from e


class DevOps:
    def __init__(self, user=None):
        self.user = user or domain_user()
        self.auth = None

    def _save_session(self, data):
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        SESSION_FILE.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        try:
            os.chmod(SESSION_FILE, 0o600)
        except OSError:
            pass

    def _load_cache(self):
        try:
            data = json.loads(SESSION_FILE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if self.user and data.get("user") != self.user:
            return None
        expires = data.get("expires_at")
        if expires and datetime.fromisoformat(expires) < datetime.now(timezone.utc):
            return None
        if data.get("access_token"):
            self.user = data.get("user")
            return data
        if data.get("auth_mode") == "legacy" and data.get("uid"):
            self.user = data.get("user")
            return data
        return None

    def _set_auth_from_session(self, data):
        if data.get("access_token"):
            self.auth = f"Bearer {data['access_token']}"
        elif data.get("auth_mode") == "legacy" and data.get("uid"):
            self.auth = _aes_ecb_b64(str(data["uid"]))
        else:
            raise CliError("会话数据不完整，请执行 whoami --relogin 重新登录")

    def _sso_base_url(self):
        return os.environ.get("DEVOPS_SSO_URL", "https://sso.poissonsoft.com").rstrip("/")

    def _sso_authorize_url(self, redirect_path="/"):
        client_id = os.environ.get("DEVOPS_SSO_CLIENT_ID", DEFAULT_SSO_CLIENT_ID)
        redirect_uri = os.environ.get("DEVOPS_SSO_REDIRECT_URI") or f"{DEVOPS_WEB}{redirect_path}"
        qs = urllib.parse.urlencode({
            "client_id": client_id,
            "response_type": "code",
            "redirect_uri": redirect_uri,
        })
        return f"{self._sso_base_url()}/api/v1/oauth2/authorize?{qs}"

    @staticmethod
    def _extract_oauth_code(raw):
        raw = (raw or "").strip()
        if not raw:
            raise CliError("未输入授权码")
        if "code=" in raw:
            parsed = urllib.parse.urlparse(raw)
            qs = urllib.parse.parse_qs(parsed.query)
            if qs.get("code"):
                return qs["code"][0]
        if re.fullmatch(r"[\w\-./=+%]+", raw) and len(raw) >= 8:
            return raw
        raise CliError("无法从输入中解析 OAuth 授权码 code")

    def _sso_exchange(self, code):
        resp = _request(f"{DEVOPS_API}/system/user/sso/check/", params={"code": code})
        if resp.get("code") != 0:
            raise CliError(f"SSO 认证失败: {resp.get('msg') or resp.get('detail') or resp.get('code')}")
        token_data = resp.get("token_data") or {}
        access_token = token_data.get("access_token")
        if not access_token:
            raise CliError("SSO 响应中没有 access_token")
        user_data = resp.get("user_data") or {}
        uid = user_data.get("uid") or self.user
        data = {
            "user": uid,
            "uid": uid,
            "user_name": user_data.get("userName"),
            "access_token": access_token,
            "auth_mode": "sso",
            "expires_at": (datetime.now(timezone.utc) + SESSION_TTL_SSO).isoformat(),
        }
        self.user = uid
        self._save_session(data)
        self.auth = f"Bearer {access_token}"

    def _resolve_user(self):
        if not self.user:
            self.user = domain_user()
        if not self.user:
            raise CliError(
                "请设置 VERTEX_DOMAIN_USER / DEVOPS_USER（域账号）或使用 --user；"
                "Multica 请先在「个人设置 → 泊松域账号」绑定"
            )

    def _read_password(self):
        password = domain_password()
        if password:
            return password
        if sys.stdin.isatty():
            self._resolve_user()
            return getpass.getpass(f"{self.user} 的域账号密码: ")
        raise CliError(
            "请设置 VERTEX_DOMAIN_USER / VERTEX_DOMAIN_PASSWORD（Multica 注入）"
            "或 DEVOPS_USER / DEVOPS_PASSWORD；"
            "禁止把密码写入对话或仓库"
        )

    def _session_expires(self, token_data=None):
        ttl = SESSION_TTL_SSO
        if token_data:
            for key in ("absolute_expires_in", "expires_in"):
                raw = token_data.get(key)
                if raw is not None:
                    try:
                        ttl = timedelta(seconds=int(raw))
                        break
                    except (TypeError, ValueError):
                        pass
        return (datetime.now(timezone.utc) + ttl).isoformat()

    def _login_ad_bearer(self):
        self._resolve_user()
        password = self._read_password()
        resp = _request(f"{DEVOPS_API}/system/ad/login/", "POST",
                        body={"user_id": self.user, "password": password})
        if resp.get("code") != 0:
            raise CliError(f"DevOps 登录失败: {resp.get('msg') or resp.get('detail') or resp.get('code')}")
        user_data = resp.get("user_data") or {}
        token_data = resp.get("token_data") or {}
        access_token = token_data.get("access_token")
        if access_token:
            uid = user_data.get("uid") or self.user
            self._save_session({
                "user": uid,
                "uid": uid,
                "user_name": user_data.get("userName"),
                "access_token": access_token,
                "auth_mode": "ad_bearer",
                "expires_at": self._session_expires(token_data),
            })
            self.user = uid
            self.auth = f"Bearer {access_token}"
            return self
        if os.environ.get("DEVOPS_AUTH", "").lower() == "legacy":
            uid = user_data.get("uid") or self.user
            self._save_session({
                "user": self.user,
                "uid": uid,
                "user_name": user_data.get("userName"),
                "auth_mode": "legacy",
                "expires_at": (datetime.now(timezone.utc) + SESSION_TTL).isoformat(),
            })
            self.auth = _aes_ecb_b64(str(uid))
            return self
        raise CliError("登录成功但未返回 access_token，请设置 DEVOPS_ACCESS_TOKEN 或联系运维")

    def _login_access_token_env(self):
        token = os.environ.get("DEVOPS_ACCESS_TOKEN", "").strip()
        if not token:
            return False
        uid = self.user or os.environ.get("DEVOPS_USER") or "access_token"
        self._save_session({
            "user": uid,
            "access_token": token,
            "auth_mode": "sso",
            "expires_at": self._session_expires(),
        })
        self.auth = f"Bearer {token}"
        return True

    def _login_sso_browser(self):
        if not sys.stdin.isatty():
            raise CliError("浏览器 SSO 登录需要交互终端，或设置 DEVOPS_SSO_BROWSER=0 并使用域账号密码")
        print("在浏览器中打开下列地址完成 SSO 登录：")
        print(self._sso_authorize_url("/"))
        print()
        raw = input("登录成功后，粘贴浏览器地址栏的完整 URL（或仅粘贴 code 参数值）: ")
        self._sso_exchange(self._extract_oauth_code(raw))
        return self

    def _login_sso(self):
        if self._login_access_token_env():
            return self
        if os.environ.get("DEVOPS_SSO_BROWSER", "").lower() in ("1", "true", "yes"):
            return self._login_sso_browser()
        return self._login_ad_bearer()

    def login(self, force=False):
        token = os.environ.get("DEVOPS_ACCESS_TOKEN", "").strip()
        if token and not force:
            self.auth = f"Bearer {token}"
            return self
        session = None if force else self._load_cache()
        if session:
            self._set_auth_from_session(session)
            return self
        return self._login_sso()

    def verify(self):
        resp = self.get("/cmdb/paas/application/all/", merge="true", permit="true", build="true")
        if resp.get("code") != 0:
            raise CliError(f"DevOps API 不可用: {resp.get('msg') or resp.get('detail') or resp.get('code')}")

    def call(self, method, path, params=None, body=None):
        if self.auth is None:
            self.login()
        try:
            return _request(DEVOPS_API + path, method, params, body, {"Authorization": self.auth})
        except PermissionError:
            self.auth = None
            self.login(force=True)
            return _request(DEVOPS_API + path, method, params, body, {"Authorization": self.auth})

    def get(self, path, **params):
        return self.call("GET", path, params=params)

    def post(self, path, body):
        return self.call("POST", path, body=body)

    def apps(self):
        resp = self.get("/cmdb/paas/application/all/", merge="true", permit="true", build="true")
        if resp.get("code") != 0:
            raise CliError(f"读取应用列表失败: {resp.get('msg')}")
        return resp["data"]

    def resolve_app(self, app=None, repo=None):
        apps = self.apps()
        if app:
            hit = [a for a in apps if a["name"] == app]
            if not hit:
                raise CliError(f"当前账号在 DevOps 中没有可构建的应用 {app}")
            return hit[0]
        hit = [a for a in apps if a["gitlab_url"].rstrip("/").removesuffix(".git").split("/")[-1] == repo]
        if not hit:
            raise CliError(f"仓库 {repo} 在 DevOps 中没有当前账号可构建的应用")
        if len(hit) > 1:
            names = ", ".join(a["name"] for a in hit)
            raise CliError(f"仓库 {repo} 对应多个应用（{names}），请用 --app 指定")
        return hit[0]

    def options(self, app_id):
        resp = self.get("/cmdb/paas/application/branch/all/", id=app_id, build="true")
        if resp.get("code") != 0:
            raise CliError(f"读取应用构建选项失败: {resp.get('msg')}")
        return resp

    def page(self, path, **params):
        params.setdefault("page", 1)
        params.setdefault("size", 20)
        return self.get(path, **params).get("results", [])


def _json_params(opts):
    params = {}
    if "is_arm64" in (opts.get("jenkinsParams") or {}):
        params["is_arm64"] = "OFF"
    if opts.get("compile_env") not in (None, "not"):
        params["compile_env"] = opts["compile_env"]
    return params


def _default_stages(api, app, opts, env, merge):
    choices = [s["name"] for s in opts["stepDict"].get(env, []) if s.get("is_choice")]
    if not merge:
        return choices
    for rec in api.page("/cicd/merge/log/list/", name=app["name"], size=30):
        if rec["application_name"] == app["name"] and rec["run_status"] == 2:
            for b in rec.get("build_list") or []:
                if b["build_env"] == env:
                    used = json.loads(b["stage_list"])
                    if all(s in choices for s in used):
                        return used
    return [s for s in ("GitPull", "UnitTest") if s in choices] or choices[:1]


def _check_branch(opts, branch):
    if branch not in opts.get("branchOptions", []):
        raise CliError(f"DevOps 中找不到分支 {branch}，请确认已推送到 origin")


def _print_payload(title, path, payload):
    print(f"{title}: POST {DEVOPS_API}{path}")
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def _git_remote_head(gitlab_url, branch):
    url = gitlab_url if gitlab_url.endswith(".git") else gitlab_url + ".git"
    out = subprocess.run(["git", "ls-remote", url, f"refs/heads/{branch}"],
                         capture_output=True, text=True, check=False)
    if out.returncode != 0:
        raise CliError(f"git ls-remote 失败: {out.stderr.strip()}")
    line = out.stdout.strip()
    return line.split()[0] if line else None


class ReviewBoard:
    def __init__(self):
        if not RB_API:
            raise CliError("未指定 Review Board 地址：在项目配置 .vdh/profile.md 的头部填写 review_board_url，"
                           "或用 --review-board-url、环境变量 REVIEW_BOARD_URL 指定")
        jar = http.cookiejar.MozillaCookieJar(str(Path.home() / ".rbtools-cookies"))
        try:
            jar.load(ignore_discard=True, ignore_expires=True)
        except OSError as e:
            raise CliError("找不到 ~/.rbtools-cookies，请先执行一次 rbt login") from e
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

    def get(self, path, **params):
        try:
            return _request(RB_API + path, params=params or None, opener=self.opener)
        except PermissionError as e:
            raise CliError("Review Board 登录已失效，请重新执行 rbt login") from e

    def state(self, rid):
        rr = self.get(f"/review-requests/{rid}/")["review_request"]
        diffs = self.get(f"/review-requests/{rid}/diffs/", **{"max-results": 200})["diffs"]
        latest = max(diffs, key=lambda d: d["revision"]) if diffs else None
        commit = None
        if latest:
            commits = self.get(f"/review-requests/{rid}/diffs/{latest['revision']}/commits/",
                               **{"max-results": 200}).get("commits", [])
            commit = commits[-1]["commit_id"] if commits else None
        submitter = rr["links"]["submitter"]["title"]
        reviews = self.get(f"/review-requests/{rid}/reviews/", **{"max-results": 200})["reviews"]
        since = _ts(latest["timestamp"]) if latest else None
        ship_by = sorted({r["links"]["user"]["title"] for r in reviews
                          if r.get("ship_it") and r.get("public")
                          and r["links"]["user"]["title"] != submitter
                          and (since is None or _ts(r["timestamp"]) >= since)})
        return {
            "status": rr["status"],
            "public": rr["public"],
            "submitter": submitter,
            "repository": rr["links"].get("repository", {}).get("title"),
            "summary": rr["summary"],
            "issue_open_count": rr.get("issue_open_count", 0),
            "latest_revision": latest["revision"] if latest else None,
            "latest_commit": commit,
            "ship_it_by": ship_by,
        }


def _ts(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _local_ts(value):
    return datetime.strptime(value, "%Y-%m-%d %H:%M:%S") if value else None


def _short_build(b):
    return (f"#{b['id']} {b['name']} {b['build_branch']} {BUILD_ACTION.get(b['build_action'], b['build_action'])} "
            f"{BUILD_STATUS.get(b['build_status'], b['build_status'])}"
            f"{' / ' + b['node_error'] if b.get('node_error') else ''} deploy={b['deploy_env']} "
            f"{b['build_time']} {b['duration']} {DEVOPS_WEB}/cicd/build/log/{b['id']}")


def _short_merge(m):
    builds = ", ".join(f"{x['build_env']}#{x['build_id']}={BUILD_STATUS.get(x['build_status'], x['build_status'])}"
                       f"{'/' + x['node_error'] if x.get('node_error') else ''}" for x in m.get("build_list") or [])
    rbs = ",".join(str(r["rb_id"]) for r in m.get("rb_list") or [])
    return (f"merge#{m['id']} {m['application_name']} {m['dev_branch']} -> {m['trunk_branch']} "
            f"{MERGE_RUN_STATUS.get(m['run_status'], m['run_status'])} rb={rbs or '-'} MR=!{m.get('merge_id') or '-'} "
            f"builds=[{builds}] {m['create_time']}~{m.get('end_time') or ''}{' msg=' + m['msg'] if m.get('msg') else ''}")


def _short_deploy(d):
    return (f"deploy#{d['id']} {d['name']} {d['version']} env={d['env']} hosts={d['hosts']} "
            f"{BUILD_STATUS.get(d['build_status'], d['build_status'])} {d['build_time']} {d['duration']}")


def cmd_whoami(api, args):
    api.login(force=args.relogin)
    api.verify()
    if SESSION_FILE.is_file():
        cached = json.loads(SESSION_FILE.read_text(encoding="utf-8"))
        mode = cached.get("auth_mode", "sso")
        print(f"DevOps 登录正常: {cached['user']} ({cached.get('user_name') or '-'})，"
              f"认证方式 {mode}，会话有效至 {cached['expires_at']}")
    else:
        print(f"DevOps 登录正常（DEVOPS_ACCESS_TOKEN），API 验证通过")


def cmd_apps(api, args):
    for a in api.apps():
        repo = a["gitlab_url"].rstrip("/").split("/")[-1]
        if args.repo and repo != args.repo:
            continue
        print(f"{a['id']}\t{a['name']}\t{repo}\t{a['gitlab_url']}")


def cmd_options(api, args):
    app = api.resolve_app(args.app, args.repo)
    opts = api.options(app["id"])
    print(f"应用: {app['name']} (id={app['id']})  {app['gitlab_url']}")
    print(f"构建环境: {opts['buildEnvOptions']}  默认: {opts['defEnvOptions']}")
    for env, steps in opts["stepDict"].items():
        print(f"  {env} 步骤: {[s['name'] for s in steps if s.get('is_choice')]}")
    print(f"部署环境: {[d['env'] for d in opts['deployEnvOptions']]}  默认: {opts['deploy_env']}")
    print(f"可合入目标分支: {opts['mainBranchOptions']}")
    print(f"应用参数: {json.dumps(opts.get('jenkinsParams') or {}, ensure_ascii=False)}")
    if args.branch:
        print(f"分支 {args.branch}: {'存在' if args.branch in opts['branchOptions'] else '不存在'}")
    else:
        print(f"分支（{len(opts['branchOptions'])} 个）: {opts['branchOptions'][:30]}")


def cmd_build(api, args):
    app = api.resolve_app(args.app, args.repo)
    opts = api.options(app["id"])
    _check_branch(opts, args.branch)
    envs = args.env or opts["defEnvOptions"]
    deploy = args.deploy or "not"
    if deploy != "not" and deploy not in [d["env"] for d in opts["deployEnvOptions"]]:
        raise CliError(f"部署环境 {deploy} 不在可选范围 {[d['env'] for d in opts['deployEnvOptions']]}")
    payloads = []
    for env in envs:
        stages = args.stages.split(",") if args.stages else _default_stages(api, app, opts, env, merge=False)
        payloads.append({
            "build_env": env,
            "build_action": 3 if deploy != "not" else 0,
            "application_id": app["id"],
            "build_branch": args.branch,
            "compile_env": opts.get("compile_env") or "not",
            "deploy_env": deploy,
            "stage_list": stages,
            "json_params": _json_params(opts),
        })
    for p in payloads:
        _print_payload(f"{app['name']} 构建" + ("并部署到 " + deploy if deploy != "not" else ""), "/cicd/build/job/", p)
        if not args.yes:
            continue
        resp = api.post("/cicd/build/job/", p)
        if resp.get("code") != 0:
            raise CliError(f"触发构建失败: {resp.get('msg')}")
        log(f"已触发构建 #{resp['id']} {DEVOPS_WEB}/cicd/build/log/{resp['id']}")
        if args.wait:
            follow_build(api, resp["id"], args.interval)
    if not args.yes:
        print("（未加 --yes，仅预览，未提交）")


def merge_payload(api, app, opts, branch, trunk, stages, keep_branch):
    if trunk not in opts["mainBranchOptions"]:
        raise CliError(f"目标分支 {trunk} 不在可合入范围 {opts['mainBranchOptions']}")
    if branch == trunk or branch.startswith("rel"):
        raise CliError("构建并合入只能从个人分支发起")
    build_list = []
    for env in opts["defEnvOptions"]:
        build_list.append({"build_env": env,
                           "stage_list": stages or _default_stages(api, app, opts, env, merge=True)})
    payload = {
        "application_id": app["id"],
        "build_list": build_list,
        "build_branch": branch,
        "trunk_branch": trunk,
        "is_delete": 0 if keep_branch else 1,
        "is_auto_main": 0,
    }
    params = _json_params(opts)
    if params:
        payload["json_params"] = params
    return payload


def review_gate(rb, rid, commit, gitlab_url, branch):
    """返回 (可以合入, 说明)。"""
    st = rb.state(rid)
    if st["status"] != "pending":
        return False, f"评审 r/{rid} 状态为 {st['status']}"
    if not st["public"]:
        return False, f"评审 r/{rid} 尚未发布"
    if commit and st["latest_commit"] and st["latest_commit"] != commit:
        return False, (f"评审 r/{rid} 最新差异 r{st['latest_revision']} 对应 {st['latest_commit'][:10]}，"
                       f"与指定的 {commit[:10]} 不一致")
    head = _git_remote_head(gitlab_url, branch)
    if head is None:
        return False, f"远程分支 {branch} 不存在"
    if commit and head != commit:
        return False, f"远程分支 {branch} 当前为 {head[:10]}，与指定的 {commit[:10]} 不一致"
    notes = [f"Ship It: {', '.join(st['ship_it_by']) or '无'}", f"未关闭问题: {st['issue_open_count']}"]
    return True, f"评审 r/{rid} 最新差异 r{st['latest_revision']} 与远程分支一致（{'，'.join(notes)}）"


def ai_review_state(rid):
    """读取 DevOps 平台 AI 评审的最新报告；还没有报告时返回 None。"""
    # 该接口不需要登录
    resp = _request(f"{DEVOPS_API}/ai_work/rbt/info/", params={"rbt_id": rid})
    if resp.get("code") != 0:
        raise CliError(f"读取评审 r/{rid} 的 AI 评审信息失败: {resp.get('msg')}")
    ai = resp["data"]["ai_review"]
    if not ai["exists"]:
        return None
    latest = ai["latest"]
    url = latest["report_url"]
    # 报告路径为 .../review-report/<评审编号>/<commit 前缀>/review_<评审编号>.html，commit 前缀是唯一的版本依据
    parts = urllib.parse.urlsplit(url).path.strip("/").split("/")
    idx = parts.index("review-report") if "review-report" in parts else -1
    if idx < 0 or len(parts) < idx + 3 or parts[idx + 1] != str(rid) \
            or not re.fullmatch(r"[0-9a-f]{7,40}", parts[idx + 2]):
        raise CliError(f"无法从 AI 报告链接中识别评审编号和 commit: {url}")
    data = latest["json_data"]
    return {
        "commit": parts[idx + 2],
        "report_url": url,
        "create_time": latest["create_time"],
        "verdict": data["verdict"],
        "max_severity": data["max_severity"],
        "summary": {lv: data["summary"][lv] for lv in AI_LEVELS},
        "conclusion": data.get("conclusion_zh") or "",
        "issues": sorted(({"level": i["level"], "file": f["file"], "line": i.get("line"), "rule": i.get("ruleId"),
                           "checkpoint": i.get("checkpoint_zh"), "description": i.get("description_zh"),
                           "suggestion": i.get("suggestion_zh")}
                          for f in data["files"] for i in f["issues"]),
                         key=lambda i: AI_LEVELS.index(i["level"])),
    }


def _short_ai(st):
    counts = " / ".join(f"{lv.upper()} {st['summary'][lv]}" for lv in AI_LEVELS)
    return f"{st['verdict']}（commit {st['commit']}，{st['create_time']}）{counts}，报告 {st['report_url']}"


def _ai_status_line(st, commit):
    if st is None:
        return "AI 评审: 尚无报告"
    if commit:
        same = commit.startswith(st["commit"])
        return f"AI 评审: {_short_ai(st)}，{'与 --commit 一致' if same else '与 --commit 不一致'}"
    return f"AI 评审: {_short_ai(st)}"


def _blocking_levels(block_level):
    return () if block_level == "none" else AI_LEVELS[:AI_LEVELS.index(block_level) + 1]


def ai_blocking(st, block_level):
    """返回报告中达到拦截级别的问题计数，空列表表示可以合入。"""
    return [f"{lv.upper()} {st['summary'][lv]}" for lv in _blocking_levels(block_level) if st["summary"][lv]]


def ai_blocking_issues(st, block_level):
    levels = _blocking_levels(block_level)
    return [i for i in st["issues"] if i["level"] in levels]


def _issue_line(i):
    return f"{i['level'].upper()} {i['file']}:{i['line']} {i['checkpoint']}（{i['rule']}）"


def wait_ai_review(rid, commit, timeout, interval):
    """等待对应 commit 的 AI 评审报告；超时返回 None。"""
    end = datetime.now() + timeout
    last = None
    while True:
        st = ai_review_state(rid)
        if st and commit.startswith(st["commit"]):
            return st
        line = ("尚无 AI 评审报告" if st is None
                else f"现有 AI 评审报告对应 {st['commit']}")
        line += f"，等待 {commit[:8]} 的报告"
        if line != last:
            log(line)
            last = line
        if datetime.now() > end:
            return None
        time.sleep(interval)


def find_merge(api, app_name, branch=None, build_ids=None, rid=None, active_only=False):
    for m in api.page("/cicd/merge/log/list/", name=app_name, size=30):
        if m["application_name"] != app_name:
            continue
        if build_ids and {b["build_id"] for b in m.get("build_list") or []} & set(build_ids):
            return m
        if rid and m.get("rb_id") == rid and (not active_only or m["run_status"] in (0, 1, 2)):
            return m
        if branch and not build_ids and not rid and m["dev_branch"] == branch:
            return m
    return None


def trigger_merge(api, payload, app_name):
    resp = api.post("/cicd/merge/build/", payload)
    if resp.get("code") != 0:
        raise CliError(f"构建并合入被拒绝: {resp.get('msg')}")
    ids = resp.get("build_id_list") or []
    log(f"已提交构建并合入: {resp.get('msg') or 'success'}，个人分支构建 {ids}")
    for _ in range(12):
        m = find_merge(api, app_name, build_ids=ids)
        if m:
            return m
        time.sleep(10)
    raise CliError(f"已提交，但 2 分钟内未在合并日志中找到构建 {ids} 对应的记录，请到合并日志页确认")


def follow_build(api, build_id, interval, timeout=timedelta(hours=3)):
    end = datetime.now() + timeout
    last = None
    while True:
        b = api.get("/cicd/build/log/", id=build_id)
        data = b.get("data") or {}
        stages = " ".join(f"{s['name']}={STAGE_STATUS.get(s['status'], '未开始')}" for s in b.get("stages") or [])
        line = f"构建 #{build_id} {BUILD_STATUS.get(data.get('build_status'), data.get('build_status'))} {stages}"
        if line != last:
            log(line)
            last = line
        if data.get("build_status") not in (0, 1):
            return data
        if datetime.now() > end:
            raise CliError(f"构建 #{build_id} 超过 {timeout} 仍未结束")
        time.sleep(interval)


def follow_merge(api, merge, interval, timeout=timedelta(hours=4)):
    end = datetime.now() + timeout
    last = None
    while True:
        m = find_merge(api, merge["application_name"], build_ids=[b["build_id"] for b in merge["build_list"]]) or merge
        line = _short_merge(m)
        if line != last:
            log(line)
            last = line
        if m["run_status"] in (2, 3):
            return m
        if datetime.now() > end:
            raise CliError(f"合并 #{merge['id']} 超过 {timeout} 仍未结束")
        time.sleep(interval)


def follow_after_merge(api, merge, interval, wait=timedelta(minutes=15)):
    """跟踪合入成功后平台自动触发的 main 构建和部署。"""
    app, start = merge["application_name"], _local_ts(merge.get("end_time") or merge["create_time"])
    start -= timedelta(minutes=1)
    end = datetime.now() + wait
    main_build = None
    while datetime.now() < end and not main_build:
        for b in api.page("/cicd/build/log/list/", name=app, build_branch=merge["trunk_branch"], size=10):
            if b["name"] == app and _local_ts(b["build_time"]) >= start and merge["dev_branch"] in (b.get("commit_info") or ""):
                main_build = b
                break
        if not main_build:
            time.sleep(interval)
    if not main_build:
        log(f"{wait} 内未发现合入后自动触发的 {merge['trunk_branch']} 构建，请到构建日志页确认")
        return None, None
    log(f"合入后自动构建: {_short_build(main_build)}")
    data = follow_build(api, main_build["id"], interval)
    if data.get("build_status") != 2 or main_build["deploy_env"] == "not":
        return main_build, None
    end = datetime.now() + wait
    build_start = _local_ts(main_build["build_time"])
    version_prefix = f"{main_build['build_branch']}-{main_build['build_number']}-"
    while datetime.now() < end:
        for d in api.page("/cicd/deploy/log/list/", name=app, size=10):
            if (d["name"] == app and _local_ts(d["build_time"]) >= build_start
                    and d["env"] == main_build["deploy_env"] and d["version"].startswith(version_prefix)):
                if d["build_status"] in (0, 1):
                    break
                log(f"部署结果: {_short_deploy(d)}")
                return main_build, d
        time.sleep(interval)
    log(f"{wait} 内未看到 {main_build['deploy_env']} 环境的部署完成记录，请到部署日志页确认")
    return main_build, None


def _write_state(rid, **state):
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    path = CACHE_DIR / f"merge-{rid}.json"
    state["updated_at"] = datetime.now().isoformat(timespec="seconds")
    path.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")


def cmd_merge(api, args):
    if args.ai_review and not (args.review_id and args.commit):
        raise CliError("--ai-review 需要同时指定 --review-id 和完整的 --commit")
    app = api.resolve_app(args.app, args.repo)
    opts = api.options(app["id"])
    _check_branch(opts, args.branch)
    payload = merge_payload(api, app, opts, args.branch, args.trunk,
                            args.stages.split(",") if args.stages else None, args.keep_branch)
    rid = args.review_id
    existing = None
    if rid:
        ok, why = review_gate(ReviewBoard(), rid, args.commit, app["gitlab_url"], args.branch)
        log(why)
        if ok:
            log(_ai_status_line(ai_review_state(rid), args.commit))
        if args.ai_review:
            log(f"合入前等待 AI 评审报告，最长 {args.ai_timeout} 分钟；"
                + ("只展示结论，不拦截" if args.ai_block_level == "none"
                   else f"{args.ai_block_level.upper()} 及以上有问题时不合入"))
        existing = find_merge(api, app["name"], rid=rid, active_only=True)
        if existing:
            log(f"合并日志中已有关联 r/{rid} 的记录，不重复提交: {_short_merge(existing)}")
        elif not ok:
            raise CliError("评审条件未满足，未提交合入")
    if not existing:
        _print_payload(f"{app['name']} 构建并合入 {args.trunk}", "/cicd/merge/build/", payload)
    if not args.yes:
        print("（未加 --yes，仅预览，未提交）")
        return

    base = {"review_id": rid, "app": app["name"], "branch": args.branch, "commit": args.commit, "pid": os.getpid()}

    def mark(phase, **extra):
        if rid:
            _write_state(rid, **base, phase=phase, **extra)

    if args.ai_review and not existing:
        mark("awaiting_ai_review")
        ai = wait_ai_review(rid, args.commit, timedelta(minutes=args.ai_timeout), args.interval)
        if ai is None:
            mark("ai_review_timeout")
            raise CliError(f"{args.ai_timeout} 分钟内未等到 {args.commit[:8]} 的 AI 评审报告，未提交合入")
        log(f"AI 评审: {_short_ai(ai)}")
        if ai["conclusion"]:
            log(f"AI 结论: {ai['conclusion']}")
        for issue in ai["issues"]:
            log(f"  {_issue_line(issue)}")
        brief = {k: ai[k] for k in ("commit", "verdict", "summary", "report_url")}
        blocking = ai_blocking(ai, args.ai_block_level)
        if blocking:
            mark("ai_review_blocked", ai_review=brief,
                 blocking_issues=ai_blocking_issues(ai, args.ai_block_level))
            log(f"AI 评审存在 {'、'.join(blocking)}，未提交合入；问题的描述和修改建议见状态文件")
            return 1
        ok, why = review_gate(ReviewBoard(), rid, args.commit, app["gitlab_url"], args.branch)
        log(why)
        if not ok:
            mark("ai_review_outdated", ai_review=brief)
            raise CliError("等待 AI 评审期间评审或远程分支已变化，未提交合入")

    merge = existing or trigger_merge(api, payload, app["name"])
    mark("merging", merge_id=merge["id"])
    if not args.wait:
        return
    merge = follow_merge(api, merge, args.interval)
    if merge["run_status"] != 2:
        mark("merge_failed", merge_id=merge["id"], detail=_short_merge(merge))
        return 1
    mark("merged", merge_id=merge["id"], mr=merge.get("merge_id"))
    main_build, deploy = follow_after_merge(api, merge, args.interval)
    mark("done", merge_id=merge["id"], mr=merge.get("merge_id"),
         main_build=main_build and {"id": main_build["id"], "status": BUILD_STATUS.get(
             api.get("/cicd/build/log/", id=main_build["id"]).get("data", {}).get("build_status"))},
         deploy=deploy and {"id": deploy["id"], "env": deploy["env"], "version": deploy["version"],
                            "status": BUILD_STATUS.get(deploy["build_status"])})
    log("合入流程结束")
    return 0


def cmd_logs(api, args):
    path = {"build": "/cicd/build/log/list/", "merge": "/cicd/merge/log/list/", "deploy": "/cicd/deploy/log/list/"}[args.kind]
    params = {"size": args.size, "name": args.app, "operator": args.operator}
    if args.kind == "build":
        params["build_branch"] = args.branch
    rows = api.page(path, **params)
    for r in rows:
        name = r.get("application_name") or r.get("name")
        if args.app and name != args.app:
            continue
        if args.branch and args.kind == "merge" and r["dev_branch"] != args.branch:
            continue
        print({"build": _short_build, "merge": _short_merge, "deploy": _short_deploy}[args.kind](r))


def cmd_build_log(api, args):
    b = api.get("/cicd/build/log/", id=args.id)
    if b.get("code") != 0:
        raise CliError(f"读取构建日志失败: {b.get('msg')}")
    d = b["data"]
    print(f"#{args.id} {d['application_name']} {d['build_branch']} {BUILD_STATUS.get(d['build_status'], d['build_status'])}"
          f"{' / ' + d['node_error'] if d.get('node_error') else ''} 耗时 {d.get('elapsed_time')} "
          f"Jenkins {d.get('base_url')}/{d.get('build_number')}/")
    for s in b.get("stages") or []:
        print(f"  {s['name']}: {STAGE_STATUS.get(s['status'], '未开始')} {s.get('elapsed_time') or ''}")
    if args.tail:
        lines = (b.get("log_data") or "").splitlines()
        print("\n".join(lines[-args.tail:]))


def cmd_stop(api, args):
    print(f"停止构建: POST {DEVOPS_API}/cicd/build/stop/ {{\"build_id\": {args.id}}}")
    if not args.yes:
        print("（未加 --yes，仅预览，未提交）")
        return
    resp = api.post("/cicd/build/stop/", {"build_id": args.id})
    if resp.get("code") != 0:
        raise CliError(f"停止失败: {resp.get('msg')}")
    log(f"已请求停止构建 #{args.id}")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--user", help="域账号，默认读取环境变量 DEVOPS_USER")
    p.add_argument("--devops-url", help="DevOps 地址，默认取环境变量 DEVOPS_URL 或项目配置头部的 devops_url")
    p.add_argument("--review-board-url",
                   help="Review Board 地址，默认取环境变量 REVIEW_BOARD_URL 或项目配置头部的 review_board_url")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("whoami", help="登录并检查会话")
    s.add_argument("--relogin", action="store_true", help="忽略缓存重新登录")

    s = sub.add_parser("apps", help="列出当前账号可构建的应用")
    s.add_argument("--repo")

    def target(sp, branch_required=True):
        g = sp.add_mutually_exclusive_group(required=True)
        g.add_argument("--app", help="DevOps 应用名，对照见项目配置「提交与评审」")
        g.add_argument("--repo", help="Git 仓库名，按 GitLab 地址对应到唯一的 DevOps 应用")
        sp.add_argument("--branch", required=branch_required)

    s = sub.add_parser("options", help="查看应用的构建环境、步骤、部署环境和分支")
    target(s, branch_required=False)

    s = sub.add_parser("build", help="构建（可选单元测试、镜像和部署）")
    target(s)
    s.add_argument("--env", action="append", help="构建环境，默认使用应用默认环境")
    s.add_argument("--stages", help="逗号分隔，例如 GitPull,CodeBuild,UnitTest,ImageBuild；默认全部可选步骤")
    s.add_argument("--deploy", help="构建并部署到的环境，例如 dev；不填只构建")
    s.add_argument("--wait", action="store_true")
    s.add_argument("--interval", type=int, default=30)
    s.add_argument("--yes", action="store_true", help="确认提交，否则只预览")

    s = sub.add_parser("merge", help="构建并合入目标分支，--wait 时跟踪合入后的构建与部署")
    target(s)
    s.add_argument("--trunk", default="main")
    s.add_argument("--stages", help="个人分支构建步骤，默认沿用该应用最近一次成功合并的步骤")
    s.add_argument("--keep-branch", action="store_true", help="合入后保留个人分支（默认删除）")
    s.add_argument("--review-id", type=int,
                   help="合入前核对该评审已发布；已有关联该评审的合并记录时不重复提交；状态写入 merge-<评审编号>.json")
    s.add_argument("--commit", help="与 --review-id 一起使用，要求评审最新版本和远程分支都是该 commit")
    s.add_argument("--ai-review", action="store_true",
                   help="提交合入前等待 DevOps 平台的 AI 评审出具该 commit 的报告，按 --ai-block-level 决定是否合入；默认不等待")
    s.add_argument("--ai-block-level", choices=(*AI_LEVELS, "none"), default="critical",
                   help="报告中该级别及以上有问题时不合入，none 只等待并展示结论；默认 critical")
    s.add_argument("--ai-timeout", type=int, default=60, help="等待 AI 评审报告的分钟数，超时不合入；默认 60")
    s.add_argument("--wait", action="store_true")
    s.add_argument("--interval", type=int, default=30)
    s.add_argument("--yes", action="store_true", help="确认提交，否则只预览")

    s = sub.add_parser("logs", help="查询构建、合并或部署日志")
    s.add_argument("kind", choices=["build", "merge", "deploy"])
    s.add_argument("--app")
    s.add_argument("--branch")
    s.add_argument("--operator")
    s.add_argument("--size", type=int, default=10)

    s = sub.add_parser("build-log", help="查看单次构建的阶段和控制台日志")
    s.add_argument("id", type=int)
    s.add_argument("--tail", type=int, default=0, help="输出控制台日志最后 N 行")

    s = sub.add_parser("stop", help="停止构建")
    s.add_argument("id", type=int)
    s.add_argument("--yes", action="store_true")

    args = p.parse_args()
    export_devops_aliases()
    api = DevOps(args.user)
    handler = {"whoami": cmd_whoami, "apps": cmd_apps, "options": cmd_options, "build": cmd_build,
               "merge": cmd_merge, "logs": cmd_logs, "build-log": cmd_build_log,
               "stop": cmd_stop}[args.cmd]
    try:
        configure(args.devops_url, args.review_board_url)
        return handler(api, args) or 0
    except CliError as e:
        log(f"错误: {e}")
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
