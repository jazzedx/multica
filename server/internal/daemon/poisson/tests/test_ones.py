"""Offline contract tests. No request may leave this process."""
import base64
import hashlib
import io
import json
import os
import ssl
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlencode

ADAPTERS = Path(__file__).resolve().parents[1] / 'adapters'
sys.path.insert(0, str(ADAPTERS))
import ones as query


class Reply(io.BytesIO):
    def __init__(self, payload, status=200, location=None):
        super().__init__(json.dumps(payload).encode())
        self.status = status
        self.headers = {'Location': location} if location else {}


def fixture_key():
    # Synthetic RSA public numbers; only used to check encryption framing.
    modulus = b'\x00' + b'\xf1' * 256
    def der(tag, value):
        length = len(value)
        size = bytes([length]) if length < 128 else b'\x82' + length.to_bytes(2, 'big')
        return bytes([tag]) + size + value
    key = der(48, der(2, modulus) + der(2, b'\x01\x00\x01'))
    spki = der(48, bytes.fromhex('300d06092a864886f70d0101010500') + der(3, b'\0' + key))
    return base64.b64encode(spki).decode()


class QueryTests(unittest.TestCase):
    def setUp(self):
        self.network = patch('socket.create_connection', side_effect=AssertionError('network forbidden'))
        self.network.start()
        self.addCleanup(self.network.stop)

    def simulate(self, keyword='', mine=False, bad_step=None, bad_reply=None, team=None, memberships=None):
        self.seen = []
        def respond(req, timeout):
            self.assertGreater(timeout, 0)
            self.assertEqual(req.host, 'ones.poissonsoft.com')
            self.assertEqual(req.type, 'https')
            path = req.selector
            self.seen.append(path)
            self.assertEqual(req.get_header('Authorization'), 'Bearer offline-access' if len(self.seen) >= 7 else None)
            if path == bad_step:
                return bad_reply
            if path == '/api/project/auth/login_support':
                return Reply({'org_uuid':'org1','encryption':{'encrypt_config':{'public_key':fixture_key()}}})
            if path == '/api/project/ldap/exchange_token':
                body = json.loads(req.data)['auth_info']
                self.assertEqual(body['username'], 'fixture-user')
                self.assertEqual(len(base64.b64decode(body['password'])), 256)
                self.assertNotIn(b'fixture-password', req.data)
                return Reply({'token':'ldap-once'})
            if path == '/api/project/sso/v2/login':
                body = json.loads(req.data)
                self.assertEqual(body['third_party_type'], 3)
                self.assertEqual(json.loads(body['auth_info'])['token'], 'ldap-once')
                return Reply({'temporary_sid':'sid-once'})
            if path == '/identity/api/login_region_sso':
                self.assertEqual(json.loads(req.data), {'temporary_sid':'sid-once'})
                return Reply({'org_users':[{'org':{'org_uuid':'org1','region_uuid':'region1'}, 'org_user':{'org_user_uuid':'member1','status':1}}]})
            if path == '/identity/authorize':
                form = parse_qs(req.data.decode())
                self.assertEqual(form['scope'], ['openid ones:org:region1:org1:member1'])
                self.assertEqual(form['client_id'], ['ones.v1'])
                self.assertEqual(form['code_challenge_method'], ['S256'])
                state = parse_qs(form['state'][0])
                self.assertEqual(state['org_uuid'], ['org1'])
                self.assertGreaterEqual(len(state['nonce'][0]), 22)
                self.challenge = form['code_challenge'][0]
                callback = form['redirect_uri'][0] + '?' + urlencode({'state':form['state'][0], 'code':'once'})
                return Reply(None, 302, callback)
            if path == '/identity/oauth/token':
                form = parse_qs(req.data.decode())
                self.assertEqual(form['code'], ['once'])
                challenge = hashlib.sha256(form['code_verifier'][0].encode()).digest()
                self.assertEqual(base64.urlsafe_b64encode(challenge).decode().rstrip('='), self.challenge)
                return Reply({'access_token':'offline-access'})
            if path == '/project/api/project/auth/token_info':
                self.assertEqual(req.get_header('X-request-csrf-token'), '1')
                reply = Reply({'user':{'uuid':'user1'}, 'teams': memberships or [{'uuid':'team1'}]})
                reply.headers['X-CSRF-TOKEN'] = 'csrf-once'
                return reply
            self.assertEqual(path, '/project/api/project/team/team1/items/graphql')
            body = json.loads(req.data)
            self.assertEqual(req.get_header('X-csrf-token'), 'csrf-once')
            if mine:
                self.assertEqual(body['variables']['filter'], {'assign_in':['user1']})
            else:
                self.assertNotIn('filter', body['variables'])
            self.assertIn('tasks(', body['query'])
            self.assertNotIn('mutation', body['query'])
            if keyword:
                self.assertEqual(body['variables']['search'], {'keyword':keyword,'aliases':['title','number']})
                self.assertNotIn(keyword, body['query'])
            else:
                self.assertNotIn('search', body['variables'])
            return Reply({'data':{'tasks':[{'uuid':'task1','assign':{'uuid':'user1'},'displayId':'DEMO-1','name':'离线工作项','status':{'name':'打开'},'project':{'name':'Project'},'extra':'do-not-emit'}]}})
        with patch('urllib.request.OpenerDirector.open', side_effect=respond):
            return query.run('fixture-user', 'fixture-password', keyword, mine, team)

    def test_login_and_search(self):
        result = self.simulate('中文 " } mutation {')
        self.assertEqual(result['items'][0]['title'], '离线工作项')
        self.assertEqual(result['items'][0]['displayId'], 'DEMO-1')
        self.assertNotIn('do-not-emit', json.dumps(result))
        self.assertEqual(len(self.seen), 8)

    def test_no_keyword(self):
        self.assertEqual(len(self.simulate()['items']), 1)

    def test_redirection(self):
        for path, location in [('/api/project/ldap/exchange_token','https://example.invalid/'),
                               ('/identity/authorize', 'https://example.invalid/auth/authorize/callback?code=once&state=org_uuid%3Dorg1'),
                               ('/identity/authorize', '/wrong?code=once&state=org_uuid%3Dorg1'),
                               ('/identity/authorize', '/auth/authorize/callback?code=once&state=wrong'),
                               ('/identity/authorize', '/auth/authorize/callback?code=once&code=twice&state=org_uuid%3Dorg1')]:
            with self.subTest(location=location), self.assertRaises(query.QueryError):
                self.simulate(bad_step=path, bad_reply=Reply({},302,location))
            self.assertEqual(self.seen[-1], path)

    def test_identity_or_team_fails_closed(self):
        for info in [{}, {'user':{'uuid':'u'},'teams':[]}, {'user':{'uuid':'u'},'teams':[{'uuid':'a'},{'uuid':'b'}]},
                     {'user':{'uuid':'u'},'teams':[{'uuid':'../other'}]}]:
            with self.subTest(info=info), self.assertRaises(query.QueryError):
                self.simulate(bad_step='/project/api/project/auth/token_info', bad_reply=Reply(info))

    def test_errors_do_not_echo(self):
        for reply in [Reply({'error':'secret-marker'},403), Reply({'errors':[{'message':'secret-marker'}]}), Reply({'data':{'tasks':'secret-marker'}})]:
            with self.assertRaises(query.QueryError) as ctx:
                self.simulate(bad_step='/project/api/project/team/team1/items/graphql', bad_reply=reply)
            self.assertNotIn('secret-marker', str(ctx.exception))

    def test_tls_verifies_host_and_certificate(self):
        context = query.tls_context()
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)

    def test_mine_alone_or_with_keyword(self):
        for keyword in ['', 'filter-fixture']:
            self.assertEqual(len(self.simulate(keyword, mine=True)['items']), 1)
        row = {'uuid':'task1','assign':{'uuid':'somebody-else'}}
        with self.assertRaisesRegex(query.QueryError, 'assignee'):
            self.simulate(mine=True, bad_step='/project/api/project/team/team1/items/graphql',
                          bad_reply=Reply({'data':{'tasks':[row]}}))

    def test_empty_or_truncated_results(self):
        row = {'uuid':'task1','number':330,'name':'Offline task','project':{'name':'P'},'status':{'name':'new'}}
        for count in (0, 20, 21):
            result = self.simulate(bad_step='/project/api/project/team/team1/items/graphql',
                                   bad_reply=Reply({'data':{'tasks':[row] * count}}))
            self.assertEqual(result['hasMore'], count > 20)
            self.assertEqual(len(result['items']), min(count, 20))
            if count:
                self.assertEqual(result['items'][0]['displayId'], '330')

    def test_real_opener_rejects_all_redirects_and_ignores_proxy(self):
        from email.message import Message
        from urllib.response import addinfourl
        for status in (301, 302, 303, 307, 308):
            headers = Message()
            headers['Location'] = 'https://outside.invalid/'
            reply = addinfourl(io.BytesIO(b''), headers, query.SITE, status)
            reply.msg = 'redirect'
            with patch.dict('os.environ', {'https_proxy':'http://outside.invalid:80'}), \
                 patch('urllib.request.HTTPSHandler.https_open', return_value=reply) as request, \
                 self.assertRaises(query.QueryError):
                query.Client().request('/project/api/project/auth/token_info', bearer='offline')
            self.assertEqual(request.call_count, 1)
            self.assertEqual(request.call_args.args[0].host, 'ones.poissonsoft.com')

    def test_multiteam_selection_uses_only_memberships(self):
        teams = [{'uuid':'other','name':'private-team-name'}, {'uuid':'team1'}]
        self.assertEqual(self.simulate(team='team1', memberships=teams)['teamUUID'], 'team1')
        for team in [None, 'secret-marker', '../path']:
            with self.assertRaises(query.QueryError) as ctx:
                self.simulate(team=team, memberships=teams)
            self.assertEqual(str(ctx.exception), 'Select --team from the authenticated team UUIDs: other, team1')
            self.assertEqual(self.seen[-1], '/project/api/project/auth/token_info')

    def test_certificate_failure_stops_without_echo(self):
        with patch('urllib.request.HTTPSHandler.https_open', side_effect=ssl.SSLCertVerificationError('secret-marker')) as request:
            with self.assertRaisesRegex(query.QueryError, 'TLS') as ctx:
                query.Client().request('/api/project/auth/login_support')
        self.assertEqual(request.call_count, 1)
        self.assertNotIn('secret-marker', str(ctx.exception))

    def test_missing_public_key_stops_before_ldap(self):
        with self.assertRaises(query.QueryError):
            self.simulate(bad_step='/api/project/auth/login_support', bad_reply=Reply({'org_uuid':'org1'}))
        self.assertEqual(self.seen, ['/api/project/auth/login_support'])

    def cli(self, *args, **kwargs):
        return subprocess.run([sys.executable,'-I','-B',str(ADAPTERS/'ones.py'),*args], capture_output=True, **kwargs)

    def test_help_needs_no_credentials(self):
        p = self.cli('--help', input=b'')
        self.assertEqual(p.returncode, 0)
        self.assertIn(b'--query', p.stdout)

    def test_cli_rejects_unsafe_inputs(self):
        for args, data in [(['--password','secret-marker'], b''), ([],b'{secret-marker'), ([],b'[]'),
                           ([],b'{"username":"user","password":"x","token":"secret-marker"}'),
                           ([],b'{"username":"","password":"secret-marker"}')]:
            with self.subTest(args=args):
                p = self.cli(*args, input=data)
                self.assertNotEqual(p.returncode, 0)
                self.assertNotIn(b'secret-marker', p.stderr+p.stdout)

    def test_utf8_credentials_through_anonymous_pipe(self):
        data = {'username':'离线用户', 'password':'  测试$"\\\\  '}
        for encoding in ['utf-8', 'utf-8-sig']:
            reader, writer = os.pipe()
            with os.fdopen(reader, 'rb') as stream:
                with os.fdopen(writer, 'wb') as sender:
                    sender.write(json.dumps(data, ensure_ascii=False).encode(encoding))
                self.assertEqual(query.credentials(stream), (data['username'], data['password']))

    def test_reject_regular_file(self):
        with Path(__file__).open('rb') as f:
            p = self.cli(stdin=f)
        self.assertNotEqual(p.returncode, 0)
        self.assertIn(b'pipe', p.stderr)


if __name__ == '__main__':
    unittest.main()
