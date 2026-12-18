"""Proxy to the official ONES MCP endpoint, signed in as the requesting domain account."""
import hashlib
import json
import os
from contextlib import closing, contextmanager
import sqlite3
import stat

from adapters import mcp_client, ones, ones_wiki

MCP_URL = ones.SITE + '/mcp'
MAX_LISTED_TOOLS = 400
_DESCRIPTION_LIMIT = 2000
# ONES serves /mcp only to a token issued by 个人中心 → 已授权 MCP 客户端. The
# OAuth access token the web login returns is refused there with HTTP 401, so
# the station creates one MCP token per member and team and reuses it from the
# private directory. The scopes mirror the ones the ONES home page hands out.
TOKEN_NAME = 'multica-relay'
TOKEN_SCOPES = [
    'read:project:project', 'read:project:issue', 'read:project:issueField', 'read:project:issueType',
    'read:project:issueComment', 'read:project:workhour', 'read:project:role', 'read:project:member',
    'read:wiki:space', 'read:wiki:page', 'read:account:user', 'create:account:user',
    'create:project:project', 'create:project:issue', 'create:project:issueField', 'create:project:issueType',
    'create:project:issueComment', 'create:project:workhour', 'create:wiki:page', 'create:wiki:space',
    'update:project:project', 'update:project:role', 'update:project:member', 'update:project:issueType',
    'update:project:issue', 'update:project:issueComment', 'update:project:workhour',
    'read:testcase:library', 'read:testcase:testcase', 'create:testcase:library', 'create:testcase:testcase',
    'update:testcase:library', 'update:testcase:testcase',
]
TOKEN_EXPIRES_IN = 311040000


def _trim_listed_tool(tool):
    if type(tool) is not dict or type(tool.get('name')) is not str or not tool['name']:
        return None
    trimmed = {'name': tool['name']}
    description = tool.get('description')
    if type(description) is str and description:
        trimmed['description'] = description[:_DESCRIPTION_LIMIT]
    # Keep the schema and annotations so agents see argument names and hints.
    # The relay replaces oversized or invalid schemas, and fits the whole
    # reply into its 2 MiB stdout cap before tools are dropped.
    for key in ('inputSchema', 'annotations'):
        if type(tool.get(key)) is dict:
            trimmed[key] = tool[key]
    return trimmed


@contextmanager
def _store(org, member):
    """The member's private token database, next to the wiki state."""
    owner = hashlib.sha256(json.dumps([ones.SITE, org, member]).encode()).hexdigest()
    directory = ones_wiki._state_root().parent / 'ones-mcp' / owner
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    mode = directory.lstat()
    if not stat.S_ISDIR(mode.st_mode) or (os.name != 'nt' and (mode.st_uid != os.getuid() or mode.st_mode & 0o077)):
        raise mcp_client.UpstreamError('The private ONES token directory must belong to the relay account.')
    database = directory / 'state.sqlite'
    if os.name != 'nt':
        fd = os.open(database, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        os.close(fd)
    with closing(sqlite3.connect(database, timeout=20, isolation_level=None)) as store:
        store.execute('PRAGMA synchronous=FULL')
        store.execute('CREATE TABLE IF NOT EXISTS mcp_token (team TEXT PRIMARY KEY, token TEXT NOT NULL)')
        yield store


class VerificationRequired(mcp_client.UpstreamError):
    def __init__(self):
        super().__init__('ONES requires a CAPTCHA for this sign-in. Connect your personal ONES MCP token in the tool list.')


def _login(username, password):
    """Return the signed-in client and the member's first team."""
    client = ones.Client()
    try:
        bearer = ones.login(client, username, password)
        identity = client.request('/project/api/project/auth/token_info', bearer=bearer)
        member = ones.identifier(identity.get('user'), 'uuid')
        teams = [ones.identifier(team, 'uuid') for team in identity.get('teams') or []]
    except ones.CaptchaRequired:
        raise VerificationRequired() from None
    except ones.QueryError as exc:
        raise mcp_client.UpstreamError(f'ONES sign-in failed: {exc}') from None
    if not teams:
        raise mcp_client.UpstreamError('The ONES account has no accessible team.')
    return client, bearer, member, teams[0]


def _token(client, bearer, store, team, renew=False):
    """Reuse the member's MCP token, creating one when missing or refused."""
    if not renew:
        cached = store.execute('SELECT token FROM mcp_token WHERE team=?', (team,)).fetchone()
        if cached:
            return cached[0]
    path = f'/project/api/ones-project/team/{team}/copilot_setting/manual_token'
    try:
        reply = client.request(path, bearer=bearer, body={
            'client_id': TOKEN_NAME, 'scopes': TOKEN_SCOPES, 'team_uuid': team, 'expires_in': TOKEN_EXPIRES_IN})
    except ones.QueryError as exc:
        raise mcp_client.UpstreamError(f'ONES refused to issue an MCP token: {exc}') from None
    result = reply.get('result') if isinstance(reply.get('result'), dict) else {}
    data = reply.get('data') if isinstance(reply.get('data'), dict) else {}
    token = next((value.strip() for value in (result.get('token'), result.get('client_token'),
                                              reply.get('token'), reply.get('client_token'), data.get('token'))
                  if isinstance(value, str) and value.strip()), '')
    if not token:
        raise mcp_client.UpstreamError('ONES issued no MCP token value for this account.')
    store.execute('INSERT OR REPLACE INTO mcp_token (team, token) VALUES (?, ?)', (team, token))
    return token


def _session(username, password):
    client, bearer, member, team = _login(username, password)
    with _store(client.org_uuid, member) as store:
        for attempt in (0, 1):
            token = _token(client, bearer, store, team, renew=attempt == 1)
            try:
                return mcp_client.HTTPSession(MCP_URL, token).open()
            except mcp_client.Unauthorized:
                if attempt:
                    raise mcp_client.UpstreamError(
                        'ONES refused the MCP token for this account; check the 已授权 MCP 客户端 list.') from None


class PersonalSession(mcp_client.HTTPSession):
    """User-supplied MCP credentials only apply to the fixed official service."""

    def auth_headers(self):
        return {'X-ONES-MCP-Token': self.token}


def tools(username, password, pat=None):
    session = PersonalSession(MCP_URL, pat).open() if pat else _session(username, password)
    try:
        listed, cursor = [], None
        for _ in range(20):
            reply = session.request('tools/list', {'cursor': cursor} if cursor else {}, request_id=len(listed) + 1)
            result = reply.get('result') if isinstance(reply, dict) else None
            if not isinstance(result, dict) or not isinstance(result.get('tools'), list):
                raise mcp_client.UpstreamError('ONES MCP returned no tool list.')
            for tool in result['tools']:
                entry = _trim_listed_tool(tool)
                if entry is not None:
                    listed.append(entry)
                if len(listed) >= MAX_LISTED_TOOLS:
                    return listed
            cursor = result.get('nextCursor')
            if not cursor:
                return listed
        return listed
    finally:
        session.close()


def call(name, arguments, username, password, pat=None):
    """Return the upstream JSON-RPC result or error object for tools/call."""
    session = PersonalSession(MCP_URL, pat).open() if pat else _session(username, password)
    try:
        reply = session.request('tools/call', {'name': name, 'arguments': arguments or {}})
        return reply
    finally:
        session.close()