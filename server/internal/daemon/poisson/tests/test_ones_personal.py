import io
import urllib.error
import unittest
from unittest.mock import patch
import relay_mcp
from adapters import ones_official, mcp_client


class PersonalOnesTest(unittest.TestCase):
    def invoke(self, method, **params):
        return relay_mcp.respond({'adapter': 'ones', 'username': '', 'secret': '', 'pat': 'fixture',
                                  'rpc': {'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params}})[0]

    def test_personal_access_never_uses_domain_login(self):
        with patch.object(ones_official, '_login', side_effect=AssertionError), \
                patch.object(mcp_client.HTTPSession, '_post') as post:
            post.return_value = {'result': {'tools': [{'name': 'get_issue_details'}]}}
            tools = self.invoke('tools/list')['result']['tools']
            self.assertEqual([t['name'] for t in tools], ['get_issue_details'])
            post.return_value = {'result': {'content': []}}
            self.assertEqual(self.invoke('tools/call', name='get_issue_details')['result'], {'content': []})
            self.assertEqual(post.call_args.args[0]['params']['name'], 'get_issue_details')
            post.side_effect = mcp_client.Unauthorized('rejected')
            self.assertIn('error', self.invoke('tools/list'))
            self.assertTrue(self.invoke('tools/call', name='get_issue_details')['result']['isError'])

    def test_domain_challenge_is_visible_without_echoing_the_response(self):
        client = ones_official.ones.Client()
        denied = urllib.error.HTTPError('https://example.test', 401, 'denied', {},
                                        io.BytesIO(b'{"errcode":"CaptchaRequired","debug":"private"}'))
        with patch.object(ones_official.ones, 'Client', return_value=client), \
                patch.object(client.opener, 'open', side_effect=denied) as request, \
                patch.object(ones_official.ones, 'login', side_effect=lambda c, *_: c.request('/api/project/ldap/exchange_token')):
            tools = relay_mcp.adapter_tools('ones', 'user', 'pw')
        self.assertEqual(request.call_count, 1)
        self.assertIn('CAPTCHA', tools[-1]['description'])
        self.assertNotIn('private', str(tools))

    def test_official_header_is_scoped(self):
        self.assertEqual(ones_official.PersonalSession(ones_official.MCP_URL, 'x').auth_headers(),
                         {'X-ONES-MCP-Token': 'x'})
        self.assertEqual(mcp_client.HTTPSession('https://example.test', 'x').auth_headers(),
                         {'Authorization': 'Bearer x'})
