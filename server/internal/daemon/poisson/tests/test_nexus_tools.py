"""Offline checks for the Nexus repository adapter tools."""

import base64
import json
import sys
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from adapters import nexus_tools


class FakeSession:
    def __init__(self, answers):
        self.answers = list(answers)
        self.calls = []

    def request(self, path, params=None, limit=nexus_tools.RESPONSE_LIMIT, raw=False):
        self.calls.append((path, params, raw))
        if not self.answers:
            raise AssertionError('unexpected request ' + path)
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


class NexusToolsTest(unittest.TestCase):
    def run_tool(self, name, arguments, answers):
        session = FakeSession(answers)
        result = nexus_tools.run(session, name, nexus_tools.validate(name, arguments))
        return result, session

    def test_list_repositories_filters_by_query_and_format(self):
        repositories = [
            {'name': 'npm-group', 'format': 'npm', 'type': 'group', 'url': 'https://nexus.poissonsoft.com/repository/npm-group/'},
            {'name': 'ps-public', 'format': 'maven2', 'type': 'hosted', 'url': 'https://nexus.poissonsoft.com/repository/ps-public/'},
            {'name': 'raw', 'format': 'raw', 'type': 'hosted', 'url': 'https://nexus.poissonsoft.com/repository/raw/'},
        ]
        result, session = self.run_tool('list_repositories', {'query': 'PS', 'format': 'MAVEN2'}, [repositories])
        self.assertEqual(session.calls[0][0], '/service/rest/v1/repositories')
        self.assertEqual(result, {'repositories': [repositories[1]]})

    def test_search_components_returns_trimmed_assets_and_next_token(self):
        payload = {'items': [{
            'id': 'c1', 'repository': 'npm-group', 'format': 'npm', 'group': '', 'name': 'demo', 'version': '1.0.0',
            'assets': [{'id': 'a1', 'path': 'demo/-/demo-1.0.0.tgz', 'contentLength': 1234,
                        'lastModified': '2026-12-01T00:00:00.000+00:00', 'checksum': {'sha1': 'abc'}}],
        }], 'continuationToken': 'next-1'}
        result, session = self.run_tool('search_components', {'repository': 'npm-group', 'name': 'demo', 'limit': 10}, [payload])
        path, params, _ = session.calls[0]
        self.assertEqual(path, '/service/rest/v1/search')
        self.assertEqual(params['repository'], 'npm-group')
        self.assertEqual(params['name'], 'demo')
        self.assertEqual(result['components'][0]['assets'][0]['path'], 'demo/-/demo-1.0.0.tgz')
        self.assertEqual(result['components'][0]['assets'][0]['size'], 1234)
        self.assertEqual(result['next_token'], 'next-1')

    def test_search_assets_maps_maven_parameters(self):
        payload = {'items': [{'id': 'a2', 'repository': 'ps-public', 'format': 'maven2',
                              'path': 'com/acme/app/1.0/app-1.0.jar', 'fileSize': 55,
                              'lastModified': '2026-12-01', 'checksum': {'sha256': 'def'}}]}
        result, session = self.run_tool('search_assets', {
            'repository': 'ps-public', 'group': 'com.acme', 'name': 'app', 'version': '1.0',
            'maven_extension': 'jar', 'maven_classifier': 'sources', 'limit': 5}, [payload])
        path, params, _ = session.calls[0]
        self.assertEqual(path, '/service/rest/v1/search/assets')
        self.assertEqual(params['maven.extension'], 'jar')
        self.assertEqual(params['maven.classifier'], 'sources')
        self.assertEqual(result['assets'][0]['size'], 55)

    def test_get_npm_package_lists_versions_or_returns_one_manifest(self):
        metadata = {'name': 'demo', 'dist-tags': {'latest': '1.0.0'},
                    'versions': {'1.0.0': {'version': '1.0.0', 'dependencies': {'x': '1'},
                                           'dist': {'tarball': 'https://nexus.poissonsoft.com/repository/npm-group/demo/-/demo-1.0.0.tgz',
                                                    'shasum': 'abc'}},
                                 '0.9.0': {'version': '0.9.0'}}}
        result, session = self.run_tool('get_npm_package', {'package': '@scope/demo'}, [metadata])
        self.assertEqual(session.calls[0][0], '/repository/npm-group/@scope%2Fdemo')
        self.assertEqual(result['versions'], ['0.9.0', '1.0.0'])
        result, _ = self.run_tool('get_npm_package', {'package': 'demo', 'repository': 'npm-hosted', 'version': '1.0.0'}, [metadata])
        self.assertEqual(result['manifest']['version'], '1.0.0')
        self.assertEqual(result['manifest']['dependencies'], {'x': '1'})
        self.assertIn('tarball', result['manifest']['dist'])

    def test_get_maven_metadata_parses_versions(self):
        xml = (b'<metadata><groupId>com.acme</groupId><artifactId>app</artifactId>'
               b'<versioning><latest>1.2.0</latest><release>1.2.0</release>'
               b'<versions><version>1.0.0</version><version>1.2.0</version></versions>'
               b'<lastUpdated>20261201</lastUpdated></versioning></metadata>')
        result, session = self.run_tool('get_maven_metadata', {'group': 'com.acme', 'artifact': 'app'}, [(xml, 'application/xml')])
        self.assertEqual(session.calls[0][0], '/repository/ps-public/com/acme/app/maven-metadata.xml')
        self.assertEqual(result['versions'], ['1.0.0', '1.2.0'])
        self.assertEqual(result['latest'], '1.2.0')

    def test_download_asset_returns_base64_and_caps_size(self):
        result, session = self.run_tool('download_asset', {'repository': 'ps-public', 'path': 'com/acme/app/1.0/app-1.0.jar'},
                                        [(b'hello', 'application/java-archive')])
        self.assertEqual(session.calls[0][0], '/repository/ps-public/com/acme/app/1.0/app-1.0.jar')
        self.assertEqual(base64.b64decode(result['content_base64']), b'hello')
        self.assertEqual(result['content_type'], 'application/java-archive')

    def test_validation_rejects_bad_arguments_before_network(self):
        bad_cases = [
            ('search_components', {'repository': '../etc'}),
            ('search_components', {'repository': 'npm-group', 'limit': 101}),
            ('download_asset', {'repository': 'npm-group', 'path': '../secret'}),
            ('download_asset', {'repository': 'npm-group', 'path': '/absolute'}),
            ('get_npm_package', {'package': 'a/b'}),
            ('get_maven_metadata', {'group': 'com..acme', 'artifact': 'app'}),
            ('get_npm_package', {}),
            ('unknown_tool', {}),
        ]
        for name, arguments in bad_cases:
            with self.subTest(name=name, arguments=arguments):
                with self.assertRaises(nexus_tools.NexusError):
                    nexus_tools.validate(name, arguments)
                with patch.object(nexus_tools, 'Session', side_effect=AssertionError('network')):
                    with self.assertRaises(nexus_tools.NexusError):
                        nexus_tools.call(name, arguments, SimpleNamespace(username='u', secret='p'))

    def test_sign_in_failure_is_a_safe_message(self):
        with patch.object(nexus_tools, 'Session', return_value=FakeSession([
                nexus_tools.NexusError('Nexus rejected the sign-in. Check the account and its permissions.', 401)])):
            with self.assertRaises(nexus_tools.NexusError) as caught:
                nexus_tools.call('list_repositories', {}, SimpleNamespace(username='u', secret='fixture-secret-pw'))
        self.assertEqual(caught.exception.status, 401)
        self.assertNotIn('fixture-secret-pw', str(caught.exception))

    def test_verify_login_accepts_403_as_authenticated(self):
        with patch.object(nexus_tools, 'Session', return_value=FakeSession([
                nexus_tools.NexusError('The Nexus account is not allowed to read this resource.', 403)])):
            self.assertTrue(nexus_tools.verify_login('u', 'p'))
        with patch.object(nexus_tools, 'Session', return_value=FakeSession([
                nexus_tools.NexusError('Nexus rejected the sign-in. Check the account and its permissions.', 401)])):
            with self.assertRaises(nexus_tools.NexusError):
                nexus_tools.verify_login('u', 'p')


if __name__ == '__main__':
    unittest.main()
