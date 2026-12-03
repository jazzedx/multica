"""Synchronous read operations for the shared-identity broker.

For MCP tools/list, return {"tools": list_tools()}. For tools/call, resolve the
verified caller's username and password in the broker, then pass both separately
from the JSON arguments. call_tool returns the packaged query's result dict.
ToolInputError and ToolExecutionError carry messages safe to send to the caller.
"""

import base64
from copy import deepcopy
import http.client
import importlib.util
from pathlib import Path
import re
import ssl


class ToolInputError(ValueError):
    """Unknown tool, invalid arguments or missing/invalid broker credentials."""


class ToolExecutionError(RuntimeError):
    """The requested read failed, including authentication or identity checks."""


def _load_packaged_query(skill):
    # These standalone scripts have the same basename. Resolve each relative
    # to this installation so calls cannot select code via cwd or sys.path.
    path = Path(__file__).resolve().parents[1] / 'skills-src' / skill / 'scripts' / 'query.py'
    spec = importlib.util.spec_from_file_location(f'vertex_{skill.replace("-", "_")}_query', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_ones = _load_packaged_query('ones-mcp')
_confluence = _load_packaged_query('confluence-mcp')
_sonar = _load_packaged_query('sonarqube-mcp')


def _confluence_query(username, password, keyword, page_id):
    # The packaged Confluence module's connection setup lives in its CLI main.
    # Keep Basic auth and the connection local to this invocation.
    token = base64.b64encode(f'{username}:{password}'.encode('utf-8')).decode('ascii')
    headers = {'Authorization': 'Basic ' + token, 'Accept': 'application/json'}
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs()
    connection = http.client.HTTPSConnection(_confluence.HOST, timeout=20, context=context)
    try:
        return _confluence.query_pages(lambda path: _confluence.get_json(connection, headers, path),
                                       username, keyword, page_id)
    finally:
        connection.close()


_QUERY = {'type': 'string', 'maxLength': 256,
          'pattern': r'^(?!.*//)[^\u0000-\u001f\u007f-\u009f\ud800-\udfff]*$',
          'description': 'Optional search text. Omit for the default list.'}
_TEAM = {'type': 'string', 'pattern': r'^[A-Za-z0-9_-]+$', 'minLength': 1, 'maxLength': 128,
         'description': 'Select a team UUID from the authenticated user’s memberships.'}
_PAGE = {'type': 'string', 'pattern': r'^[0-9]+$', 'minLength': 1, 'maxLength': 20,
         'description': 'Numeric Confluence page ID.'}
_PROJECT = {'type': 'string', 'pattern': r'^[A-Za-z0-9_.:-]+$', 'minLength': 1, 'maxLength': 400,
            'description': 'SonarQube project key.'}


def _tool(name, description, properties, required=()):
    return {'name': name, 'description': description,
            'inputSchema': {'type': 'object', 'properties': properties, 'required': list(required),
                            'additionalProperties': False},
            'annotations': {'readOnlyHint': True}}


_TOOLS = {tool['name']: tool for tool in (
    _tool('ones_search_tasks', 'List up to 20 visible ONES tasks by title or number.',
          {'query': _QUERY, 'mine': {'type': 'boolean', 'description': 'Only tasks assigned to the caller.'},
           'team': _TEAM}),
    _tool('confluence_search_pages', 'Search visible Confluence page titles, newest update first.', {'query': _QUERY}),
    _tool('confluence_get_page', 'Read a Confluence page and its storage-format body.', {'page_id': _PAGE}, ('page_id',)),
    _tool('sonarqube_search_projects', 'Search visible SonarQube projects by name or key.', {'query': _QUERY}),
    _tool('sonarqube_get_quality_gate', 'Read the default branch quality gate for a SonarQube project.',
          {'project_key': _PROJECT}, ('project_key',)),
)}


def list_tools():
    """Return a fresh list of MCP tool descriptors, independent of broker identity."""
    return deepcopy(list(_TOOLS.values()))


def _validate_arguments(name, arguments):
    if type(name) is not str or name not in _TOOLS:
        raise ToolInputError('Unknown query tool.')
    schema = _TOOLS[name]['inputSchema']
    properties = schema['properties']
    if (type(arguments) is not dict or arguments.keys() - properties.keys()
            or not arguments.keys() >= set(schema['required'])):
        raise ToolInputError('Invalid query arguments. Check the tool schema.')
    for key, value in arguments.items():
        field = properties[key]
        if field['type'] == 'boolean':
            valid = type(value) is bool
        else:
            valid = (type(value) is str and len(value) <= field['maxLength']
                     and re.fullmatch(field['pattern'], value) is not None)
        if not valid:
            # Only echo field names after matching against the trusted schema.
            raise ToolInputError(f'Invalid {key} argument. Check the tool schema.')


def call_tool(name, arguments, username, password):
    """Run a fixed service operation with the supplied identity and return a dict."""
    _validate_arguments(name, arguments)
    if (type(username) is not str or not username or username != username.strip()
            or ':' in username or not username.isprintable() or type(password) is not str or not password):
        raise ToolInputError('Valid broker credentials are required.')
    keyword = arguments.get('query')
    try:
        if name == 'ones_search_tasks':
            return _ones.run(username, password, keyword or '', arguments.get('mine', False), arguments.get('team'))
        if name in ('confluence_search_pages', 'confluence_get_page'):
            return _confluence_query(username, password, keyword, arguments.get('page_id'))
        return _sonar.run_query(username, password, keyword, arguments.get('project_key'))
    except Exception:
        # HTTP, TLS and parsing errors can contain private URLs, credentials,
        # account data or response bodies. Drop the original exception chain.
        pass
    raise ToolExecutionError('Service query failed. Check account access and service availability.')
