import contextlib
import io
import json
import sys
from pathlib import Path
import unittest
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import relay_mcp


def envelope(adapter, name='site_provision', args=None):
    return {'adapter': adapter, 'username': 'alice', 'secret': 'pw',
            'rpc': {'jsonrpc': '2.0', 'id': 7, 'method': 'tools/call',
                    'params': {'name': name, 'arguments': args or {}}}}


class SiteProvisionTest(unittest.TestCase):
    def test_ones_provision_returns_mcp_token_and_api_key(self):
        @contextlib.contextmanager
        def store(*_):
            yield object()
        client = SimpleNamespace(org_uuid='org')
        with patch.object(relay_mcp.ones_official, '_login', return_value=(client, 'bearer', 'member', 'team')), \
                patch.object(relay_mcp.ones_official, '_store', side_effect=store), \
                patch.object(relay_mcp.ones_official, '_token', return_value='mcp-token'), \
                patch.object(relay_mcp.ones_wiki, '_member_store', side_effect=store), \
                patch.object(relay_mcp.ones_wiki, '_api_key', return_value='api-key'):
            reply, issued = relay_mcp.respond(envelope('ones'))
        self.assertNotIn('error', reply)
        value = json.loads(reply['result']['content'][0]['text'])
        self.assertEqual(value, {'mcp_token': 'mcp-token', 'api_key': 'api-key'})
        self.assertIsNone(issued)

    def test_confluence_provision_creates_pat(self):
        class Response:
            def __enter__(self):
                return self
            def __exit__(self, *exc):
                return False
            def read(self, _limit):
                return json.dumps({'rawToken': 'pat-token', 'id': '1'}).encode()
        with patch('urllib.request.urlopen', return_value=Response()) as open_url:
            reply, _ = relay_mcp.respond(envelope('confluence'))
        self.assertNotIn('error', reply)
        self.assertEqual(json.loads(reply['result']['content'][0]['text']), {'access_token': 'pat-token'})
        request = open_url.call_args[0][0]
        self.assertTrue(request.full_url.endswith('/rest/pat/latest/tokens'))
        self.assertEqual(request.get_method(), 'POST')

    def test_sonarqube_provision_issues_user_token(self):
        class Login:
            def __init__(self, username, password=None):
                self.username, self.password = username, password
                self.posts = []
            def post(self, path, params):
                self.posts.append(path)
                if path == '/api/user_tokens/generate':
                    return {'token': 'sonar-token'}
                return {}
            def close(self):
                pass
        with patch.object(relay_mcp.sonar_tools, 'Session', Login):
            reply, issued = relay_mcp.respond(envelope('sonarqube'))
        self.assertNotIn('error', reply)
        self.assertEqual(json.loads(reply['result']['content'][0]['text']), {'access_token': 'sonar-token'})
        self.assertEqual(issued, 'sonar-token')

    def test_provision_rejects_unknown_adapter_and_pat(self):
        reply = relay_mcp.dispatch(envelope('ones-wiki'))
        self.assertEqual(reply['error']['code'], -32602)
        pat_envelope = envelope('ones')
        pat_envelope['username'] = ''
        pat_envelope['secret'] = ''
        pat_envelope['pat'] = 'personal'
        reply = relay_mcp.dispatch(pat_envelope)
        self.assertEqual(reply['error']['code'], -32602)

    def test_provision_error_is_safe_message(self):
        with patch.object(relay_mcp.ones_official, '_login', side_effect=ValueError('ONES sign-in failed: bad password')):
            reply = relay_mcp.dispatch(envelope('ones'))
        self.assertTrue(reply['result']['isError'])
        self.assertIn('ONES sign-in failed', reply['result']['content'][0]['text'])


if __name__ == '__main__':
    unittest.main()
