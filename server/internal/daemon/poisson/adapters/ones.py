"""One-shot, read-only ONES task query for the account owner's private launcher."""
import argparse
import base64
import hashlib
import http.cookiejar
import json
import os
import re
import secrets
import ssl
import stat
import sys
import urllib.error
import urllib.parse
import urllib.request

SITE = 'https://ones.poissonsoft.com'
CALLBACK_PATH = '/auth/authorize/callback'
AUTHORIZE = '/identity/authorize'
RESPONSE_LIMIT = 2 * 1024 * 1024
ITEM_LIMIT = 20


class QueryError(Exception):
    """Only messages safe for the launcher's stderr belong here."""


class CaptchaRequired(QueryError):
    """This sign-in needs interactive verification."""


def text(obj, key):
    value = obj.get(key) if isinstance(obj, dict) else None
    if not isinstance(value, str) or not value:
        raise QueryError('Missing or invalid field in ONES response.')
    return value


def identifier(obj, key):
    value = text(obj, key)
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', value):
        raise QueryError('Invalid identifier in ONES response.')
    return value


def credentials(stream):
    if not stat.S_ISFIFO(os.fstat(stream.fileno()).st_mode):
        raise QueryError('The private runtime must supply credentials through a stdin pipe.')
    raw = stream.read(16385)
    if len(raw) > 16384:
        raise QueryError('Credential input exceeds 16 KiB.')
    try:
        obj = json.loads(raw.decode('utf-8-sig'))
        if not isinstance(obj, dict) or set(obj) != {'username', 'password'}:
            raise ValueError
        for value in obj.values():
            if not isinstance(value, str) or not value or not value.encode('utf-8'):
                raise ValueError
        if not obj['username'].strip():
            raise ValueError
    except (ValueError, RecursionError):
        raise QueryError('Expected UTF-8 JSON with nonempty username and password strings.') from None
    return obj['username'], obj['password']


def der_value(data, tag):
    if len(data) < 2 or data[0] != tag:
        raise ValueError
    length = data[1]
    start = 2
    if length >= 128:
        count = length - 128
        if not 1 <= count <= 4 or len(data) < start + count:
            raise ValueError
        length = int.from_bytes(data[start:start + count], 'big')
        start += count
    end = start + length
    if end > len(data):
        raise ValueError
    return data[start:end], data[end:]


def encrypt_password(public_key, password):
    # Same RSAES-PKCS1-v1_5 wire format as the upstream ONES browser login.
    try:
        body = ''.join(line for line in public_key.splitlines() if not line.startswith('-----'))
        spki, tail = der_value(base64.b64decode(body, validate=True), 0x30)
        algorithm, remaining = der_value(spki, 0x30)
        bits, extra = der_value(remaining, 0x03)
        if (tail or extra or not bits.startswith(b'\x00') or
                algorithm not in (bytes.fromhex('06092a864886f70d010101'), bytes.fromhex('06092a864886f70d0101010500'))):
            raise ValueError
        key, tail = der_value(bits[1:], 0x30)
        n_bytes, remaining = der_value(key, 2)
        e_bytes, extra = der_value(remaining, 2)
        n, e = int.from_bytes(n_bytes, 'big'), int.from_bytes(e_bytes, 'big')
        if tail or extra or not 2048 <= n.bit_length() <= 8192 or not 3 <= e <= 0xffffffff or not e % 2 or not n % 2:
            raise ValueError
    except (ValueError, TypeError):
        raise QueryError('The ONES login public key is invalid or unsupported.') from None
    size = (n.bit_length() + 7) // 8
    message = password.encode('utf-8')
    if len(message) > size - 11:
        raise QueryError('Password exceeds the ONES RSA login limit.')
    padding = bytes(secrets.randbelow(255) + 1 for _ in range(size - len(message) - 3))
    block = b'\x00\x02' + padding + b'\x00' + message
    cipher = pow(int.from_bytes(block, 'big'), e, n)
    return base64.b64encode(cipher.to_bytes(size, 'big')).decode('ascii')


def tls_context():
    # create_default_context may enable a TLS key log via SSLKEYLOGFILE.
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_default_certs()
    return ctx


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def http_error_302(self, req, fp, code, msg, headers):
        # Return the first response to our caller; never open a Location URL.
        return fp

    http_error_301 = http_error_303 = http_error_307 = http_error_308 = http_error_302


def authorization_code(location, state):
    if not location or any(ord(ch) <= 32 or ord(ch) == 127 for ch in location):
        raise QueryError('Invalid ONES authorization callback.')
    target, sep, params = location.partition('?')
    if not sep or '#' in params or target not in (SITE + CALLBACK_PATH, CALLBACK_PATH):
        raise QueryError('Unexpected ONES authorization callback.')
    values = urllib.parse.parse_qs(params, keep_blank_values=True, max_num_fields=20)
    codes = values.get('code', [])
    if values.get('state') != [state] or len(codes) != 1 or not codes[0] or 'error' in values:
        raise QueryError('ONES authorization failed or callback state mismatched.')
    return codes[0]


class Client:
    def __init__(self):
        self.csrf = None
        self.opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), urllib.request.HTTPSHandler(context=tls_context()),
            NoRedirect(), urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
        )

    def request(self, path, *, body=None, form=None, bearer=None):
        # Callers supply fixed paths; the only dynamic path component is an identifier().
        headers = {'Accept': 'application/json'}
        data = None
        if body is not None:
            data = json.dumps(body).encode('utf-8')
            headers['Content-Type'] = 'application/json'
        elif form is not None:
            data = urllib.parse.urlencode(form).encode('ascii')
            headers['Content-Type'] = 'application/x-www-form-urlencoded'
        if bearer:
            headers['Authorization'] = 'Bearer ' + bearer
            if data is None:
                headers['X-REQUEST-CSRF-TOKEN'] = '1'
            elif self.csrf:
                headers['X-CSRF-TOKEN'] = self.csrf
        req = urllib.request.Request(SITE + path, data=data, headers=headers)
        try:
            with self.opener.open(req, timeout=20) as reply:
                if path == AUTHORIZE and reply.status in (301, 302, 303):
                    return authorization_code(reply.headers.get('Location'), form['state'])
                if reply.status != 200 or path == AUTHORIZE:
                    raise QueryError(f'Unexpected ONES HTTP status {reply.status} at {path}.')
                if bearer and data is None:
                    self.csrf = reply.headers.get('X-CSRF-TOKEN')
                raw = reply.read(RESPONSE_LIMIT + 1)
        except urllib.error.HTTPError as exc:
            with exc:
                if path == '/api/project/ldap/exchange_token' and exc.code == 401 and b'captcha' in exc.read(4096).lower():
                    raise CaptchaRequired('ONES requires a CAPTCHA for this domain sign-in.') from None
            raise QueryError(f'ONES HTTP {exc.code} at {path}.') from None
        except (OSError, urllib.error.URLError):
            raise QueryError('ONES connection failed. Check the network and TLS certificate trust.') from None
        if len(raw) > RESPONSE_LIMIT:
            raise QueryError('ONES response exceeds the size limit.')
        try:
            result = json.loads(raw)
        except (ValueError, RecursionError):
            raise QueryError('Invalid JSON in ONES response.') from None
        if not isinstance(result, dict):
            raise QueryError('Unexpected ONES response format.')
        return result


def login(client, username, password):
    support = client.request('/api/project/auth/login_support')
    org = identifier(support, 'org_uuid')
    config = support.get('encryption')
    config = config.get('encrypt_config') if isinstance(config, dict) else None
    encrypted = encrypt_password(text(config, 'public_key'), password)
    ldap = client.request('/api/project/ldap/exchange_token', body={
        'org_uuid': org, 'auth_info': {'org_uuid': org, 'username': username, 'password': encrypted},
    })
    auth_info = {'bindedOrgUUID': org, 'third_party_type': '3', 'third_party_value': 'ldap',
                 'lang': 'zh', 'ones_from': '', 'scene': '', 'token': text(ldap, 'token')}
    sso = client.request('/api/project/sso/v2/login', body={
        'org_uuid': org, 'third_party_type': 3, 'auth_info': json.dumps(auth_info),
    })
    region = client.request('/identity/api/login_region_sso', body={'temporary_sid': text(sso, 'temporary_sid')})
    for member in region.get('org_users') or []:
        organization = member.get('org') if isinstance(member, dict) else None
        if isinstance(organization, dict) and organization.get('org_uuid') == org:
            break
    else:
        raise QueryError('The account has no membership in the ONES organization.')
    org_user = member.get('org_user')
    region_id = identifier(organization, 'region_uuid')
    member_id = identifier(org_user, 'org_user_uuid')
    if org_user.get('status') not in (None, 1):
        raise QueryError('The ONES organization membership is inactive.')
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode('ascii')).digest()).decode().rstrip('=')
    common = {'client_id': 'ones.v1', 'redirect_uri': SITE + CALLBACK_PATH}
    code = client.request(AUTHORIZE, form={**common, 'scope': f'openid ones:org:{region_id}:{org}:{member_id}',
                          'response_type': 'code', 'code_challenge_method': 'S256', 'code_challenge': challenge,
                          'state': urllib.parse.urlencode({'org_uuid': org, 'nonce': secrets.token_urlsafe(24)})})
    tokens = client.request('/identity/oauth/token', form={**common, 'grant_type': 'authorization_code',
                            'code': code, 'code_verifier': verifier})
    client.org_uuid = org
    return text(tokens, 'access_token')


def run(username, password, keyword, mine=False, team_uuid=None):
    client = Client()
    bearer = login(client, username, password)
    identity = client.request('/project/api/project/auth/token_info', bearer=bearer)
    user = identifier(identity.get('user'), 'uuid')
    teams = identity.get('teams')
    if not isinstance(teams, list) or not teams:
        raise QueryError('The account has no accessible ONES team.')
    team_ids = [identifier(team, 'uuid') for team in teams]
    if team_uuid is None and len(team_ids) == 1:
        team = team_ids[0]
    elif team_uuid in team_ids:
        team = team_uuid
    else:
        raise QueryError('Select --team from the authenticated team UUIDs: ' + ', '.join(team_ids))
    variables = {'orderBy': {'createTime': 'DESC'}}
    arguments = f'orderBy: $orderBy, limit: {ITEM_LIMIT + 1}'
    if keyword:
        arguments += ', search: $search'
        variables['search'] = {'keyword': keyword, 'aliases': ['title', 'number']}
    fields = 'uuid displayId number name project { name } status { name }'
    if mine:
        arguments += ', filter: $filter'
        variables['filter'] = {'assign_in': [user]}
        fields += ' assign { uuid }'
    document = '{ tasks(' + arguments + ') { ' + fields + ' } }'
    result = client.request(f'/project/api/project/team/{team}/items/graphql', bearer=bearer,
                            body={'query': document, 'variables': variables})
    data = result.get('data')
    if result.get('errors') or not isinstance(data, dict) or not isinstance(data.get('tasks'), list):
        raise QueryError('ONES task query failed. Check account permissions and the site schema.')
    rows = data['tasks']
    items = []
    for task in rows[:ITEM_LIMIT + 1]:
        uuid = identifier(task, 'uuid')
        if mine and identifier(task.get('assign'), 'uuid') != user:
            raise QueryError('ONES returned a task outside the requested assignee filter.')
        display_id = task.get('displayId') or task.get('number')
        if type(display_id) not in (int, str) or not display_id:
            raise QueryError('Missing ONES task number.')
        if len(items) < ITEM_LIMIT:
            items.append({'uuid': uuid, 'displayId': str(display_id), 'title': text(task, 'name'),
                          'project': text(task.get('project'), 'name'), 'status': text(task.get('status'), 'name')})
    return {'userUUID': user, 'teamUUID': team, 'items': items, 'hasMore': len(rows) > ITEM_LIMIT}


class Parser(argparse.ArgumentParser):
    def error(self, message):
        self.exit(2, 'Invalid arguments. Use --help.\n')  # argparse normally repeats unexpected arguments.


def main():
    parser = Parser(description='Read visible ONES tasks using credentials piped as UTF-8 JSON by the private launcher.',
                    allow_abbrev=False)
    parser.add_argument('--query', default='', metavar='KEYWORD', help='Search title or number (default: recent tasks).')
    parser.add_argument('--mine', action='store_true', help='Only tasks assigned to the authenticated ONES user.')
    parser.add_argument('--team', metavar='UUID', help='Select a team from the authenticated user memberships.')
    args = parser.parse_args()
    try:
        keyword = args.query.strip()
        if len(keyword) > 256 or any(ord(ch) < 32 or ord(ch) == 127 for ch in keyword):
            raise QueryError('Invalid query. Use up to 256 printable characters.')
        username, password = credentials(sys.stdin.buffer)
        print(json.dumps(run(username, password, keyword, args.mine, args.team), ensure_ascii=True))
    except QueryError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    except Exception:
        # Exceptions from HTTP/JSON/platform libraries may contain URLs, headers or input values.
        print('Could not complete the ONES query. Check the private runtime and site compatibility.', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
