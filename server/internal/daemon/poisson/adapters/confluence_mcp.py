"""Run mcp-atlassian once per request, signed in as the requesting domain account.

The company wiki is Confluence Data Center, which accepts the domain account
over Basic authentication; mcp-atlassian takes that password in
CONFLUENCE_API_TOKEN. uvx must be installed on the relay station.
"""
import base64
import binascii
import json
import shutil
import tempfile

from adapters import mcp_client
from adapters.confluence import HOST

PACKAGE = 'mcp-atlassian==0.24.1'
URL = 'https://' + HOST
# Reading a path on the relay station would let a remote caller publish the
# station's own files (including relay credentials) to the wiki, so the path
# argument is removed and only the base64 form of a single upload is offered.
STATION_FILE_TOOLS = frozenset({'confluence_upload_attachment', 'confluence_upload_attachments'})
BASE64_UPLOAD = 'confluence_upload_attachment'
MULTI_UPLOAD = 'confluence_upload_attachments'
# The relay accepts JSON-RPC requests of at most 1 MiB, and base64 adds a
# third, so one call may carry at most this much file data in total.
UPLOAD_LIMIT = 700 * 1024
ENCODED_LIMIT = 4 * ((UPLOAD_LIMIT + 2) // 3)
UPLOAD_LIMIT_TEXT = 'at most 700 KiB of file data in total per call'


def available():
    return mcp_client.find_program('uvx') is not None


def _session(username, password, pat=None):
    uvx = mcp_client.find_program('uvx')
    if not uvx:
        raise mcp_client.UpstreamError('uvx is not installed on the relay station; install uv to enable the full Confluence toolset.')
    workdir = tempfile.mkdtemp(prefix='multica-confluence-')
    auth = ({'CONFLUENCE_PERSONAL_TOKEN': pat} if pat
            else {'CONFLUENCE_USERNAME': username, 'CONFLUENCE_API_TOKEN': password})
    env = mcp_client.child_env({
        'CONFLUENCE_URL': URL, **auth,
        'CONFLUENCE_SSL_VERIFY': 'true', 'READ_ONLY_MODE': 'false', 'TRANSPORT': 'stdio', 'MCP_VERBOSE': 'false',
        'MCP_LOGGING_STDOUT': 'false', 'NO_COLOR': '1',
    })
    env['HOME'] = env.get('HOME') or workdir
    try:
        # A private empty working directory keeps mcp-atlassian from loading a stray .env file.
        # A pinned package already installed on the relay does not need an
        # index round trip. Only a cold cache needs the normal uvx resolver.
        for offline in (True, False):
            command = [uvx, '--quiet'] + (['--offline'] if offline else []) + [PACKAGE]
            session = mcp_client.StdioSession(command, env, cwd=workdir)
            try:
                session.open()
                break
            except mcp_client.UpstreamError:
                missing = session.proc.poll() not in (0, None)
                session.close()
                if not offline or not missing:
                    raise
    except Exception:
        shutil.rmtree(workdir, ignore_errors=True)
        raise
    session.workdir = workdir
    return session


def _close(session):
    session.close()
    shutil.rmtree(session.workdir, ignore_errors=True)


def _upload_schema(tool):
    """Drop the station-path argument, leaving the base64 form of an upload."""
    schema = tool.get('inputSchema') if isinstance(tool.get('inputSchema'), dict) else {}
    fields = schema.get('properties') if isinstance(schema.get('properties'), dict) else {}
    if 'file_path' not in fields:
        return None
    properties = {name: value for name, value in fields.items() if name != 'file_path'}
    required = [name for name in schema.get('required') or [] if name != 'file_path']
    description = str(tool.get('description') or '').split('\n\nProvide the file either')[0]
    return {**tool, 'description': f'{description}\n\nSend the file as content_base64 with a filename; {UPLOAD_LIMIT_TEXT}.',
            'inputSchema': {**schema, 'properties': properties, 'required': required}}


def _multi_upload_schema(tool):
    """Replace the station-path list with base64 files for a bulk upload."""
    schema = tool.get('inputSchema') if isinstance(tool.get('inputSchema'), dict) else {}
    fields = schema.get('properties') if isinstance(schema.get('properties'), dict) else {}
    if 'file_paths' not in fields:
        return None
    properties = {name: value for name, value in fields.items() if name != 'file_paths'}
    properties['files'] = {
        'type': 'array', 'minItems': 1,
        'description': f'Files to upload; each needs a plain filename and base64-encoded content, {UPLOAD_LIMIT_TEXT}.',
        'items': {'type': 'object', 'additionalProperties': False,
                  'properties': {'filename': {'type': 'string', 'minLength': 1, 'maxLength': 255},
                                 'content_base64': {'type': 'string', 'minLength': 1}},
                  'required': ['filename', 'content_base64']},
    }
    required = [name for name in schema.get('required') or [] if name != 'file_paths'] + ['files']
    description = ('Upload multiple attachments to Confluence content in a single operation. '
                   'Provide files as base64 content with filenames; new versions are created when a name already exists. '
                   f'Send {UPLOAD_LIMIT_TEXT}; split larger sets across several calls.')
    return {**tool, 'description': description,
            'inputSchema': {**schema, 'properties': properties, 'required': required}}


def tools(username, password, pat=None):
    session = _session(username, password, pat)
    try:
        listed = []
        for tool in mcp_client.listed_tools(session):
            if not isinstance(tool, dict) or not str(tool.get('name', '')).startswith('confluence_'):
                continue
            if tool.get('name') == BASE64_UPLOAD:
                # The single-file upload keeps its name and gains the base64
                # path arguments; the multi-file one is path-only, so it stays out.
                if (sanitized := _upload_schema(tool)) is not None:
                    listed.append(sanitized)
                continue
            if tool.get('name') == MULTI_UPLOAD:
                if (sanitized := _multi_upload_schema(tool)) is not None:
                    listed.append(sanitized)
                continue
            if tool.get('name') in STATION_FILE_TOOLS:
                continue
            listed.append(tool)
        return listed
    finally:
        _close(session)


def _upload_files(arguments):
    arguments = arguments if isinstance(arguments, dict) else {}
    if 'file_paths' in arguments:
        return None, 'Uploading files from the relay station is not available; send files with filename and content_base64.'
    content_id = arguments.get('content_id')
    files = arguments.get('files')
    if type(content_id) is not str or not content_id.strip():
        return None, 'Provide content_id.'
    if type(files) is not list or not files or len(files) > 20:
        return None, 'Provide one to twenty files.'
    items = []
    total = 0
    for entry in files:
        if (type(entry) is not dict or set(entry) - {'filename', 'content_base64'}
                or type(entry.get('filename')) is not str or not entry['filename'].strip()
                or type(entry.get('content_base64')) is not str or not entry['content_base64']):
            return None, 'Each file needs filename and content_base64.'
        filename = entry['filename']
        if filename in ('.', '..') or any(char in filename for char in '/\\:\0') or not filename.isprintable():
            return None, 'Each filename must be a plain display name without path components.'
        try:
            raw = base64.b64decode(entry['content_base64'], validate=True)
        except (ValueError, binascii.Error):
            return None, 'Invalid base64 upload content.'
        total += len(raw)
        if not raw or total > UPLOAD_LIMIT:
            return None, f'Each file needs at least 1 byte, and a call carries {UPLOAD_LIMIT_TEXT}; split larger uploads across calls.'
        items.append({'filename': filename, 'content_base64': entry['content_base64']})
    return {'content_id': content_id, 'files': items,
            'comment': arguments.get('comment'), 'minor_edit': arguments.get('minor_edit')}, None


def _multi_upload(session, upload):
    """Upload files already checked by _upload_files, one call per file."""
    results = []
    failed = []
    for item in upload['files']:
        params = {'content_id': upload['content_id'], 'filename': item['filename'],
                  'content_base64': item['content_base64']}
        if upload['comment'] is not None:
            params['comment'] = upload['comment']
        if upload['minor_edit'] is not None:
            params['minor_edit'] = upload['minor_edit']
        reply = session.request('tools/call', {'name': BASE64_UPLOAD, 'arguments': params})
        result = reply.get('result') if isinstance(reply, dict) else None
        if not isinstance(result, dict) or result.get('isError'):
            failed.append({'filename': item['filename'], 'error': 'Upload failed.'})
            continue
        text = ''
        for part in result.get('content') or []:
            if isinstance(part, dict) and type(part.get('text')) is str:
                text += part['text']
        results.append({'filename': item['filename'], 'result': text})
    payload = {'content_id': upload['content_id'], 'total': len(upload['files']),
               'uploaded': results, 'failed': failed}
    return {'result': {'content': [{'type': 'text', 'text': json.dumps(payload, ensure_ascii=False)}]}}


def call(name, arguments, username, password, pat=None):
    if name in STATION_FILE_TOOLS - {BASE64_UPLOAD, MULTI_UPLOAD}:
        return {'error': {'code': -32602, 'message': 'Uploading files from the relay station is not available.'}}
    if name == MULTI_UPLOAD:
        upload, problem = _upload_files(arguments)
        if problem:
            return {'error': {'code': -32602, 'message': problem}}
        session = _session(username, password, pat)
        try:
            return _multi_upload(session, upload)
        finally:
            _close(session)
    if name == BASE64_UPLOAD:
        arguments = {key: value for key, value in (arguments or {}).items() if value is not None}
        if 'file_path' in arguments:
            return {'error': {'code': -32602, 'message':
                              'Uploading files from the relay station is not available; send content_base64 and filename.'}}
        if not arguments.get('content_base64') or not arguments.get('filename'):
            return {'error': {'code': -32602, 'message': 'Provide content_base64 and filename.'}}
        content = arguments['content_base64']
        # Decoded size, without rejecting input mcp-atlassian would accept.
        if type(content) is str and len(content.rstrip('=')) * 3 // 4 > UPLOAD_LIMIT:
            return {'error': {'code': -32602, 'message': f'Send {UPLOAD_LIMIT_TEXT}.'}}
    session = _session(username, password, pat)
    try:
        return session.request('tools/call', {'name': name, 'arguments': arguments or {}})
    finally:
        _close(session)
