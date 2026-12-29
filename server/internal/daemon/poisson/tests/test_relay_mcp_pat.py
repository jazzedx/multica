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


if __name__ == '__main__':
    unittest.main()
