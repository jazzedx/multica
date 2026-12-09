"""Proxy to the official ONES MCP endpoint, signed in as the requesting domain account."""
from adapters import mcp_client, ones

MCP_URL = ones.SITE + '/mcp'


def _session(username, password):
    client = ones.Client()
    try:
        token = ones.login(client, username, password)
    except ones.QueryError as exc:
        raise mcp_client.UpstreamError(f'ONES sign-in failed: {exc}') from None
    return mcp_client.HTTPSession(MCP_URL, token).open()


def tools(username, password):
    session = _session(username, password)
    try:
        listed, cursor = [], None
        for _ in range(20):
            reply = session.request('tools/list', {'cursor': cursor} if cursor else {}, request_id=len(listed) + 1)
            result = reply.get('result') if isinstance(reply, dict) else None
            if not isinstance(result, dict) or not isinstance(result.get('tools'), list):
                raise mcp_client.UpstreamError('ONES MCP returned no tool list.')
            listed.extend(tool for tool in result['tools'] if isinstance(tool, dict) and isinstance(tool.get('name'), str))
            cursor = result.get('nextCursor')
            if not cursor:
                return listed
        return listed
    finally:
        session.close()


def call(name, arguments, username, password):
    """Return the upstream JSON-RPC result or error object for tools/call."""
    session = _session(username, password)
    try:
        reply = session.request('tools/call', {'name': name, 'arguments': arguments or {}})
        return reply
    finally:
        session.close()
