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

    def confluence(self, user=None, error=None, pat='new-pat', token_ok=True):
        with patch('http.client.HTTPSConnection') as connect, \
                patch('adapters.confluence.get_json', return_value=user, side_effect=error) as get, \
                patch.object(relay_mcp, '_confluence_token_ok', return_value=token_ok) as token_ok_check, \
                patch.object(relay_mcp, '_confluence_pat_create', return_value=pat) as create:
            reply, issued = relay_mcp.respond(envelope('confluence'))
        self.assertNotIn('error', reply)
        self.assertIsNone(issued)
        return reply['result'], get, create, token_ok_check, connect

    def test_confluence_provision_issues_a_personal_access_token(self):
        result, get, create, _, connect = self.confluence({'type': 'known', 'username': 'alice'})
        self.assertNotIn('isError', result)
        self.assertEqual(json.loads(result['content'][0]['text']), {'access_token': 'new-pat'})
        # One read of the current user, signed in with the domain account.
        get.assert_called_once()
        _, headers, path = get.call_args[0]
        self.assertEqual(path, '/rest/api/user/current')
        self.assertEqual(headers['Authorization'], 'Basic YWxpY2U6cHc=')
        create.assert_called_once_with('alice', 'pw')
        connect.return_value.close.assert_called_once_with()

    def test_confluence_provision_reuses_a_valid_stored_token(self):
        stored = envelope('confluence')
        stored['token'] = 'stored-pat'
        with patch('http.client.HTTPSConnection'), \
                patch.object(relay_mcp, '_confluence_token_ok', return_value=True), \
                patch.object(relay_mcp, '_confluence_pat_create', side_effect=AssertionError('should not issue')):
            reply, issued = relay_mcp.respond(stored)
        self.assertNotIn('error', reply)
        self.assertEqual(json.loads(reply['result']['content'][0]['text']), {'access_token': 'stored-pat'})
        self.assertIsNone(issued)

    def test_confluence_provision_replaces_an_invalid_stored_token(self):
        stored = envelope('confluence')
        stored['token'] = 'expired-pat'
        with patch('http.client.HTTPSConnection'), \
                patch('adapters.confluence.get_json', return_value={'type': 'known', 'username': 'alice'}), \
                patch.object(relay_mcp, '_confluence_token_ok', return_value=False), \
                patch.object(relay_mcp, '_confluence_pat_create', return_value='fresh-pat'):
            reply, issued = relay_mcp.respond(stored)
        self.assertNotIn('error', reply)
        self.assertEqual(json.loads(reply['result']['content'][0]['text']), {'access_token': 'fresh-pat'})
        self.assertIsNone(issued)

    def test_confluence_provision_falls_back_to_password_when_pat_creation_fails(self):
        with patch('http.client.HTTPSConnection'), \
                patch('adapters.confluence.get_json', return_value={'type': 'known', 'username': 'alice'}), \
                patch.object(relay_mcp, '_confluence_pat_create', side_effect=ValueError('disabled')):
            reply, issued = relay_mcp.respond(envelope('confluence'))
        self.assertNotIn('error', reply)
        self.assertEqual(json.loads(reply['result']['content'][0]['text']), {})
        self.assertIsNone(issued)

    def test_confluence_pat_creation_uses_the_rest_endpoint(self):
        class Response:
            status = 201
            def read(self, _limit):
                return json.dumps({'id': 7, 'rawToken': 'issued-pat'}).encode()
            def __enter__(self):
                return self
            def __exit__(self, *_):
                return False
        with patch('http.client.HTTPSConnection') as connect:
            connect.return_value.getresponse.return_value = Response()
            token = relay_mcp._confluence_pat_create('alice', 'pw')
        self.assertEqual(token, 'issued-pat')
        method, path = connect.return_value.request.call_args[0][:2]
        self.assertEqual((method, path), ('POST', '/rest/pat/latest/tokens'))
        headers = connect.return_value.request.call_args[1]['headers']
        self.assertEqual(headers['Authorization'], 'Basic YWxpY2U6cHc=')
        self.assertEqual(headers['X-Atlassian-Token'], 'no-check')
        body = json.loads(connect.return_value.request.call_args[1]['body'])
        self.assertEqual(body, {'name': 'multica-relay'})
        connect.return_value.close.assert_called_once_with()

    def test_confluence_provision_refuses_a_failed_or_anonymous_login(self):
        from adapters.confluence import QueryError
        for user, error, message in ((None, QueryError('Request refused (HTTP 401).'), 'refused the sign-in'),
                                     (None, OSError('no route'), 'unreachable'),
                                     ({'type': 'anonymous'}, None, 'did not recognise')):
            result, *_ = self.confluence(user, error)
            self.assertTrue(result['isError'])
            self.assertIn(message, result['content'][0]['text'])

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

    def test_nexus_provision_verifies_login_without_issuing_tokens(self):
        with patch.object(relay_mcp.nexus_tools, 'verify_login') as verify:
            reply, issued = relay_mcp.respond(envelope('nexus'))
        verify.assert_called_once_with('alice', 'pw')
        self.assertNotIn('error', reply)
        self.assertEqual(json.loads(reply['result']['content'][0]['text']), {})
        self.assertIsNone(issued)

    def test_nexus_provision_reports_sign_in_failure(self):
        with patch.object(relay_mcp.nexus_tools, 'verify_login',
                          side_effect=relay_mcp.nexus_tools.NexusError('Nexus rejected the sign-in. Check the account and its permissions.', 401)):
            reply = relay_mcp.dispatch(envelope('nexus'))
        self.assertTrue(reply['result']['isError'])
        self.assertIn('Nexus rejected the sign-in', reply['result']['content'][0]['text'])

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

    def test_devops_provision_verifies_login_and_returns_the_access_token(self):
        class Client:
            def __init__(self, username, password):
                self.username, self.password = username, password
                self.token = 'devops-token'
            def login(self):
                return self
            def apps(self):
                return []
        with patch.object(relay_mcp._devops, 'DevOpsClient', Client):
            reply, issued = relay_mcp.respond(envelope('devops'))
        self.assertNotIn('error', reply)
        self.assertEqual(json.loads(reply['result']['content'][0]['text']), {'access_token': 'devops-token'})
        self.assertIsNone(issued)

    def test_rbt_provision_verifies_session_identity(self):
        class Client:
            def __init__(self, username, password):
                self.username, self.password = username, password
            def get(self, path, **_):
                self.path = path
                return {'session': {'links': {'user': {'title': 'alice'}}}}
        with patch.object(relay_mcp._devops, 'ReviewBoardClient', Client):
            reply, issued = relay_mcp.respond(envelope('rbt'))
        self.assertNotIn('error', reply)
        self.assertEqual(json.loads(reply['result']['content'][0]['text']), {})
        self.assertIsNone(issued)

    def test_devops_and_rbt_provision_refuse_missing_identity(self):
        class RBT:
            def __init__(self, username, password):
                pass
            def get(self, path, **_):
                return {'session': {}}
        with patch.object(relay_mcp._devops, 'ReviewBoardClient', RBT):
            reply = relay_mcp.dispatch(envelope('rbt'))
        self.assertTrue(reply['result']['isError'])
        self.assertIn('user identity', reply['result']['content'][0]['text'])

        class DevOps:
            def __init__(self, username, password):
                pass
            def login(self):
                raise relay_mcp._devops.QueryError('DevOps domain login failed.')
        with patch.object(relay_mcp._devops, 'DevOpsClient', DevOps):
            reply = relay_mcp.dispatch(envelope('devops'))
        self.assertTrue(reply['result']['isError'])
        self.assertIn('DevOps domain login failed', reply['result']['content'][0]['text'])

    def test_confluence_pat_provision_reads_the_token_owner(self):
        pat_envelope = {'adapter': 'confluence', 'username': '', 'secret': '', 'pat': 'pat-1',
                        'rpc': {'jsonrpc': '2.0', 'id': 7, 'method': 'tools/call',
                                'params': {'name': 'site_provision', 'arguments': {}}}}
        with patch('http.client.HTTPSConnection') as connect, \
                patch('adapters.confluence.get_json', return_value={'type': 'known', 'username': 'alice'}) as get:
            reply, issued = relay_mcp.respond(pat_envelope)
        self.assertNotIn('error', reply)
        self.assertIsNone(issued)
        self.assertEqual(json.loads(reply['result']['content'][0]['text']), {})
        connect.return_value.close.assert_called_once_with()
        _, headers, path = get.call_args[0]
        self.assertEqual(path, '/rest/api/user/current')
        self.assertEqual(headers['Authorization'], 'Bearer pat-1')

    def test_confluence_pat_provision_refuses_an_anonymous_token(self):
        pat_envelope = {'adapter': 'confluence', 'username': '', 'secret': '', 'pat': 'pat-1',
                        'rpc': {'jsonrpc': '2.0', 'id': 7, 'method': 'tools/call',
                                'params': {'name': 'site_provision', 'arguments': {}}}}
        with patch('http.client.HTTPSConnection'), \
                patch('adapters.confluence.get_json', return_value={'type': 'anonymous'}):
            reply = relay_mcp.dispatch(pat_envelope)
        self.assertTrue(reply['result']['isError'])
        self.assertIn('did not recognise the personal access token', reply['result']['content'][0]['text'])

    def test_ones_wiki_provision_verifies_a_personal_api_key_without_login(self):
        value = {'api_key': 'api-key', 'teams': ['team-1']}
        pat_envelope = {'adapter': 'ones-wiki', 'username': '', 'secret': '', 'pat': 'api-key',
                        'rpc': {'jsonrpc': '2.0', 'id': 7, 'method': 'tools/call',
                                'params': {'name': 'site_provision', 'arguments': {}}}}
        with patch.object(relay_mcp.ones_wiki, 'provision_key', return_value=value) as provision:
            reply, issued = relay_mcp.respond(pat_envelope)
        provision.assert_called_once_with('api-key')
        self.assertNotIn('error', reply)
        self.assertIsNone(issued)
        self.assertEqual(json.loads(reply['result']['content'][0]['text']), value)

    def test_ones_wiki_provision_rejects_a_key_without_wiki_access(self):
        pat_envelope = {'adapter': 'ones-wiki', 'username': '', 'secret': '', 'pat': 'api-key',
                        'rpc': {'jsonrpc': '2.0', 'id': 7, 'method': 'tools/call',
                                'params': {'name': 'site_provision', 'arguments': {}}}}
        with patch.object(relay_mcp.ones_wiki, 'provision_key', side_effect=relay_mcp.ones_wiki.WikiError('ONES rejected the personal API key.')):
            reply = relay_mcp.dispatch(pat_envelope)
        self.assertTrue(reply['result']['isError'])
        self.assertIn('rejected the personal API key', reply['result']['content'][0]['text'])


if __name__ == '__main__':
    unittest.main()