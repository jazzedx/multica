"""ONES wiki calls for ones-mcp-plus.

Domain login is not accepted by the wiki OpenAPI. After the same login used
for task search, keep one personal API key named multica-ones-mcp-plus and
call the wiki with that key. The key stays in the daemon private directory.
"""

import hashlib
import json
import os
import pwd
import re
import secrets
import urllib.error
import urllib.parse
import urllib.request

from adapters import ones


class WikiError(Exception):
    """Safe message for the model. Never include tokens, passwords, or response bodies."""


_ID = re.compile(r'^[A-Za-z0-9_-]{1,128}$')
_REV = re.compile(r'^[a-f0-9]{64}$')
# ONES personal-key scopes use colon names such as read:wiki:page.
_SCOPE = re.compile(r'^[A-Za-z0-9_.:-]{1,160}$')
KEY_NAME = 'multica-ones-mcp-plus'
_SPEC = {
    'wiki_tool_info': (set(), set()),
    'wiki_list_spaces': (set(), {'team'}),
    'wiki_read_page': ({'page_id'}, {'page_id', 'team', 'include_content'}),
    'wiki_preview_edit': ({'page_id', 'operations'}, {'page_id', 'team', 'operations', 'title', 'base_revision'}),
    'wiki_edit_page': ({'page_id', 'request_id', 'base_revision'},
                       {'page_id', 'team', 'request_id', 'base_revision', 'operations', 'title'}),
    'wiki_operation_status': ({'request_id'}, {'request_id'}),
    'wiki_create_page': ({'title'}, {'team', 'space_id', 'parent_page_id', 'title', 'markdown', 'request_id'}),
}


def validate(name, arguments):
    required, fields = _SPEC.get(name, (None, None))
    if required is None or type(arguments) is not dict or arguments.keys() - fields or not arguments.keys() >= required:
        raise ValueError('Invalid wiki arguments. Check the tool schema.')
    for key, value in arguments.items():
        if key == 'include_content':
            if type(value) is not bool:
                raise ValueError('Invalid include_content argument. Check the tool schema.')
        elif key == 'operations':
            _operations(value)
        elif key in ('title',):
            _plain(value, 120, newlines=False, label=key)
        elif key == 'markdown':
            _plain(value, 4000, newlines=True, label=key)
        elif key == 'base_revision':
            if type(value) is not str or _REV.fullmatch(value) is None:
                raise ValueError('Invalid base_revision argument. Check the tool schema.')
        elif type(value) is not str or _ID.fullmatch(value) is None:
            raise ValueError(f'Invalid {key} argument. Check the tool schema.')
    if name == 'wiki_edit_page' and 'title' not in arguments and 'operations' not in arguments:
        raise ValueError('Invalid wiki arguments. Provide a title or operations.')
    if name == 'wiki_create_page' and 'space_id' not in arguments and 'parent_page_id' not in arguments:
        raise ValueError('Invalid wiki arguments. Provide space_id or parent_page_id.')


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


def call(name, arguments, username, password):
    validate(name, arguments)
    if name == 'wiki_tool_info':
        return {'name': 'ones-mcp-plus', 'apiKeyName': KEY_NAME,
                'authentication': 'Domain login creates or reuses one personal ONES API key. The key is not returned.',
                'operations': ['append {markdown}', 'replace text {block_id, old, new}', 'replace block {block_id, markdown}']}
    if name == 'wiki_operation_status':
        return _status(arguments['request_id'])
    client = ones.Client()
    try:
        bearer = ones.login(client, username, password)
        team = _team(client, bearer, arguments.get('team'))
        key = _api_key(client, bearer, username, team, client.org_uuid)
    except ones.QueryError:
        raise WikiError('ONES login failed. Check the bound domain account and service access.') from None
    if name == 'wiki_list_spaces':
        return {'team': team, 'spaces': _spaces(client, key, team)}
    if name == 'wiki_create_page':
        created = _create(client, key, team, arguments)
        _remember(arguments.get('request_id') or created['page_id'], created)
        return created
    page_id = arguments['page_id']
    page = _read(client, key, team, page_id)
    if name == 'wiki_read_page':
        shown = dict(page)
        if not arguments.get('include_content'):
            shown.pop('content', None)
        return shown
    content = json.loads(json.dumps(page['content']))
    title = arguments.get('title', page['title'])
    content = _apply(content, arguments.get('operations') or [])
    preview = _public(page_id, title, content, team, page)
    preview.pop('content', None)
    preview['saved'] = False
    if name == 'wiki_preview_edit':
        if arguments.get('base_revision') not in (None, page['base_revision']):
            return {'page_id': page_id, 'saved': False, 'state': 'conflict', 'base_revision': page['base_revision']}
        return preview
    if arguments['base_revision'] != page['base_revision']:
        result = {'page_id': page_id, 'request_id': arguments['request_id'], 'saved': False,
                  'state': 'conflict', 'base_revision': page['base_revision']}
        _remember(arguments['request_id'], result)
        return result
    _write(client, key, team, page_id, title, content)
    checked = _read(client, key, team, page_id)
    saved = checked['title'] == title
    blob = json.dumps(checked.get('content', {}), ensure_ascii=False)
    for operation in arguments.get('operations') or []:
        expected = operation.get('new') if 'new' in operation else operation.get('markdown')
        if expected and expected not in blob:
            saved = False
    result = {'page_id': page_id, 'request_id': arguments['request_id'], 'saved': saved, 'verified': saved,
              'title': checked['title'], 'url': checked['url'], 'base_revision': checked['base_revision'],
              'state': 'verified' if saved else 'unconfirmed'}
    _remember(arguments['request_id'], result)
    return result


def _team(client, bearer, requested):
    identity = client.request('/project/api/project/auth/token_info', bearer=bearer)
    teams = [ones.identifier(team, 'uuid') for team in identity.get('teams') or []]
    if not teams:
        raise WikiError('The account has no accessible ONES team.')
    if requested is None and len(teams) == 1:
        return teams[0]
    if requested in teams:
        return requested
    raise WikiError('Select team from the authenticated team UUIDs.')


def _api_key(client, bearer, username, team, org):
    path = _key_path(username)
    cached = _read_json(path)
    if cached and cached.get('username') == username and isinstance(cached.get('token'), str):
        if _key_works(client, cached['token'], team):
            return cached['token']
        if isinstance(cached.get('key_id'), str) and _ID.fullmatch(cached['key_id']):
            _delete_key(client, bearer, cached['key_id'])
    scopes = _wiki_scopes(client, bearer, org)
    created = _open(client, '/project/api/project/personal_openapi_key', bearer,
                    json.dumps({'name': KEY_NAME, 'scopes': scopes}).encode('utf-8'),
                    'application/json', 'PUT')
    token = created.get('token') if isinstance(created, dict) else None
    key_id = created.get('id') if isinstance(created, dict) else None
    if type(token) is not str or not token or any(char.isspace() or ord(char) < 32 for char in token):
        code = created.get('code') if isinstance(created, dict) else None
        if code == 'LimitExceeded.PersonalOpenAPIKey':
            raise WikiError('The personal ONES API key quota is full. Delete an unused key in ONES personal settings.')
        raise WikiError('ONES did not issue a personal API key for wiki access.')
    if type(key_id) is not str or _ID.fullmatch(key_id) is None:
        key_id = ''
    if not _key_works(client, token, team):
        raise WikiError('The new personal API key cannot read ONES wiki spaces. Check the key scopes.')
    _write_json(path, {'username': username, 'key_id': key_id, 'token': token})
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
        _data(client.request(f'/openapi/v2/wiki/spaces?teamID={urllib.parse.quote(team)}&limit=1', bearer=token))
    except (ones.QueryError, WikiError):
        return False
    return True


def _delete_key(client, bearer, key_id):
    try:
        _open(client, f'/project/api/project/personal_openapi_key/{urllib.parse.quote(key_id)}', bearer, method='DELETE')
    except WikiError:
        return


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
    parent = arguments.get('parent_page_id') or _home_page(client, token, team, arguments.get('space_id'))
    if not parent:
        raise WikiError('The wiki space has no root page. Pass parent_page_id.')
    content = _document(arguments.get('markdown') or arguments['title'])
    body, content_type = _form({'parentPageID': parent, 'title': arguments['title'],
                               'content': json.dumps(content, ensure_ascii=False, separators=(',', ':'))})
    created = _data(_send(client, f'/openapi/v2/wiki/pages?teamID={urllib.parse.quote(team)}', body, content_type, token))
    page_id = created.get('id')
    if type(page_id) is not str or _ID.fullmatch(page_id) is None:
        raise WikiError('ONES did not return the new page id.')
    return {'page_id': page_id, 'title': arguments['title'], 'parent_page_id': parent,
            'space_id': created.get('spaceID') if type(created.get('spaceID')) is str else arguments.get('space_id'),
            'url': _url(team, page_id), 'saved': True}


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
        exc.close()
        raise WikiError(f'ONES wiki HTTP {exc.code}.') from None
    except (OSError, urllib.error.URLError):
        raise WikiError('ONES connection failed. Check the network and TLS certificate trust.') from None
    if status != 200:
        raise WikiError(f'ONES wiki HTTP {status}.')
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


def _private(*parts):
    home = os.environ.get('HOME') or pwd.getpwuid(os.getuid()).pw_dir
    path = os.path.join(home, '.multica', 'private', *parts)
    os.makedirs(path, mode=0o700, exist_ok=True)
    os.chmod(path, 0o700)
    return path


def _key_path(username):
    digest = hashlib.sha256(username.encode('utf-8')).hexdigest()
    return os.path.join(_private('openapi-keys'), digest + '.json')


def _read_json(path):
    try:
        with open(path, 'r', encoding='utf-8') as handle:
            value = json.load(handle)
    except (OSError, ValueError):
        return None
    return value if isinstance(value, dict) else None


def _write_json(path, value):
    temporary = path + '.tmp'
    with open(temporary, 'w', encoding='utf-8') as handle:
        json.dump(value, handle, ensure_ascii=False)
        handle.flush()
        os.fsync(handle.fileno())
    os.chmod(temporary, 0o600)
    os.replace(temporary, path)


def _remember(request_id, result):
    if type(request_id) is not str or _ID.fullmatch(request_id) is None:
        return
    stored = {key: result.get(key) for key in ('page_id', 'request_id', 'saved', 'verified', 'state', 'title', 'url', 'base_revision')}
    _write_json(os.path.join(_private('wiki-ops'), request_id + '.json'), stored)


def _status(request_id):
    value = _read_json(os.path.join(_private('wiki-ops'), request_id + '.json'))
    if not value:
        raise WikiError('No stored wiki operation uses that request_id.')
    value['request_id'] = request_id
    return value
