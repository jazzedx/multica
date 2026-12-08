"""Bridge to ones-mcp-plus 0.5.0 with credentials from one authenticated relay call."""
import asyncio
from contextlib import closing
import hashlib
import json
import mimetypes
from pathlib import Path
import tempfile

import httpx
from ones_mcp_plus.client import OnesClient, OnesError, Settings, UploadedFile, _result_id
from ones_mcp_plus.journal import Journal
from ones_mcp_plus.legacy import LegacyWikiClient, SessionAuth
from ones_mcp_plus.movement import PageMovementService
from ones_mcp_plus.service import EditorService

from adapters import ones_wiki as wiki


def operation_help():
    return {'edit_text': 'block_id, old, new, optional occurrence (1-based)',
            'format_text': 'block_id, old, attributes, optional occurrence',
            'insert_markdown': 'markdown, optional container and before or after block ID',
            'replace_markdown': 'block_id, markdown, optional section boolean',
            'delete_block': 'block_id, optional section boolean',
            'set_table_cell': 'table_id, row, col (0-based), text or old/new',
            'set_code': 'block_id, code, optional language',
            'set_block_fields': 'block_id, fields',
            'insert_blocks': 'blocks, optional container, containers, before or after',
            'replace_block': 'block_id, block, optional containers'}


class MemberJournal(Journal):
    def __init__(self, member_directory, lock_root):
        super().__init__(member_directory)
        # Version 0.5.0 opens the member database in __init__ and only uses
        # directory afterwards for resource locks keyed by site, team and page/space.
        self.directory = lock_root


class MemberEditor(EditorService):
    def __init__(self, client, journal, owner, filename):
        super().__init__(client, journal)
        self.owner = owner
        self.filename = filename

    def _scope(self):
        return {'base_url': self.client.settings.site_url, 'team_id': self.client.settings.team_id,
                'credential_sha256': self.owner}

    def _intent(self, page_id, **values):
        # Upstream compares the local filename on retry. The random staging path
        # is ephemeral; the authenticated intent is the display name and byte hash.
        if values.get('kind') == 'upload':
            values.pop('file_path')
            values['filename'] = self.filename
        return super()._intent(page_id, **values)


class MemberClient(OnesClient):
    def __init__(self, settings, filename, data):
        self.settings = settings
        self.filename = filename
        self.data = data
        self._http = httpx.AsyncClient(base_url=settings.api_url + '/', timeout=60,
                                       headers={'Authorization': 'Bearer ' + settings.api_key.get_secret_value(),
                                                'Accept': 'application/json'},
                                       follow_redirects=False, trust_env=False, verify=wiki.ones.tls_context())

    async def _upload(self, page_id, path, kind):
        # The editor inspects a generated local file. Multipart uses only the
        # caller's bounded bytes; the display name never participates in file IO.
        mime = mimetypes.guess_type(self.filename)[0] or 'application/octet-stream'
        payload = await self._request('POST', self._page_path(page_id) + '/' + kind,
                                      files={'file': (self.filename, self.data, mime)})
        return UploadedFile(id=_result_id(payload, 'resource'), name=self.filename, size=len(self.data),
                            sha256=hashlib.sha256(self.data).hexdigest(), mime_type=mime,
                            page_url=self.settings.page_url(page_id))


def _reserve(store, team, name, args, data):
    request_id = args['request_id']
    wiki._check_unowned_request_id(request_id)
    intent = {**args, 'team': team}
    if data is not None:
        intent['content_base64'] = hashlib.sha256(data).hexdigest()
    fingerprint = 'native:' + hashlib.sha256(json.dumps([name, intent], sort_keys=True).encode()).hexdigest()
    pending = {'request_id': request_id, 'state': 'unconfirmed', 'saved': None, 'verified': False}
    store.execute('INSERT OR IGNORE INTO operations VALUES (?, ?, ?, ?)',
                  (request_id, team, fingerprint, json.dumps(pending)))
    wiki._lookup(store, request_id, [team], fingerprint)


def call(identity, name, arguments, data):
    login_client, bearer, member, teams, store = identity
    args = dict(arguments)
    requested = args.pop('team', None)
    if name == 'wiki_operation_status':
        row = store.execute('SELECT team, fingerprint FROM operations WHERE request_id=?', (args['request_id'],)).fetchone()
        if not row or row[0] not in teams or requested is not None and requested != row[0]:
            raise wiki.WikiError('No accessible wiki operation uses that request_id.')
        team = row[0]
        if not row[1].startswith('native:'):
            return wiki._lookup(store, args['request_id'], [team])
    else:
        team = wiki._team(teams, requested)
    owner = hashlib.sha256(json.dumps([wiki.ones.SITE, login_client.org_uuid, member, team]).encode()).hexdigest()
    directory = Path(store.execute('PRAGMA database_list').fetchone()[2]).parent / ('native-' + owner)
    csrf = login_client.csrf
    key = wiki._api_key(login_client, bearer, store, team)
    settings = Settings(base_url=wiki.ones.SITE, team_id=team, api_key=key, state_dir=directory)
    if 'request_id' in args and name != 'wiki_operation_status':
        _reserve(store, team, name, args, data)
    with closing(MemberJournal(directory, wiki._state_root())) as journal:
        try:
            return asyncio.run(_invoke(settings, journal, owner, bearer, csrf, name, args, data))
        except OnesError as exc:
            if exc.status in (401, 403) or exc.error_code in {'Unauthorized', 'Forbidden'}:
                raise wiki.WikiError('ONES denied this member access. Check the personal key scopes and page or web-session permissions.') from None
            if exc.status in (413, 429) or exc.error_code == 'TooManyRequests':
                raise wiki.WikiError('ONES rejected the operation due to a quota or request limit.') from None
            if exc.write_uncertain:
                raise wiki.WikiError('ONES write outcome is unconfirmed. Check the original request_id.') from None
            raise wiki.WikiError('ONES rejected the wiki request or could not be reached.') from None
        except ValueError as exc:
            # Library validation sometimes interpolates document text or operation fields.
            if 'request_id' in str(exc):
                raise wiki.WikiError('This request_id is unavailable for the requested change.') from None
            if 'revision' in str(exc):
                raise wiki.WikiError('The revision is unavailable for this member, team or page. Read a fresh baseline.') from None
            raise wiki.WikiError('Invalid native wiki operation, document, target or upload. Check the arguments and reading baseline.') from None


async def _invoke(settings, journal, owner, bearer, csrf, name, args, data):
    filename = args.pop('filename', None)
    args.pop('content_base64', None)
    async with MemberClient(settings, filename, data) as client:
        editor = MemberEditor(client, journal, owner, filename)
        if name == 'wiki_operation_status':
            entry = journal.get(args['request_id'])
            if entry is None:
                return {'request_id': args['request_id'], 'state': 'prepared', 'saved': None, 'verified': False}
            if entry['intent']['kind'] != 'page_move':
                return await editor.status(**args)
        if name in {'wiki_operation_status', 'wiki_read_page_tree', 'wiki_move_page'}:
            auth = SessionAuth(access_token=bearer, **({'csrf_token': csrf} if csrf else {}))
            auth._managed_scope = owner
            transport = httpx.AsyncHTTPTransport(verify=wiki.ones.tls_context(), trust_env=False)
            async with LegacyWikiClient(settings, auth, transport=transport) as legacy:
                mover = PageMovementService(editor, legacy)
                if name == 'wiki_read_page_tree':
                    return await mover.read_tree(**args)
                if name == 'wiki_move_page':
                    return await mover.move(**args)
                return await mover.status(**args)
        if name == 'wiki_read_page':
            return await editor.read(**args)
        if name == 'wiki_preview_edit':
            return await editor.preview(**args)
        if name == 'wiki_edit_page':
            args.setdefault('operations', [])
            return await editor.edit(**args)
        if name == 'wiki_resume_upload':
            return await editor.resume_upload(**args)
        if name == 'wiki_upload_file':
            # The library selects its SVG parser by suffix. All local names are generated.
            suffix = '.svg' if filename.lower().endswith('.svg') else '.bin'
            with tempfile.TemporaryDirectory(dir=settings.state_dir) as stage:
                path = Path(stage) / ('payload' + suffix)
                path.write_bytes(data)
                return await editor.upload(file_path=str(path), **args)
        raise wiki.WikiError('Unknown native wiki operation.')
