"""Search Confluence page titles using the requesting domain account (Python 3)."""

import argparse
import base64
import http.client
import json
import re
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


SYNC_PAGE_LIMIT = 1000
SYNC_PAGE_BATCH = 100
SYNC_SPACE_LIMIT = 500
SYNC_SPACE_BATCH = 100
SYNC_ATTACHMENT_LIMIT = 1024 * 1024
SYNC_ATTACHMENT_MAX = 200
_ID = re.compile(r'^[0-9]{1,20}$')
_SPACE = re.compile(r'^[A-Za-z0-9_.:-]{1,200}$')


def _numeric(value, label):
    if type(value) is not str or _ID.fullmatch(value) is None:
        raise QueryError(f'Expected a numeric Confluence {label}.')
    return value


def _identity(get, username):
    user = get('/rest/api/user/current')
    login = user.get('username')
    if not _account_matches(username, user):
        raise QueryError('The authenticated Confluence login does not match the requested account.')
    return login


def get_bytes(connection, headers, path, limit):
    """Read a download endpoint with a hard byte cap."""
    connection.request('GET', path, headers=headers)
    with connection.getresponse() as response:
        if response.status != 200:  # http.client never follows redirects.
            raise QueryError(f'Request refused (HTTP {response.status}).')
        declared = response.getheader('Content-Length')
        if type(declared) is str and declared.isdigit() and int(declared) > limit:
            raise QueryError('Attachment exceeds the size limit.')
        content_type = response.getheader('Content-Type') or 'application/octet-stream'
        body = response.read(limit + 1)
    if len(body) > limit:
        raise QueryError('Attachment exceeds the size limit.')
    return body, content_type


def list_pages(get, username, space_key=None, root_page_id=None):
    """List the pages of one space or one page subtree, newest first, with the
    parent page each descends from."""
    login = _identity(get, username)
    clauses = ['type = page']
    root = None
    if root_page_id not in (None, ''):
        root = _numeric(root_page_id, 'page ID')
        clauses.append(f'(id = {root} OR ancestor = {root})')
    elif space_key not in (None, ''):
        if type(space_key) is not str or _SPACE.fullmatch(space_key) is None:
            raise QueryError('Invalid Confluence space key.')
        clauses.append(f'space = "{space_key}"')
    else:
        raise QueryError('Provide a space key or a root page ID to sync.')
    cql = ' AND '.join(clauses) + ' ORDER BY created ASC'
    pages = []
    start = 0
    while len(pages) < SYNC_PAGE_LIMIT:
        params = urlencode({'cql': cql, 'limit': SYNC_PAGE_BATCH, 'start': start, 'expand': 'version,ancestors'})
        results = get('/rest/api/content/search?' + params).get('results')
        if not isinstance(results, list):
            raise QueryError('Missing page search results.')
        for item in results:
            if not isinstance(item, dict):
                raise QueryError('Unexpected page fields.')
            page_id, title = item.get('id'), item.get('title')
            if not isinstance(page_id, str) or _ID.fullmatch(page_id) is None or not isinstance(title, str):
                raise QueryError('Unexpected page fields.')
            parent = ''
            ancestors = item.get('ancestors')
            if isinstance(ancestors, list) and ancestors:
                nearest = ancestors[-1]
                if isinstance(nearest, dict) and isinstance(nearest.get('id'), str) and _ID.fullmatch(nearest['id']):
                    parent = nearest['id']
            if root is not None and page_id == root:
                parent = ''
            version = item.get('version') if isinstance(item.get('version'), dict) else {}
            pages.append({'id': page_id, 'title': title[:300], 'parent_id': parent,
                          'version': version.get('number') if type(version.get('number')) is int else None,
                          'updated_at': version.get('when') if isinstance(version.get('when'), str) else ''})
        if len(results) < SYNC_PAGE_BATCH:
            break
        start += len(results)
    return {'username': login, 'pages': pages}


def list_spaces(get, username):
    """List the global spaces the account can read, for the sync space picker."""
    login = _identity(get, username)
    spaces = []
    start = 0
    while len(spaces) < SYNC_SPACE_LIMIT:
        params = urlencode({'limit': SYNC_SPACE_BATCH, 'start': start, 'type': 'global'})
        rows = get('/rest/api/space?' + params).get('results')
        if not isinstance(rows, list):
            raise QueryError('Missing Confluence space list.')
        for item in rows:
            if not isinstance(item, dict):
                continue
            key, name = item.get('key'), item.get('name')
            if type(key) is not str or _SPACE.fullmatch(key) is None or not isinstance(name, str):
                raise QueryError('Unexpected Confluence space fields.')
            spaces.append({'key': key, 'name': name[:200]})
        if len(rows) < SYNC_SPACE_BATCH:
            break
        start += len(rows)
    return {'username': login, 'spaces': spaces}


def read_page(get, username, page_id):
    """Read one page's storage body and its attachment list."""
    login = _identity(get, username)
    page_id = _numeric(page_id, 'page ID')
    page = get(f'/rest/api/content/{page_id}?expand=body.storage,version')
    if page.get('type') != 'page' or page.get('id') != page_id or not isinstance(page.get('title'), str):
        raise QueryError('Unexpected page identity or title.')
    body = page.get('body')
    storage = body.get('storage') if isinstance(body, dict) else None
    if not isinstance(storage, dict) or not isinstance(storage.get('value'), str):
        raise QueryError('Missing page storage body.')
    version = page.get('version') if isinstance(page.get('version'), dict) else {}
    attachments = []
    start = 0
    while len(attachments) < SYNC_ATTACHMENT_MAX:
        params = urlencode({'limit': 100, 'start': start, 'expand': 'metadata,extensions'})
        rows = get(f'/rest/api/content/{page_id}/child/attachment?' + params).get('results')
        if not isinstance(rows, list):
            break
        for row in rows:
            if not isinstance(row, dict):
                continue
            attachment_id, filename = row.get('id'), row.get('title')
            if not isinstance(attachment_id, str) or _ID.fullmatch(attachment_id) is None or not isinstance(filename, str):
                continue
            metadata = row.get('metadata') if isinstance(row.get('metadata'), dict) else {}
            extensions = row.get('extensions') if isinstance(row.get('extensions'), dict) else {}
            attachments.append({'id': attachment_id, 'filename': filename[:255],
                                'content_type': metadata.get('mediaType') if isinstance(metadata.get('mediaType'), str) else '',
                                'size_bytes': extensions.get('fileSize') if type(extensions.get('fileSize')) is int else None})
        if len(rows) < 100:
            break
        start += len(rows)
    return {'username': login, 'page': {'id': page_id, 'title': page['title'][:300],
                                        'updated_at': version.get('when') if isinstance(version.get('when'), str) else '',
                                        'version': version.get('number') if type(version.get('number')) is int else None,
                                        'storage': storage['value'], 'attachments': attachments}}


def read_attachment(get, fetch, username, attachment_id):
    """Download one attachment as base64, bounded by SYNC_ATTACHMENT_LIMIT."""
    login = _identity(get, username)
    attachment_id = _numeric(attachment_id, 'attachment ID')
    meta = get(f'/rest/api/content/{attachment_id}?expand=metadata')
    filename = meta.get('title') if isinstance(meta.get('title'), str) and meta.get('title') else attachment_id
    data, content_type = fetch(f'/rest/api/content/{attachment_id}/download')
    return {'username': login, 'filename': filename[:255], 'content_type': content_type,
            'content_base64': base64.b64encode(data).decode('ascii')}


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
