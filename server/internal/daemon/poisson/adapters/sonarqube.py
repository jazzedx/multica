"""Query SonarQube projects using the requesting domain account (Python 3)."""

import argparse
import http.client
from http.cookiejar import CookieJar
import urllib.error
import urllib.request
import json
import ssl
import sys
from urllib.parse import urlencode


HOST = "sonar.poissonsoft.com"


class QueryError(Exception):
    pass


class Parser(argparse.ArgumentParser):
    def error(self, message):
        # argparse normally echoes unrecognized arguments, which may contain secrets.
        self.exit(2, "Invalid arguments. See --help.\n")


def read_credentials():
    if sys.stdin.isatty():
        raise QueryError("Use the private credential launcher to supply JSON on stdin.")
    raw = sys.stdin.buffer.read(65537)
    if len(raw) > 65536:
        raise QueryError("Credential input exceeds the size limit.")
    data = json.loads(raw.decode("utf-8-sig"))
    if not isinstance(data, dict) or set(data) != {"username", "password"}:
        raise QueryError("Expected username and password on stdin.")
    username, password = data["username"], data["password"]
    if not all(isinstance(value, str) and value for value in (username, password)):
        raise QueryError("Username and password must be nonempty strings.")
    if username != username.strip():
        raise QueryError("Invalid domain username.")
    return username, password


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch(opener, path, data=None):
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    request = urllib.request.Request(f"https://{HOST}{path}", data=data, headers=headers)
    try:
        with opener.open(request, timeout=20) as response:
            if response.status != 200:
                raise QueryError(f"Request refused (HTTP {response.status}).")
            body = response.read(2 * 1024 * 1024 + 1)
    except urllib.error.HTTPError as exc:
        exc.close()
        raise QueryError(f"Request refused (HTTP {exc.code}).") from None
    if len(body) > 2 * 1024 * 1024:
        raise QueryError("Response exceeds the size limit.")
    return body


def get_json(opener, path):
    result = json.loads(fetch(opener, path))
    if not isinstance(result, dict):
        raise QueryError("Unexpected service response.")
    return result


def _identity_matches(username, candidate):
    return isinstance(candidate, str) and candidate and (
        candidate == username
        or (candidate.isascii() and username.isascii() and candidate.lower() == username.lower())
    )


def _login_name(username):
    if "@" in username:
        return username.split("@", 1)[0]
    if "\\" in username:
        return username.rsplit("\\", 1)[-1]
    return username


def query_projects(get, username, keyword, detail=None):
    user = get("/api/users/current")
    login = user.get("login")
    # LDAP users often authenticate with sAMAccountName while SonarQube's
    # login is a distinct local id; externalIdentity keeps the directory name.
    if user.get("isLoggedIn") is not True or not isinstance(login, str) or not (
        _identity_matches(username, login) or _identity_matches(username, user.get("externalIdentity"))
    ):
        raise QueryError("The authenticated SonarQube login does not match the requested account.")
    if detail is not None:
        if not detail or not all(ch.isascii() and (ch.isalnum() or ch in "-_.:") for ch in detail):
            raise QueryError("Expected a SonarQube project key from the project list.")
        params = urlencode({"projectKey": detail})
        gate = get("/api/qualitygates/project_status?" + params).get("projectStatus")
        if not isinstance(gate, dict) or not isinstance(gate.get("status"), str):
            raise QueryError("Missing project quality gate status.")
        return {"username": login, "projectKey": detail, "qualityGate": gate}
    params = {"qualifiers": "TRK", "ps": 25}
    if keyword:
        params["q"] = keyword
    components = get("/api/components/search?" + urlencode(params)).get("components")
    if not isinstance(components, list):
        raise QueryError("Missing project search results.")
    projects = []
    for item in components:
        if not isinstance(item, dict) or not all(isinstance(item.get(k), str) for k in ("key", "name")):
            raise QueryError("Unexpected project fields.")
        projects.append({"key": item["key"], "name": item["name"]})
    return {"username": login, "projects": projects}


def self_test():
    from unittest import TestCase
    from unittest.mock import Mock
    from urllib.parse import parse_qs, urlsplit

    check = TestCase()
    get = Mock(side_effect=[{"isLoggedIn": True, "login": "demo"}, {"components": [{"key": "prj", "name": "Demo"}]}])
    keyword = '测试 & "demo"'
    check.assertEqual(query_projects(get, "DEMO", keyword), {"username": "demo", "projects": [{"key": "prj", "name": "Demo"}]})
    check.assertEqual(parse_qs(urlsplit(get.call_args[0][0]).query)["q"], [keyword])
    for user in ({"isLoggedIn": False, "login": "demo"}, {"isLoggedIn": True, "login": "other"}):
        get = Mock(return_value=user)
        with check.assertRaises(QueryError):
            query_projects(get, "demo", None)
        get.assert_called_once_with("/api/users/current")
    get = Mock(side_effect=[{"isLoggedIn": True, "login": "demo87010", "externalIdentity": "demo"},
                            {"components": [{"key": "prj", "name": "Demo"}]}])
    check.assertEqual(query_projects(get, "DEMO", None),
                      {"username": "demo87010", "projects": [{"key": "prj", "name": "Demo"}]})
    gate = {"status": "ERROR", "conditions": [{"metricKey": "coverage", "status": "ERROR"}]}
    get = Mock(side_effect=[{"isLoggedIn": True, "login": "demo"}, {"projectStatus": gate}])
    check.assertEqual(query_projects(get, "demo", None, "sample:app"),
                      {"username": "demo", "projectKey": "sample:app", "qualityGate": gate})
    check.assertEqual([c.args[0] for c in get.call_args_list],
                      ["/api/users/current", "/api/qualitygates/project_status?projectKey=sample%3Aapp"])
    test_login_flow(check)
    print("SonarQube offline checks passed.")


def test_login_flow(check):
    from email.message import Message
    from io import BytesIO
    from unittest.mock import patch
    from urllib.parse import parse_qs
    from urllib.response import addinfourl

    def response(status, payload=b"", cookie=None, location=None):
        headers = Message()
        if cookie:
            headers["Set-Cookie"] = cookie
        if location:
            headers["Location"] = location
        reply = addinfourl(BytesIO(payload), headers, "https://" + HOST, status)
        reply.msg = "fixture"
        return reply

    login_path = "/api/authentication/login"
    current_path = "/api/users/current"
    cookie = "session=offline; Secure; HttpOnly; Path=/"
    identity = b'{"isLoggedIn":true,"login":"demo"}'
    for detail, payload, endpoint in (
        (None, b'{"components":[]}', "/api/components/search?qualifiers=TRK&ps=25"),
        ("sample", b'{"projectStatus":{"status":"OK"}}', "/api/qualitygates/project_status?projectKey=sample"),
    ):
        replies = [response(200, cookie=cookie), response(200, identity), response(200, payload)]
        with patch.object(urllib.request.HTTPSHandler, "https_open", side_effect=replies) as send:
            run_query("demo", "offline & fixture", None, detail)
        requests = [c.args[0] for c in send.call_args_list]
        check.assertEqual([r.host for r in requests], [HOST] * 3)
        check.assertEqual([r.selector for r in requests], [login_path, current_path, endpoint])
        check.assertEqual([r.get_method() for r in requests], ["POST", "GET", "GET"])
        check.assertEqual(parse_qs(requests[0].data.decode()), {"login": ["demo"], "password": ["offline & fixture"]})
        check.assertEqual([r.get_header("Cookie") for r in requests], [None, "session=offline", "session=offline"])
        check.assertTrue(all(r.get_header("Authorization") is None for r in requests))
        check.assertTrue(all(r.data is None for r in requests[1:]))

    for replies in ([response(401)], [response(302, location="https://example.invalid/")],
                    [response(200)], [response(200, cookie=cookie), response(200, b'{"isLoggedIn":true,"login":"other"}')]):
        with patch.object(urllib.request.HTTPSHandler, "https_open", side_effect=replies) as send:
            with check.assertRaises(QueryError):
                run_query("demo", "fixture", None, None)
        check.assertEqual([c.args[0].selector for c in send.call_args_list], [login_path, current_path][:len(replies)])


def run_query(username, password, keyword, detail):
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs()
    cookies = CookieJar()
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}), urllib.request.HTTPSHandler(context=context),
        NoRedirect(), urllib.request.HTTPCookieProcessor(cookies),
    )
    try:
        form = urlencode({"login": _login_name(username), "password": password}).encode("ascii")
        fetch(opener, "/api/authentication/login", form)
        if not list(cookies):
            raise QueryError("SonarQube login returned no session cookie.")
        return query_projects(lambda path: get_json(opener, path), username, keyword, detail)
    finally:
        cookies.clear()


def main():
    parser = Parser(description=__doc__, allow_abbrev=False)
    options = parser.add_mutually_exclusive_group()
    options.add_argument("--query", help="project name or key keyword (first 25 results)")
    options.add_argument("--detail", metavar="PROJECT_KEY", help="read the project's default branch quality gate")
    options.add_argument("--self-test", action="store_true", help="run offline checks without credentials")
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return
    username, password = read_credentials()
    print(json.dumps(run_query(username, password, args.query, args.detail)))


if __name__ == "__main__":
    try:
        main()
    except QueryError as exc:
        sys.exit(str(exc))
    except (OSError, http.client.HTTPException, ValueError, RecursionError):
        sys.exit("Could not complete query. Check stdin JSON, service connectivity, TLS and the JSON response.")
