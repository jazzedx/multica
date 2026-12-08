"""Handle one site-configured MCP adapter request from the relay's private pipe."""
import contextlib
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import query_tools
from adapters import relay_wiki

TOOLS = {
    'ones': {'ones_search_tasks'},
    'ones-wiki': {'wiki_tool_info', 'wiki_list_spaces', 'wiki_read_page', 'wiki_create_page',
                  'wiki_preview_edit', 'wiki_edit_page', 'wiki_operation_status'},
    'confluence': {'confluence_search_pages', 'confluence_get_page'},
    'sonarqube': {'sonarqube_search_projects', 'sonarqube_get_quality_gate'},
}
VERSIONS = ('2025-06-18', '2025-03-26', '2024-11-05')


def adapter_tools(adapter):
    basic = [tool for tool in query_tools.list_tools() if tool['name'] in TOOLS[adapter]]
    return relay_wiki.tools(basic) if adapter == 'ones-wiki' else basic


def dispatch(envelope):
    if type(envelope) is not dict or set(envelope) != {'adapter', 'rpc', 'username', 'secret'}:
        raise ValueError('Invalid adapter envelope')
    adapter, rpc = envelope['adapter'], envelope['rpc']
    if adapter not in TOOLS or type(rpc) is not dict or rpc.get('jsonrpc') != '2.0':
        raise ValueError('Invalid adapter request')
    method = rpc.get('method')
    if 'id' not in rpc and method == 'notifications/initialized':
        return None
    reply = {'jsonrpc': '2.0', 'id': rpc.get('id')}
    params = rpc.get('params', {})
    if type(reply['id']) not in (str, int) or type(params) is not dict:
        return {**reply, 'error': {'code': -32600, 'message': 'Invalid request'}}
    if method == 'initialize':
        version = params.get('protocolVersion')
        result = {'protocolVersion': version if version in VERSIONS else VERSIONS[0],
                  'serverInfo': {'name': adapter, 'version': '1'}, 'capabilities': {'tools': {}}}
    elif method == 'tools/list':
        result = {'tools': adapter_tools(adapter)}
    elif method == 'tools/call':
        name = params.get('name')
        tool = next((entry for entry in adapter_tools(adapter) if entry['name'] == name), None)
        if tool is None:
            return {**reply, 'error': {'code': -32602, 'message': 'Unknown tool for this service'}}
        try:
            arguments = params.get('arguments', {})
            if adapter == 'ones-wiki':
                value = relay_wiki.call(tool, arguments, envelope['username'], envelope['secret'])
            else:
                value = query_tools.call_tool(name, arguments, envelope['username'], envelope['secret'])
            result = {'content': [{'type': 'text', 'text': json.dumps(value, ensure_ascii=False)}]}
        except (query_tools.ToolExecutionError, query_tools.ToolInputError) as exc:
            result = {'isError': True, 'content': [{'type': 'text', 'text': str(exc)}]}
    else:
        return {**reply, 'error': {'code': -32601, 'message': 'Method not found'}}
    return {**reply, 'result': result}


def main():
    try:
        limit = 1 << 20
        data = sys.stdin.buffer.read(limit + 1)
        if len(data) > limit:
            return 1
        with open(os.devnull, 'w') as quiet, contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            reply = dispatch(json.loads(data))
            encoded = json.dumps(reply, ensure_ascii=False, allow_nan=False).encode() if reply is not None else b''
        if len(encoded) > 2 << 20:
            return 1
        sys.stdout.buffer.write(encoded)
        return 0
    except Exception:
        return 1


if __name__ == '__main__':
    sys.exit(main())
