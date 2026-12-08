"""Search Confluence page titles using the requesting domain account (Python 3)."""

import argparse
import base64
import http.client
import json
import ssl
import sys
from urllib.parse import urlencode


HOST = "wiki.poissonsoft.com"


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
    if ":" in username or username != username.strip():
        raise QueryError("Invalid Basic authentication username.")
    return username, password


def get_json(connection, headers, path):
    connection.request("GET", path, headers=headers)
    with connection.getresponse() as response:
        if response.status != 200:  # http.client never follows redirects.
            raise QueryError(f"Request refused (HTTP {response.status}).")
        body = response.read(2 * 1024 * 1024 + 1)
    if len(body) > 2 * 1024 * 1024:
        raise QueryError("Response exceeds the size limit.")
    result = json.loads(body)
    if not isinstance(result, dict):
        raise QueryError("Unexpected service response.")
    return result


def _identity_matches(username, candidate):
    return isinstance(candidate, str) and candidate and (
        candidate == username
        or (candidate.isascii() and username.isascii() and candidate.lower() == username.lower())
    )


def _account_matches(username, user):
    if user.get("type") != "known":
        return False
    login = user.get("username")
    if _identity_matches(username, login):
        return True
    email = user.get("email")
    if isinstance(email, str) and email:
        if _identity_matches(username, email):
            return True
        local, _, domain = email.partition("@")
        if local and _identity_matches(username, local):
            return True
        if domain and username.endswith("@" + domain) and _identity_matches(local, username.split("@", 1)[0]):
            return True
    # Same domain password often authenticates while Confluence username is a shorter LDAP id.
    if isinstance(login, str) and isinstance(username, str) and login.isascii() and username.isascii():
        short, long = sorted((login.lower(), username.lower()), key=len)
        if len(short) >= 3 and long.startswith(short) and long != short:
            return True
    return False


def query_pages(get, username, keyword, detail=None):
    user = get("/rest/api/user/current")
    login = user.get("username")
    if not _account_matches(username, user):
        raise QueryError("The authenticated Confluence login does not match the requested account.")
    if detail is not None:
        if not detail.isascii() or not detail.isdigit():
            raise QueryError("Expected a numeric Confluence page ID from the page list.")
        page = get(f"/rest/api/content/{detail}?expand=body.storage")
        if page.get("type") != "page" or page.get("id") != detail or not isinstance(page.get("title"), str):
            raise QueryError("Unexpected page identity or title.")
        body = page.get("body")
        storage = body.get("storage") if isinstance(body, dict) else None
        if not isinstance(storage, dict) or not isinstance(storage.get("value"), str):
            raise QueryError("Missing page storage body.")
        return {"username": login, "page": {"id": detail, "title": page["title"], "storage": storage["value"]}}
    cql = "type = page"
    if keyword:
        escaped = keyword.replace("\\", "\\\\").replace('"', '\\"')
        cql += f' AND title ~ "{escaped}"'
    cql += " ORDER BY lastmodified DESC"
    params = urlencode({"cql": cql, "limit": 25})
    results = get("/rest/api/content/search?" + params).get("results")
    if not isinstance(results, list):
        raise QueryError("Missing page search results.")
    pages = []
    for item in results:
        if not isinstance(item, dict) or not all(isinstance(item.get(k), str) for k in ("id", "title")):
            raise QueryError("Unexpected page fields.")
        pages.append({"id": item["id"], "title": item["title"]})
    return {"username": login, "pages": pages}


def self_test():
    from unittest import TestCase
    from unittest.mock import Mock
    from urllib.parse import parse_qs, urlsplit

    check = TestCase()
    get = Mock(side_effect=[{"type": "known", "username": "demo"}, {"results": [{"id": "42", "title": "Demo"}]}])
    keyword = '测试 & "demo"\\'
    check.assertEqual(query_pages(get, "DEMO", keyword), {"username": "demo", "pages": [{"id": "42", "title": "Demo"}]})
    cql = parse_qs(urlsplit(get.call_args[0][0]).query)["cql"]
    check.assertEqual(cql, [r'type = page AND title ~ "测试 & \"demo\"\\" ORDER BY lastmodified DESC'])
    for user in ({"type": "anonymous", "username": "demo"}, {"type": "known", "username": "other"}):
        get = Mock(return_value=user)
        with check.assertRaises(QueryError):
            query_pages(get, "demo", None)
        get.assert_called_once_with("/rest/api/user/current")
    content = '<p>Read this page</p><a href="https://example.invalid/">reference</a>'
    page = {"id": "42", "type": "page", "title": "Demo", "body": {"storage": {"value": content}}}
    get = Mock(side_effect=[{"type": "known", "username": "demo"}, page])
    check.assertEqual(query_pages(get, "demo", None, "42"),
                      {"username": "demo", "page": {"id": "42", "title": "Demo", "storage": content}})
    check.assertEqual([c.args[0] for c in get.call_args_list],
                      ["/rest/api/user/current", "/rest/api/content/42?expand=body.storage"])
    get = Mock(return_value={"type": "known", "username": "demo"})
    with check.assertRaises(QueryError):
        query_pages(get, "demo", None, "https://example.invalid/")
    get.assert_called_once_with("/rest/api/user/current")
    print("Confluence offline checks passed.")


def main():
    parser = Parser(description=__doc__, allow_abbrev=False)
    options = parser.add_mutually_exclusive_group()
    options.add_argument("--query", help="page title keyword (first 25 results, most recently updated first)")
    options.add_argument("--detail", metavar="PAGE_ID", help="read the page body in Confluence storage format")
    options.add_argument("--self-test", action="store_true", help="run offline checks without credentials")
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return
    username, password = read_credentials()
    basic = base64.b64encode(f"{username}:{password}".encode("utf-8")).decode("ascii")
    headers = {"Authorization": "Basic " + basic, "Accept": "application/json"}
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs()
    connection = http.client.HTTPSConnection(HOST, timeout=20, context=context)
    try:
        result = query_pages(lambda path: get_json(connection, headers, path), username, args.query, args.detail)
    finally:
        connection.close()
    print(json.dumps(result))


if __name__ == "__main__":
    try:
        main()
    except QueryError as exc:
        sys.exit(str(exc))
    except (OSError, http.client.HTTPException, ValueError, RecursionError):
        sys.exit("Could not complete query. Check stdin JSON, service connectivity, TLS and the JSON response.")
