"""Exercise a single private request through the real child-process pipes."""
import concurrent.futures
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest

HELPER_DIR = Path(__file__).resolve().parents[1]
FIXTURE = HELPER_DIR.parents[1] / 'server/cmd/server/testdata/poisson_test_helper.py'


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
        for updates in ({'arguments': {'username': 'bob'}}, {'url': 'https://fixture.invalid'},
                        {'password': 'fixture-bob'}, {'name': 'unknown'}):
            with self.subTest(updates=list(updates)):
                self.assert_private_failure(self.request('alice', **updates))

    def test_malformed_and_oversized_input(self):
        for data in (b'{}{}', b'invalid', b' ' * 32769):
            self.assert_private_failure(self.invoke(data, HELPER_DIR / 'runtime_helper.py'))
