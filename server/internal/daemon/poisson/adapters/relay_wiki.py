"""Optional, site-installed ONES Wiki capabilities for the relay adapter."""
import base64
import binascii
from functools import lru_cache
from importlib.metadata import PackageNotFoundError, version
import re

import query_tools
from adapters import ones_wiki

UPLOAD_LIMIT = 512 * 1024
ENCODED_LIMIT = 4 * ((UPLOAD_LIMIT + 2) // 3)
NEW_TOOLS = {'wiki_read_page_tree', 'wiki_move_page', 'wiki_upload_file', 'wiki_resume_upload'}
PLACEMENTS = ['append', 'before', 'after', 'replace']
NATIVE_REV = {'type': 'string', 'pattern': '^[0-9a-f]{32}$'}
REVISION = {'type': 'string', 'pattern': '^(?:[0-9a-f]{32}|[0-9a-f]{64})$'}
ID = query_tools._ID
BOOL = {'type': 'boolean'}
UPLOAD_FIELDS = {'block_id': ID, 'image_index': {'type': 'integer', 'minimum': 0},
                 'card_config': {'type': 'object'}, 'base_revision': NATIVE_REV}


@lru_cache(maxsize=1)
def extension():
    # The bridge uses the pinned service/journal interfaces, including upload intents.
    try:
        if version('ones-mcp-plus') == '0.5.0':
            from adapters import relay_wiki_native
            return relay_wiki_native
    except (PackageNotFoundError, ImportError):
        pass
    return None


def _enum(values):
    return {'type': 'string', 'enum': values}


def tools(basic):
    if extension() is not None:
        for tool in basic:
            name = tool['name']
            fields = tool['inputSchema']['properties']
            if name == 'wiki_read_page':
                fields['native'] = {**BOOL, 'description': 'Read native blocks and snapshot for native operations and uploads.'}
            if name in {'wiki_edit_page', 'wiki_preview_edit'}:
                fields['base_revision'] = REVISION
                fields['operations'] = {'type': 'array', 'maxItems': 64, 'items': {'type': 'object'},
                                        'description': 'Simple edits or native op objects from wiki_tool_info. Use native=true when reading before a native edit.'}
            if name == 'wiki_operation_status':
                fields['team'] = query_tools._TEAM
                tool['description'] = 'Check a create, edit, upload, resume or move by request_id. Use after an interrupted write.'
    native = extension() is not None
    revision = NATIVE_REV if native else {'type': 'string', 'pattern': '^[0-9a-f]{64}$'}
    upload_fields = {**UPLOAD_FIELDS, 'base_revision': revision}
    specs = [
        ('wiki_read_page_tree', 'Read ordered children and tree_revision using the caller’s web session.',
         {'space_id': ID, 'parent_page_id': ID, 'recursive': BOOL}, ['space_id'], True),
        ('wiki_move_page', 'Move a page within its space using tree_revision. Empty parent_page_id selects the root.',
         {'page_id': ID, 'request_id': ID, 'tree_revision': revision, 'parent_page_id': {**ID, 'minLength': 0, 'pattern': '^[A-Za-z0-9_-]*$'},
          'position': _enum(['first', 'last', 'before', 'after']), 'reference_page_id': ID},
         ['page_id', 'request_id', 'tree_revision'], False),
        ('wiki_upload_file', 'Upload caller-provided bytes (512 KiB maximum). Body changes require a base_revision.',
         {**upload_fields, 'page_id': ID, 'request_id': ID, 'filename': {'type': 'string', 'minLength': 1, 'maxLength': 180},
          'content_base64': {'type': 'string', 'maxLength': ENCODED_LIMIT}, 'kind': _enum(['image', 'audio', 'video', 'attachment']),
          'placement': _enum([*PLACEMENTS, 'attachment_only'])}, ['page_id', 'request_id', 'filename', 'content_base64', 'kind'], False),
        ('wiki_resume_upload', 'Reuse a confirmed upload on its original page using a new request_id and base_revision.',
         {**upload_fields, 'source_request_id': ID, 'request_id': ID, 'placement': _enum(PLACEMENTS)},
         ['source_request_id', 'request_id', 'base_revision'], False),
    ]
    return basic + [query_tools._tool(name, desc, {**fields, 'team': query_tools._TEAM}, required, read_only=read_only)
                    for name, desc, fields, required, read_only in specs]


def _validate(tool, args):
    schema = tool['inputSchema']
    fields = schema['properties']
    if type(args) is not dict or args.keys() - fields.keys() or not args.keys() >= set(schema['required']):
        raise query_tools.ToolInputError('Invalid wiki arguments. Check the tool schema.')
    types = {'string': str, 'array': list, 'object': dict, 'integer': int, 'boolean': bool}
    for key, value in args.items():
        field = fields[key]
        valid = type(value) is types[field['type']]
        if valid and isinstance(value, str):
            valid = (field.get('minLength', 0) <= len(value) <= field.get('maxLength', len(value))
                     and ('pattern' not in field or re.fullmatch(field['pattern'], value) is not None)
                     and ('enum' not in field or value in field['enum']))
        if key == 'operations' and valid:
            valid = len(value) <= field['maxItems'] and all(type(item) is dict for item in value)
        if key == 'image_index' and valid:
            valid = value >= 0
        if not valid:
            raise query_tools.ToolInputError(f'Invalid {key} argument. Check the tool schema.')


def upload_bytes(args):
    filename = args['filename']
    if (not filename.strip() or filename in ('.', '..') or not filename.isprintable()
            or any(c in filename for c in '/\\:\"')):
        raise query_tools.ToolInputError('Provide a plain display filename without path components.')
    try:
        data = base64.b64decode(args['content_base64'], validate=True)
    except (ValueError, binascii.Error):
        raise query_tools.ToolInputError('Invalid base64 upload content.') from None
    if len(data) > UPLOAD_LIMIT:
        raise query_tools.ToolInputError('Upload exceeds the 512 KiB relay quota.')
    return data


def _builtin(name, args, username, secret, pat=None):
    try:
        return ones_wiki.call(name, args, username, secret, pat)
    except ones_wiki.WikiError as exc:
        raise query_tools.ToolExecutionError(str(exc)) from None
    except ValueError as exc:
        raise query_tools.ToolInputError(str(exc)) from None


def call(tool, args, username, secret, pat=None):
    name = tool['name']
    if pat:
        # A personal access token cannot open the web session the native
        # extension needs, so every tool stays on the openapi path.
        if name in NEW_TOOLS:
            _validate(tool, args)
            if name != 'wiki_read_page_tree':
                raise query_tools.ToolInputError('A personal access token can read and sync the wiki only. Use a domain account to edit pages.')
            return _builtin(name, args, '', '', pat)
        return query_tools.call_tool(name, args, '', '', pat)
    native = extension()
    if native is None:
        _validate(tool, args)
        if name in NEW_TOOLS:
            return _builtin(name, args, username, secret)
        return query_tools.call_tool(name, args, username, secret)
    _validate(tool, args)
    if name == 'wiki_tool_info':
        info = query_tools.call_tool(name, args, username, secret)
        return {**info, 'native_version': '0.5.0', 'native_operations': native.operation_help(),
                'native_read': 'Set native=true for a native base_revision. Use op objects with that revision.',
                'movement': 'Same-space moves use the current member web login and a separate tree_revision.',
                'upload_limit_bytes': UPLOAD_LIMIT,
                'concurrency': 'Best-effort merge and read-back. On conflict, obtain user choice before reading a new baseline. After an uncertain write, query the same request_id.'}
    args = dict(args)
    native_read = args.pop('native', False)
    native_revision = len(args.get('base_revision', '')) == 32
    native_ops = any('op' in op for op in args.get('operations', []))
    if not (native_read or native_revision or native_ops or name in NEW_TOOLS or name == 'wiki_operation_status'):
        return query_tools.call_tool(name, args, username, secret)
    if native_ops and 'base_revision' in args and not native_revision:
        raise query_tools.ToolInputError('Native operations require the base_revision from a native read.')
    if (not isinstance(username, str) or not username or not username.isprintable() or username != username.strip()
            or ':' in username or not isinstance(secret, str) or not secret):
        raise query_tools.ToolInputError('Valid broker credentials are required.')
    data = upload_bytes(args) if name == 'wiki_upload_file' else None
    try:
        with ones_wiki.authenticated_member(username, secret) as identity:
            return native.call(identity, name, args, data)
    except ones_wiki.WikiError as exc:
        raise query_tools.ToolExecutionError(str(exc)) from None
    except Exception:
        raise query_tools.ToolExecutionError('Wiki operation failed. For a write, check the original request_id before retrying.') from None
