"""Offline checks for the shared-identity broker's service boundary."""

import base64
import sys
import json
import os
from pathlib import Path
import unittest
from unittest.mock import Mock, call, patch
from urllib.parse import parse_qs, urlsplit


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import query_tools as tools


class QueryToolsTest(unittest.TestCase):
    def setUp(self):
        # Catch accidental live calls, including calls made during negative tests.
        for target in ('socket.getaddrinfo', 'socket.socket.connect'):
            guard = patch(target, side_effect=AssertionError('network disabled'))
            transport = guard.start()
            self.addCleanup(guard.stop)
            self.addCleanup(transport.assert_not_called)

    def test_descriptors_are_closed_and_independent(self):
        expected = {
            'ones_search_tasks': ({'query', 'mine', 'team'}, set()),
            'confluence_search_pages': ({'query'}, set()),
            'confluence_get_page': ({'page_id'}, {'page_id'}),
            'confluence_sync_spaces': (set(), set()),
            'confluence_sync_pages': ({'space_key', 'root_page_id'}, set()),
            'confluence_sync_page': ({'page_id'}, {'page_id'}),
            'confluence_sync_attachment': ({'attachment_id'}, {'attachment_id'}),
            'sonarqube_search_projects': ({'query'}, set()),
            'sonarqube_get_quality_gate': ({'project_key'}, {'project_key'}),
            'wiki_tool_info': (set(), set()),
            'wiki_list_spaces': ({'team'}, set()),
            'wiki_read_page': ({'page_id', 'team', 'include_content'}, {'page_id'}),
            'wiki_preview_edit': ({'page_id', 'team', 'title', 'base_revision', 'operations'}, {'page_id', 'operations'}),
            'wiki_edit_page': ({'page_id', 'team', 'request_id', 'base_revision', 'title', 'operations'},
                               {'page_id', 'request_id', 'base_revision'}),
            'wiki_operation_status': ({'request_id'}, {'request_id'}),
            'wiki_create_page': ({'team', 'space_id', 'parent_page_id', 'title', 'markdown', 'request_id'}, {'title', 'request_id'}),
        }
        descriptors = tools.list_tools()
        self.assertEqual(len({d['name'] for d in descriptors}), len(descriptors))
        for tool in json.loads(json.dumps(descriptors)):
            self.assertTrue(tool['description'])
            schema = tool['inputSchema']
            self.assertEqual(schema['type'], 'object')
            self.assertFalse(schema['additionalProperties'])
            if tool['name'].startswith(('gitlab_', 'devops_', 'reviewboard_')):
                continue
            properties, required = expected.pop(tool['name'])
            self.assertEqual(set(schema['properties']), properties)
            self.assertEqual(set(schema.get('required', [])), required)
        self.assertFalse(expected)
        descriptors[0]['inputSchema']['properties'].clear()
        self.assertTrue(tools.list_tools()[0]['inputSchema']['properties'])

    def test_ones_uses_current_call_credentials_and_filters(self):
        result = {'userUUID': 'u1', 'teamUUID': 't1', 'items': [], 'hasMore': False}
        with patch.object(tools._ones, 'run', return_value=result) as run:
            self.assertEqual(tools.call_tool('ones_search_tasks', {}, 'first', 'fixture 1'), result)
            tools.call_tool('ones_search_tasks', {'mine': True, 'team': 't-2', 'query': '修复'}, 'second', 'fixture 2')
        self.assertEqual(run.call_args_list, [call('first', 'fixture 1', '', False, None),
                                              call('second', 'fixture 2', '修复', True, 't-2')])

    def test_confluence_verifies_identity_and_returns_packaged_fields(self):
        identity = {'type': 'known', 'username': 'caller'}
        row = {'id': '42', 'title': 'Sample'}
        page = {**row, 'type': 'page', 'body': {'storage': {'value': '<p>Body</p>'}}}
        with patch.object(tools.http.client, 'HTTPSConnection') as connect, patch.object(
            tools._confluence, 'get_json', side_effect=[identity, {'results': [row]}, identity, page]
        ) as get:
            pages = tools.call_tool('confluence_search_pages', {'query': '规格'}, 'CALLER', 'first')
            detail = tools.call_tool('confluence_get_page', {'page_id': '42'}, 'CALLER', 'second')
        self.assertEqual(pages, {'username': 'caller', 'pages': [row]})
        self.assertEqual(detail['page'], {**row, 'storage': '<p>Body</p>'})
        self.assertEqual([c.args[0] for c in connect.call_args_list], ['wiki.poissonsoft.com'] * 2)
        self.assertEqual(connect.return_value.close.call_count, 2)
        paths = [c.args[2] for c in get.call_args_list]
        self.assertEqual(paths[::2], ['/rest/api/user/current'] * 2)
        self.assertIn('title ~ "规格"', parse_qs(urlsplit(paths[1]).query)['cql'][0])
        self.assertEqual(paths[3], '/rest/api/content/42?expand=body.storage')
        for request, password in zip(get.call_args_list[::2], ['first', 'second']):
            auth = request.args[1]['Authorization']
            self.assertEqual(auth, 'Basic ' + base64.b64encode(f'CALLER:{password}'.encode()).decode())

    def test_confluence_identity_mismatch_stops_before_content(self):
        with patch.object(tools.http.client, 'HTTPSConnection') as connect, patch.object(
            tools._confluence, 'get_json', return_value={'type': 'known', 'username': 'other'}
        ) as get, self.assertRaises(tools.ToolExecutionError):
            tools.call_tool('confluence_get_page', {'page_id': '42'}, 'caller', 'fixture')
        self.assertEqual(get.call_count, 1)
        connect.return_value.close.assert_called_once_with()

    def test_sonar_project_list_and_gate(self):
        results = [{'username': 'a', 'projects': []}, {'username': 'b', 'projectKey': 'x:y', 'qualityGate': {'status': 'OK'}}]
        with patch.object(tools._sonar, 'run_query', side_effect=results) as run:
            self.assertEqual(tools.call_tool('sonarqube_search_projects', {'query': '测试'}, 'a', 'first'), results[0])
            self.assertEqual(tools.call_tool('sonarqube_get_quality_gate', {'project_key': 'x:y'}, 'b', 'second'), results[1])
        self.assertEqual(run.call_args_list, [call('a', 'first', '测试', None), call('b', 'second', None, 'x:y')])

    def test_invalid_input_is_rejected_before_authentication(self):
        cases = [('bad-tool-secret', {}), ([], {}), ('ones_search_tasks', None), ('ones_search_tasks', []),
                 ('ones_search_tasks', {'mine': 1}), ('ones_search_tasks', {'team': '../a'}),
                 ('ones_search_tasks', {'query': None}), ('ones_search_tasks', {'query': 'A' * 257}),
                 ('ones_search_tasks', {'query': 'x\n'}), ('confluence_search_pages', {'query': '//example.invalid/x'}),
                 ('confluence_search_pages', {'query': 'https://example.invalid/x'}),
                 ('confluence_get_page', {}), ('confluence_get_page', {'page_id': 42}),
                 ('confluence_get_page', {'page_id': '４２'}), ('confluence_get_page', {'page_id': '42?a=1'}),
                 ('sonarqube_get_quality_gate', {}), ('sonarqube_get_quality_gate', {'project_key': 'https://example.invalid'}),
                 ('wiki_read_page', {}), ('wiki_read_page', {'page_id': '../x'}), ('wiki_create_page', {'title': '测试'}),
                 ('wiki_edit_page', {'page_id': 'page1', 'request_id': 'req1', 'base_revision': 'ab'}),
                 ('wiki_tool_info', {'token': 'secret'})]
        for descriptor in tools.list_tools():
            for key in ('username', 'password', 'assignee', 'identity', 'url', 'base_url', 'headers'):
                cases.append((descriptor['name'], {key: 'private-value'}))
        for name, arguments in cases:
            with self.subTest(name=name, arguments=arguments), self.assertRaises(tools.ToolInputError) as error:
                tools.call_tool(name, arguments, 'caller', 'fixture')
            self.assertNotIn('private-value', str(error.exception))
            self.assertNotIn('bad-tool-secret', str(error.exception))

    def test_wiki_info_does_not_call_ones(self):
        self.assertEqual(tools.call_tool('wiki_tool_info', {}, 'caller', 'fixture')['apiKeyName'], 'multica-ones-mcp-plus')

    def test_wiki_scopes_accept_colon_names(self):
        from adapters import ones_wiki
        payload = [
            {'category': 'wiki', 'scopes': [
                {'value': 'read:wiki:page'}, {'value': 'read:wiki:space'}, {'value': 'create:wiki:page'},
            ]},
            {'category': 'project', 'scopes': [{'value': 'read:project:issue'}, {'value': 'https://example.invalid/scope'}]},
        ]
        with patch.object(ones_wiki, '_open', return_value=payload):
            values = ones_wiki._wiki_scopes(Mock(), 'bearer', 'org1')
        self.assertEqual(values, ['create:wiki:page', 'read:wiki:page', 'read:wiki:space'])

    def test_no_environment_credential_fallback(self):
        with patch.dict(os.environ, {'VERTEX_DOMAIN_USER': 'env-user', 'VERTEX_DOMAIN_PASSWORD': 'env-password'}), patch.object(
            tools._ones, 'run'
        ) as run:
            for username, password in [(None, 'fixture'), ('', 'fixture'), (' a', 'fixture'), ('a:b', 'fixture'),
                                       ('a\nb', 'fixture'), ('a', None), ('a', ''), ('a', 3)]:
                with self.subTest(username=username), self.assertRaises(tools.ToolInputError):
                    tools.call_tool('ones_search_tasks', {}, username, password)
            run.assert_not_called()

    def test_service_failure_has_no_secret_or_exception_context(self):
        upstream = Mock(side_effect=RuntimeError('raw fixture-password session-cookie'))
        with patch.object(tools._sonar, 'run_query', upstream), self.assertRaises(tools.ToolExecutionError) as error:
            tools.call_tool('sonarqube_search_projects', {}, 'caller', 'fixture-password')
        self.assertNotIn('fixture-password', str(error.exception))
        self.assertNotIn('session-cookie', str(error.exception))
        self.assertIsNone(error.exception.__context__)

    def test_devops_client_reuses_the_cached_access_token(self):
        from adapters import account as account_mod
        account = account_mod.Account('caller', 'pw', token='devops-token')
        api = Mock()
        api.use_token.return_value = api
        with patch.object(tools._devops, 'DevOpsClient', return_value=api) as client:
            self.assertIs(tools._devops._client('caller', 'pw', account), api)
        client.assert_called_once_with('caller', 'pw', account)
        api.use_token.assert_called_once_with('devops-token')
        api.login.assert_not_called()

    def test_devops_login_caches_a_new_access_token_on_the_account(self):
        from adapters import account as account_mod
        account = account_mod.Account('caller', 'pw')
        payload = {'code': 0, 'user_data': {'uid': 'u1', 'userName': 'Caller'},
                   'token_data': {'access_token': 'fresh-token'}}
        with patch.object(tools._devops, '_request', return_value=(200, payload)):
            api = tools._devops.DevOpsClient('caller', 'pw', account).login()
        self.assertEqual(api.auth, 'Bearer fresh-token')
        self.assertEqual(account.token, 'fresh-token')
        self.assertEqual(account.issued, 'fresh-token')

    def test_reviewboard_comment_ship_it_and_list_dispatch(self):
        with patch.object(tools._devops, 'list_reviews', return_value={'ok': True}) as fn:
            self.assertEqual(tools.call_tool('reviewboard_list_reviews', {'review_id': '42'}, 'caller', 'pw'),
                             {'ok': True})
        fn.assert_called_once_with('caller', 'pw', '42')
        with patch.object(tools._devops, 'add_comment', return_value={'ok': True}) as fn:
            tools.call_tool('reviewboard_add_comment',
                            {'review_id': '42', 'comment': 'looks fine', 'reply_to': '7', 'confirm': True},
                            'caller', 'pw')
        fn.assert_called_once_with('caller', 'pw', review_id='42', comment='looks fine', reply_to='7', confirm=True)
        with patch.object(tools._devops, 'ship_it', return_value={'ok': True}) as fn:
            tools.call_tool('reviewboard_ship_it', {'review_id': '42', 'confirm': True}, 'caller', 'pw')
        fn.assert_called_once_with('caller', 'pw', review_id='42', comment='', confirm=True)
        for name, args in [('reviewboard_add_comment', {'review_id': '42', 'comment': 'x'}),
                           ('reviewboard_ship_it', {'review_id': '42'})]:
            with self.subTest(name=name), self.assertRaises(tools.ToolInputError):
                tools.call_tool(name, args, 'caller', 'pw')


if __name__ == '__main__':
    unittest.main()
