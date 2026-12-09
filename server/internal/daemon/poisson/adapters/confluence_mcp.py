"""Run mcp-atlassian once per request, signed in as the requesting domain account.

The company wiki is Confluence Data Center, which accepts the domain account
over Basic authentication; mcp-atlassian takes that password in
CONFLUENCE_API_TOKEN. uvx must be installed on the relay station.
"""
import shutil
import tempfile

from adapters import mcp_client
from adapters.confluence import HOST

PACKAGE = 'mcp-atlassian==0.24.1'
URL = 'https://' + HOST
# These read a file path on the relay station, which would let a remote caller
# publish the station's own files (including relay credentials) to the wiki.
STATION_FILE_TOOLS = frozenset({'confluence_upload_attachment', 'confluence_upload_attachments'})


def available():
    return mcp_client.find_program('uvx') is not None


def _session(username, password):
    uvx = mcp_client.find_program('uvx')
    if not uvx:
        raise mcp_client.UpstreamError('uvx is not installed on the relay station; install uv to enable the full Confluence toolset.')
    workdir = tempfile.mkdtemp(prefix='multica-confluence-')
    env = mcp_client.child_env({
        'CONFLUENCE_URL': URL, 'CONFLUENCE_USERNAME': username, 'CONFLUENCE_API_TOKEN': password,
        'CONFLUENCE_SSL_VERIFY': 'true', 'READ_ONLY_MODE': 'false', 'TRANSPORT': 'stdio', 'MCP_VERBOSE': 'false',
        'MCP_LOGGING_STDOUT': 'false', 'NO_COLOR': '1',
    })
    env['HOME'] = env.get('HOME') or workdir
    try:
        # A private empty working directory keeps mcp-atlassian from loading a stray .env file.
        session = mcp_client.StdioSession([uvx, '--quiet', PACKAGE], env, cwd=workdir).open()
    except Exception:
        shutil.rmtree(workdir, ignore_errors=True)
        raise
    session.workdir = workdir
    return session


def _close(session):
    session.close()
    shutil.rmtree(session.workdir, ignore_errors=True)


def tools(username, password):
    session = _session(username, password)
    try:
        reply = session.request('tools/list', {})
        result = reply.get('result') if isinstance(reply, dict) else None
        if not isinstance(result, dict) or not isinstance(result.get('tools'), list):
            raise mcp_client.UpstreamError('mcp-atlassian returned no tool list.')
        return [tool for tool in result['tools'] if isinstance(tool, dict) and str(tool.get('name', '')).startswith('confluence_')
                and tool.get('name') not in STATION_FILE_TOOLS]
    finally:
        _close(session)


def call(name, arguments, username, password):
    if name in STATION_FILE_TOOLS:
        return {'error': {'code': -32602, 'message': 'Uploading files from the relay station is not available.'}}
    session = _session(username, password)
    try:
        return session.request('tools/call', {'name': name, 'arguments': arguments or {}})
    finally:
        _close(session)
