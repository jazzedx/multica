"""A source's own personal access token reaches the adapter."""

import sys
from pathlib import Path
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import relay_mcp


class RelayMcpPatTest(unittest.TestCase):
    def envelope(self, **extra):
        return {'adapter': 'confluence', 'username': '', 'secret': '', 'pat': 'tok-1',
                'rpc': {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call',
                        'params': {'name': 'confluence_sync_spaces', 'arguments': {}}}, **extra}

    def test_pat_travels_to_the_adapter_instead_of_an_account(self):
        seen = {}

        def call(name, arguments, username, password, pat=None):
            seen.update(name=name, username=username, password=password, pat=pat)
            return {'spaces': []}

        with patch.object(relay_mcp.query_tools, 'call_tool', side_effect=call):
            reply, issued = relay_mcp.respond(self.envelope())
        self.assertIsNone(issued)
        self.assertEqual(reply['result']['content'][0]['text'], '{"spaces": []}')
        self.assertEqual(seen, {'name': 'confluence_sync_spaces', 'username': '', 'password': '', 'pat': 'tok-1'})

    def test_pat_cannot_carry_an_account_pair(self):
        with self.assertRaises(ValueError):
            relay_mcp.respond(self.envelope(username='someone', secret='secret'))

    def test_pat_must_be_a_printable_nonempty_string(self):
        for bad in ('', '  tok  ', 'tok\n1', 7):
            with self.assertRaises(ValueError):
                relay_mcp.respond(self.envelope(pat=bad))

    def test_confluence_pat_proxies_full_toolset_with_the_token(self):
        envelope = {'adapter': 'confluence', 'username': '', 'secret': '', 'pat': 'tok-1',
                    'rpc': {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call',
                            'params': {'name': 'confluence_update_page', 'arguments': {'page_id': '1'}}}}
        with patch.object(relay_mcp.confluence_mcp, 'call', return_value={'result': {'content': []}}) as call:
            reply = relay_mcp.dispatch(envelope)
        call.assert_called_once_with('confluence_update_page', {'page_id': '1'}, '', '', pat='tok-1')
        self.assertEqual(reply['result'], {'content': []})

    def test_tools_list_with_pat_stays_on_builtin_tools(self):
        with patch.object(relay_mcp, 'adapter_tools', side_effect=AssertionError('upstream discovery')):
            reply, _ = relay_mcp.respond({**self.envelope(), 'rpc': {'jsonrpc': '2.0', 'id': 5,
                                                                    'method': 'tools/list', 'params': {}}})
        names = {tool['name'] for tool in reply['result']['tools']}
        self.assertIn('confluence_sync_spaces', names)

    def stored_envelope(self, name, arguments=None, token='stored-pat'):
        return {'adapter': 'confluence', 'username': 'alice', 'secret': 'pw', 'token': token,
                'rpc': {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call',
                        'params': {'name': name, 'arguments': arguments or {}}}}

    def test_stored_confluence_token_is_used_for_local_tools(self):
        with patch.object(relay_mcp, '_confluence_token_ok', return_value=True), \
                patch.object(relay_mcp.query_tools, 'call_tool', return_value={'spaces': []}) as call:
            reply, issued = relay_mcp.respond(self.stored_envelope('confluence_sync_spaces'))
        call.assert_called_once_with('confluence_sync_spaces', {}, '', '', 'stored-pat')
        self.assertIsNone(issued)
        self.assertEqual(reply['result']['content'][0]['text'], '{"spaces": []}')

    def test_stored_confluence_token_is_used_for_the_full_toolset(self):
        with patch.object(relay_mcp, '_confluence_token_ok', return_value=True), \
                patch.object(relay_mcp.confluence_mcp, 'available', return_value=True), \
                patch.object(relay_mcp.confluence_mcp, 'call', return_value={'result': {'content': []}}) as call:
            relay_mcp.respond(self.stored_envelope('confluence_update_page', {'page_id': '1'}))
        call.assert_called_once_with('confluence_update_page', {'page_id': '1'}, '', '', pat='stored-pat')

    def test_invalid_stored_confluence_token_reissues_one_and_uses_it(self):
        with patch.object(relay_mcp, '_confluence_token_ok', return_value=False), \
                patch.object(relay_mcp, '_confluence_pat_create', return_value='fresh-pat') as create, \
                patch.object(relay_mcp.query_tools, 'call_tool', return_value={'spaces': []}) as call:
            reply, issued = relay_mcp.respond(self.stored_envelope('confluence_sync_spaces', token='expired-pat'))
        create.assert_called_once_with('alice', 'pw')
        call.assert_called_once_with('confluence_sync_spaces', {}, '', '', 'fresh-pat')
        self.assertEqual(issued, 'fresh-pat')

    def test_invalid_stored_confluence_token_falls_back_to_password_when_reissue_fails(self):
        with patch.object(relay_mcp, '_confluence_token_ok', return_value=False), \
                patch.object(relay_mcp, '_confluence_pat_create', side_effect=ValueError('disabled')), \
                patch.object(relay_mcp.query_tools, 'call_tool', return_value={'spaces': []}) as call:
            _, issued = relay_mcp.respond(self.stored_envelope('confluence_sync_spaces', token='expired-pat'))
        call.assert_called_once_with('confluence_sync_spaces', {}, 'alice', 'pw')
        self.assertIsNone(issued)

    def test_tools_list_with_stored_token_falls_back_to_password(self):
        seen = []

        def tools(username, secret='', pat=None):
            seen.append(pat)
            if pat:
                raise relay_mcp.mcp_client.UpstreamError('bad token')
            return [{'name': 'confluence_get_page'}]

        with patch.object(relay_mcp, '_confluence_token_ok', return_value=True), \
                patch.object(relay_mcp.confluence_mcp, 'tools', side_effect=tools):
            reply, _ = relay_mcp.respond({'adapter': 'confluence', 'username': 'alice', 'secret': 'pw',
                                          'token': 'stored-pat',
                                          'rpc': {'jsonrpc': '2.0', 'id': 5, 'method': 'tools/list', 'params': {}}})
        self.assertEqual(seen, ['stored-pat', None])
        self.assertIn('confluence_get_page', {t['name'] for t in reply['result']['tools']})


if __name__ == '__main__':
    unittest.main()
