"""DevOps + Review Board operations for Multica poisson-services.

Auth and wire formats follow team-code-submit/scripts/devops_cicd.py:
- DevOps: POST /api/system/ad/login/ → Bearer, User-Agent required
- Review Board: HTTP Basic against /api/
"""

from __future__ import annotations

import base64
import json
import re
import ssl
import urllib.error
import urllib.parse
import urllib.request

DEVOPS = "https://devops.poissonsoft.com"
DEVOPS_API = DEVOPS + "/api"
REVIEW_BOARD = "https://rb.poissonsoft.com"
RB_API = REVIEW_BOARD + "/api"
TIMEOUT = 28
LIMIT = 2 * 1024 * 1024
USER_AGENT = "poisson-services/1"
BUILD_STATUS = {0: "Waiting", 1: "Building", 2: "Success", 3: "Failure", 4: "BuildStop", 5: "Failure"}
STAGE_STATUS = {0: "Waiting", 1: "Running", 2: "Success", 3: "Failure"}
MERGE_RUN_STATUS = {0: "Waiting", 1: "Running", 2: "Success", 3: "Failed"}
BUILD_ACTION = {
    0: "Platform Build", 1: "Auto Build", 2: "Crontab Build", 3: "Build Deploy",
    4: "Script Build", 5: "Deploy Build", 6: "Merge Build", 7: "One-click Build",
}
AI_LEVELS = ("blocker", "critical", "major", "minor", "info")


class QueryError(Exception):
    """Safe messages only."""


def _tls():
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_default_certs()
    return ctx


def _opener():
    return urllib.request.build_opener(
        urllib.request.ProxyHandler({}),
        urllib.request.HTTPSHandler(context=_tls()),
    )


def _request(url, method="GET", *, headers=None, body=None, form=None):
    data = None
    req_headers = {"Accept": "application/json", "User-Agent": USER_AGENT}
    if form is not None:
        data = urllib.parse.urlencode(form).encode()
        req_headers["Content-Type"] = "application/x-www-form-urlencoded"
    elif body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req_headers["Content-Type"] = "application/json"
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, data=data, method=method, headers=req_headers)
    try:
        with _opener().open(req, timeout=TIMEOUT) as resp:
            raw = resp.read(LIMIT + 1)
            status = resp.status
    except urllib.error.HTTPError as exc:
        detail = exc.read(400)
        raise QueryError(f"Request refused (HTTP {exc.code}).") from None
    except urllib.error.URLError:
        raise QueryError("Service query failed. Check account access and service availability.") from None
    if len(raw) > LIMIT:
        raise QueryError("Service response exceeded the size limit.")
    if not raw:
        return status, {}
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise QueryError("Unexpected service response.") from None
    if not isinstance(payload, dict):
        raise QueryError("Unexpected service response.")
    return status, payload


def _identity_matches(username, candidate):
    return isinstance(candidate, str) and (
        candidate == username
        or (candidate.isascii() and username.isascii() and candidate.lower() == username.lower())
    )


class DevOpsClient:
    def __init__(self, username, password, account=None):
        self.username = username
        self.password = password
        self.account = account
        self.auth = None
        self.token = None
        self.uid = username
        self.user_name = None

    def use_token(self, token):
        """Reuse the access token the server cached at authorization time."""
        if not isinstance(token, str) or not token:
            raise QueryError("DevOps access token is invalid.")
        self.token = token
        self.auth = "Bearer " + token
        return self

    def login(self):
        _, payload = _request(
            DEVOPS_API + "/system/ad/login/",
            "POST",
            body={"user_id": self.username, "password": self.password},
        )
        if payload.get("code") != 0:
            raise QueryError("DevOps domain login failed.")
        user_data = payload.get("user_data") or {}
        token_data = payload.get("token_data") or {}
        access = token_data.get("access_token")
        if not isinstance(access, str) or not access:
            raise QueryError("DevOps login did not return an access token.")
        self.uid = user_data.get("uid") if isinstance(user_data.get("uid"), str) and user_data.get("uid") else self.username
        self.user_name = user_data.get("userName") if isinstance(user_data, dict) else None
        self.token = access
        self.auth = "Bearer " + access
        if self.account is not None:
            self.account.issue(access)
        return self

    def api(self, method, path, *, params=None, body=None):
        if not self.auth:
            self.login()
        url = DEVOPS_API + path
        if params:
            clean = {k: v for k, v in params.items() if v is not None}
            url = f"{url}?{urllib.parse.urlencode(clean)}"
        try:
            _, payload = _request(url, method, headers={"Authorization": self.auth}, body=body)
        except QueryError:
            # one retry after forced re-login
            self.login()
            _, payload = _request(url, method, headers={"Authorization": self.auth}, body=body)
        return payload

    def get(self, path, **params):
        return self.api("GET", path, params=params)

    def post(self, path, body):
        return self.api("POST", path, body=body)

    def apps(self):
        resp = self.get("/cmdb/paas/application/all/", merge="true", permit="true", build="true")
        if resp.get("code") != 0:
            raise QueryError("Failed to list DevOps applications.")
        data = resp.get("data")
        if not isinstance(data, list):
            raise QueryError("Unexpected DevOps applications response.")
        return data

    def resolve_app(self, app=None, repo=None):
        apps = self.apps()
        if app:
            hit = [a for a in apps if a.get("name") == app]
            if not hit:
                raise QueryError("DevOps application not found for this account.")
            return hit[0]
        if not repo:
            raise QueryError("Provide app or repo.")
        def _repo_name(url):
            path = url.rstrip("/")
            if path.endswith(".git"):
                path = path[:-4]
            return path.split("/")[-1]

        hit = [
            a for a in apps
            if isinstance(a.get("gitlab_url"), str) and _repo_name(a["gitlab_url"]) == repo
        ]
        if not hit:
            raise QueryError("No DevOps application matches this repository for the account.")
        if len(hit) > 1:
            raise QueryError("Repository maps to multiple DevOps applications; pass app instead.")
        return hit[0]

    def options(self, app_id):
        resp = self.get("/cmdb/paas/application/branch/all/", id=app_id, build="true")
        if resp.get("code") != 0:
            raise QueryError("Failed to read DevOps build options.")
        return resp

    def page(self, path, **params):
        params.setdefault("page", 1)
        params.setdefault("size", 20)
        return self.get(path, **params).get("results") or []


class ReviewBoardClient:
    def __init__(self, username, password):
        self.username = username
        self.password = password
        token = base64.b64encode(f"{username}:{password}".encode("utf-8")).decode("ascii")
        self.auth = "Basic " + token

    def api(self, method, path, *, params=None, form=None):
        url = RB_API + path
        if params:
            clean = {k: v for k, v in params.items() if v is not None}
            url = f"{url}?{urllib.parse.urlencode(clean)}"
        _, payload = _request(url, method, headers={"Authorization": self.auth}, form=form)
        return payload

    def get(self, path, **params):
        return self.api("GET", path, params=params)

    def state(self, rid):
        rr = self.get(f"/review-requests/{rid}/")["review_request"]
        diffs = self.get(f"/review-requests/{rid}/diffs/", **{"max-results": 200}).get("diffs") or []
        latest = max(diffs, key=lambda d: d["revision"]) if diffs else None
        commit = None
        if latest:
            commits = self.get(
                f"/review-requests/{rid}/diffs/{latest['revision']}/commits/",
                **{"max-results": 200},
            ).get("commits") or []
            if commits:
                commit = commits[-1].get("commit_id")
        submitter = ((rr.get("links") or {}).get("submitter") or {}).get("title")
        reviews = self.get(f"/review-requests/{rid}/reviews/", **{"max-results": 200}).get("reviews") or []
        ship_by = sorted({
            ((r.get("links") or {}).get("user") or {}).get("title")
            for r in reviews
            if r.get("ship_it") and r.get("public")
            and ((r.get("links") or {}).get("user") or {}).get("title")
            and ((r.get("links") or {}).get("user") or {}).get("title") != submitter
        })
        return {
            "ok": True,
            "review_id": int(rid),
            "status": rr.get("status"),
            "public": rr.get("public"),
            "submitter": submitter,
            "repository": ((rr.get("links") or {}).get("repository") or {}).get("title"),
            "summary": rr.get("summary"),
            "description": rr.get("description"),
            "bugs_closed": rr.get("bugs_closed"),
            "issue_open_count": rr.get("issue_open_count", 0),
            "latest_revision": latest["revision"] if latest else None,
            "latest_commit": commit,
            "ship_it_by": [x for x in ship_by if x],
            "url": f"{REVIEW_BOARD}/r/{rid}/",
        }


def _json_params(opts):
    params = {}
    if "is_arm64" in (opts.get("jenkinsParams") or {}):
        params["is_arm64"] = "OFF"
    if opts.get("compile_env") not in (None, "not"):
        params["compile_env"] = opts["compile_env"]
    return params


def _default_stages(api, app, opts, env, merge):
    choices = [s["name"] for s in (opts.get("stepDict") or {}).get(env, []) if s.get("is_choice")]
    if not merge:
        return choices
    for rec in api.page("/cicd/merge/log/list/", name=app["name"], size=30):
        if rec.get("application_name") == app["name"] and rec.get("run_status") == 2:
            for b in rec.get("build_list") or []:
                if b.get("build_env") == env:
                    try:
                        used = json.loads(b["stage_list"])
                    except (TypeError, ValueError, KeyError):
                        continue
                    if isinstance(used, list) and all(s in choices for s in used):
                        return used
    return [s for s in ("GitPull", "UnitTest") if s in choices] or choices[:1]


def _short_build(b):
    return {
        "id": b.get("id"),
        "name": b.get("name"),
        "branch": b.get("build_branch"),
        "action": BUILD_ACTION.get(b.get("build_action"), b.get("build_action")),
        "status": BUILD_STATUS.get(b.get("build_status"), b.get("build_status")),
        "deploy_env": b.get("deploy_env"),
        "time": b.get("build_time"),
        "duration": b.get("duration"),
        "url": f"{DEVOPS}/cicd/build/log/{b.get('id')}",
    }


def _short_merge(m):
    builds = [
        {
            "env": x.get("build_env"),
            "build_id": x.get("build_id"),
            "status": BUILD_STATUS.get(x.get("build_status"), x.get("build_status")),
        }
        for x in (m.get("build_list") or [])
    ]
    return {
        "id": m.get("id"),
        "app": m.get("application_name"),
        "branch": m.get("dev_branch"),
        "trunk": m.get("trunk_branch"),
        "status": MERGE_RUN_STATUS.get(m.get("run_status"), m.get("run_status")),
        "review_id": m.get("rb_id"),
        "mr": m.get("merge_id"),
        "builds": builds,
        "create_time": m.get("create_time"),
        "end_time": m.get("end_time"),
        "msg": m.get("msg"),
    }


def _short_deploy(d):
    return {
        "id": d.get("id"),
        "name": d.get("name"),
        "version": d.get("version"),
        "env": d.get("env"),
        "hosts": d.get("hosts"),
        "status": BUILD_STATUS.get(d.get("build_status"), d.get("build_status")),
        "time": d.get("build_time"),
        "duration": d.get("duration"),
    }


def _client(username, password, account=None):
    """Use the cached token, or sign in with the password and cache the new one."""
    api = DevOpsClient(username, password, account)
    if account is not None and account.token:
        return api.use_token(account.token)
    return api.login()


def check_logins(username, password, account=None):
    services = {}
    errors = []

    try:
        _, token_payload = _request(
            "https://gl.poissonsoft.com/oauth/token", "POST", form={
                "grant_type": "password", "username": username, "password": password, "scope": "read_api",
            },
        )
        token = token_payload.get("access_token")
        if not isinstance(token, str) or not token:
            raise QueryError("GitLab login did not return an access token.")
        try:
            _, user = _request(
                "https://gl.poissonsoft.com/api/v4/user",
                headers={"Authorization": "Bearer " + token},
            )
            login = user.get("username")
            if not _identity_matches(username, login):
                raise QueryError("The authenticated GitLab login does not match the requested account.")
            services["gitlab"] = {
                "ok": True, "service": "gitlab", "url": "https://gl.poissonsoft.com", "user": login,
            }
        finally:
            try:
                _request("https://gl.poissonsoft.com/oauth/revoke", "POST", form={"token": token})
            except Exception:
                pass
    except QueryError as exc:
        services["gitlab"] = {"ok": False, "service": "gitlab", "error": str(exc)}
        errors.append(f"gitlab: {exc}")

    try:
        rb = ReviewBoardClient(username, password)
        sess = rb.get("/session/")
        session = sess.get("session") or sess
        links = session.get("links") if isinstance(session, dict) else None
        title = ((links or {}).get("user") or {}).get("title") or (session.get("user") if isinstance(session, dict) else None)
        if not isinstance(title, str) or not title:
            raise QueryError("Review Board session did not return a user identity.")
        services["reviewboard"] = {
            "ok": True, "service": "reviewboard", "url": REVIEW_BOARD, "user": title, "via": "basic",
        }
    except QueryError as exc:
        services["reviewboard"] = {"ok": False, "service": "reviewboard", "error": str(exc)}
        errors.append(f"reviewboard: {exc}")

    try:
        api = _client(username, password, account)
        verify = api.get("/cmdb/paas/application/all/", merge="true", permit="true", build="true")
        if verify.get("code") != 0:
            raise QueryError("DevOps API is unavailable after login.")
        services["devops"] = {
            "ok": True, "service": "devops", "url": DEVOPS,
            "user": api.uid, "user_name": api.user_name, "auth_mode": "ad_bearer",
        }
    except QueryError as exc:
        services["devops"] = {"ok": False, "service": "devops", "error": str(exc)}
        errors.append(f"devops: {exc}")

    return {
        "ok": all(bool(item.get("ok")) for item in services.values()),
        "username": username,
        "services": services,
        "errors": errors,
    }


def list_apps(username, password, query=None, account=None):
    api = _client(username, password, account)
    apps = []
    for a in api.apps():
        repo = ""
        if isinstance(a.get("gitlab_url"), str):
            path = a["gitlab_url"].rstrip("/")
            if path.endswith(".git"):
                path = path[:-4]
            repo = path.split("/")[-1]
        item = {"id": a.get("id"), "name": a.get("name"), "repo": repo, "gitlab_url": a.get("gitlab_url")}
        if query:
            blob = f"{item['name']} {item['repo']}".lower()
            if query.lower() not in blob:
                continue
        apps.append(item)
    return {"ok": True, "count": len(apps), "apps": apps[:100]}


def get_options(username, password, app=None, repo=None, branch=None, account=None):
    api = _client(username, password, account)
    application = api.resolve_app(app, repo)
    opts = api.options(application["id"])
    out = {
        "ok": True,
        "app": {"id": application.get("id"), "name": application.get("name"), "gitlab_url": application.get("gitlab_url")},
        "build_envs": opts.get("buildEnvOptions"),
        "default_envs": opts.get("defEnvOptions"),
        "deploy_envs": [d.get("env") for d in (opts.get("deployEnvOptions") or [])],
        "default_deploy": opts.get("deploy_env"),
        "main_branches": opts.get("mainBranchOptions"),
        "steps": {
            env: [s.get("name") for s in steps if s.get("is_choice")]
            for env, steps in (opts.get("stepDict") or {}).items()
        },
        "branch_count": len(opts.get("branchOptions") or []),
        "branches": (opts.get("branchOptions") or [])[:40],
    }
    if branch:
        out["branch_exists"] = branch in (opts.get("branchOptions") or [])
    return out


def list_logs(username, password, kind, app=None, branch=None, size=10, account=None):
    if kind not in ("build", "merge", "deploy"):
        raise QueryError("Invalid log kind.")
    api = _client(username, password, account)
    path = {"build": "/cicd/build/log/list/", "merge": "/cicd/merge/log/list/", "deploy": "/cicd/deploy/log/list/"}[kind]
    params = {"size": min(int(size), 30), "name": app}
    if kind == "build" and branch:
        params["build_branch"] = branch
    rows = api.page(path, **params)
    items = []
    for r in rows:
        name = r.get("application_name") or r.get("name")
        if app and name != app:
            continue
        if branch and kind == "merge" and r.get("dev_branch") != branch:
            continue
        if kind == "build":
            items.append(_short_build(r))
        elif kind == "merge":
            items.append(_short_merge(r))
        else:
            items.append(_short_deploy(r))
    return {"ok": True, "kind": kind, "count": len(items), "items": items}


def get_build(username, password, build_id, tail=0, account=None):
    api = _client(username, password, account)
    b = api.get("/cicd/build/log/", id=int(build_id))
    if b.get("code") != 0:
        raise QueryError("Failed to read build log.")
    d = b.get("data") or {}
    out = {
        "ok": True,
        "id": int(build_id),
        "app": d.get("application_name"),
        "branch": d.get("build_branch"),
        "status": BUILD_STATUS.get(d.get("build_status"), d.get("build_status")),
        "node_error": d.get("node_error"),
        "elapsed": d.get("elapsed_time"),
        "stages": [
            {"name": s.get("name"), "status": STAGE_STATUS.get(s.get("status"), "Pending"), "elapsed": s.get("elapsed_time")}
            for s in (b.get("stages") or [])
        ],
        "url": f"{DEVOPS}/cicd/build/log/{build_id}",
    }
    tail = int(tail or 0)
    if tail > 0:
        lines = (b.get("log_data") or "").splitlines()
        out["tail"] = lines[-tail:]
    return out


def build_job(username, password, *, app=None, repo=None, branch=None, env=None, stages=None, deploy=None, confirm=False, account=None):
    api = _client(username, password, account)
    application = api.resolve_app(app, repo)
    opts = api.options(application["id"])
    if branch not in (opts.get("branchOptions") or []):
        raise QueryError("Branch not found in DevOps options; push to origin first.")
    envs = [env] if env else list(opts.get("defEnvOptions") or [])
    deploy = deploy or "not"
    deploy_envs = [d.get("env") for d in (opts.get("deployEnvOptions") or [])]
    if deploy != "not" and deploy not in deploy_envs:
        raise QueryError("Deploy environment is not available for this application.")
    stage_list = [s.strip() for s in stages.split(",") if s.strip()] if stages else None
    payloads = []
    for build_env in envs:
        payloads.append({
            "build_env": build_env,
            "build_action": 3 if deploy != "not" else 0,
            "application_id": application["id"],
            "build_branch": branch,
            "compile_env": opts.get("compile_env") or "not",
            "deploy_env": deploy,
            "stage_list": stage_list or _default_stages(api, application, opts, build_env, merge=False),
            "json_params": _json_params(opts),
        })
    if not confirm:
        return {"ok": True, "preview": True, "app": application.get("name"), "payloads": payloads,
                "hint": "Set confirm=true after the requester approves this build."}
    results = []
    for payload in payloads:
        resp = api.post("/cicd/build/job/", payload)
        if resp.get("code") != 0:
            raise QueryError("Failed to trigger DevOps build.")
        results.append({
            "id": resp.get("id"),
            "url": f"{DEVOPS}/cicd/build/log/{resp.get('id')}",
            "env": payload["build_env"],
        })
    return {"ok": True, "preview": False, "app": application.get("name"), "builds": results}


def merge_job(username, password, *, app=None, repo=None, branch=None, trunk="main",
              review_id=None, commit=None, keep_branch=False, confirm=False, account=None):
    api = _client(username, password, account)
    application = api.resolve_app(app, repo)
    opts = api.options(application["id"])
    if branch not in (opts.get("branchOptions") or []):
        raise QueryError("Branch not found in DevOps options; push to origin first.")
    if trunk not in (opts.get("mainBranchOptions") or []):
        raise QueryError("Trunk branch is not an allowed merge target.")
    if branch == trunk or branch.startswith("rel"):
        raise QueryError("Merge must start from a personal branch.")
    build_list = []
    for build_env in (opts.get("defEnvOptions") or []):
        build_list.append({
            "build_env": build_env,
            "stage_list": _default_stages(api, application, opts, build_env, merge=True),
        })
    payload = {
        "application_id": application["id"],
        "build_list": build_list,
        "build_branch": branch,
        "trunk_branch": trunk,
        "is_delete": 0 if keep_branch else 1,
        "is_auto_main": 0,
    }
    params = _json_params(opts)
    if params:
        payload["json_params"] = params
    review = None
    if review_id:
        rb = ReviewBoardClient(username, password)
        review = rb.state(int(review_id))
        if review.get("status") != "pending" or not review.get("public"):
            raise QueryError("Review Board request is not published/pending.")
        if commit and review.get("latest_commit") and review["latest_commit"] != commit:
            raise QueryError("Review Board latest diff commit does not match the requested commit.")
    if not confirm:
        return {
            "ok": True, "preview": True, "app": application.get("name"), "payload": payload,
            "review": review, "hint": "Set confirm=true after the requester approves this merge.",
        }
    resp = api.post("/cicd/merge/build/", payload)
    if resp.get("code") != 0:
        raise QueryError("DevOps rejected the merge request.")
    return {
        "ok": True, "preview": False, "app": application.get("name"),
        "msg": resp.get("msg") or "success",
        "build_id_list": resp.get("build_id_list") or [],
        "review": review,
    }


def stop_build(username, password, build_id, confirm=False, account=None):
    payload = {"build_id": int(build_id)}
    if not confirm:
        return {"ok": True, "preview": True, "payload": payload,
                "hint": "Set confirm=true after the requester approves stopping this build."}
    api = _client(username, password, account)
    resp = api.post("/cicd/build/stop/", payload)
    if resp.get("code") != 0:
        raise QueryError("Failed to stop DevOps build.")
    return {"ok": True, "preview": False, "build_id": int(build_id)}


def get_review(username, password, review_id):
    return ReviewBoardClient(username, password).state(int(review_id))


def search_reviews(username, password, query=None, status="pending"):
    rb = ReviewBoardClient(username, password)
    params = {"max-results": 20, "from-user": username}
    if status:
        params["status"] = status
    if query:
        params["short-description"] = query
    data = rb.get("/review-requests/", **params)
    items = []
    for rr in data.get("review_requests") or []:
        rid = rr.get("id")
        items.append({
            "id": rid,
            "summary": rr.get("summary"),
            "status": rr.get("status"),
            "public": rr.get("public"),
            "repository": ((rr.get("links") or {}).get("repository") or {}).get("title"),
            "last_updated": rr.get("last_updated"),
            "url": f"{REVIEW_BOARD}/r/{rid}/",
        })
    return {"ok": True, "count": len(items), "reviews": items}


def get_ai_review(username, password, review_id, account=None):
    # Platform AI review endpoint does not require DevOps auth in team-code-submit,
    # but we still require domain login succeeded for the caller.
    _client(username, password, account)
    _, resp = _request(
        f"{DEVOPS_API}/ai_work/rbt/info/?{urllib.parse.urlencode({'rbt_id': int(review_id)})}"
    )
    if resp.get("code") != 0:
        raise QueryError("Failed to read AI review info.")
    ai = ((resp.get("data") or {}).get("ai_review")) or {}
    if not ai.get("exists"):
        return {"ok": True, "review_id": int(review_id), "exists": False}
    latest = ai.get("latest") or {}
    data = latest.get("json_data") or {}
    return {
        "ok": True,
        "review_id": int(review_id),
        "exists": True,
        "verdict": data.get("verdict"),
        "max_severity": data.get("max_severity"),
        "summary": {lv: (data.get("summary") or {}).get(lv) for lv in AI_LEVELS},
        "conclusion": data.get("conclusion_zh") or "",
        "report_url": latest.get("report_url"),
        "create_time": latest.get("create_time"),
    }


def create_review(username, password, *, repository, commit_id, summary, description="",
                  testing_done="", target_people="", bugs_closed="", confirm=False):
    form = {"repository": repository, "commit_id": commit_id}
    preview = {
        "repository": repository, "commit_id": commit_id, "summary": summary,
        "description": description, "testing_done": testing_done,
        "target_people": target_people, "bugs_closed": bugs_closed,
    }
    if not confirm:
        return {"ok": True, "preview": True, "payload": preview,
                "hint": "Set confirm=true after the requester approves creating this review."}
    rb = ReviewBoardClient(username, password)
    created = rb.api("POST", "/review-requests/", form=form)
    rr = created.get("review_request") or {}
    rid = rr.get("id")
    if not rid:
        raise QueryError("Review Board did not return a review request id.")
    update = {"summary": summary}
    if description:
        update["description"] = description
    if testing_done:
        update["testing_done"] = testing_done
    if target_people:
        update["target_people"] = target_people
    if bugs_closed:
        update["bugs_closed"] = bugs_closed
    rb.api("PUT", f"/review-requests/{rid}/", form=update)
    rb.api("PUT", f"/review-requests/{rid}/", form={"public": "1"})
    return {"ok": True, "preview": False, **rb.state(int(rid))}


def update_review(username, password, *, review_id, commit_id=None, summary=None, description=None,
                  testing_done=None, target_people=None, bugs_closed=None, publish=False, confirm=False):
    preview = {
        "review_id": int(review_id), "commit_id": commit_id, "summary": summary,
        "description": description, "testing_done": testing_done,
        "target_people": target_people, "bugs_closed": bugs_closed, "publish": publish,
    }
    if not confirm:
        return {"ok": True, "preview": True, "payload": preview,
                "hint": "Set confirm=true after the requester approves updating this review."}
    rb = ReviewBoardClient(username, password)
    if commit_id:
        rb.api("POST", f"/review-requests/{int(review_id)}/diffs/", form={"commit_id": commit_id})
    update = {}
    if summary is not None:
        update["summary"] = summary
    if description is not None:
        update["description"] = description
    if testing_done is not None:
        update["testing_done"] = testing_done
    if target_people is not None:
        update["target_people"] = target_people
    if bugs_closed is not None:
        update["bugs_closed"] = bugs_closed
    if update:
        rb.api("PUT", f"/review-requests/{int(review_id)}/", form=update)
    if publish:
        rb.api("PUT", f"/review-requests/{int(review_id)}/", form={"public": "1"})
    return {"ok": True, "preview": False, **rb.state(int(review_id))}


def _review_user(r):
    return ((r.get("links") or {}).get("user") or {}).get("title")


def _short_review(r):
    return {
        "id": r.get("id"),
        "user": _review_user(r),
        "ship_it": bool(r.get("ship_it")),
        "public": bool(r.get("public")),
        "body_top": r.get("body_top") or "",
        "body_bottom": r.get("body_bottom") or "",
        "timestamp": r.get("timestamp"),
        "issue_count": r.get("issue_count", 0),
    }


def _short_reply(r):
    return {
        "id": r.get("id"),
        "user": _review_user(r),
        "body_top": r.get("body_top") or "",
        "body_bottom": r.get("body_bottom") or "",
        "timestamp": r.get("timestamp"),
    }


def list_reviews(username, password, review_id):
    rb = ReviewBoardClient(username, password)
    rid = int(review_id)
    reviews = rb.get(f"/review-requests/{rid}/reviews/", **{"max-results": 200}).get("reviews") or []
    items = []
    for review in reviews:
        item = _short_review(review)
        review_key = review.get("id")
        replies = []
        if review_key is not None:
            try:
                reply_data = rb.get(
                    f"/review-requests/{rid}/reviews/{review_key}/replies/",
                    **{"max-results": 200},
                )
                replies = [_short_reply(x) for x in (reply_data.get("replies") or [])]
            except QueryError:
                replies = []
        item["replies"] = replies
        items.append(item)
    return {"ok": True, "review_id": rid, "count": len(items), "reviews": items}


def add_comment(username, password, *, review_id, comment, reply_to=None, confirm=False):
    rid = int(review_id)
    payload = {
        "review_id": rid,
        "comment": comment,
        "reply_to": int(reply_to) if reply_to else None,
    }
    if not confirm:
        return {"ok": True, "preview": True, "payload": payload,
                "hint": "Set confirm=true after the requester approves this comment."}
    rb = ReviewBoardClient(username, password)
    form = {"body_top": comment, "public": "1"}
    if reply_to:
        created = rb.api("POST", f"/review-requests/{rid}/reviews/{int(reply_to)}/replies/", form=form)
        reply = created.get("reply") if isinstance(created.get("reply"), dict) else created
        return {"ok": True, "preview": False, "review_id": rid, "reply": _short_reply(reply)}
    created = rb.api("POST", f"/review-requests/{rid}/reviews/", form=form)
    review = created.get("review") if isinstance(created.get("review"), dict) else created
    return {"ok": True, "preview": False, "review_id": rid, "review": _short_review(review)}


def ship_it(username, password, *, review_id, comment="", confirm=False):
    rid = int(review_id)
    payload = {"review_id": rid, "comment": comment}
    if not confirm:
        return {"ok": True, "preview": True, "payload": payload,
                "hint": "Set confirm=true after the requester approves shipping this review."}
    rb = ReviewBoardClient(username, password)
    form = {"ship_it": "1", "public": "1"}
    if comment:
        form["body_top"] = comment
    created = rb.api("POST", f"/review-requests/{rid}/reviews/", form=form)
    review = created.get("review") if isinstance(created.get("review"), dict) else created
    return {"ok": True, "preview": False, "review_id": rid, "review": _short_review(review), **rb.state(rid)}
