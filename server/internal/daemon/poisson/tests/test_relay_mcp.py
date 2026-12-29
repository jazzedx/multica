import base64
import contextlib
import io
import json
from pathlib import Path
import shutil
import tempfile
import subprocess
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import relay_mcp


class RelayMCPTest(unittest.TestCase):
    def rpc(self, adapter, method, params, user='first'):
        return relay_mcp.dispatch({'adapter': adapter, 'username': user, 'secret': 'fixture-' + user,
                                   'rpc': {'jsonrpc': '2.0', 'id': 4, 'method': method, 'params': params}})

    def enter(self, manager):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        return stack.enter_context(manager)

    def test_discovery_is_scoped_and_matches_dispatch(self):
        groups = {'ones': {'who_am_i'},
                  'confluence': {'confluence_get_page', 'confluence_search'},
                  'sonarqube': {'sonarqube_get_quality_gate', 'sonarqube_search_projects'} | relay_mcp.sonar_tools.NAMES,
                  'nexus': set(relay_mcp.nexus_tools.NAMES),
                  'ones-wiki': {'wiki_tool_info', 'wiki_read_page', 'wiki_preview_edit', 'wiki_edit_page',
                                'wiki_operation_status', 'wiki_read_page_tree', 'wiki_move_page',
                                'wiki_upload_file', 'wiki_resume_upload'}}
        self.enter(patch.object(relay_mcp.relay_wiki, 'extension', return_value=None))
        self.enter(patch.object(relay_mcp.ones_official, 'tools', return_value=[{'name': 'who_am_i'}]))
        self.enter(patch.object(relay_mcp.confluence_mcp, 'available', return_value=True))
        self.enter(patch.object(relay_mcp.confluence_mcp, 'tools', return_value=[
            {'name': 'confluence_get_page', 'description': 'upstream'}, {'name': 'confluence_search'}]))
        unknown = {'error': {'code': -32602, 'message': 'Unknown tool: gitlab_merge_merge_request'}}
        self.enter(patch.object(relay_mcp.ones_official, 'call', return_value=unknown))
        self.enter(patch.object(relay_mcp.confluence_mcp, 'call', return_value=unknown))
        for adapter, names in groups.items():
            listed = self.rpc(adapter, 'tools/list', {})
            self.assertEqual({t['name'] for t in listed['result']['tools']}, names)
            with patch.object(relay_mcp.query_tools, 'call_tool') as invoke:
                self.assertIn('error', self.rpc(adapter, 'tools/call', {'name': 'gitlab_merge_merge_request'}))
                invoke.assert_not_called()
        page = next(t for t in self.rpc('confluence', 'tools/list', {})['result']['tools'] if t['name'] == 'confluence_get_page')
        self.assertEqual(page['description'], 'upstream')

    def test_upstream_tools_are_proxied_with_the_callers_identity(self):
        answer = {'jsonrpc': '2.0', 'id': 1, 'result': {'content': [{'type': 'text', 'text': 'me'}]}}
        with patch.object(relay_mcp.ones_official, 'call', return_value=answer) as invoke:
            reply = self.rpc('ones', 'tools/call', {'name': 'who_am_i', 'arguments': {'x': 1}}, 'second')
        invoke.assert_called_once_with('who_am_i', {'x': 1}, 'second', 'fixture-second')
        self.assertEqual(reply, {'jsonrpc': '2.0', 'id': 4, 'result': answer['result']})
        with patch.object(relay_mcp.confluence_mcp, 'available', return_value=True), \
                patch.object(relay_mcp.confluence_mcp, 'call', return_value=answer) as invoke:
            self.rpc('confluence', 'tools/call', {'name': 'confluence_get_page', 'arguments': {'page_id': '1'}})
        invoke.assert_called_once()
        with patch.object(relay_mcp.confluence_mcp, 'available', return_value=False), \
                patch.object(relay_mcp.query_tools, 'call_tool', return_value={'ok': True}) as local:
            self.rpc('confluence', 'tools/call', {'name': 'confluence_get_page', 'arguments': {'page_id': '1'}})
        local.assert_called_once()

    def test_upstream_failure_keeps_basic_tools_and_explains(self):
        failure = relay_mcp.mcp_client.UpstreamError('ONES sign-in failed: fixture')
        with patch.object(relay_mcp.ones_official, 'tools', side_effect=failure):
            names = [t['name'] for t in self.rpc('ones', 'tools/list', {})['result']['tools']]
            self.assertEqual(names, ['ones_search_tasks', 'ones_official_status'])
            status = self.rpc('ones', 'tools/call', {'name': 'ones_official_status'})
        self.assertTrue(status['result']['isError'])
        self.assertIn('fixture', status['result']['content'][0]['text'])
        with patch.object(relay_mcp.ones_official, 'call', side_effect=failure):
            reply = self.rpc('ones', 'tools/call', {'name': 'who_am_i'})
        self.assertTrue(reply['result']['isError'])

    def test_a_reduced_list_is_flagged_and_a_complete_one_is_not(self):
        failure = relay_mcp.mcp_client.UpstreamError('fixture')
        for adapter, upstream in (('ones', relay_mcp.ones_official), ('confluence', relay_mcp.confluence_mcp)):
            with patch.object(upstream, 'tools', side_effect=failure):
                reduced = self.rpc(adapter, 'tools/list', {})['result']
            self.assertEqual(reduced['_meta'], {'multica/partial': True})
            with patch.object(upstream, 'tools', return_value=[{'name': 'who_am_i'}]):
                self.assertNotIn('_meta', self.rpc(adapter, 'tools/list', {})['result'])
        self.assertNotIn('_meta', self.rpc('ones-wiki', 'tools/list', {})['result'])

    def test_oversized_upstream_tools_are_trimmed_to_relay_budget(self):
        huge = {'name': 'who_am_i', 'description': 'x' * 500,
                'inputSchema': {'type': 'object', 'properties': {'q': {'type': 'string'}}}}
        upstream = [dict(huge, name=f'tool_{index}') for index in range(40)]
        with patch.object(relay_mcp, 'RELAY_TOOLS_JSON_BUDGET', 4096), \
                patch.object(relay_mcp.ones_official, 'tools', return_value=upstream):
            tools = self.rpc('ones', 'tools/list', {})['result']['tools']
        self.assertLess(len(tools), len(upstream))
        self.assertLessEqual(relay_mcp._tools_list_reply_size(tools), 4096)

    def test_upstream_schemas_and_annotations_reach_tools_list(self):
        confluence = [{'name': 'confluence_get_page', 'annotations': {'readOnlyHint': True},
                       'inputSchema': {'type': 'object', 'properties': {'page_id': {'type': 'string'}}, 'required': ['page_id']}},
                      {'name': 'confluence_upload_attachments', 'description': 'Bulk',
                       'inputSchema': {'type': 'object', 'properties': {'content_id': {'type': 'string'},
                                                                        'file_paths': {'type': 'string'}},
                                       'required': ['content_id', 'file_paths']}}]
        session = SimpleNamespace(request=lambda method, params, request_id=1: {'result': {'tools': confluence}})
        with patch.object(relay_mcp.confluence_mcp, 'available', return_value=True), \
                patch.object(relay_mcp.confluence_mcp, '_session', return_value=session), \
                patch.object(relay_mcp.confluence_mcp, '_close'):
            tools = {t['name']: t for t in self.rpc('confluence', 'tools/list', {})['result']['tools']}
        self.assertEqual(tools['confluence_get_page']['inputSchema']['required'], ['page_id'])
        self.assertEqual(tools['confluence_get_page']['annotations'], {'readOnlyHint': True})
        upload = tools['confluence_upload_attachments']['inputSchema']
        self.assertEqual(upload['required'], ['content_id', 'files'])
        self.assertEqual(upload['properties']['files']['items']['required'], ['filename', 'content_base64'])

        ones = [{'name': 'get_issue_details', 'annotations': {'readOnlyHint': True},
                 'inputSchema': {'type': 'object', 'properties': {'issueID': {'type': 'string'}}, 'required': ['issueID']}}]
        session = SimpleNamespace(request=lambda method, params, request_id=1: {'result': {'tools': ones}},
                                  close=lambda: None)
        with patch.object(relay_mcp.ones_official, '_session', return_value=session):
            tools = self.rpc('ones', 'tools/list', {})['result']['tools']
        self.assertEqual(tools[0]['inputSchema']['required'], ['issueID'])
        self.assertEqual(tools[0]['annotations'], {'readOnlyHint': True})

    def test_schemas_are_opened_before_tools_are_dropped(self):
        schema = {'type': 'object', 'properties': {f'field_{n}': {'type': 'string', 'description': 'x' * 80} for n in range(10)}}
        upstream = [{'name': f'tool_{index}', 'inputSchema': schema} for index in range(20)]
        upstream.append({'name': 'small', 'inputSchema': {'type': 'object', 'properties': {'q': {'type': 'string'}}, 'required': ['q']}})
        opened = [{'name': tool['name'], 'inputSchema': relay_mcp._DISCOVERY_SCHEMA} for tool in upstream]
        budget = relay_mcp._tools_list_reply_size(opened) + 200
        with patch.object(relay_mcp, 'RELAY_TOOLS_JSON_BUDGET', budget), \
                patch.object(relay_mcp.ones_official, 'tools', return_value=upstream):
            tools = self.rpc('ones', 'tools/list', {})['result']['tools']
        self.assertEqual(len(tools), len(upstream))
        self.assertLessEqual(relay_mcp._tools_list_reply_size(tools), budget)
        self.assertEqual(tools[-1]['inputSchema']['required'], ['q'])

    def test_malformed_upstream_entries_are_skipped(self):
        upstream = [{'name': 'who_am_i'}, {'description': 'no name'}, 'bad', {'name': ''}]
        with patch.object(relay_mcp.ones_official, 'tools', return_value=upstream):
            names = [t['name'] for t in self.rpc('ones', 'tools/list', {})['result']['tools']]
        self.assertEqual(names, ['who_am_i'])

    def test_non_upstream_errors_still_degrade(self):
        with patch.object(relay_mcp.ones_official, 'tools', side_effect=RuntimeError('fixture')):
            names = [t['name'] for t in self.rpc('ones', 'tools/list', {})['result']['tools']]
        self.assertEqual(names, ['ones_search_tasks', 'ones_official_status'])

    def test_sonarqube_tools_validate_before_sign_in(self):
        with patch.object(relay_mcp.sonar_tools, 'open_session') as session:
            reply = self.rpc('sonarqube', 'tools/call', {'name': 'change_security_hotspot_status',
                                                        'arguments': {'hotspotKey': 'h', 'status': 'REVIEWED'}})
            self.assertTrue(reply['result']['isError'])
            self.assertIn('resolution', reply['result']['content'][0]['text'])
            reply = self.rpc('sonarqube', 'tools/call', {'name': 'list_branches', 'arguments': {'projectKey': 'p', 'x': 1}})
            self.assertTrue(reply['result']['isError'])
            session.assert_not_called()
            session.return_value.get.return_value = {'branches': [{'name': 'main'}]}
            reply = self.rpc('sonarqube', 'tools/call', {'name': 'list_branches', 'arguments': {'projectKey': 'p'}})
        self.assertEqual(json.loads(reply['result']['content'][0]['text']), {'branches': [{'name': 'main'}]})
        account = session.call_args.args[0]
        self.assertEqual((account.username, account.secret, account.token), ('first', 'fixture-first', None))
        session.return_value.get.assert_called_once_with('/api/project_branches/list', {'project': 'p'})
        session.return_value.close.assert_called_once()

    def test_sonarqube_reuses_cached_token_and_reissues_when_rejected(self):
        sonar = relay_mcp.sonar_tools
        calls = []

        class FakeSession:
            def __init__(self, username, password=None, token=None):
                calls.append(('token', token) if token else ('password', password))
                if token == 'stale':
                    raise sonar.SonarError('SonarQube returned HTTP 401.', 401)
                self.token, self.posts = token, []

            def post(self, path, params):
                calls.append((path, params['name']))
                return {'token': 'fresh'} if path.endswith('/generate') else {}

            def get(self, path, params=None):
                return {'branches': []}

            def close(self):
                pass

        self.enter(patch.object(sonar, 'Session', FakeSession))
        message = {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {'name': 'list_branches', 'arguments': {'projectKey': 'p'}}}
        reply, issued = relay_mcp.respond({'adapter': 'sonarqube', 'username': 'u', 'secret': 'pw', 'token': 'cached', 'rpc': message})
        self.assertNotIn('isError', reply['result'])
        self.assertIsNone(issued)
        self.assertEqual(calls, [('token', 'cached')])
        calls.clear()
        reply, issued = relay_mcp.respond({'adapter': 'sonarqube', 'username': 'u', 'secret': 'pw', 'token': 'stale', 'rpc': message})
        self.assertEqual(issued, 'fresh')
        self.assertEqual(calls, [('token', 'stale'), ('password', 'pw'), ('/api/user_tokens/revoke', sonar.TOKEN_NAME),
                                 ('/api/user_tokens/generate', sonar.TOKEN_NAME), ('token', 'fresh')])
        calls.clear()
        _, issued = relay_mcp.respond({'adapter': 'sonarqube', 'username': 'u', 'secret': 'pw', 'rpc': {
            'jsonrpc': '2.0', 'id': 5, 'method': 'tools/call', 'params': {'name': 'sonarqube_search_projects', 'arguments': {}}}})
        self.assertEqual(issued, 'fresh')
        self.assertEqual(calls[0], ('password', 'pw'))
        with self.assertRaises(ValueError):
            relay_mcp.respond({'adapter': 'sonarqube', 'username': 'u', 'secret': 'pw', 'token': 'has space', 'rpc': message})

    def test_issued_token_is_wrapped_on_stdout(self):
        message = {'adapter': 'sonarqube', 'username': 'u', 'secret': 'pw',
                   'rpc': {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list', 'params': {}}}
        stdin, stdout = SimpleNamespace(buffer=io.BytesIO(json.dumps(message).encode())), SimpleNamespace(buffer=io.BytesIO())
        with patch.object(relay_mcp, 'respond', return_value=({'jsonrpc': '2.0', 'id': 1, 'result': {}}, 'fresh')), \
                patch.object(relay_mcp.sys, 'stdin', stdin), patch.object(relay_mcp.sys, 'stdout', stdout):
            self.assertEqual(relay_mcp.main(), 0)
        self.assertEqual(json.loads(stdout.buffer.getvalue()), {'reply': {'jsonrpc': '2.0', 'id': 1, 'result': {}}, 'token': 'fresh'})

    def test_two_callers_and_real_helper_protocol(self):
        with patch.object(relay_mcp.query_tools, 'call_tool', return_value={'ok': True}) as invoke:
            for user in ['first', 'second']:
                reply = self.rpc('ones', 'tools/call', {'name': 'ones_search_tasks', 'arguments': {}}, user)
                self.assertEqual(json.loads(reply['result']['content'][0]['text']), {'ok': True})
                invoke.assert_called_with('ones_search_tasks', {}, user, 'fixture-' + user)
        message = {'adapter': 'ones-wiki', 'username': 'fixture', 'secret': 'example',
                   'rpc': {'id': 7, 'jsonrpc': '2.0', 'method': 'tools/call', 'params': {'name': 'wiki_tool_info'}}}
        with tempfile.TemporaryDirectory() as temporary:
            adapter = Path(temporary)
            for file in [ROOT / 'relay_mcp.py', ROOT / 'query_tools.py']:
                shutil.copy(file, adapter)
            shutil.copytree(ROOT / 'adapters', adapter / 'adapters', ignore=shutil.ignore_patterns('__pycache__'))
            result = subprocess.run([sys.executable, '-I', '-B', str(adapter / 'relay_mcp.py')],
                                    cwd=adapter, input=json.dumps(message), capture_output=True, text=True, check=True)
        info = json.loads(json.loads(result.stdout)['result']['content'][0]['text'])
        self.assertEqual(info['name'], 'ones-mcp-plus')
        self.assertEqual('native_version' in info, relay_mcp.relay_wiki.extension() is not None)


class AdapterToolsetTest(unittest.TestCase):
    """The counted set is the service's own toolset, not ours plus theirs."""

    def rpc(self, adapter, method, params, user='u', secret='p'):
        return relay_mcp.dispatch({'adapter': adapter, 'username': user, 'secret': secret,
                                   'rpc': {'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params}})

    def test_ones_advertises_the_official_list_while_it_answers(self):
        official = [{'name': 'who_am_i'}, {'name': 'create_new_issue'}, {'name': 'get_issue_details'}]
        with patch.object(relay_mcp.ones_official, 'tools', return_value=official):
            names = [t['name'] for t in self.rpc('ones', 'tools/list', {})['result']['tools']]
        # ones_search_tasks answers only when the official endpoint is refused.
        self.assertEqual(names, ['who_am_i', 'create_new_issue', 'get_issue_details'])

    def test_ones_wiki_counts_the_package_toolset_only(self):
        with patch.object(relay_mcp.relay_wiki, 'extension', return_value=object()):
            names = [t['name'] for t in self.rpc('ones-wiki', 'tools/list', {})['result']['tools']]
        self.assertEqual(len(names), 9)
        self.assertEqual(set(names), {'wiki_tool_info', 'wiki_read_page', 'wiki_preview_edit', 'wiki_edit_page',
                                      'wiki_operation_status', 'wiki_read_page_tree', 'wiki_move_page',
                                      'wiki_upload_file', 'wiki_resume_upload'})

    def test_confluence_upload_offers_the_base64_form_only(self):
        listed = [{'name': 'confluence_get_page', 'description': 'page', 'inputSchema': {'type': 'object', 'properties': {}}},
                  {'name': 'confluence_upload_attachment', 'description': 'Upload an attachment.\n\nProvide the file either as a path.',
                   'inputSchema': {'type': 'object', 'properties': {'content_id': {'type': 'string'},
                                                                    'file_path': {'type': 'string'},
                                                                    'content_base64': {'type': 'string'},
                                                                    'filename': {'type': 'string'}},
                                   'required': ['content_id', 'file_path']}},
                  {'name': 'confluence_upload_attachments', 'description': 'Bulk',
                   'inputSchema': {'type': 'object', 'properties': {'file_paths': {'type': 'string'}}}}]
        session = SimpleNamespace(request=lambda method, params, request_id=1: {'result': {'tools': listed}})
        with patch.object(relay_mcp.confluence_mcp, '_session', return_value=session), \
                patch.object(relay_mcp.confluence_mcp, '_close'):
            tools = relay_mcp.confluence_mcp.tools('u', 'p')
        names = [tool['name'] for tool in tools]
        self.assertEqual(names, ['confluence_get_page', 'confluence_upload_attachment', 'confluence_upload_attachments'])
        upload = tools[1]
        self.assertNotIn('file_path', upload['inputSchema']['properties'])
        self.assertEqual(upload['inputSchema']['required'], ['content_id'])
        self.assertNotIn('Provide the file either', upload['description'])
        bulk = tools[2]
        self.assertNotIn('file_paths', bulk['inputSchema']['properties'])
        self.assertEqual(bulk['inputSchema']['required'], ['files'])
        self.assertEqual(bulk['inputSchema']['properties']['files']['type'], 'array')

    def test_confluence_multi_upload_uses_base64_per_file(self):
        calls = []
        def request(method, params):
            calls.append(params)
            return {'result': {'content': [{'type': 'text', 'text': '{"success":true}'}]}}
        session = SimpleNamespace(request=request)
        with patch.object(relay_mcp.confluence_mcp, '_session', return_value=session), \
                patch.object(relay_mcp.confluence_mcp, '_close'):
            reply = relay_mcp.confluence_mcp.call('confluence_upload_attachments', {
                'content_id': '1', 'files': [{'filename': 'a.txt', 'content_base64': 'YQ=='},
                                             {'filename': 'b.txt', 'content_base64': 'Yg=='}]}, 'u', 'p')
        self.assertEqual(len(calls), 2)
        self.assertEqual([c['arguments']['filename'] for c in calls], ['a.txt', 'b.txt'])
        self.assertTrue(all(c['name'] == 'confluence_upload_attachment' for c in calls))
        payload = json.loads(reply['result']['content'][0]['text'])
        self.assertEqual(payload['total'], 2)
        with patch.object(relay_mcp.confluence_mcp, '_session') as session:
            reply = relay_mcp.confluence_mcp.call('confluence_upload_attachments', {
                'content_id': '1', 'file_paths': '/etc/passwd'}, 'u', 'p')
            session.assert_not_called()
        self.assertIn('error', reply)

    def test_confluence_upload_states_and_enforces_the_relay_budget(self):
        tool = {'name': 'confluence_upload_attachment', 'description': 'Upload.',
                'inputSchema': {'type': 'object', 'properties': {'file_path': {'type': 'string'}}}}
        bulk = {'name': 'confluence_upload_attachments', 'description': 'Bulk',
                'inputSchema': {'type': 'object', 'properties': {'file_paths': {'type': 'string'}}}}
        limit = relay_mcp.confluence_mcp.UPLOAD_LIMIT_TEXT
        self.assertIn(limit, relay_mcp.confluence_mcp._upload_schema(tool)['description'])
        self.assertIn(limit, relay_mcp.confluence_mcp._multi_upload_schema(bulk)['description'])
        # The whole request, base64 included, must fit the relay's 1 MiB body cap.
        self.assertLess(relay_mcp.confluence_mcp.ENCODED_LIMIT + 64 * 1024, 1 << 20)
        half = base64.b64encode(b'x' * (relay_mcp.confluence_mcp.UPLOAD_LIMIT // 2 + 1)).decode()
        with patch.object(relay_mcp.confluence_mcp, '_session') as session:
            reply = relay_mcp.confluence_mcp.call('confluence_upload_attachments', {
                'content_id': '1', 'files': [{'filename': 'a.bin', 'content_base64': half},
                                             {'filename': 'b.bin', 'content_base64': half}]}, 'u', 'p')
            session.assert_not_called()
        self.assertIn(limit, reply['error']['message'])
        whole = base64.b64encode(b'x' * (relay_mcp.confluence_mcp.UPLOAD_LIMIT + 1)).decode()
        with patch.object(relay_mcp.confluence_mcp, '_session') as session:
            reply = relay_mcp.confluence_mcp.call('confluence_upload_attachment', {
                'content_id': '1', 'filename': 'a.bin', 'content_base64': whole}, 'u', 'p')
            session.assert_not_called()
        self.assertIn(limit, reply['error']['message'])

    def test_confluence_upload_refuses_a_station_path(self):
        with patch.object(relay_mcp.confluence_mcp, '_session') as session:
            reply = relay_mcp.confluence_mcp.call('confluence_upload_attachment',
                                                  {'content_id': '1', 'file_path': '/etc/passwd'}, 'u', 'p')
            session.assert_not_called()
        self.assertIn('content_base64', reply['error']['message'])
        with patch.object(relay_mcp.confluence_mcp, '_session') as session:
            reply = relay_mcp.confluence_mcp.call('confluence_upload_attachment', {'content_id': '1'}, 'u', 'p')
            session.assert_not_called()
        self.assertIn('error', reply)


class DevopsRbtAdapterTest(unittest.TestCase):
    def rpc(self, adapter, method, params):
        return relay_mcp.dispatch({'adapter': adapter, 'username': 'alice', 'secret': 'pw',
                                   'rpc': {'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params}})

    def test_devops_adapter_lists_and_calls_ci_cd_tools(self):
        listed = self.rpc('devops', 'tools/list', {})
        names = {tool['name'] for tool in listed['result']['tools']}
        self.assertIn('devops_list_apps', names)
        self.assertIn('devops_get_build', names)
        self.assertIn('devops_build', names)
        self.assertIn('devops_merge', names)
        self.assertNotIn('reviewboard_get_review', names)
        with patch.object(relay_mcp.query_tools, 'call_tool', return_value={'ok': True}) as call:
            reply = self.rpc('devops', 'tools/call', {'name': 'devops_get_build',
                                                       'arguments': {'build_id': '12', 'tail': '20'}})
        self.assertNotIn('error', reply)
        self.assertEqual(reply['result']['content'][0]['text'], '{"ok": true}')
        self.assertEqual(call.call_args.args, ('devops_get_build', {'build_id': '12', 'tail': '20'}, 'alice', 'pw'))
        self.assertEqual(call.call_args.kwargs['account'].username, 'alice')

    def test_rbt_adapter_lists_and_calls_reviewboard_tools(self):
        listed = self.rpc('rbt', 'tools/list', {})
        names = {tool['name'] for tool in listed['result']['tools']}
        for name in ('reviewboard_list_reviews', 'reviewboard_add_comment', 'reviewboard_ship_it',
                     'reviewboard_create_review', 'reviewboard_search_reviews'):
            self.assertIn(name, names)
        self.assertNotIn('devops_list_apps', names)
        with patch.object(relay_mcp.query_tools, 'call_tool', return_value={'ok': True}) as call:
            reply = self.rpc('rbt', 'tools/call', {'name': 'reviewboard_list_reviews',
                                                    'arguments': {'review_id': '42'}})
        self.assertNotIn('error', reply)
        call.assert_called_once_with('reviewboard_list_reviews', {'review_id': '42'}, 'alice', 'pw')
        with patch.object(relay_mcp.query_tools, 'call_tool', return_value={'ok': True}) as call:
            reply = self.rpc('rbt', 'tools/call', {'name': 'reviewboard_ship_it',
                                                    'arguments': {'review_id': '42', 'confirm': True}})
        self.assertNotIn('error', reply)
        call.assert_called_once_with('reviewboard_ship_it', {'review_id': '42', 'confirm': True}, 'alice', 'pw')
