"""Offline adapter contract against the installed service and a private test journal."""
import asyncio
import base64
from contextlib import closing
import hashlib
import json
import os
import ssl
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import relay_mcp
from adapters import ones_wiki, relay_wiki

native = relay_wiki.extension()


@unittest.skipUnless(native, 'optional ones-mcp-plus 0.5.0 is not installed')
class NativeWikiTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(ones_wiki, '_state_root', return_value=self.root))
        self.enterContext(patch.object(Path, 'home', return_value=self.root))
        self.enterContext(patch.dict(os.environ, ONES_SESSION_FILE='/unavailable', ONES_API_KEY='operator',
                                     ONES_STATE_DIR='/unavailable', ONES_BASE_URL='https://invalid.example'))
        self.login_client = Mock(org_uuid='org', csrf='caller-csrf')
        self.enterContext(patch.object(ones_wiki.ones, 'Client', return_value=self.login_client))
        self.enterContext(patch.object(ones_wiki.ones, 'tls_context', return_value=ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)))
        self.bearer = 'session-first'
        self.member = 'first'
        self.teams = ['team']
        self.login = self.enterContext(patch.object(ones_wiki.ones, 'login', side_effect=lambda *_: self.bearer))
        self.login_client.request.side_effect = lambda *_a, **_kw: {'user': {'uuid': self.member},
                    'teams': [{'uuid': team} for team in self.teams]}
        self.key = self.enterContext(patch.object(ones_wiki, '_api_key', side_effect=lambda *_: 'personal-' + self.member))
        self.document = {'blocks': [{'id': 'title', 'type': 'text', 'heading': 1, 'text': [{'insert': 'Title'}]},
                                    {'id': 'body', 'type': 'text', 'text': [{'insert': 'original'}]}]}
        self.tree = [{'uuid': name, 'title': name, 'space_uuid': 'space', 'parent_uuid': parent,
                      'is_can_edit': True, 'can_attach_child_pages': True}
                     for name, parent in [('root', ''), ('page', 'root'), ('sibling', 'root')]]
        self.writes = []
        self.uploads = []
        self.moves = []
        self.fail_upload = False
        self.enterContext(patch.object(native.httpx.AsyncClient, 'send', autospec=True, side_effect=self.respond))

    async def respond(self, client, request, **kwargs):
        api_path = request.url.path
        if '/openapi/' in api_path:
            self.assertEqual(request.headers['authorization'], 'Bearer personal-' + self.member)
            if request.method == 'GET':
                result = {'id': 'page', 'title': 'Title', 'refType': 'collaboration', 'spaceID': 'space',
                          'parentID': 'root', 'content': json.dumps(self.document)}
            elif api_path.endswith('/attachments') or api_path.endswith('/resources'):
                self.uploads.append(await request.aread())
                if self.fail_upload:
                    return native.httpx.Response(502, text='sensitive upstream diagnostics')
                result = {'id': 'file', 'downloadURL': 'https://invalid.example/temporary-secret'}
            elif api_path.endswith('/cards'):
                result = {'id': 'card'}
            else:
                self.writes.append(api_path)
                self.document = json.loads(json.loads(request.content)['content'])
                result = {}
            return native.httpx.Response(200, json={'result': 'SUCCESS', 'data': result})
        self.assertEqual(request.headers['authorization'], 'Bearer ' + self.bearer)
        if request.method == 'POST':
            self.assertEqual(request.headers['x-csrf-token'], 'caller-csrf')
            self.moves.append(json.loads(request.content))
            self.tree[1], self.tree[2] = self.tree[2], self.tree[1]
        return native.httpx.Response(200, json={'pages': self.tree})

    def rpc(self, name, **arguments):
        return relay_mcp.dispatch({'adapter': 'ones-wiki', 'username': self.member, 'secret': 'fixture',
                'rpc': {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': name, 'arguments': arguments}}})['result']

    def invoke(self, name, **arguments):
        response = self.rpc(name, **arguments)
        self.assertFalse(response.get('isError'), response)
        return json.loads(response['content'][0]['text'])

    def error(self, name, **args):
        result = self.rpc(name, **args)
        self.assertTrue(result['isError'])
        return result['content'][0]['text']

    def baseline(self):
        return self.invoke('wiki_read_page', page_id='page', native=True)['base_revision']

    def test_discovery_and_unavailable_extension(self):
        tools = relay_mcp.adapter_tools('ones-wiki')
        self.assertEqual(len(tools), 11)
        self.assertEqual(len(relay_wiki.NEW_TOOLS & {tool['name'] for tool in tools}), 4)
        info = self.invoke('wiki_tool_info')
        self.assertIn('set_table_cell', info['native_operations'])
        self.login.assert_not_called()
        self.assertEqual(info['upload_limit_bytes'], relay_wiki.UPLOAD_LIMIT)
        with patch.object(relay_wiki, 'extension', return_value=None):
            self.assertEqual(sum(len(relay_mcp.adapter_tools(a)) for a in relay_mcp.TOOLS), 12)
            self.assertNotIn('native_version', self.invoke('wiki_tool_info'))

    def test_native_preview_edit_conflict_status_and_identity(self):
        op = {'op': 'edit_text', 'block_id': 'body', 'old': 'original', 'new': 'edited'}
        args = {'page_id': 'page', 'operations': [op], 'base_revision': self.baseline()}
        self.assertFalse(self.invoke('wiki_preview_edit', **args)['saved'])
        self.assertEqual(self.writes, [])
        self.assertTrue(self.invoke('wiki_edit_page', request_id='edit', **args)['verified'])
        self.assertTrue(self.invoke('wiki_edit_page', request_id='edit', **args)['verified'])
        self.assertTrue(self.invoke('wiki_operation_status', request_id='edit')['verified'])
        conflict = {**args, 'operations': [{**op, 'new': 'overlap'}]}
        self.assertEqual(self.invoke('wiki_edit_page', request_id='other', **conflict)['state'], 'conflict')
        self.assertEqual(len(self.writes), 1)
        self.assertIn('different', self.error('wiki_edit_page', request_id='edit', **conflict))
        self.member = 'second'
        self.assertIn('No accessible', self.error('wiki_operation_status', request_id='edit'))
        self.assertIn('revision', self.error('wiki_edit_page', request_id='edit', **args))
        self.member = 'first'
        self.teams = ['another']
        self.assertIn('No accessible', self.error('wiki_operation_status', request_id='edit'))
        self.assertIn('revision', self.error('wiki_preview_edit', **args))

    def test_move_uses_current_caller_session_and_verified_tree(self):
        rev = self.invoke('wiki_read_page_tree', space_id='space', recursive=True)['tree_revision']
        self.bearer = 'rotated-session'
        args = dict(page_id='page', request_id='move', position='after', reference_page_id='sibling', tree_revision=rev)
        result = self.invoke('wiki_move_page', **args)
        self.assertTrue(result['moved'])
        self.assertFalse(result['content_written'])
        self.assertTrue(self.invoke('wiki_move_page', **args)['verified'])
        self.assertTrue(self.invoke('wiki_operation_status', request_id='move')['moved'])
        self.assertEqual(self.moves, [{'previous_relation': 'brother', 'previous_uuid': 'sibling'}])
        self.assertEqual(self.writes, [])

    def test_upload_resume_and_repeated_request(self):
        binary = b'\x00\xffPDF fixture'
        args = dict(page_id='page', request_id='upload', placement='attachment_only', kind='attachment',
                    filename='example.pdf', content_base64=base64.b64encode(binary).decode())
        initial = self.invoke('wiki_upload_file', **args)
        self.assertEqual(initial['upload']['name'], 'example.pdf')
        self.assertEqual(initial['upload']['sha256'], hashlib.sha256(binary).hexdigest())
        self.assertNotIn('temporary-secret', str(initial))
        self.assertEqual(self.invoke('wiki_upload_file', **args)['upload'], initial['upload'])
        args2 = dict(source_request_id='upload', request_id='resume', base_revision=self.baseline())
        self.assertTrue(self.invoke('wiki_resume_upload', **args2)['verified'])
        self.assertTrue(self.invoke('wiki_resume_upload', **args2)['verified'])
        self.assertTrue(self.invoke('wiki_operation_status', request_id='resume')['verified'])
        self.assertEqual(len(self.writes), 1)
        self.assertEqual(len(self.uploads), 1)
        self.assertIn(binary, self.uploads[0])
        self.assertIn(b'filename="example.pdf"', self.uploads[0])
        self.assertIn('different', self.error('wiki_upload_file', **{**args, 'filename': 'different.pdf'}))
        self.assertFalse(list(self.root.rglob('payload.*')))

    def test_legacy_and_native_request_ids_share_one_reservation(self):
        args = dict(parent_page_id='root', title='New', request_id='legacy')
        with patch.object(ones_wiki, '_create', return_value={'page_id': 'new', 'verified': True}) as create:
            created = self.invoke('wiki_create_page', **args)
            self.assertEqual(self.invoke('wiki_operation_status', request_id='legacy'), created)
            self.assertEqual(self.invoke('wiki_create_page', **args), created)
            create.assert_called_once()
        native_edit = dict(page_id='page', base_revision=self.baseline(), title='Changed')
        self.assertIn('different', self.error('wiki_edit_page', request_id='legacy', **native_edit))
        self.invoke('wiki_upload_file', page_id='page', kind='attachment', request_id='native',
                    placement='attachment_only', filename='note.txt', content_base64='eA==')
        self.assertIn('different', self.error('wiki_create_page', **{**args, 'request_id': 'native'}))
        with patch.object(relay_wiki, 'extension', return_value=None):
            self.assertIn('extension', self.error('wiki_operation_status', request_id='native'))
        self.assertEqual(self.writes, [])

    def test_member_journals_share_resource_locks_only(self):
        async def check(first, second):
            for kind in ('page_lock', 'space_lock'):
                args = ('https://example.org', 'team', 'resource')
                async with getattr(first, kind)(*args):
                    with self.assertRaises(ValueError):
                        async with getattr(second, kind)(*args, timeout=0.01):
                            self.fail('member journals must serialize writes to the same resource')
                async with getattr(second, kind)(*args, timeout=0.01):
                    pass
        with (closing(native.MemberJournal(self.root / 'first', self.root)) as first,
              closing(native.MemberJournal(self.root / 'second', self.root)) as second):
            first.begin('request', {'page_id': 'page'})
            self.assertIsNone(second.get('request'))
            asyncio.run(check(first, second))

    def test_upload_argument_rejection_and_uncertain_status(self):
        args = dict(page_id='page', request_id='upload', placement='attachment_only', kind='attachment',
                    filename='example.pdf', content_base64='eA==')
        for change in ({'filename': '../sample'}, {'filename': 'C:\\sample'}, {'file_path': '/sample'},
                       {'content_base64': '%'}, {'content_base64': base64.b64encode(b'x' * (relay_wiki.UPLOAD_LIMIT+1)).decode()}):
            self.error('wiki_upload_file', **{**args, **change})
        self.login.assert_not_called()
        self.fail_upload = True
        self.assertIn('unconfirmed', self.error('wiki_upload_file', **args))
        self.assertEqual(self.invoke('wiki_operation_status', request_id='upload')['state'], 'upload_unconfirmed')
        self.assertEqual(self.invoke('wiki_upload_file', **args)['state'], 'upload_unconfirmed')
        self.assertEqual(len(self.uploads), 1)
