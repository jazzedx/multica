"""Exercise a single private request through the real child-process pipes."""
import concurrent.futures
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

HELPER_DIR = Path(__file__).resolve().parents[1]
FIXTURE = HELPER_DIR.parents[2] / 'cmd/server/testdata/poisson_test_helper.py'


class RuntimeHelperTests(unittest.TestCase):
    def invoke(self, data, entry=FIXTURE):
        return subprocess.run([sys.executable, '-I', '-B', str(entry)], input=data,
                              env={**os.environ, 'POISSON_TEST_HELPER_DIR': str(HELPER_DIR)},
                              capture_output=True, timeout=20)

    def request(self, user, **updates):
        body = {'name': 'ones_search_tasks', 'arguments': {'mine': True},
                'username': user, 'password': 'fixture-' + user, **updates}
        return self.invoke(json.dumps(body).encode())

    def assert_private_failure(self, response):
        self.assertNotEqual(response.returncode, 0)
        self.assertEqual((response.stdout, response.stderr), (b'', b''))

    def test_concurrent_members_get_their_own_work_items(self):
        members = ['alice', 'bob'] * 2
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
            for member, response in zip(members, executor.map(self.request, members)):
                self.assertEqual(response.returncode, 0)
                self.assertEqual(response.stderr, b'')
                self.assertIn(member + '-task', str(json.loads(response.stdout)))
                self.assertNotIn(b'fixture-', response.stdout)
                other = 'bob' if member == 'alice' else 'alice'
                self.assertNotIn(other.encode(), response.stdout)

    def test_closed_schema_and_failed_authentication(self):
        self.assert_private_failure(self.request('alice', url='https://fixture.invalid'))
        # The private helper returns a safe tool error for valid envelopes.
        for updates, message in (
            ({'arguments': {'username': 'bob'}}, 'Invalid query arguments. Check the tool schema.'),
            ({'password': 'fixture-bob'}, 'Service query failed. Check account access and service availability.'),
            ({'name': 'unknown'}, 'Unknown query tool.'),
        ):
            with self.subTest(updates=list(updates)):
                response = self.request('alice', **updates)
                self.assertEqual(response.returncode, 0)
                self.assertEqual(response.stderr, b'')
                self.assertEqual(json.loads(response.stdout), {'error': message})

    def test_token_file_on_loopback_blocks_only_sync_before_reading_secret(self):
        with patch.dict(os.environ, {'POISSON_SYNC_GITEA_TOKEN_FILE': 'nonexistent-test-token',
                                     'POISSON_SYNC_GITEA_ORIGIN': 'http://127.0.0.1:9999'}):
            self.assertEqual(self.request('alice').returncode, 0)
            for name in ('gitlab_sync_preview', 'gitlab_sync_publish'):
                body = {'name': name, 'scope': 'test', 'username': 'alice', 'arguments': {},
                        'password': 'fixture-alice'}
                response = self.invoke(json.dumps(body).encode(), HELPER_DIR / 'runtime_helper.py')
                self.assertEqual(response.returncode, 0)
                self.assertEqual(json.loads(response.stdout), {'status': 'blocked', 'reason':
                                 'GitLab sync source configuration is unavailable.'})
                self.assertEqual(response.stderr, b'')

    def test_malformed_and_oversized_input(self):
        for data in (b'{}{}', b'invalid', b' ' * 32769):
            self.assert_private_failure(self.invoke(data, HELPER_DIR / 'runtime_helper.py'))
