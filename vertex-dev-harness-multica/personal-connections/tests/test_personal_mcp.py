"""Test the trusted Multica-to-intranet hop, without domain credentials or network."""
import concurrent.futures
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from broker import create_broker


class QueryBridgeTests(unittest.TestCase):
    token = 'a' * 64

    def setUp(self):
        self.app = create_broker(self.token)
        upstream_patch = patch('query_tools._ones.run', side_effect=self.fake_ones)
        self.upstream = upstream_patch.start()
        self.addCleanup(upstream_patch.stop)

    @staticmethod
    def fake_ones(user, password, query, mine, team):
        if password != 'pw-' + user or not mine:
            raise ValueError('example: private service error')
        return {'items': [user + ' issue']}

    def call(self, user, *, auth=True, **changes):
        with self.app.test_client() as client:
            return client.post('/internal/query', headers={'Authorization': 'Bearer ' + self.token} if auth else {},
                               json={'name': 'ones_search_tasks', 'username': user, 'password': 'pw-' + user,
                                     'arguments': {'mine': True}, **changes})

    def test_interleaved_users(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as workers:
            replies = list(workers.map(self.call, ['alice', 'bob'] * 5))
        for i, response in enumerate(replies):
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json['items'], [['alice issue'], ['bob issue']][i % 2])
            self.assertEqual(response.headers['Cache-Control'], 'no-store')

    def test_missing_service_authentication_and_identity_override(self):
        self.assertEqual(self.call('alice', auth=False).status_code, 401)
        self.assertEqual(self.call('alice', arguments={'username': 'bob'}).status_code, 400)
        self.assertEqual(self.call('alice', url='https://elsewhere.example').status_code, 400)
        self.upstream.assert_not_called()

    def test_upstream_errors_hide_input(self):
        response = self.call('alice', password='never-repeat-this')
        self.assertEqual(response.status_code, 502)
        self.assertNotIn('never-repeat', response.get_data(as_text=True))
        self.assertNotIn('private service error', response.get_data(as_text=True))

    def test_oversized_request_rejected(self):
        self.assertEqual(self.call('alice', password='x' * 40000).status_code, 413)
        self.upstream.assert_not_called()
