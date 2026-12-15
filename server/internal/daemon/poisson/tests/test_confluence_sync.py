"""Offline checks for the Confluence knowledge base sync reads."""

import base64
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from adapters import confluence


IDENTITY = {'type': 'known', 'username': 'demo'}


class FakeConnection:
    def __init__(self, body, content_type='application/pdf', declared=None):
        import email.message
        self.body = body
        self.content_type = content_type
        self.declared = declared
        self.requested = []

    def request(self, method, path, headers):
        self.requested.append((method, path))

    def getresponse(self):
        import contextlib
        outer = self

        class Response:
            status = 200

            def getheader(self, name):
                if name == 'Content-Length':
                    return outer.declared
                return outer.content_type

            def read(self, size):
                return outer.body[:size]

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        return Response()


class ConfluenceSyncTest(unittest.TestCase):
    def test_list_spaces_paginates_and_keeps_valid_keys(self):
        calls = []

        def get(path):
            calls.append(path)
            if path == '/rest/api/user/current':
                return IDENTITY
            start = int(parse_qs(urlsplit(path).query).get('start', ['0'])[0])
            if start == 0:
                return {'results': [{'key': 'RD', 'name': 'R&D Department'}, {'key': 'CAD', 'name': 'CAD'}]}
            return {'results': [{'key': 'PSP', 'name': 'PSP'}]}

        with patch.object(confluence, 'SYNC_SPACE_BATCH', 2):
            result = confluence.list_spaces(get, 'DEMO')
        self.assertEqual(result['username'], 'demo')
        self.assertEqual([space['key'] for space in result['spaces']], ['RD', 'CAD', 'PSP'])
        self.assertEqual(result['spaces'][0]['name'], 'R&D Department')
        query = parse_qs(urlsplit(calls[1]).query)
        self.assertEqual(query['type'], ['global'])
        self.assertEqual(query['limit'], ['2'])

    def test_list_spaces_rejects_malformed_rows(self):
        def get(path):
            if path == '/rest/api/user/current':
                return IDENTITY
            return {'results': [{'key': 'BAD KEY', 'name': 'x'}]}

        with self.assertRaises(confluence.QueryError):
            confluence.list_spaces(get, 'demo')

    def test_list_pages_builds_cql_and_parents(self):
        calls = []

        def get(path):
            calls.append(path)
            if path == '/rest/api/user/current':
                return IDENTITY
            return {'results': [
                {'id': '42', 'title': 'Root', 'version': {'number': 3, 'when': '2026-01-02T03:04:05Z'}, 'ancestors': []},
                {'id': '43', 'title': 'Child', 'version': {'number': 1, 'when': '2026-01-03T03:04:05Z'},
                 'ancestors': [{'id': '10'}, {'id': '42'}]},
            ]}

        result = confluence.list_pages(get, 'DEMO', root_page_id='42')
        self.assertEqual(result['username'], 'demo')
        self.assertEqual(result['pages'][0], {'id': '42', 'title': 'Root', 'parent_id': '',
                                              'version': 3, 'updated_at': '2026-01-02T03:04:05Z'})
        self.assertEqual(result['pages'][1]['parent_id'], '42')
        cql = parse_qs(urlsplit(calls[1]).query)['cql'][0]
        self.assertEqual(cql, 'type = page AND (id = 42 OR ancestor = 42) ORDER BY created ASC')

    def test_list_pages_uses_space_when_no_root(self):
        calls = []

        def get(path):
            calls.append(path)
            if path == '/rest/api/user/current':
                return IDENTITY
            return {'results': []}

        confluence.list_pages(get, 'demo', space_key='PLM')
        cql = parse_qs(urlsplit(calls[1]).query)['cql'][0]
        self.assertIn('space = "PLM"', cql)

    def test_list_pages_requires_a_scope(self):
        with self.assertRaises(confluence.QueryError):
            confluence.list_pages(lambda path: IDENTITY, 'demo')

    def test_list_pages_rejects_injection_in_a_space_key(self):
        with self.assertRaises(confluence.QueryError):
            confluence.list_pages(lambda path: IDENTITY, 'demo', space_key='PLM" OR type = page')

    def test_list_pages_stops_on_identity_mismatch(self):
        queries = []

        def get(path):
            queries.append(path)
            return {'type': 'known', 'username': 'someone-else'}

        with self.assertRaises(confluence.QueryError):
            confluence.list_pages(get, 'demo', root_page_id='1')
        self.assertEqual(queries, ['/rest/api/user/current'])

    def test_read_page_returns_storage_and_attachments(self):
        storage = '<p>Body</p>'

        def get(path):
            if path == '/rest/api/user/current':
                return IDENTITY
            if path.startswith('/rest/api/content/42?expand=body.storage,version'):
                return {'type': 'page', 'id': '42', 'title': 'Demo',
                        'body': {'storage': {'value': storage}}, 'version': {'number': 7, 'when': '2026-01-02T03:04:05Z'}}
            if path.startswith('/rest/api/content/42/child/attachment'):
                return {'results': [{'id': '900', 'title': 'arch.png', 'metadata': {'mediaType': 'image/png'},
                                     'extensions': {'fileSize': 1234}}]}
            raise AssertionError(path)

        result = confluence.read_page(get, 'demo', '42')
        self.assertEqual(result['page']['storage'], storage)
        self.assertEqual(result['page']['version'], 7)
        self.assertEqual(result['page']['attachments'],
                         [{'id': '900', 'filename': 'arch.png', 'content_type': 'image/png', 'size_bytes': 1234}])

    def test_read_page_rejects_non_numeric_ids(self):
        with self.assertRaises(confluence.QueryError):
            confluence.read_page(lambda path: IDENTITY, 'demo', '42/../../etc')

    def test_read_attachment_returns_base64(self):
        def get(path):
            if path == '/rest/api/user/current':
                return IDENTITY
            return {'title': 'spec.pdf'}

        def fetch(path):
            self.assertEqual(path, '/rest/api/content/901/download')
            return b'%PDF', 'application/pdf'

        result = confluence.read_attachment(get, fetch, 'demo', '901')
        self.assertEqual(result['filename'], 'spec.pdf')
        self.assertEqual(result['content_type'], 'application/pdf')
        self.assertEqual(base64.b64decode(result['content_base64']), b'%PDF')

    def test_get_bytes_caps_the_download(self):
        connection = FakeConnection(b'x' * 10)
        body, content_type = confluence.get_bytes(connection, {}, '/rest/api/content/1/download', 10)
        self.assertEqual(body, b'x' * 10)
        self.assertEqual(content_type, 'application/pdf')
        connection = FakeConnection(b'x' * 11)
        with self.assertRaises(confluence.QueryError):
            confluence.get_bytes(connection, {}, '/rest/api/content/1/download', 10)
        connection = FakeConnection(b'', declared='999999')
        with self.assertRaises(confluence.QueryError):
            confluence.get_bytes(connection, {}, '/rest/api/content/1/download', 10)


if __name__ == '__main__':
    unittest.main()
