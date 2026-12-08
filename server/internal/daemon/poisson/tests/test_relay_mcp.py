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

    def test_discovery_is_scoped_and_matches_dispatch(self):
        groups = {'ones': {'ones_search_tasks'}, 'confluence': {'confluence_get_page', 'confluence_search_pages'},
                  'sonarqube': {'sonarqube_get_quality_gate', 'sonarqube_search_projects'},
                  'ones-wiki': {'wiki_tool_info', 'wiki_list_spaces', 'wiki_read_page', 'wiki_create_page',
                                'wiki_edit_page', 'wiki_operation_status', 'wiki_preview_edit'}}
        self.enterContext(patch.object(relay_mcp.relay_wiki, 'extension', return_value=None))
        for adapter, names in groups.items():
            listed = self.rpc(adapter, 'tools/list', {})
            self.assertEqual({t['name'] for t in listed['result']['tools']}, names)
            with patch.object(relay_mcp.query_tools, 'call_tool') as invoke:
                self.assertIn('error', self.rpc(adapter, 'tools/call', {'name': 'gitlab_merge_merge_request'}))
                invoke.assert_not_called()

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
