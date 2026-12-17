import contextlib
import sqlite3
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import relay_mcp
from adapters import mcp_client, ones_official


def _store_fixture():
    """The member store, backed by memory instead of the private directory."""
    connection = sqlite3.connect(':memory:', isolation_level=None)
    connection.execute('CREATE TABLE mcp_token (team TEXT PRIMARY KEY, token TEXT NOT NULL)')

    @contextlib.contextmanager
    def store(_org, _member):
        yield connection

    return store, connection


class Client:
    org_uuid = 'org-1'

    def __init__(self, teams=('team-1',), token_value='mcp-token'):
        self.teams, self.token_value, self.calls = teams, token_value, []

    def request(self, path, *, body=None, bearer=None, form=None):
        self.calls.append((path, body))
        if path == '/project/api/project/auth/token_info':
            return {'user': {'uuid': 'member-1'}, 'teams': [{'uuid': team} for team in self.teams]}
        return {'result': {'token': self.token_value}}


class Session:
    opened = []

    def __init__(self, url, token):
        self.url, self.token = url, token
        Session.opened.append(token)

    def open(self):
        if self.token == 'stale':
            raise mcp_client.Unauthorized('refused')
        return self

    def close(self):
        pass


class OnesOfficialTokenTest(unittest.TestCase):
    def setUp(self):
        Session.opened = []
        self.store, self.database = _store_fixture()
        self.client = Client()
        for manager in (
            patch.object(ones_official, '_store', self.store),
            patch.object(ones_official.ones, 'Client', return_value=self.client),
            patch.object(ones_official.ones, 'login', return_value='access-token'),
            patch.object(ones_official.mcp_client, 'HTTPSession', Session),
        ):
            manager.start()
            self.addCleanup(manager.stop)

    def test_mcp_token_is_created_once_and_reused(self):
        ones_official._session('user', 'pw')
        self.assertEqual(Session.opened, ['mcp-token'])
        # The official /mcp endpoint needs the issued token, never the OAuth one.
        self.assertNotIn('access-token', Session.opened)
        created = [call for call in self.client.calls if 'manual_token' in call[0]]
        self.assertEqual(len(created), 1)
        self.assertEqual(created[0][1]['team_uuid'], 'team-1')
        self.assertEqual(set(created[0][1]['scopes']), set(ones_official.TOKEN_SCOPES))

        self.client.calls.clear()
        ones_official._session('user', 'pw')
        self.assertEqual(Session.opened, ['mcp-token', 'mcp-token'])
        self.assertEqual([call for call in self.client.calls if 'manual_token' in call[0]], [])

    def test_a_refused_cached_token_is_replaced_once(self):
        self.database.execute("INSERT INTO mcp_token (team, token) VALUES ('team-1', 'stale')")
        self.client.token_value = 'fresh'
        ones_official._session('user', 'pw')
        self.assertEqual(Session.opened, ['stale', 'fresh'])
        self.assertEqual(self.database.execute('SELECT token FROM mcp_token').fetchone()[0], 'fresh')

    def test_a_second_refusal_is_reported(self):
        self.store, _ = _store_fixture()
        with patch.object(ones_official, '_store', self.store):
            self.client.token_value = 'stale'
            with self.assertRaises(mcp_client.UpstreamError):
                ones_official._session('user', 'pw')

    def test_an_account_without_a_team_is_refused(self):
        self.client.teams = ()
        with self.assertRaises(mcp_client.UpstreamError) as raised:
            ones_official._session('user', 'pw')
        self.assertIn('team', str(raised.exception))

    def test_a_token_less_answer_is_refused(self):
        class Empty(Client):
            def request(self, path, *, body=None, bearer=None, form=None):
                if path == '/project/api/project/auth/token_info':
                    return super().request(path, body=body, bearer=bearer)
                return {'result': {}}
        with patch.object(ones_official.ones, 'Client', return_value=Empty()):
            with self.assertRaises(mcp_client.UpstreamError):
                ones_official._session('user', 'pw')

    def test_the_real_token_store_opens_as_a_context_manager(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as tmp, \
                patch.object(ones_official.ones_wiki, '_state_root', return_value=Path(tmp) / 'wiki'):
            with ones_official._store('org-1', 'member-1') as store:
                row = store.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name='mcp_token'").fetchone()
                self.assertIsNotNone(row)

    def test_the_listed_tools_come_from_the_official_endpoint(self):
        listed = [{'name': 'who_am_i'}, {'name': 'create_new_issue'}]

        class Listing(Session):
            def request(self, method, params, request_id=1):
                if method == 'tools/list':
                    return {'result': {'tools': listed}}
                return {'result': {}}

        with patch.object(ones_official.mcp_client, 'HTTPSession', Listing):
            tools = ones_official.tools('user', 'pw')
        self.assertEqual([tool['name'] for tool in tools], ['who_am_i', 'create_new_issue'])


class RelayOnesTest(unittest.TestCase):
    """The count a client shows is the official toolset while it answers."""

    def test_the_adapter_advertises_the_official_tools(self):
        official = [{'name': name} for name in ('who_am_i', 'create_new_issue', 'get_issue_details')]
        with patch.object(relay_mcp.ones_official, 'tools', return_value=official):
            tools = relay_mcp.adapter_tools('ones', 'user', 'pw')
        self.assertEqual([tool['name'] for tool in tools], ['who_am_i', 'create_new_issue', 'get_issue_details'])

    def test_an_unreachable_endpoint_falls_back_to_the_built_in_reader(self):
        failure = mcp_client.UpstreamError('ONES sign-in failed: fixture')
        with patch.object(relay_mcp.ones_official, 'tools', side_effect=failure):
            tools = relay_mcp.adapter_tools('ones', 'user', 'pw')
        self.assertEqual([tool['name'] for tool in tools], ['ones_search_tasks', 'ones_official_status'])


if __name__ == '__main__':
    unittest.main()
