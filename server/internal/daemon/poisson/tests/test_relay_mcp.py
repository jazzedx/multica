import contextlib
import json
from pathlib import Path
import shutil
import tempfile
import subprocess
import sys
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
        groups = {'ones': {'ones_search_tasks', 'who_am_i'},
                  'confluence': {'confluence_get_page', 'confluence_search_pages', 'confluence_search'},
                  'sonarqube': {'sonarqube_get_quality_gate', 'sonarqube_search_projects'} | relay_mcp.sonar_tools.NAMES,
                  'ones-wiki': {'wiki_tool_info', 'wiki_list_spaces', 'wiki_read_page', 'wiki_create_page',
                                'wiki_edit_page', 'wiki_operation_status', 'wiki_preview_edit'}}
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

    def test_sonarqube_tools_validate_before_sign_in(self):
        with patch.object(relay_mcp.sonar_tools, 'Session') as session:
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
        session.assert_called_once_with('first', 'fixture-first')
        session.return_value.get.assert_called_once_with('/api/project_branches/list', {'project': 'p'})
        session.return_value.close.assert_called_once()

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
