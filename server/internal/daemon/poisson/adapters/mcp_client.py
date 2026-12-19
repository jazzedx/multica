"""Minimal MCP clients for proxying one request to an upstream server.

Each call opens a fresh session (initialize, notifications/initialized, then
the request) because the relay runs one adapter process per request.
"""
import json
import os
import queue
import shutil
import ssl
import subprocess
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

PROTOCOL = '2025-06-18'
CLIENT = {'name': 'multica-relay', 'version': '1'}
RESPONSE_LIMIT = 4 * 1024 * 1024


class UpstreamError(Exception):
    """Safe for the model: never carries credentials or raw upstream bodies."""


def listed_tools(session, limit=400):
    """Read bounded, distinct tools without trusting a repeated cursor."""
    cursor = None
    cursors, names = set(), set()
    for page in range(20):
        reply = session.request('tools/list', {'cursor': cursor} if cursor else {}, request_id=page + 1)
        result = reply.get('result') if isinstance(reply, dict) else None
        if not isinstance(result, dict) or not isinstance(result.get('tools'), list):
            raise UpstreamError('The upstream MCP service returned no tool list.')
        for tool in result['tools']:
            name = tool.get('name') if isinstance(tool, dict) else None
            if not isinstance(name, str) or not name.strip() or name in names:
                continue
            if len(names) >= limit:
                raise UpstreamError('The upstream tool list exceeds the relay limit.')
            names.add(name)
            yield tool
        cursor = result.get('nextCursor')
        if cursor is None or cursor == '':
            return
        if not isinstance(cursor, str) or cursor in cursors or len(cursor) > 65536:
            raise UpstreamError('Invalid upstream tool list cursor.')
        cursors.add(cursor)
    raise UpstreamError('Too many upstream tool list pages.')


class Unauthorized(UpstreamError):
    pass


def _tls():
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_default_certs()
    return ctx


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _sse_messages(raw):
    data = []
    for line in raw.decode('utf-8', 'replace').splitlines():
        if line.startswith('data:'):
            data.append(line[5:].lstrip())
        elif not line.strip() and data:
            yield '\n'.join(data)
            data = []
    if data:
        yield '\n'.join(data)


def _pick(messages, request_id):
    for message in messages:
        try:
            value = json.loads(message)
        except ValueError:
            continue
        for item in value if isinstance(value, list) else [value]:
            if isinstance(item, dict) and item.get('id') == request_id and ('result' in item or 'error' in item):
                return item
    raise UpstreamError('The upstream MCP server returned no answer to the request.')


class HTTPSession:
    """Streamable HTTP transport with a bearer token."""

    def __init__(self, url, token, timeout=30):
        self.url, self.token, self.timeout = url, token, timeout
        self.session = None
        self.version = None
        self.opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), urllib.request.HTTPSHandler(context=_tls()), _NoRedirect())

    def auth_headers(self):
        return {'Authorization': 'Bearer ' + self.token}

    def _post(self, message):
        headers = {'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream',
                   **self.auth_headers()}
        if self.session:
            headers['Mcp-Session-Id'] = self.session
        if self.version:
            headers['MCP-Protocol-Version'] = self.version
        req = urllib.request.Request(self.url, data=json.dumps(message).encode(), headers=headers, method='POST')
        try:
            with self.opener.open(req, timeout=self.timeout) as reply:
                session = reply.headers.get('Mcp-Session-Id')
                if session and not self.session:
                    self.session = session
                media = (reply.headers.get('Content-Type') or '').split(';')[0].strip().lower()
                raw = reply.read(RESPONSE_LIMIT + 1)
        except urllib.error.HTTPError as exc:
            exc.close()
            if exc.code in (401, 403):
                raise Unauthorized(f'The upstream MCP server rejected the login (HTTP {exc.code}).') from None
            raise UpstreamError(f'The upstream MCP server returned HTTP {exc.code}.') from None
        except (OSError, urllib.error.URLError):
            raise UpstreamError('The upstream MCP server is unreachable from the relay station.') from None
        if len(raw) > RESPONSE_LIMIT:
            raise UpstreamError('The upstream MCP answer exceeds 4 MiB; narrow the request.')
        if 'id' not in message:
            return None
        return _pick(_sse_messages(raw) if media == 'text/event-stream' else [raw.decode('utf-8', 'replace')], message['id'])

    def open(self):
        reply = self._post({'jsonrpc': '2.0', 'id': 'init', 'method': 'initialize',
                            'params': {'protocolVersion': PROTOCOL, 'capabilities': {}, 'clientInfo': CLIENT}})
        if 'error' in reply:
            raise UpstreamError('The upstream MCP server refused to initialize.')
        self.version = (reply.get('result') or {}).get('protocolVersion') or PROTOCOL
        self._post({'jsonrpc': '2.0', 'method': 'notifications/initialized'})
        return self

    def request(self, method, params, request_id=1):
        return self._post({'jsonrpc': '2.0', 'id': request_id, 'method': method, 'params': params or {}})

    def close(self):
        if not self.session:
            return
        headers = {**self.auth_headers(), 'Mcp-Session-Id': self.session}
        try:
            self.opener.open(urllib.request.Request(self.url, headers=headers, method='DELETE'), timeout=5).close()
        except Exception:
            pass


class StdioSession:
    """Newline-delimited JSON-RPC over a child process's stdin/stdout."""

    # The server waits 90 seconds for the relay's answer; finish well before that.
    def __init__(self, argv, env, cwd=None, timeout=75):
        self.deadline = time.monotonic() + timeout
        try:
            self.proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                         stderr=subprocess.DEVNULL, env=env, cwd=cwd)
        except OSError:
            raise UpstreamError('Could not start the upstream MCP server on the relay station.') from None
        self.lines = queue.Queue()
        threading.Thread(target=self._pump, daemon=True).start()

    def _pump(self):
        total = 0
        try:
            for line in self.proc.stdout:
                total += len(line)
                if total > RESPONSE_LIMIT * 4:
                    break
                self.lines.put(line)
        finally:
            self.lines.put(None)

    def _send(self, message):
        try:
            self.proc.stdin.write(json.dumps(message).encode() + b'\n')
            self.proc.stdin.flush()
        except OSError:
            raise UpstreamError('The upstream MCP server exited early.') from None

    def _read(self, request_id):
        while True:
            remaining = self.deadline - time.monotonic()
            if remaining <= 0:
                raise UpstreamError('The upstream MCP server did not answer within 75 seconds; check that the relay station reaches the service.')
            try:
                line = self.lines.get(timeout=remaining)
            except queue.Empty:
                raise UpstreamError('The upstream MCP server did not answer within 75 seconds; check that the relay station reaches the service.') from None
            if line is None:
                raise UpstreamError('The upstream MCP server exited before answering. Check its login and installation on the relay station.')
            if len(line) > RESPONSE_LIMIT:
                raise UpstreamError('The upstream MCP answer exceeds 4 MiB; narrow the request.')
            try:
                value = json.loads(line)
            except ValueError:
                continue
            if isinstance(value, dict) and value.get('id') == request_id and ('result' in value or 'error' in value):
                return value

    def open(self):
        self._send({'jsonrpc': '2.0', 'id': 'init', 'method': 'initialize',
                    'params': {'protocolVersion': PROTOCOL, 'capabilities': {}, 'clientInfo': CLIENT}})
        if 'error' in self._read('init'):
            raise UpstreamError('The upstream MCP server refused to initialize.')
        self._send({'jsonrpc': '2.0', 'method': 'notifications/initialized'})
        return self

    def request(self, method, params, request_id=1):
        self._send({'jsonrpc': '2.0', 'id': request_id, 'method': method, 'params': params or {}})
        return self._read(request_id)

    def close(self):
        try:
            self.proc.stdin.close()
        except OSError:
            pass
        try:
            self.proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
        self.proc.stdout.close()


def child_env(extra):
    """Environment for an upstream child: the station's basics plus extra."""
    keep = ('PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT', 'APPDATA',
            'LOCALAPPDATA', 'USERPROFILE', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'SSL_CERT_FILE',
            'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy',
            'http_proxy', 'no_proxy', 'UV_CACHE_DIR', 'UV_TOOL_DIR', 'UV_PYTHON_INSTALL_DIR', 'UV_INDEX_URL',
            'UV_DEFAULT_INDEX', 'UV_EXTRA_INDEX_URL', 'PIP_INDEX_URL')
    env = {name: os.environ[name] for name in keep if name in os.environ}
    env.update(extra)
    return env


def find_program(name):
    found = shutil.which(name)
    if found:
        return found
    home = Path.home()
    for candidate in (home / '.local' / 'bin' / name, home / '.cargo' / 'bin' / name,
                      Path('/usr/local/bin') / name, home / '.local' / 'bin' / (name + '.exe')):
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return None
