"""GitLab API operations for Multica poisson-services.

OAuth password grant matches gitlab_sync / team-code-submit. No local git
checkout: list/read/compare use REST; write ops create branches, commits,
merge requests and merge them via API (push/pull equivalents).
"""

from __future__ import annotations

import base64
import json
import ssl
import urllib.error
import urllib.parse
import urllib.request

GITLAB = "https://gl.poissonsoft.com"
TIMEOUT = 28
LIMIT = 2 * 1024 * 1024
USER_AGENT = "poisson-services/1"
READ_SCOPE = "read_api read_repository"
WRITE_SCOPE = "api read_api read_repository write_repository"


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


def _request(url, method="GET", *, headers=None, body=None, form=None, raw=False):
    data = None
    req_headers = {"Accept": "application/json", "User-Agent": USER_AGENT}
    if form is not None:
        data = urllib.parse.urlencode(form, doseq=True).encode()
        req_headers["Content-Type"] = "application/x-www-form-urlencoded"
    elif body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req_headers["Content-Type"] = "application/json"
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, data=data, method=method, headers=req_headers)
    try:
        with _opener().open(req, timeout=TIMEOUT) as resp:
            payload = resp.read(LIMIT + 1)
            status = resp.status
    except urllib.error.HTTPError as exc:
        detail = exc.read(400)
        raise QueryError(f"Request refused (HTTP {exc.code}).") from None
    except urllib.error.URLError:
        raise QueryError("Service query failed. Check account access and service availability.") from None
    if len(payload) > LIMIT:
        raise QueryError("Service response exceeded the size limit.")
    if raw:
        return status, payload
    if not payload:
        return status, None
    try:
        return status, json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise QueryError("Unexpected service response.") from None


def _identity_matches(username, candidate):
    return isinstance(candidate, str) and (
        candidate == username
        or (candidate.isascii() and username.isascii() and candidate.lower() == username.lower())
    )


def _encode_project(path):
    path = path.strip().strip("/")
    if not path or ".." in path.split("/"):
        raise QueryError("Invalid project path.")
    return urllib.parse.quote(path, safe="")


class GitLabClient:
    def __init__(self, username, password, *, write=False):
        self.username = username
        self.password = password
        self.scope = WRITE_SCOPE if write else READ_SCOPE
        self.token = None
        self.login_name = None

    def __enter__(self):
        self.login()
        return self

    def __exit__(self, exc_type, exc, tb):
        self.close()
        return False

    def login(self):
        _, data = _request(
            GITLAB + "/oauth/token",
            "POST",
            form={
                "grant_type": "password",
                "username": self.username,
                "password": self.password,
                "scope": self.scope,
            },
        )
        if not isinstance(data, dict):
            raise QueryError("GitLab login failed.")
        token = data.get("access_token")
        if not isinstance(token, str) or not token:
            raise QueryError("GitLab login did not return an access token.")
        self.token = token
        me = self.api("GET", "/api/v4/user")
        login = me.get("username") if isinstance(me, dict) else None
        if not _identity_matches(self.username, login):
            raise QueryError("The authenticated GitLab login does not match the requested account.")
        self.login_name = login
        return {"username": login, "id": me.get("id"), "name": me.get("name")}

    def close(self):
        if not self.token:
            return
        try:
            _request(GITLAB + "/oauth/revoke", "POST", form={"token": self.token})
        except Exception:
            pass
        self.token = None

    def api(self, method, path, *, params=None, body=None, form=None):
        if not self.token:
            raise QueryError("GitLab client is not authenticated.")
        url = GITLAB + path
        if params:
            clean = {k: v for k, v in params.items() if v is not None}
            url = f"{url}?{urllib.parse.urlencode(clean, doseq=True)}"
        _, data = _request(
            url,
            method,
            headers={"Authorization": "Bearer " + self.token},
            body=body,
            form=form,
        )
        return data

    def project_api(self, method, project_path, suffix="", *, params=None, body=None, form=None):
        return self.api(
            method,
            f"/api/v4/projects/{_encode_project(project_path)}{suffix}",
            params=params,
            body=body,
            form=form,
        )


def whoami(username, password):
    with GitLabClient(username, password) as gl:
        return {"ok": True, "gitlab": GITLAB, "username": gl.login_name}


def list_projects(username, password, query=None):
    with GitLabClient(username, password) as gl:
        params = {"membership": "true", "simple": "true", "per_page": 50, "order_by": "last_activity_at"}
        if query:
            params["search"] = query
        rows = gl.api("GET", "/api/v4/projects", params=params) or []
        if not isinstance(rows, list):
            raise QueryError("Unexpected GitLab projects response.")
        projects = []
        for p in rows[:50]:
            if not isinstance(p, dict):
                continue
            projects.append({
                "id": p.get("id"),
                "path_with_namespace": p.get("path_with_namespace"),
                "name": p.get("name"),
                "default_branch": p.get("default_branch"),
                "web_url": p.get("web_url"),
                "last_activity_at": p.get("last_activity_at"),
            })
        return {"ok": True, "count": len(projects), "projects": projects}


def get_project(username, password, project):
    with GitLabClient(username, password) as gl:
        p = gl.project_api("GET", project)
        if not isinstance(p, dict):
            raise QueryError("GitLab project not found.")
        return {
            "ok": True,
            "id": p.get("id"),
            "path_with_namespace": p.get("path_with_namespace"),
            "name": p.get("name"),
            "default_branch": p.get("default_branch"),
            "web_url": p.get("web_url"),
            "http_url_to_repo": p.get("http_url_to_repo"),
            "description": p.get("description"),
        }


def list_branches(username, password, project, query=None):
    with GitLabClient(username, password) as gl:
        params = {"per_page": 50}
        if query:
            params["search"] = query
        rows = gl.project_api("GET", project, "/repository/branches", params=params) or []
        if not isinstance(rows, list):
            raise QueryError("Unexpected GitLab branches response.")
        branches = []
        for b in rows[:50]:
            commit = b.get("commit") or {}
            branches.append({
                "name": b.get("name"),
                "protected": b.get("protected"),
                "default": b.get("default"),
                "commit": commit.get("id"),
                "title": commit.get("title"),
                "committed_date": commit.get("committed_date"),
            })
        return {"ok": True, "project": project, "count": len(branches), "branches": branches}


def get_branch(username, password, project, branch):
    with GitLabClient(username, password) as gl:
        b = gl.project_api(
            "GET",
            project,
            "/repository/branches/" + urllib.parse.quote(branch, safe=""),
        )
        if not isinstance(b, dict):
            raise QueryError("GitLab branch not found.")
        commit = b.get("commit") or {}
        return {
            "ok": True,
            "project": project,
            "name": b.get("name"),
            "protected": b.get("protected"),
            "commit": commit.get("id"),
            "title": commit.get("title"),
            "web_url": commit.get("web_url"),
            "committed_date": commit.get("committed_date"),
        }


def create_branch(username, password, project, branch, ref, confirm=False):
    payload = {"branch": branch, "ref": ref}
    if not confirm:
        return {"ok": True, "preview": True, "project": project, "payload": payload,
                "hint": "Set confirm=true after the requester approves creating this branch."}
    with GitLabClient(username, password, write=True) as gl:
        b = gl.project_api("POST", project, "/repository/branches", body=payload)
        commit = (b or {}).get("commit") or {}
        return {
            "ok": True, "preview": False, "project": project,
            "name": (b or {}).get("name"), "commit": commit.get("id"),
        }


def list_commits(username, password, project, ref=None, query=None):
    with GitLabClient(username, password) as gl:
        params = {"per_page": 20}
        if ref:
            params["ref_name"] = ref
        if query:
            params["query"] = query
        rows = gl.project_api("GET", project, "/repository/commits", params=params) or []
        if not isinstance(rows, list):
            raise QueryError("Unexpected GitLab commits response.")
        commits = [{
            "id": c.get("id"),
            "short_id": c.get("short_id"),
            "title": c.get("title"),
            "author_name": c.get("author_name"),
            "authored_date": c.get("authored_date"),
            "web_url": c.get("web_url"),
        } for c in rows[:20] if isinstance(c, dict)]
        return {"ok": True, "project": project, "ref": ref, "count": len(commits), "commits": commits}


def get_commit(username, password, project, sha):
    with GitLabClient(username, password) as gl:
        c = gl.project_api("GET", project, "/repository/commits/" + sha)
        if not isinstance(c, dict):
            raise QueryError("GitLab commit not found.")
        return {
            "ok": True,
            "project": project,
            "id": c.get("id"),
            "title": c.get("title"),
            "message": c.get("message"),
            "author_name": c.get("author_name"),
            "authored_date": c.get("authored_date"),
            "web_url": c.get("web_url"),
            "parent_ids": c.get("parent_ids"),
            "stats": c.get("stats"),
        }


def compare(username, password, project, source, target):
    """Compare target...source (what would be merged from source into target)."""
    with GitLabClient(username, password) as gl:
        data = gl.project_api(
            "GET",
            project,
            "/repository/compare",
            params={"from": target, "to": source, "straight": "false"},
        )
        if not isinstance(data, dict):
            raise QueryError("GitLab compare failed.")
        commits = data.get("commits") or []
        diffs = data.get("diffs") or []
        return {
            "ok": True,
            "project": project,
            "from": target,
            "to": source,
            "commit_count": len(commits) if isinstance(commits, list) else 0,
            "commits": [
                {"id": c.get("id"), "title": c.get("title"), "author_name": c.get("author_name")}
                for c in (commits[:20] if isinstance(commits, list) else [])
                if isinstance(c, dict)
            ],
            "diff_count": len(diffs) if isinstance(diffs, list) else 0,
            "files": [
                {"old_path": d.get("old_path"), "new_path": d.get("new_path"),
                 "new_file": d.get("new_file"), "deleted_file": d.get("deleted_file"),
                 "renamed_file": d.get("renamed_file")}
                for d in (diffs[:100] if isinstance(diffs, list) else [])
                if isinstance(d, dict)
            ],
        }


def repository_tree(username, password, project, ref=None, path=None):
    with GitLabClient(username, password) as gl:
        params = {"per_page": 100, "recursive": "false"}
        if ref:
            params["ref"] = ref
        if path:
            params["path"] = path
        rows = gl.project_api("GET", project, "/repository/tree", params=params) or []
        if not isinstance(rows, list):
            raise QueryError("Unexpected GitLab tree response.")
        entries = [{
            "id": e.get("id"), "name": e.get("name"), "type": e.get("type"), "path": e.get("path"),
        } for e in rows[:100] if isinstance(e, dict)]
        return {"ok": True, "project": project, "ref": ref, "path": path or "", "count": len(entries), "entries": entries}


def get_file(username, password, project, file_path, ref=None):
    with GitLabClient(username, password) as gl:
        params = {}
        if ref:
            params["ref"] = ref
        data = gl.project_api(
            "GET",
            project,
            "/repository/files/" + urllib.parse.quote(file_path, safe=""),
            params=params,
        )
        if not isinstance(data, dict):
            raise QueryError("GitLab file not found.")
        content = data.get("content") or ""
        encoding = data.get("encoding")
        text = None
        if encoding == "base64" and isinstance(content, str):
            try:
                raw = base64.b64decode(content)
                if len(raw) > 200_000:
                    text = None
                else:
                    text = raw.decode("utf-8")
            except Exception:
                text = None
        out = {
            "ok": True,
            "project": project,
            "file_path": data.get("file_path") or file_path,
            "ref": ref or data.get("ref"),
            "blob_id": data.get("blob_id"),
            "commit_id": data.get("commit_id"),
            "size": data.get("size"),
            "encoding": encoding,
        }
        if text is not None:
            out["content"] = text if len(text) <= 80_000 else text[:80_000]
            out["truncated"] = len(text) > 80_000
        else:
            out["content"] = None
            out["note"] = "Binary or oversized file; content omitted."
        return out


def list_merge_requests(username, password, project=None, state="opened", query=None):
    with GitLabClient(username, password) as gl:
        params = {"state": state or "opened", "per_page": 20, "order_by": "updated_at"}
        if query:
            params["search"] = query
        if project:
            rows = gl.project_api("GET", project, "/merge_requests", params=params) or []
        else:
            params["scope"] = "assigned_to_me"
            rows = gl.api("GET", "/api/v4/merge_requests", params=params) or []
        if not isinstance(rows, list):
            raise QueryError("Unexpected GitLab merge request response.")
        items = []
        for mr in rows[:20]:
            if not isinstance(mr, dict):
                continue
            items.append({
                "iid": mr.get("iid"),
                "id": mr.get("id"),
                "title": mr.get("title"),
                "state": mr.get("state"),
                "source_branch": mr.get("source_branch"),
                "target_branch": mr.get("target_branch"),
                "author": ((mr.get("author") or {}).get("username")),
                "web_url": mr.get("web_url"),
                "project_id": mr.get("project_id"),
                "merge_status": mr.get("merge_status"),
                "updated_at": mr.get("updated_at"),
            })
        return {"ok": True, "count": len(items), "merge_requests": items, "project": project, "state": state}


def get_merge_request(username, password, project, iid):
    with GitLabClient(username, password) as gl:
        mr = gl.project_api("GET", project, f"/merge_requests/{int(iid)}")
        if not isinstance(mr, dict):
            raise QueryError("GitLab merge request not found.")
        return {
            "ok": True,
            "project": project,
            "iid": mr.get("iid"),
            "title": mr.get("title"),
            "description": mr.get("description"),
            "state": mr.get("state"),
            "source_branch": mr.get("source_branch"),
            "target_branch": mr.get("target_branch"),
            "author": ((mr.get("author") or {}).get("username")),
            "web_url": mr.get("web_url"),
            "merge_status": mr.get("merge_status"),
            "has_conflicts": mr.get("has_conflicts"),
            "sha": mr.get("sha"),
            "merge_commit_sha": mr.get("merge_commit_sha"),
        }


def create_merge_request(username, password, project, source_branch, target_branch, title,
                         description="", confirm=False):
    payload = {
        "source_branch": source_branch,
        "target_branch": target_branch,
        "title": title,
        "description": description or "",
        "remove_source_branch": False,
    }
    if not confirm:
        return {"ok": True, "preview": True, "project": project, "payload": payload,
                "hint": "Set confirm=true after the requester approves creating this merge request."}
    with GitLabClient(username, password, write=True) as gl:
        mr = gl.project_api("POST", project, "/merge_requests", body=payload)
        if not isinstance(mr, dict) or not mr.get("iid"):
            raise QueryError("GitLab did not create the merge request.")
        return {
            "ok": True, "preview": False, "project": project,
            "iid": mr.get("iid"), "web_url": mr.get("web_url"),
            "state": mr.get("state"), "merge_status": mr.get("merge_status"),
        }


def merge_merge_request(username, password, project, iid, confirm=False):
    payload = {"should_remove_source_branch": False, "merge_when_pipeline_succeeds": False}
    if not confirm:
        return {"ok": True, "preview": True, "project": project, "iid": int(iid), "payload": payload,
                "hint": "Set confirm=true after the requester approves merging this request."}
    with GitLabClient(username, password, write=True) as gl:
        mr = gl.project_api("PUT", project, f"/merge_requests/{int(iid)}/merge", body=payload)
        if not isinstance(mr, dict):
            raise QueryError("GitLab merge failed.")
        return {
            "ok": True, "preview": False, "project": project,
            "iid": mr.get("iid"), "state": mr.get("state"),
            "merge_commit_sha": mr.get("merge_commit_sha"), "web_url": mr.get("web_url"),
        }


def create_commit(username, password, project, branch, commit_message, actions_json, confirm=False):
    """Push-equivalent: create a commit with file actions on a branch via Commits API.

    actions_json is a JSON array string:
      [{"action":"create|update|delete","file_path":"a.txt","content":"..."}]
    """
    try:
        actions = json.loads(actions_json)
    except (TypeError, ValueError, RecursionError):
        raise QueryError("actions must be a JSON array string.") from None
    if not isinstance(actions, list) or not actions or len(actions) > 20:
        raise QueryError("Provide 1-20 commit actions.")
    clean = []
    for item in actions:
        if not isinstance(item, dict):
            raise QueryError("Invalid commit action.")
        action = item.get("action")
        file_path = item.get("file_path")
        if action not in ("create", "update", "delete", "move") or not isinstance(file_path, str) or not file_path:
            raise QueryError("Invalid commit action fields.")
        entry = {"action": action, "file_path": file_path}
        if action != "delete":
            content = item.get("content")
            if not isinstance(content, str):
                raise QueryError("create/update actions require content.")
            if len(content.encode("utf-8")) > 200_000:
                raise QueryError("File content exceeds size limit.")
            entry["content"] = content
        if action == "move":
            previous = item.get("previous_path")
            if not isinstance(previous, str) or not previous:
                raise QueryError("move action requires previous_path.")
            entry["previous_path"] = previous
        clean.append(entry)
    payload = {"branch": branch, "commit_message": commit_message, "actions": clean}
    if not confirm:
        preview_actions = [{"action": a["action"], "file_path": a["file_path"]} for a in clean]
        return {
            "ok": True, "preview": True, "project": project,
            "payload": {"branch": branch, "commit_message": commit_message, "actions": preview_actions},
            "hint": "Set confirm=true after the requester approves this commit/push.",
        }
    with GitLabClient(username, password, write=True) as gl:
        c = gl.project_api("POST", project, "/repository/commits", body=payload)
        if not isinstance(c, dict) or not c.get("id"):
            raise QueryError("GitLab commit/push failed.")
        return {
            "ok": True, "preview": False, "project": project,
            "id": c.get("id"), "title": c.get("title"), "web_url": c.get("web_url"),
            "branch": branch,
        }
