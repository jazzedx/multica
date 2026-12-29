import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from adapters import confluence_mcp, mcp_client, ones_official


class TestToolListing(unittest.TestCase):
    def test_pages_deduplicate_and_keep_upload_rules(self):
        session = Mock()
        session.request.side_effect = [
            {'result': {'tools': [{'name': 'confluence_read'}], 'nextCursor': 'second'}},
            {'result': {'tools': [{'name': 'confluence_read'}, {'name': 'confluence_new'},
                                  {'name': 'confluence_upload_attachment'}, {'name': 'other'}]}}]
        with patch.object(confluence_mcp, '_session', return_value=session), patch.object(confluence_mcp, '_close'):
            self.assertEqual([e['name'] for e in confluence_mcp.tools('u', 'p')],
                             ['confluence_read', 'confluence_new'])
        session.request.assert_called_with('tools/list', {'cursor': 'second'}, request_id=2)

    def test_repeated_cursor_never_presents_a_complete_catalog(self):
        session = Mock()
        session.request.return_value = {'result': {'tools': [{'name': 'read'}], 'nextCursor': 'loop'}}
        with patch.object(ones_official, '_session', return_value=session):
            with self.assertRaises(mcp_client.UpstreamError):
                ones_official.tools('u', 'p')
        self.assertEqual(session.request.call_count, 2)
        session.close.assert_called_once()

    def test_session_uses_a_personal_access_token(self):
        session = Mock()
        with patch.object(confluence_mcp.mcp_client, 'find_program', return_value='uvx'), \
                patch.object(confluence_mcp.mcp_client, 'StdioSession', return_value=session) as start:
            opened = confluence_mcp._session('', '', pat='pat-1')
            confluence_mcp._close(opened)
        env = start.call_args.args[1]
        self.assertEqual(env['CONFLUENCE_PERSONAL_TOKEN'], 'pat-1')
        self.assertNotIn('CONFLUENCE_API_TOKEN', env)
        self.assertNotIn('CONFLUENCE_USERNAME', env)

    def test_cold_cache_retries_only_startup(self):
        cold, warm = Mock(), Mock()
        cold.open.side_effect = mcp_client.UpstreamError('not cached')
        cold.proc.poll.return_value = 1
        with patch.object(mcp_client, 'find_program', return_value='uvx'), \
                patch.object(mcp_client, 'StdioSession', side_effect=[cold, warm]) as start:
            session = confluence_mcp._session('u', 'p')
            confluence_mcp._close(session)
        cold.close.assert_called_once()
        self.assertIn('--offline', start.call_args_list[0].args[0])
        self.assertNotIn('--offline', start.call_args_list[1].args[0])
