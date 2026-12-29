"""ONES wiki calls for ones-mcp-plus.

Domain login is not accepted by the wiki OpenAPI. After the same login used
for task search, keep one personal API key named multica-ones-mcp-plus and
call the wiki with that key. The key stays in the daemon private directory.
"""

import base64
import binascii
import hashlib
import json
import mimetypes
import os
from contextlib import closing, contextmanager
from pathlib import Path
import sqlite3
import stat
import re
import secrets
import urllib.error
import urllib.parse
import urllib.request

from adapters import ones


class WikiError(Exception):
    """Safe message for the model. Never include tokens, passwords, or response bodies."""


class WikiHTTPError(WikiError):
    def __init__(self, status):
        self.status = status
        super().__init__(f'ONES wiki HTTP {status}.')


_ID = re.compile(r'^[A-Za-z0-9_-]{1,128}$')
_REV = re.compile(r'^[a-f0-9]{64}$')
# ONES personal-key scopes use colon names such as read:wiki:page.
_SCOPE = re.compile(r'^[A-Za-z0-9_.:-]{1,160}$')
KEY_NAME = 'multica-ones-mcp-plus'
UPLOAD_LIMIT = 512 * 1024
ENCODED_LIMIT = 4 * ((UPLOAD_LIMIT + 2) // 3)
EXTENDED = {'wiki_read_page_tree', 'wiki_move_page', 'wiki_upload_file', 'wiki_resume_upload'}
_SPEC = {
    'wiki_tool_info': (set(), set()),
    'wiki_list_spaces': (set(), {'team'}),
    'wiki_read_page': ({'page_id'}, {'page_id', 'team', 'include_content'}),
    'wiki_preview_edit': ({'page_id', 'operations'}, {'page_id', 'team', 'operations', 'title', 'base_revision'}),
    'wiki_edit_page': ({'page_id', 'request_id', 'base_revision'},
                       {'page_id', 'team', 'request_id', 'base_revision', 'operations', 'title'}),
    'wiki_operation_status': ({'request_id'}, {'request_id'}),
    'wiki_create_page': ({'title', 'request_id'}, {'team', 'space_id', 'parent_page_id', 'title', 'markdown', 'request_id'}),
    'wiki_read_page_tree': ({'space_id'}, {'space_id', 'parent_page_id', 'recursive', 'team'}),
    'wiki_move_page': ({'page_id', 'request_id', 'tree_revision'},
                       {'page_id', 'request_id', 'tree_revision', 'parent_page_id', 'position',
                        'reference_page_id', 'team'}),
    'wiki_upload_file': ({'page_id', 'request_id', 'filename', 'content_base64', 'kind'},
                         {'page_id', 'request_id', 'filename', 'content_base64', 'kind', 'team',
                          'placement', 'block_id', 'image_index', 'card_config', 'base_revision'}),
    'wiki_resume_upload': ({'source_request_id', 'request_id', 'base_revision'},
                           {'source_request_id', 'request_id', 'base_revision', 'team',
                            'placement', 'block_id', 'image_index', 'card_config'}),
}


def validate(name, arguments):
    required, fields = _SPEC.get(name, (None, None))
    if required is None or type(arguments) is not dict or arguments.keys() - fields or not arguments.keys() >= required:
        raise ValueError('Invalid wiki arguments. Check the tool schema.')
    for key, value in arguments.items():
        if key in ('include_content', 'recursive'):
            if type(value) is not bool:
                raise ValueError(f'Invalid {key} argument. Check the tool schema.')
        elif key == 'operations':
            _operations(value)
        elif key == 'title':
            _plain(value, 120, newlines=False, label=key)
        elif key == 'markdown':
            _plain(value, 4000, newlines=True, label=key)
        elif key in ('base_revision', 'tree_revision'):
            if type(value) is not str or _REV.fullmatch(value) is None:
                raise ValueError(f'Invalid {key} argument. Check the tool schema.')
        elif key == 'parent_page_id' and value == '':
            continue
        elif key == 'filename':
            if (type(value) is not str or not value.strip() or len(value) > 180
                    or value in ('.', '..') or not value.isprintable()
                    or any(char in value for char in '/\\:\0')):
                raise ValueError('Invalid filename argument. Check the tool schema.')
        elif key == 'content_base64':
            if (type(value) is not str or not value or len(value) > ENCODED_LIMIT
                    or any(char.isspace() for char in value)):
                raise ValueError('Invalid content_base64 argument. Check the tool schema.')
        elif key == 'card_config':
            if type(value) is not dict:
                raise ValueError('Invalid card_config argument. Check the tool schema.')
        elif key == 'image_index':
            if type(value) is not int or value < 0:
                raise ValueError('Invalid image_index argument. Check the tool schema.')
        elif key in ('position', 'placement', 'kind'):
            allowed = {'position': {'first', 'last', 'before', 'after'},
                       'placement': {'append', 'before', 'after', 'replace', 'attachment_only'},
                       'kind': {'image', 'audio', 'video', 'attachment'}}[key]
            if type(value) is not str or value not in allowed:
                raise ValueError(f'Invalid {key} argument. Check the tool schema.')
        elif type(value) is not str or _ID.fullmatch(value) is None:
            raise ValueError(f'Invalid {key} argument. Check the tool schema.')
    if name == 'wiki_edit_page' and 'title' not in arguments and 'operations' not in arguments:
        raise ValueError('Invalid wiki arguments. Provide a title or operations.')
    if name == 'wiki_create_page' and 'space_id' not in arguments and 'parent_page_id' not in arguments:
        raise ValueError('Invalid wiki arguments. Provide space_id or parent_page_id.')
    if name == 'wiki_move_page':
        position = arguments.get('position', 'last')
        if position in ('first', 'last') and 'reference_page_id' in arguments:
            raise ValueError('Invalid wiki arguments. first and last do not accept reference_page_id.')
        if position in ('before', 'after') and 'reference_page_id' not in arguments:
            raise ValueError('Invalid wiki arguments. Provide reference_page_id.')
    if name == 'wiki_upload_file':
        kind = arguments.get('kind')
        placement = arguments.get('placement', 'append')
        if placement == 'attachment_only' and kind != 'attachment':
            raise ValueError('Invalid wiki arguments. attachment_only requires kind attachment.')
        if placement in ('before', 'after', 'replace') and 'block_id' not in arguments:
            raise ValueError('Invalid wiki arguments. Provide block_id for this placement.')
        if placement in ('append', 'attachment_only') and 'block_id' in arguments:
            raise ValueError('Invalid wiki arguments. This placement does not accept block_id.')
        if placement != 'attachment_only' and 'base_revision' not in arguments:
            raise ValueError('Invalid wiki arguments. Provide base_revision.')
    if name == 'wiki_resume_upload':
        placement = arguments.get('placement', 'append')
        if placement == 'attachment_only':
            raise ValueError('Invalid wiki arguments. Choose a page placement for resume_upload.')
        if placement in ('before', 'after', 'replace') and 'block_id' not in arguments:
            raise ValueError('Invalid wiki arguments. Provide block_id for this placement.')
        if placement == 'append' and 'block_id' in arguments:
            raise ValueError('Invalid wiki arguments. append does not accept block_id.')


def _plain(value, limit, newlines, label):
    if type(value) is not str or not value.strip() or len(value) > limit or '//' in value:
        raise ValueError(f'Invalid {label} argument. Check the tool schema.')
    for char in value:
        if char in '\n\t' and newlines:
            continue
        if ord(char) < 32 or ord(char) == 127:
            raise ValueError(f'Invalid {label} argument. Check the tool schema.')


def _operations(value):
    if type(value) is not list or not 1 <= len(value) <= 8:
        raise ValueError('Invalid operations argument. Check the tool schema.')
    for item in value:
        if type(item) is not dict or not item or item.keys() - {'block_id', 'old', 'new', 'markdown', 'before', 'after'}:
            raise ValueError('Invalid operations argument. Check the tool schema.')
        if 'old' in item or 'new' in item:
            if item.keys() - {'block_id', 'old', 'new'} or not {'block_id', 'old', 'new'} <= item.keys():
                raise ValueError('Invalid operations argument. Check the tool schema.')
        elif 'block_id' in item and 'markdown' in item:
            if item.keys() - {'block_id', 'markdown'}:
                raise ValueError('Invalid operations argument. Check the tool schema.')
        elif 'markdown' in item:
            if item.keys() - {'markdown', 'before', 'after'} or ('before' in item and 'after' in item):
                raise ValueError('Invalid operations argument. Check the tool schema.')
        else:
            raise ValueError('Invalid operations argument. Check the tool schema.')
        for key, text in item.items():
            if key in ('block_id', 'before', 'after'):
                if type(text) is not str or _ID.fullmatch(text) is None:
                    raise ValueError('Invalid operations argument. Check the tool schema.')
            else:
                _plain(text, 2000, newlines=True, label='operations')


def call(name, arguments, username, passphrase, pat=None):
    validate(name, arguments)
    if name == 'wiki_tool_info':
        return {'name': 'ones-mcp-plus', 'apiKeyName': KEY_NAME,
                'authentication': 'Personal access token.' if pat else
                'Domain login creates or reuses one personal ONES API key. The key is not returned.',
                'operations': ['append {markdown}', 'replace text {block_id, old, new}', 'replace block {block_id, markdown}'],
                'upload_limit_bytes': UPLOAD_LIMIT,
                'movement': 'Same-space moves use the caller’s own ONES login and a separate tree_revision.'}
    if pat:
        return _pat_call(name, arguments, pat)
    with authenticated_member(username, passphrase) as (client, bearer, member, teams, store):
        return _dispatch(client, bearer, store, teams, name, arguments)


# A personal ONES API key proves the member without a domain login. It names
# no team, so the key's own team list supplies the team the member did not
# pass. Every call reuses this key: a domain sign-in on each wiki call is what
# makes ONES demand an interactive verification code.
def _key_teams(client, token):
    data = _data(_open(client, '/openapi/v2/account/teams?limit=100', token))
    rows = data.get('teams') if isinstance(data, dict) else None
    if rows is None and isinstance(data, dict):
        rows = data.get('list')
    teams = []
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict):
            continue
        value = row.get('uuid') if isinstance(row.get('uuid'), str) else row.get('id')
        if type(value) is str and _ID.fullmatch(value):
            teams.append(value)
    if not teams:
        raise WikiError('ONES did not return a team for this personal API key.')
    return teams


def provision_key(token):
    """Verify a personal API key and return its teams without a domain login."""
    if type(token) is not str or not token or token != token.strip():
        raise WikiError('A personal ONES API key is required.')
    client = ones.Client()
    teams = _key_teams(client, token)
    if not _key_works(client, token, teams[0]):
        raise WikiError('ONES rejected the personal API key. Check its wiki scopes.')
    return {'api_key': token, 'teams': teams}


def _pat_call(name, arguments, pat):
    if type(pat) is not str or not pat or pat != pat.strip():
        raise WikiError('A personal ONES API key is required.')
    client = ones.Client()
    try:
        teams = _key_teams(client, pat)
        if name != 'wiki_operation_status':
            team = _team(teams, arguments.get('team'))
            if not _key_works(client, pat, team):
                raise WikiError('ONES rejected the personal API key. Check its wiki scopes or create a new one.')
        digest = hashlib.sha256(pat.encode('utf-8')).hexdigest()
        with _member_store('personal-key', digest) as store:
            return _dispatch(client, '', store, teams, name, arguments, key=pat)
    except WikiHTTPError as exc:
        if exc.status == 401:
            raise WikiError('ONES rejected the personal API key. Check the key or create a new one.') from None
        raise


@contextmanager
def authenticated_member(username, passphrase):
    client = ones.Client()
    try:
        bearer = ones.login(client, username, passphrase)
        identity = client.request('/project/api/project/auth/token_info', bearer=bearer)
        member = ones.identifier(identity.get('user'), 'uuid')
        teams = [ones.identifier(team, 'uuid') for team in identity.get('teams') or []]
    except ones.QueryError:
        raise WikiError('ONES login failed. Check the bound domain account and service access.') from None
    try:
        with _member_store(client.org_uuid, member) as store:
            yield client, bearer, member, teams, store
    except (sqlite3.Error, OSError):
        raise WikiError('Could not access the private wiki state on this relay.') from None


def _dispatch(client, bearer, store, teams, name, arguments, key=None):
    request_id = arguments.get('request_id')
    if name == 'wiki_operation_status':
        return _lookup(store, request_id, teams)
    team = _team(teams, arguments.get('team'))
    fingerprint = None
    if request_id:
        payload = [name, {**arguments, 'team': team}]
        fingerprint = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
        existing = _lookup(store, request_id, [team], fingerprint)
        if existing is not None:
            return existing
        # Older daemons stored results by request ID without recording the owner.
        # Never disclose the record or re-execute a write with that ID.
        _check_unowned_request_id(request_id)
    key = key or _api_key(client, bearer, store, team)
    if name == 'wiki_list_spaces':
        return {'team': team, 'spaces': _spaces(client, key, team)}
    if name == 'wiki_read_page_tree':
        return _read_tree(client, key, team, arguments, store, bearer)
    if name == 'wiki_move_page':
        # Check the snapshot before _run_once claims the request_id, so a move
        # that cannot run is a clear error instead of an unconfirmed result.
        space_id = _move_space(store, team, bearer, arguments)
        return _run_once(store, team, request_id, fingerprint,
                         lambda: _move(client, bearer, team, space_id, arguments))
    if name in ('wiki_upload_file', 'wiki_resume_upload'):
        return _run_once(store, team, request_id, fingerprint,
                         lambda: _upload(client, key, store, team, name, arguments))
    if name == 'wiki_create_page':
        parent = arguments.get('parent_page_id') or _home_page(client, key, team, arguments.get('space_id'))
        if not parent:
            raise WikiError('The wiki space has no root page. Pass parent_page_id.')

        def write():
            return _create(client, key, team, {**arguments, 'parent_page_id': parent})
        return _run_once(store, team, request_id, fingerprint, write)
    page_id = arguments['page_id']
    page = _read(client, key, team, page_id)
    if name == 'wiki_read_page':
        if not arguments.get('include_content'):
            page.pop('content', None)
        return page
    if arguments.get('base_revision', page['base_revision']) != page['base_revision']:
        result = {'page_id': page_id, 'saved': False, 'state': 'conflict', 'base_revision': page['base_revision']}
        if request_id:
            return _run_once(store, team, request_id, fingerprint, lambda: result)
        return result
    if 'content' not in page:
        raise WikiError('This collaboration page is too large to edit with this tool.')
    title = arguments.get('title', page['title'])
    content = _apply(page['content'], arguments.get('operations') or [])
    if name == 'wiki_preview_edit':
        preview = _public(page_id, title, content, team, page)
        preview.pop('content', None)
        return {**preview, 'saved': False}

    def write():
        _write(client, key, team, page_id, title, content)
        return _verify(client, key, team, page_id, title, content)
    return _run_once(store, team, request_id, fingerprint, write)


def _verify(client, key, team, page_id, title, content):
    checked = _read(client, key, team, page_id)
    verified = checked['base_revision'] == _revision(title, content)
    return {'page_id': page_id, 'title': checked['title'], 'url': checked['url'],
            'base_revision': checked['base_revision'], 'saved': True if verified else None,
            'verified': verified, 'state': 'verified' if verified else 'unconfirmed'}


def _team(teams, requested):
    if not teams:
        raise WikiError('The account has no accessible ONES team.')
    if requested is None and len(teams) == 1:
        return teams[0]
    if requested in teams:
        return requested
    raise WikiError('Select team from the authenticated team UUIDs.')


def _api_key(client, bearer, store, team):
    # Hold a process-safe, per-member lock across provisioning. The separate
    # state database commits the reservation before the non-idempotent PUT.
    path = store.execute('PRAGMA database_list').fetchone()[2]
    with closing(sqlite3.connect(path + '.lock', timeout=45)) as lock:
        lock.execute('BEGIN IMMEDIATE')
        cached = store.execute('SELECT token FROM personal_key WHERE id=1').fetchone()
        if cached:
            if cached[0] is None:
                raise WikiError('Personal API key creation is unconfirmed. Ask the relay administrator to reconcile the named key.')
            if _key_works(client, cached[0], team):
                return cached[0]
        scopes = _wiki_scopes(client, bearer, client.org_uuid)
        store.execute('INSERT OR REPLACE INTO personal_key (id, token) VALUES (1, NULL)')
        created = _open(client, '/project/api/project/personal_openapi_key', bearer,
                        json.dumps({'name': KEY_NAME, 'scopes': scopes}).encode('utf-8'),
                        'application/json', 'PUT')
        token = created.get('token') if isinstance(created, dict) else None
        if type(token) is not str or not token or any(char.isspace() or ord(char) < 32 for char in token):
            if isinstance(created, dict) and created.get('code') == 'LimitExceeded.PersonalOpenAPIKey':
                store.execute('DELETE FROM personal_key WHERE id=1')
                raise WikiError('The personal ONES API key quota is full. Delete an unused key in ONES personal settings.')
            raise WikiError('Personal API key creation is unconfirmed. Check the named key in ONES personal settings.')
        store.execute('UPDATE personal_key SET token=? WHERE id=1', (token,))
        if not _key_works(client, token, team):
            raise WikiError('ONES rejected the new personal wiki key. Check its access and scopes.')
        return token


def _wiki_scopes(client, bearer, org):
    if type(org) is not str or _ID.fullmatch(org) is None:
        raise WikiError('ONES did not return an organization id for API key setup.')
    result = _open(client, f'/project/api/project/organization/{org}/oauth/scope', bearer)
    groups = result if isinstance(result, list) else (result.get('scopes') or result.get('list') or result.get('data') or [])
    values = []
    for group in groups if isinstance(groups, list) else []:
        if not isinstance(group, dict):
            continue
        category = str(group.get('category') or '')
        for scope in group.get('scopes') or []:
            value = scope.get('value') if isinstance(scope, dict) else scope
            if isinstance(value, str) and _SCOPE.fullmatch(value) and ('wiki' in value.lower() or 'wiki' in category.lower()):
                values.append(value)
    if not values:
        raise WikiError('ONES did not offer a wiki scope for a personal API key.')
    return sorted(set(values))[:32]


def _key_works(client, token, team):
    try:
        _data(_open(client, f'/openapi/v2/wiki/spaces?teamID={urllib.parse.quote(team)}&limit=1', token))
    except WikiHTTPError as exc:
        if exc.status == 401:
            return False
        raise
    return True


def _spaces(client, token, team):
    data = _data(client.request(f'/openapi/v2/wiki/spaces?teamID={urllib.parse.quote(team)}&limit=50', bearer=token))
    rows = data.get('spaces') or data.get('list') or []
    spaces = []
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict):
            continue
        space_id = row.get('id') or row.get('uuid') or row.get('spaceID')
        title = row.get('title') or row.get('name')
        if type(space_id) is not str or _ID.fullmatch(space_id) is None or type(title) is not str:
            continue
        item = {'id': space_id, 'title': title[:200]}
        for source, target in (('homePageID', 'home_page_id'), ('homePageId', 'home_page_id'), ('pageID', 'home_page_id')):
            if type(row.get(source)) is str and _ID.fullmatch(row[source]):
                item[target] = row[source]
        spaces.append(item)
    return spaces


def _create(client, token, team, arguments):
    parent = arguments['parent_page_id']
    content = _document(arguments.get('markdown') or arguments['title'])
    body, content_type = _form({'parentPageID': parent, 'title': arguments['title'],
                               'content': json.dumps(content, ensure_ascii=False, separators=(',', ':'))})
    created = _data(_send(client, f'/openapi/v2/wiki/pages?teamID={urllib.parse.quote(team)}', body, content_type, token))
    page_id = created.get('id')
    if type(page_id) is not str or _ID.fullmatch(page_id) is None:
        raise WikiError('ONES did not return the new page id.')
    return {**_verify(client, token, team, page_id, arguments['title'], content), 'parent_page_id': parent,
            'space_id': created.get('spaceID') if type(created.get('spaceID')) is str else arguments.get('space_id')}


def _home_page(client, token, team, space_id):
    if not space_id:
        raise WikiError('Provide space_id or parent_page_id.')
    for space in _spaces(client, token, team):
        if space['id'] == space_id and space.get('home_page_id'):
            return space['home_page_id']
    data = _data(client.request(
        f'/openapi/v2/wiki/spaces/{urllib.parse.quote(space_id)}/pages?teamID={urllib.parse.quote(team)}', bearer=token))
    pages = data.get('pages') if isinstance(data, dict) else None
    for row in pages or []:
        if isinstance(row, dict) and row.get('parentID') in ('', None, space_id) and type(row.get('id')) is str and _ID.fullmatch(row['id']):
            return row['id']
    return None


def _read(client, token, team, page_id):
    data = _data(client.request(f'/openapi/v2/wiki/pages/{urllib.parse.quote(page_id)}?teamID={urllib.parse.quote(team)}', bearer=token))
    title = data.get('title')
    raw = data.get('content')
    if type(title) is not str or type(raw) is not str:
        raise WikiError('ONES did not return a collaboration page.')
    try:
        content = json.loads(raw)
    except ValueError:
        raise WikiError('ONES did not return a collaboration page.') from None
    if not isinstance(content, dict) or not isinstance(content.get('blocks'), list):
        raise WikiError('ONES did not return a collaboration page.')
    return _public(page_id, title, content, team, {'space_id': data.get('spaceID'), 'parent_page_id': data.get('parentID')})


def _write(client, token, team, page_id, title, content):
    _data(_send(client, f'/openapi/v2/wiki/pages/{urllib.parse.quote(page_id)}?teamID={urllib.parse.quote(team)}',
                json.dumps({'title': title, 'content': json.dumps(content, ensure_ascii=False, separators=(',', ':'))},
                           ensure_ascii=False).encode('utf-8'),
                'application/json', token))


def _public(page_id, title, content, team, source):
    text = json.dumps(content, ensure_ascii=False, separators=(',', ':'))
    result = {'page_id': page_id, 'title': title, 'url': _url(team, page_id),
              'base_revision': _revision(title, content), 'outline': _outline(content),
              'space_id': source.get('space_id') if type(source.get('space_id')) is str else None,
              'parent_page_id': source.get('parent_page_id') if type(source.get('parent_page_id')) is str else None}
    if len(text.encode('utf-8')) <= 100000:
        result['content'] = content
    return result


def _revision(title, content):
    raw = (title + '\n' + json.dumps(content, ensure_ascii=False, sort_keys=True, separators=(',', ':'))).encode('utf-8')
    return hashlib.sha256(raw).hexdigest()


def _outline(content):
    rows = []
    for block in content.get('blocks') or []:
        if not isinstance(block, dict) or type(block.get('id')) is not str:
            continue
        rows.append({'block_id': block['id'], 'type': block.get('type') if type(block.get('type')) is str else '',
                     'text': _block_text(block)[:180]})
        if len(rows) == 40:
            break
    return rows


def _block_text(block):
    parts = []
    for run in block.get('text') or []:
        if isinstance(run, dict) and type(run.get('insert')) is str:
            parts.append(run['insert'])
    return ''.join(parts)


def _apply(content, operations):
    blocks = content.setdefault('blocks', [])
    for operation in operations:
        if 'old' in operation:
            block = _block(blocks, operation['block_id'])
            if block.get('comments'):
                raise WikiError('That block has comments. Edit a block without comments.')
            text = _block_text(block)
            if text.count(operation['old']) != 1:
                raise WikiError('The text to replace must occur exactly once in the block.')
            block['text'] = [{'insert': text.replace(operation['old'], operation['new'], 1)}]
        elif 'block_id' in operation:
            block = _block(blocks, operation['block_id'])
            block['text'] = [{'insert': operation['markdown']}]
        else:
            position = len(blocks)
            anchor = operation.get('before') or operation.get('after')
            if anchor:
                matches = [index for index, block in enumerate(blocks) if isinstance(block, dict) and block.get('id') == anchor]
                if len(matches) != 1:
                    raise WikiError('The insert anchor is not on the page. Read the page again.')
                position = matches[0] + (1 if 'after' in operation else 0)
            for offset, line in enumerate(operation['markdown'].split('\n')):
                blocks.insert(position + offset, {'id': 'B' + secrets.token_hex(8), 'type': 'text',
                                                  'text': [{'insert': line}] if line else []})
    return content


def _block(blocks, block_id):
    for block in blocks:
        if isinstance(block, dict) and block.get('id') == block_id:
            return block
    raise WikiError('The block_id is not on the page. Read the page again.')


def _document(markdown):
    return {'blocks': [{'id': 'B' + secrets.token_hex(8), 'type': 'text', 'text': [{'insert': line}] if line else []}
                       for line in markdown.split('\n')], 'comments': {}, 'meta': {}}


def _data(result):
    if not isinstance(result, dict):
        raise WikiError('ONES returned an invalid wiki response.')
    if result.get('result') == 'FAIL':
        raise WikiError('ONES rejected the wiki request. Check page permissions and API key scopes.')
    if result.get('result') == 'SUCCESS' and isinstance(result.get('data'), dict):
        return result['data']
    return result


def _send(client, path, data, content_type, token):
    return _open(client, path, token, data, content_type)


def _open(client, path, bearer, data=None, content_type=None, method=None):
    headers = {'Accept': 'application/json', 'Authorization': 'Bearer ' + bearer}
    # Match the task-search client: a bearer read asks for a CSRF token, and a
    # bearer write sends the token captured from the previous read.
    if data is None:
        headers['X-REQUEST-CSRF-TOKEN'] = '1'
    elif getattr(client, 'csrf', None):
        headers['X-CSRF-TOKEN'] = client.csrf
    if content_type:
        headers['Content-Type'] = content_type
    request = urllib.request.Request(ones.SITE + path, data=data, headers=headers, method=method)
    try:
        with client.opener.open(request, timeout=20) as reply:
            csrf = reply.headers.get('X-CSRF-TOKEN')
            if csrf:
                client.csrf = csrf
            raw = reply.read(ones.RESPONSE_LIMIT + 1)
            status = reply.status
    except urllib.error.HTTPError as exc:
        with exc:
            if method == 'PUT' and path == '/project/api/project/personal_openapi_key' and 400 <= exc.code < 500:
                try:
                    error = json.loads(exc.read(16384))
                except (ValueError, RecursionError):
                    error = None
                if isinstance(error, dict) and error.get('code') == 'LimitExceeded.PersonalOpenAPIKey':
                    return {'code': 'LimitExceeded.PersonalOpenAPIKey'}
        raise WikiHTTPError(exc.code) from None
    except (OSError, urllib.error.URLError):
        raise WikiError('ONES connection failed. Check the network and TLS certificate trust.') from None
    if status != 200:
        raise WikiHTTPError(status)
    if len(raw) > ones.RESPONSE_LIMIT:
        raise WikiError('ONES wiki response exceeds the size limit.')
    try:
        return json.loads(raw)
    except ValueError:
        raise WikiError('ONES returned an invalid wiki response.') from None


def _form(fields):
    boundary = '----multica' + secrets.token_hex(8)
    chunks = []
    for key, value in fields.items():
        chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n'.encode('utf-8'))
        chunks.append(value.encode('utf-8'))
        chunks.append(b'\r\n')
    chunks.append(f'--{boundary}--\r\n'.encode('utf-8'))
    return b''.join(chunks), 'multipart/form-data; boundary=' + boundary


def _url(team, page_id):
    return f'{ones.SITE}/wiki/#/team/{team}/page/{page_id}'


def _state_root():
    if os.name == 'nt':
        # LocalAppData is private to the Windows account running the relay.
        local = os.environ.get('LOCALAPPDATA')
        if not local or not Path(local).is_absolute():
            raise WikiError('The relay Windows account requires a local application data directory.')
        return Path(local) / 'Multica' / 'private' / 'wiki'
    return Path.home() / '.multica' / 'private' / 'wiki'


@contextmanager
def _member_store(org, member):
    owner = hashlib.sha256(json.dumps([ones.SITE, org, member]).encode()).hexdigest()
    directory = _state_root() / owner
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    mode = directory.lstat()
    if not stat.S_ISDIR(mode.st_mode) or (os.name != 'nt' and (mode.st_uid != os.getuid() or mode.st_mode & 0o077)):
        raise WikiError('The private wiki directory must belong to the relay account.')
    database = directory / 'state.sqlite'
    if os.name != 'nt':
        fd = os.open(database, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        os.close(fd)
    with closing(sqlite3.connect(database, timeout=20, isolation_level=None)) as store:
        store.execute('PRAGMA synchronous=FULL')
        store.execute('CREATE TABLE IF NOT EXISTS operations (request_id TEXT PRIMARY KEY, team TEXT NOT NULL, '
                      'fingerprint TEXT NOT NULL, result TEXT NOT NULL)')
        store.execute('CREATE TABLE IF NOT EXISTS personal_key (id INTEGER PRIMARY KEY, token TEXT)')
        yield store


def _check_unowned_request_id(request_id):
    legacy = Path.home() / '.multica' / 'private' / 'wiki-ops' / (request_id + '.json')
    if os.name != 'nt' and legacy.exists():
        raise WikiError('This request_id is unavailable. Verify the page before starting another operation.')


def _lookup(store, request_id, teams, fingerprint=None):
    row = store.execute('SELECT team, fingerprint, result FROM operations WHERE request_id=?', (request_id,)).fetchone()
    if row and row[0] in teams:
        if fingerprint is None and row[1].startswith('native:'):
            raise WikiError('This request_id requires the relay Wiki extension to check its status.')
        if fingerprint is not None and fingerprint != row[1]:
            raise WikiError('The request_id already belongs to a different wiki operation.')
        return json.loads(row[2])
    if row or fingerprint is None:
        raise WikiError('No accessible wiki operation uses that request_id.')
    return None


def _run_once(store, team, request_id, fingerprint, write):
    pending = {'request_id': request_id, 'state': 'unconfirmed', 'saved': None, 'verified': False}
    claim = store.execute('INSERT INTO operations VALUES (?, ?, ?, ?) ON CONFLICT(request_id) DO NOTHING',
                          (request_id, team, fingerprint, json.dumps(pending)))
    if not claim.rowcount:
        return _lookup(store, request_id, [team], fingerprint)
    # A crash or lost response after this durable insert must never repeat a write.
    try:
        result = {**write(), 'request_id': request_id}
    except (ones.QueryError, WikiError, OSError):
        return pending
    store.execute('UPDATE operations SET result=? WHERE request_id=?', (json.dumps(result), request_id))
    return result


# --- ONES Wiki directory, move and upload (ones-mcp-plus tool names) ---

_OPENAPI_PAGE_LIMIT = 500


def _openapi_tree(client, token, team, space_id):
    """Build a full tree snapshot from the OpenAPI page list."""
    data = _data(client.request(
        f'/openapi/v2/wiki/spaces/{urllib.parse.quote(space_id)}/pages?teamID={urllib.parse.quote(team)}'
        f'&limit={_OPENAPI_PAGE_LIMIT}', bearer=token))
    rows = data.get('pages') if isinstance(data, dict) else None
    # The list has no cursor. A full page may hide more pages, and a partial
    # directory would carry a wrong total and a revision that moves rely on.
    if isinstance(rows, list) and len(rows) >= _OPENAPI_PAGE_LIMIT:
        raise WikiError('This space has too many pages to read its directory completely.')
    nodes = {}
    order = []
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict) or type(row.get('id')) is not str or _ID.fullmatch(row['id']) is None:
            continue
        parent = row.get('parentID') if type(row.get('parentID')) is str else ''
        nodes[row['id']] = {'id': row['id'], 'title': str(row.get('title') or '')[:300], 'parent_id': parent}
        order.append(row['id'])
    children = {}
    roots = []
    for page_id in order:
        parent = nodes[page_id]['parent_id']
        if parent and parent in nodes and parent != page_id:
            children.setdefault(parent, []).append(page_id)
        else:
            roots.append(page_id)
            nodes[page_id]['parent_id'] = None
    for page_id in order:
        children.setdefault(page_id, [])
    if len(roots) == 1:
        root_id = roots[0]
        children[root_id] = children.get(root_id, [])
    else:
        root_id = ''
        children[root_id] = roots
    return {'space_id': space_id, 'root_id': root_id, 'nodes': nodes, 'children': children}


def _member_session(client, bearer):
    """The caller's own ONES login, for the legacy directory API.

    Moves and directory reads must run as the requesting member, never as a
    station-wide account: the bearer comes from this call's domain login.
    """
    return {'headers': {'Authorization': 'Bearer ' + bearer}, 'bearer': True,
            'csrf': getattr(client, 'csrf', None)}


def _legacy_request(client, session, method, path, payload=None):
    headers = {'Referer': ones.SITE + '/wiki/', 'Accept': 'application/json'}
    headers.update(session['headers'])
    data = None
    if method == 'GET':
        if session['bearer']:
            headers['X-REQUEST-CSRF-TOKEN'] = '1'
    else:
        data = json.dumps(payload or {}, ensure_ascii=False).encode('utf-8')
        headers['Content-Type'] = 'application/json'
        if session['bearer'] and session.get('csrf'):
            headers['X-CSRF-TOKEN'] = session['csrf']
    request = urllib.request.Request(ones.SITE + path, data=data, headers=headers, method=method)
    try:
        with client.opener.open(request, timeout=30) as reply:
            csrf = reply.headers.get('X-CSRF-TOKEN')
            if csrf:
                session['csrf'] = csrf
            raw = reply.read(ones.RESPONSE_LIMIT + 1)
            status = reply.status
    except urllib.error.HTTPError as exc:
        with exc:
            pass
        raise WikiHTTPError(exc.code) from None
    except (OSError, urllib.error.URLError):
        raise WikiError('ONES directory connection failed. Check the network and the web session.') from None
    if status != 200:
        raise WikiHTTPError(status)
    try:
        result = json.loads(raw)
    except ValueError:
        raise WikiError('ONES returned an invalid directory response.') from None
    if not isinstance(result, dict):
        raise WikiError('ONES returned an invalid directory response.')
    for key in ('code', 'errcode', 'error_code'):
        if key in result and result[key] not in (0, '0', 200, '200'):
            raise WikiError('ONES rejected the directory request.')
    if result.get('result') in ('FAIL', 'ERROR') or result.get('success') is False or result.get('error'):
        raise WikiError('ONES rejected the directory request.')
    return result


def _legacy_tree(client, session, team, space_id):
    payload = _legacy_request(
        client, session, 'GET',
        f'/wiki/api/wiki/team/{team}/space/{urllib.parse.quote(space_id)}/pages?status=1')
    pages = payload.get('pages')
    if not isinstance(pages, list):
        raise WikiError('ONES did not return a complete page directory.')
    nodes = {}
    children = {}
    roots = []
    for page in pages:
        if not isinstance(page, dict):
            raise WikiError('ONES did not return a complete page directory.')
        page_id = page.get('uuid') or page.get('page_uuid')
        if type(page_id) is not str or _ID.fullmatch(page_id) is None:
            raise WikiError('ONES did not return a complete page directory.')
        parent = page.get('parent_uuid') if type(page.get('parent_uuid')) is str else ''
        nodes[page_id] = {'id': page_id, 'title': str(page.get('title') or '')[:300],
                          'parent_id': parent or None, 'movable': page.get('is_can_edit') is True,
                          'can_attach_children': page.get('can_attach_child_pages') is not False,
                          'archived': page.get('archived') is True}
        if parent:
            children.setdefault(parent, []).append(page_id)
        else:
            roots.append(page_id)
    if len(roots) != 1:
        raise WikiError('ONES did not return a single-rooted page directory.')
    root_id = roots[0]
    for page_id in nodes:
        children.setdefault(page_id, [])
    return {'space_id': space_id, 'root_id': root_id, 'nodes': nodes, 'children': children}


def _tree_revision(index):
    raw = json.dumps({'space_id': index['space_id'], 'root_id': index['root_id'],
                      'nodes': index['nodes'], 'children': index['children']},
                     sort_keys=True, separators=(',', ':')).encode('utf-8')
    return hashlib.sha256(raw).hexdigest()


def _read_tree(client, token, team, arguments, store=None, bearer=None):
    space_id = arguments['space_id']
    index = None
    # Without the caller's login (a personal access token) only the OpenAPI
    # key reads the directory.
    if bearer:
        try:
            index = _legacy_tree(client, _member_session(client, bearer), team, space_id)
            index['source'] = 'legacy'
        except WikiError:
            index = None
    if index is None:
        index = _openapi_tree(client, token, team, space_id)
        # Moves need the legacy directory; record that this snapshot is not
        # one, so a move can refuse it up front. The revision ignores 'source'.
        index['source'] = 'openapi'
    result = _tree_result(index, arguments)
    if store is not None:
        # Moves only accept the latest revision read, so keep one snapshot per
        # team and space; older rows (and the unkeyed legacy 'tree' rows)
        # would otherwise accumulate in the member's state forever.
        key, kind = 'tree:' + result['tree_revision'], 'tree:' + index['space_id']
        store.execute("DELETE FROM operations WHERE team=? AND fingerprint IN (?, 'tree') AND request_id<>?",
                      (team, kind, key))
        store.execute('INSERT OR REPLACE INTO operations VALUES (?, ?, ?, ?)',
                      (key, team, kind, json.dumps(index)))
    return result


def _tree_result(index, arguments):
    parent = arguments.get('parent_page_id') or index['root_id']
    children = index['children']
    if parent not in children:
        raise WikiError('The parent page is not in this space directory.')
    recursive = bool(arguments.get('recursive'))
    pages = []
    pending = list(reversed(children.get(parent, [])))
    while pending:
        page_id = pending.pop()
        node = index['nodes'].get(page_id)
        if node is None:
            continue
        pages.append({'id': page_id, 'title': node['title'], 'parent_page_id': node.get('parent_id'),
                      'child_count': len(children.get(page_id, []))})
        if recursive:
            pending.extend(reversed(children.get(page_id, [])))
    return {'space_id': index['space_id'], 'root_page_id': index['root_id'], 'parent_page_id': parent,
            'pages': pages, 'total_pages': len(index['nodes']) - (index['root_id'] in index['nodes']),
            'tree_revision': _tree_revision(index), 'protection': 'best_effort',
            'message': 'Directory order read; the revision is for page moves, not content edits.'}


def _move_space(store, team, bearer, arguments):
    """Return the space of a stored snapshot that a move can use, or refuse."""
    if not bearer:
        raise WikiError('Moving pages needs the caller’s ONES domain login.')
    row = store.execute('SELECT team, result FROM operations WHERE request_id=?',
                        ('tree:' + arguments['tree_revision'],)).fetchone()
    if not row or row[0] != team:
        raise WikiError('Read the directory again with wiki_read_page_tree and use its tree_revision.')
    try:
        index = json.loads(row[1])
    except ValueError:
        raise WikiError('The stored directory snapshot is unreadable.') from None
    if not isinstance(index, dict) or index.get('source') != 'legacy':
        raise WikiError('Moving pages is not available: ONES did not accept your login for its web directory, '
                        'so the directory was read through the OpenAPI, which cannot move pages. '
                        'Read the tree again; if this repeats, move the page in ONES directly.')
    return index['space_id']


def _move(client, bearer, team, space_id, arguments):
    page_id = arguments['page_id']
    session = _member_session(client, bearer)
    index = _legacy_tree(client, session, team, space_id)
    if _tree_revision(index) != arguments['tree_revision']:
        return {'request_id': arguments['request_id'], 'page_id': page_id, 'space_id': space_id,
                'state': 'conflict', 'moved': False, 'saved': False, 'verified': False,
                'tree_revision': _tree_revision(index),
                'message': 'The directory changed; read the tree again and use a new request_id.'}
    nodes = index['nodes']
    if page_id not in nodes or page_id == index['root_id']:
        raise WikiError('The page is not in this directory or cannot be moved.')
    target_parent = nodes[page_id]['parent_id'] if 'parent_page_id' not in arguments else (
        arguments['parent_page_id'] or index['root_id'])
    if target_parent not in nodes and target_parent != index['root_id']:
        raise WikiError('The target parent page is not in this space.')
    position = arguments.get('position', 'last')
    reference = arguments.get('reference_page_id')
    siblings = [pid for pid in index['children'].get(target_parent, []) if pid != page_id]
    if position == 'first':
        at = 0
    elif position == 'last':
        at = len(siblings)
    else:
        if reference not in siblings:
            raise WikiError('The reference page is not under the target parent.')
        at = siblings.index(reference) + (position == 'after')
    siblings.insert(at, page_id)
    if index['children'].get(target_parent) == siblings and nodes[page_id]['parent_id'] == target_parent:
        return {'request_id': arguments['request_id'], 'page_id': page_id, 'space_id': space_id,
                'state': 'unchanged', 'moved': False, 'saved': False, 'verified': True,
                'tree_revision': arguments['tree_revision'], 'parent_page_id': target_parent,
                'message': 'The page is already at the requested position.'}
    if at == 0:
        previous_uuid, relation = target_parent, 'child'
    else:
        previous_uuid, relation = siblings[at - 1], 'brother'
    _legacy_request(client, session, 'POST',
                    f'/wiki/api/wiki/team/{team}/space/{urllib.parse.quote(space_id)}/page/{urllib.parse.quote(page_id)}/sort',
                    {'previous_uuid': previous_uuid, 'previous_relation': relation})
    try:
        latest = _legacy_tree(client, session, team, space_id)
    except WikiError:
        return {'request_id': arguments['request_id'], 'page_id': page_id, 'space_id': space_id,
                'state': 'unconfirmed', 'moved': None, 'saved': None, 'verified': False,
                'message': 'Could not read the directory back; check the same request_id before retrying.'}
    verified = (latest['nodes'].get(page_id, {}).get('parent_id') == target_parent
                and latest['children'].get(target_parent) == siblings)
    return {'request_id': arguments['request_id'], 'page_id': page_id, 'space_id': space_id,
            'state': 'verified' if verified else 'unconfirmed', 'moved': True if verified else None,
            'saved': True if verified else None, 'verified': verified, 'parent_page_id': target_parent,
            'tree_revision': _tree_revision(latest), 'content_written': False,
            'message': 'Move verified.' if verified else 'The directory does not match the target; check the page before retrying.'}


def _multipart(field, filename, data, mime):
    boundary = '----multica' + secrets.token_hex(8)
    head = (f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"; filename="{filename}"\r\n'
            f'Content-Type: {mime}\r\n\r\n').encode('utf-8')
    tail = f'\r\n--{boundary}--\r\n'.encode('utf-8')
    return head + data + tail, 'multipart/form-data; boundary=' + boundary


def _upload(client, key, store, team, name, arguments):
    if name == 'wiki_resume_upload':
        row = store.execute('SELECT team, result FROM operations WHERE request_id=?',
                            (arguments['source_request_id'],)).fetchone()
        if not row or row[0] != team:
            raise WikiError('No accessible wiki upload uses that source_request_id.')
        try:
            source = json.loads(row[1])
        except ValueError:
            raise WikiError('The stored upload record is unreadable.') from None
        upload = source.get('upload') if isinstance(source, dict) else None
        if not isinstance(upload, dict) or type(upload.get('id')) is not str:
            raise WikiError('The source request has no confirmed upload to reuse.')
        request_id = arguments['request_id']
        page_id = upload['page_id']
        placement = arguments.get('placement', 'append')
        block_id = arguments.get('block_id')
        image_index = arguments.get('image_index', 0)
        card_config = arguments.get('card_config')
        kind = upload['kind']
        base_revision = arguments['base_revision']
    else:
        request_id = arguments['request_id']
        page_id = arguments['page_id']
        kind = arguments['kind']
        placement = arguments.get('placement', 'append')
        block_id = arguments.get('block_id')
        image_index = arguments.get('image_index', 0)
        card_config = arguments.get('card_config')
        base_revision = arguments.get('base_revision')
        filename = arguments['filename']
        try:
            data = base64.b64decode(arguments['content_base64'], validate=True)
        except (ValueError, binascii.Error):
            raise WikiError('Invalid base64 upload content.') from None
        if not data or len(data) > UPLOAD_LIMIT:
            raise WikiError('Uploaded files must be between 1 byte and 512 KiB.')
        mime = mimetypes.guess_type(filename)[0] or 'application/octet-stream'
        upload = None
    page = _read(client, key, team, page_id)
    if placement != 'attachment_only':
        if not base_revision or base_revision != page['base_revision']:
            return {'request_id': request_id, 'page_id': page_id, 'state': 'conflict',
                    'saved': False, 'verified': False, 'base_revision': page['base_revision'],
                    'message': 'The page changed; read it again and use a new request_id.'}
    if upload is None:
        endpoint = 'attachments' if kind == 'attachment' else 'resources'
        body, content_type = _multipart('file', filename, data, mime)
        created = _data(_send(client,
            f'/openapi/v2/wiki/pages/{urllib.parse.quote(page_id)}/{endpoint}?teamID={urllib.parse.quote(team)}',
            body, content_type, key))
        upload_id = created.get('id') if isinstance(created, dict) else None
        if type(upload_id) is not str or _ID.fullmatch(upload_id) is None:
            raise WikiError('ONES did not return the uploaded file id.')
        upload = {'id': upload_id, 'name': filename, 'size': len(data), 'mime_type': mime,
                  'kind': kind, 'page_id': page_id}
    if placement == 'attachment_only':
        return {'request_id': request_id, 'page_id': page_id, 'state': 'uploaded', 'upload': upload,
                'saved': False, 'protection': 'best_effort', 'message': 'Attachment uploaded; no page block added.'}
    if 'content' not in page:
        raise WikiError('This collaboration page is too large to edit with this tool.')
    content = page['content']
    blocks = content.setdefault('blocks', [])
    if kind == 'attachment':
        card_id = upload.get('card_id')
        if not card_id:
            config = card_config if card_config is not None else {
                'attachments': [{'uuid': upload['id'], 'name': upload['name'], 'mimetype': upload['mime_type']}]}
            card = _data(_send(client,
                f'/openapi/v2/wiki/pages/{urllib.parse.quote(page_id)}/cards?teamID={urllib.parse.quote(team)}',
                json.dumps({'type': 'attachment', 'config': config}, ensure_ascii=False).encode('utf-8'),
                'application/json', key))
            card_id = card.get('id') if isinstance(card, dict) else None
            if type(card_id) is not str or _ID.fullmatch(card_id) is None:
                raise WikiError('ONES did not return the attachment card id.')
            upload['card_id'] = card_id
        new_block = {'id': 'b' + secrets.token_hex(8), 'type': 'embed', 'embedType': 'file-list',
                     'embedData': {'cardUuid': card_id}}
    else:
        data_map = {'src': upload['id']}
        if kind == 'image':
            data_map.update(widthPercent=100, **{'0_flex': 1})
        else:
            data_map.update(fileName=upload['name'], fileSize=upload['size'], fileType=upload['mime_type'])
        new_block = {'id': 'b' + secrets.token_hex(8), 'type': 'embed', 'embedType': kind, 'embedData': data_map}
    if placement == 'replace':
        target = _block(blocks, block_id)
        expected = 'file-list' if kind == 'attachment' else kind
        if target.get('embedType') != expected:
            raise WikiError('The target block has a different media type.')
        if kind == 'image':
            sources = str(target.get('embedData', {}).get('src', '')).split('|')
            if not 0 <= image_index < len(sources):
                raise WikiError('The image index is out of range.')
            sources[image_index] = upload['id']
            new_block = {**target, 'embedData': {**target.get('embedData', {}), 'src': '|'.join(sources)}}
        index = blocks.index(target)
        blocks[index] = new_block
    else:
        at = len(blocks)
        if placement in ('before', 'after'):
            anchor = _block(blocks, block_id)
            at = blocks.index(anchor) + (1 if placement == 'after' else 0)
        blocks.insert(at, new_block)
    _write(client, key, team, page_id, page['title'], content)
    checked = _read(client, key, team, page_id)
    verified = any(isinstance(block, dict) and block.get('id') == new_block['id']
                   for block in (checked.get('content') or {}).get('blocks', []))
    result = {'request_id': request_id, 'page_id': page_id, 'url': checked['url'],
              'saved': True if verified else None, 'verified': verified,
              'base_revision': checked['base_revision'], 'protection': 'best_effort',
              'state': 'verified' if verified else 'unconfirmed', 'upload': upload,
              'message': 'Upload saved and read back.' if verified else 'The page does not show this change; read it again.'}
    return result
