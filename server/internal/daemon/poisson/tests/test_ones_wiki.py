"""Offline, cross-platform tests for authenticated Wiki writes and key provisioning."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock, patch

BUNDLE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BUNDLE))
from adapters import ones_wiki as wiki


class WikiTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(directory)
        self.enterContext(patch.object(Path, 'home', return_value=self.root))
        self.enterContext(patch.object(wiki, '_state_root', return_value=self.root))
        self.client = Mock(org_uuid='org')
        self.enterContext(patch.object(wiki.ones, 'Client', return_value=self.client))
        self.login = self.enterContext(patch.object(wiki.ones, 'login', return_value='session'))
        self.identity('member', ['one', 'two'])
        self.args = {'request_id': 'operation1', 'parent_page_id': 'parent', 'title': 'Notes', 'team': 'one'}
        self.real_create = wiki._create
        self.create = self.enterContext(patch.object(wiki, '_create', return_value={'page_id': 'page', 'saved': True}))
        self.key = self.enterContext(patch.object(wiki, '_api_key', wraps=wiki._api_key))
        self.probe = self.enterContext(patch.object(wiki, '_key_works', return_value=True))
        self.enterContext(patch.object(wiki, '_wiki_scopes', return_value=['read:wiki:page']))
        self.issue = self.enterContext(patch.object(wiki, '_open', return_value={'id': 'key', 'token': 'fixture'}))

    def identity(self, user, teams):
        self.client.request.return_value = {'user': {'uuid': user}, 'teams': [{'uuid': t} for t in teams]}

    def invoke(self, name='wiki_create_page', arguments=None):
        return wiki.call(name, self.args if arguments is None else arguments, 'login', 'fixture')

    def status(self):
        return self.invoke('wiki_operation_status', {'request_id': 'operation1'})

    def test_member_scope_and_current_team_membership(self):
        original = self.invoke()
        self.assertEqual(self.status(), original)
        self.identity('other', ['one'])
        with self.assertRaisesRegex(wiki.WikiError, 'No accessible'):
            self.status()
        self.assertEqual(self.invoke(), original)
        self.identity('member', ['two'])
        with self.assertRaisesRegex(wiki.WikiError, 'No accessible'):
            self.status()
        self.login.side_effect = wiki.ones.QueryError()
        with self.assertRaisesRegex(wiki.WikiError, 'login failed'):
            self.status()
        self.assertEqual(self.key.call_count, 2)
        self.assertEqual(self.issue.call_count, 2)

    def test_completed_or_ambiguous_writes_never_replayed(self):
        self.create.side_effect = wiki.WikiError('lost response')
        expected = {'request_id': 'operation1', 'saved': None, 'state': 'unconfirmed', 'verified': False}
        self.assertEqual(self.invoke(), expected)
        self.assertEqual(self.status(), expected)
        self.assertEqual(self.invoke(), expected)
        self.create.assert_called_once()
        with self.assertRaisesRegex(wiki.WikiError, 'different wiki operation'):
            self.invoke(arguments={**self.args, 'title': 'Different'})
        with self.assertRaises(ValueError):
            self.invoke(arguments={k: v for k, v in self.args.items() if k != 'request_id'})

    def test_concurrent_create_and_key_requests(self):
        entered, release = threading.Event(), threading.Event()

        def create(*args):
            entered.set()
            self.assertTrue(release.wait(10))
            return {'page_id': 'page', 'saved': True}
        self.create.side_effect = create
        with ThreadPoolExecutor(4) as pool:
            first = pool.submit(self.invoke)
            try:
                self.assertTrue(entered.wait(10))
                self.assertEqual(self.invoke()['state'], 'unconfirmed')
            finally:
                release.set()
            completed = first.result(timeout=10)
            self.assertEqual(self.invoke(), completed)
        self.create.assert_called_once()
        self.issue.assert_called_once()

    def test_parallel_key_creation_then_loading_from_another_connection(self):
        jobs = 4
        barrier = threading.Barrier(jobs)

        def provision(_):
            barrier.wait(timeout=10)
            with wiki._member_store('org', 'concurrent') as db:
                return wiki._api_key(self.client, 'session', db, 'one')
        with ThreadPoolExecutor(jobs) as pool:
            self.assertEqual(list(pool.map(provision, range(jobs))), ['fixture'] * jobs)
        self.issue.assert_called_once()
        self.assertEqual(self.probe.call_count, jobs)

    def test_key_provision_uncertainty_and_quota(self):
        self.issue.side_effect = wiki.WikiError('lost response')
        with self.assertRaises(wiki.WikiError):
            self.invoke()
        with self.assertRaisesRegex(wiki.WikiError, 'unconfirmed'):
            self.invoke()
        self.issue.assert_called_once()
        self.identity('other', ['one'])
        self.issue.side_effect = None
        self.issue.return_value = {'code': 'LimitExceeded.PersonalOpenAPIKey'}
        with self.assertRaisesRegex(wiki.WikiError, 'quota is full'):
            self.invoke()
        self.issue.return_value = {'id': 'key', 'token': 'fixture'}
        self.assertTrue(self.invoke()['saved'])

    def test_edit_checks_revision_and_confirms_entire_document(self):
        content = wiki._document('Notes')
        before = wiki._public('page', 'Notes', content, 'one', {})
        wrong = wiki._public('page', 'Changed', wiki._document('Different'), 'one', {})
        arguments = {'team': 'one', 'page_id': 'page', 'title': 'Changed', 'request_id': 'operation1',
                     'base_revision': before['base_revision']}
        with patch.object(wiki, '_write') as write, patch.object(wiki, '_read', side_effect=[before, wrong]):
            result = self.invoke('wiki_edit_page', arguments)
            self.assertIsNone(result['saved'])
            self.assertEqual(self.invoke('wiki_edit_page', arguments), result)
            write.assert_called_once()
        arguments.update(request_id='operation2', base_revision='a' * 64)
        with patch.object(wiki, '_write') as write, patch.object(wiki, '_read', return_value=before):
            self.assertEqual(self.invoke('wiki_edit_page', arguments)['state'], 'conflict')
            write.assert_not_called()

    def test_process_exit_preserves_write_reservation(self):
        script = '''
import os, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from adapters import ones_wiki as wiki
wiki._state_root = lambda: Path(sys.argv[2])
with wiki._member_store('org', 'member') as store:
    wiki._run_once(store, 'one', 'operation1', 'digest', lambda: os._exit(23))
'''
        child = subprocess.run([sys.executable, '-I', '-c', script, str(BUNDLE), str(self.root)], timeout=15)
        self.assertEqual(child.returncode, 23)
        self.assertIsNone(self.status()['saved'])
        with wiki._member_store('org', 'member') as store:
            result = wiki._run_once(store, 'one', 'operation1', 'digest', self.create)
        self.assertEqual(result, self.status())
        self.create.assert_not_called()
        if os.name != 'nt':
            database, = self.root.glob('*/state.sqlite')
            self.assertEqual(database.stat().st_mode & 0o077, 0)

    def test_transient_probe_failure_preserves_cached_key(self):
        self.invoke()
        self.probe.side_effect = wiki.WikiHTTPError(503)
        with self.assertRaisesRegex(wiki.WikiError, '503'):
            self.invoke(arguments={**self.args, 'request_id': 'second'})
        self.probe.side_effect = None
        self.assertTrue(self.invoke(arguments={**self.args, 'request_id': 'second'})['saved'])
        self.issue.assert_called_once()

    def test_create_verifies_returned_document(self):
        # The service returns the newly created ID before the separate verification GET.
        content = wiki._document('Notes')
        page = wiki._public('newpage', 'Notes', content, 'one', {})
        with patch.object(wiki, '_document', return_value=content), patch.object(wiki, '_send', return_value={'id': 'newpage'}), patch.object(wiki, '_read', return_value=page) as read:
            result = self.real_create(self.client, 'fixture', 'one', self.args)
        read.assert_called_once_with(self.client, 'fixture', 'one', 'newpage')
        self.assertTrue(result['saved'])
        self.assertTrue(result['verified'])
        self.assertEqual(result['base_revision'], page['base_revision'])

    def test_isolated_relay_process_loads_wiki_adapter(self):
        envelope = {'adapter': 'ones-wiki', 'username': 'user', 'secret': 'fixture',
                    'rpc': {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call',
                            'params': {'name': 'wiki_tool_info', 'arguments': {}}}}
        child = subprocess.run([sys.executable, '-I', str(BUNDLE / 'relay_mcp.py')], input=json.dumps(envelope).encode(),
                               capture_output=True, check=True, timeout=10)
        result = json.loads(child.stdout)['result']
        self.assertEqual(json.loads(result['content'][0]['text'])['apiKeyName'], wiki.KEY_NAME)


if __name__ == '__main__':
    unittest.main()
