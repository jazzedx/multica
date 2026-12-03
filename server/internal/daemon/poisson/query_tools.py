"""Member-scoped read operations for the Multica daemon."""

import base64
from copy import deepcopy
import http.client
import re
import ssl

from adapters import confluence as _confluence, ones as _ones, sonarqube as _sonar


class ToolInputError(ValueError):
    """Unknown tool, invalid arguments or missing/invalid broker credentials."""


class ToolExecutionError(RuntimeError):
    """The requested read failed, including authentication or identity checks."""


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
_ID = {'type': 'string', 'pattern': r'^[A-Za-z0-9_-]+$', 'minLength': 1, 'maxLength': 128,
       'description': 'ONES identifier.'}
_TITLE = {'type': 'string', 'maxLength': 120, 'description': 'Page title.'}
_MARKDOWN = {'type': 'string', 'maxLength': 4000, 'description': 'Plain markdown paragraphs. Newlines separate blocks.'}
_REVISION = {'type': 'string', 'pattern': r'^[a-f0-9]{64}$', 'minLength': 64, 'maxLength': 64,
             'description': 'base_revision from wiki_read_page or wiki_preview_edit.'}
_OPS = {'type': 'array', 'maxItems': 8,
        'description': 'insert: {markdown}. edit: {block_id, old, new}. replace block: {block_id, markdown}.'}


def _tool(name, description, properties, required=(), read_only=True):
    return {'name': name, 'description': description,
            'inputSchema': {'type': 'object', 'properties': properties, 'required': list(required),
                            'additionalProperties': False},
            'annotations': {'readOnlyHint': read_only}}


_TOOLS = {tool['name']: tool for tool in (
    _tool('ones_search_tasks', 'List up to 20 visible ONES tasks by title or number.',
          {'query': _QUERY, 'mine': {'type': 'boolean', 'description': 'Only tasks assigned to the caller.'},
           'team': _TEAM}),
    _tool('confluence_search_pages', 'Search visible Confluence page titles, newest update first.', {'query': _QUERY}),
    _tool('confluence_get_page', 'Read a Confluence page and its storage-format body.', {'page_id': _PAGE}, ('page_id',)),
    _tool('sonarqube_search_projects', 'Search visible SonarQube projects by name or key.', {'query': _QUERY}),
    _tool('sonarqube_get_quality_gate', 'Read the default branch quality gate for a SonarQube project.',
          {'project_key': _PROJECT}, ('project_key',)),
    _tool('wiki_tool_info', 'Describe ONES wiki tools. Does not connect to ONES or return secrets.', {}),
    _tool('wiki_list_spaces', 'List ONES wiki spaces visible to the caller after domain login.', {'team': _TEAM}),
    _tool('wiki_read_page', 'Read an ONES wiki page outline and base_revision.',
          {'page_id': _ID, 'team': _TEAM, 'include_content': {'type': 'boolean', 'description': 'Include the Wiz document when it is small.'}},
          ('page_id',)),
    _tool('wiki_preview_edit', 'Preview an ONES wiki edit without saving.',
          {'page_id': _ID, 'team': _TEAM, 'title': _TITLE, 'base_revision': _REVISION, 'operations': _OPS},
          ('page_id', 'operations')),
    _tool('wiki_edit_page', 'Save an ONES wiki title or block edit and read it back. Requires base_revision.',
          {'page_id': _ID, 'team': _TEAM, 'request_id': _ID, 'base_revision': _REVISION, 'title': _TITLE, 'operations': _OPS},
          ('page_id', 'request_id', 'base_revision'), read_only=False),
    _tool('wiki_operation_status', 'Read the stored result of a previous wiki_edit_page or wiki_create_page request.',
          {'request_id': _ID}, ('request_id',)),
    _tool('wiki_create_page', 'Create an ONES collaboration page with the caller personal API key.',
          {'team': _TEAM, 'space_id': _ID, 'parent_page_id': _ID, 'title': _TITLE, 'markdown': _MARKDOWN, 'request_id': _ID},
          ('title',), read_only=False),
)}


def list_tools():
    """Return a fresh list of MCP tool descriptors, independent of broker identity."""
    return deepcopy(list(_TOOLS.values()))


def _validate_arguments(name, arguments):
    if type(name) is not str or name not in _TOOLS:
        raise ToolInputError('Unknown query tool.')
    if name.startswith('wiki_'):
        from adapters import ones_wiki
        try:
            ones_wiki.validate(name, arguments)
        except ValueError as exc:
            raise ToolInputError(str(exc)) from None
        return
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
    if name.startswith('wiki_'):
        from adapters import ones_wiki
        try:
            return ones_wiki.call(name, arguments, username, password)
        except ones_wiki.WikiError as exc:
            raise ToolExecutionError(str(exc)) from None
        except Exception:
            raise ToolExecutionError('ONES wiki operation failed. Check account access, the personal API key quota, and page permissions.') from None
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
