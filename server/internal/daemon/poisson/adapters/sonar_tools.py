"""SonarQube Server tools over the Web API, signed in as the requesting domain account.

Names and parameters follow the official SonarQube MCP server so prompts
written for it keep working. analyze_code_snippet is absent: it needs a local
analyzer that the relay station does not run.
"""
import base64
import json
import ssl
import urllib.error
import urllib.request
from http.cookiejar import CookieJar
from urllib.parse import urlencode

from adapters import account as _account
from adapters import sonarqube as _login

HOST = _login.HOST
RESPONSE_LIMIT = 2 * 1024 * 1024
# One user token per account; issuing a new one replaces it.
TOKEN_NAME = 'multica-relay'


class SonarError(Exception):
    """Safe for the model: never carries credentials."""

    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


_KEY = {'type': 'string', 'minLength': 1, 'maxLength': 400}
_TEXT = {'type': 'string', 'maxLength': 4000}
_PAGE = {'type': 'integer', 'minimum': 1, 'maximum': 10000, 'description': 'Page number, starting at 1.'}
_SIZE = {'type': 'integer', 'minimum': 1, 'maximum': 500, 'description': 'Page size (max 500).'}
_BRANCH = {'type': 'string', 'minLength': 1, 'maxLength': 255, 'description': 'Branch name from list_branches. Do not combine with pullRequest.'}
_PR = {'type': 'string', 'minLength': 1, 'maxLength': 255, 'description': 'Pull request key from list_pull_requests. Do not combine with branch.'}
_KEYS = {'type': 'array', 'maxItems': 100, 'items': {'type': 'string', 'minLength': 1, 'maxLength': 400}}


def _enum_list(values, description):
    return {'type': 'array', 'maxItems': len(values), 'items': {'type': 'string', 'enum': list(values)}, 'description': description}


def _tool(name, description, properties, required=(), read_only=True):
    return {'name': name, 'description': description,
            'inputSchema': {'type': 'object', 'properties': properties, 'required': list(required), 'additionalProperties': False},
            'annotations': {'readOnlyHint': read_only}}


TOOLS = [
    _tool('search_my_sonarqube_projects', 'Find SonarQube projects in your instance. Returns project keys for the other tools.',
          {'q': {'type': 'string', 'maxLength': 200, 'description': 'Optional name or key fragment.'}, 'page': _PAGE, 'pageSize': _SIZE}),
    _tool('list_branches', 'List analyzed branches for a SonarQube Server project.', {'projectKey': _KEY}, ('projectKey',)),
    _tool('list_pull_requests', 'List all pull requests for a project.', {'projectKey': _KEY}, ('projectKey',)),
    _tool('search_sonar_issues_in_projects', 'Search for issues (bugs, vulnerabilities, code smells) in my projects.',
          {'projects': {**_KEYS, 'description': 'Project keys to search in.'}, 'branch': _BRANCH, 'pullRequest': _PR,
           'severities': _enum_list(('INFO', 'LOW', 'MEDIUM', 'HIGH', 'BLOCKER'), 'Impact severities.'),
           'impactSoftwareQualities': _enum_list(('MAINTAINABILITY', 'RELIABILITY', 'SECURITY'), 'Software qualities.'),
           'issueStatuses': _enum_list(('OPEN', 'CONFIRMED', 'FALSE_POSITIVE', 'ACCEPTED', 'FIXED', 'IN_SANDBOX'), 'Issue statuses.'),
           'issueKey': {**_KEY, 'description': 'One issue key.'}, 'files': {**_KEYS, 'description': 'File component keys.'},
           'rules': {**_KEYS, 'description': 'Rule keys, e.g. java:S1234.'}, 'tags': {**_KEYS, 'description': 'Issue tags.'},
           'p': _PAGE, 'ps': _SIZE}),
    _tool('change_sonar_issue_status', 'Change the status of an issue. Changes data shared with the team: ask before using.',
          {'key': {**_KEY, 'description': 'Issue key.'}, 'status': {'type': 'string', 'enum': ['accept', 'falsepositive', 'reopen'],
           'description': 'accept, falsepositive or reopen.'}}, ('key', 'status'), read_only=False),
    _tool('search_security_hotspots', 'Search for Security Hotspots in a project.',
          {'projectKey': _KEY, 'branch': _BRANCH, 'pullRequest': _PR, 'files': {**_KEYS, 'description': 'File component keys.'},
           'status': {'type': 'string', 'enum': ['TO_REVIEW', 'REVIEWED']},
           'resolution': {'type': 'string', 'enum': ['FIXED', 'SAFE', 'ACKNOWLEDGED']}, 'p': _PAGE, 'ps': _SIZE}, ('projectKey',)),
    _tool('show_security_hotspot', 'Get detailed information about a specific Security Hotspot, including rule details, code context, flows, and comments.',
          {'hotspotKey': _KEY}, ('hotspotKey',)),
    _tool('change_security_hotspot_status', 'Change the status of a Security Hotspot to review it. Changes data shared with the team: ask before using.',
          {'hotspotKey': _KEY, 'status': {'type': 'string', 'enum': ['TO_REVIEW', 'REVIEWED']},
           'resolution': {'type': 'string', 'enum': ['FIXED', 'SAFE', 'ACKNOWLEDGED'], 'description': 'Required when status is REVIEWED.'},
           'comment': _TEXT}, ('hotspotKey', 'status'), read_only=False),
    _tool('get_project_quality_gate_status', 'Get the Quality Gate Status for a project.',
          {'projectKey': _KEY, 'analysisId': _KEY, 'projectId': _KEY, 'branch': _BRANCH, 'pullRequest': _PR}),
    _tool('list_quality_gates', 'List all quality gates.', {}),
    _tool('show_rule', 'Shows detailed information about a SonarQube rule.', {'key': {**_KEY, 'description': 'Rule key, e.g. java:S1234.'}}, ('key',)),
    _tool('get_component_measures', 'Get SonarQube measures for a project, such as ncloc, complexity, violations, coverage, etc.',
          {'projectKey': {**_KEY, 'description': 'Project or component key.'}, 'branch': _BRANCH, 'pullRequest': _PR,
           'metricKeys': {**_KEYS, 'description': 'Metric keys; defaults to a common set.'}}, ('projectKey',)),
    _tool('search_metrics', 'Search for available metrics.', {'p': _PAGE, 'ps': _SIZE}),
    _tool('search_files_by_coverage', 'Search for files in a project sorted by coverage (ascending - worst coverage first).',
          {'projectKey': _KEY, 'branch': _BRANCH, 'pullRequest': _PR,
           'maxCoverage': {'type': 'number', 'minimum': 0, 'maximum': 100, 'description': 'Only files at or below this coverage.'},
           'p': _PAGE, 'ps': _SIZE}, ('projectKey',)),
    _tool('get_file_coverage_details', 'Get complete line-by-line coverage information for a file, including which exact lines are uncovered and which have partially covered branches.',
          {'key': {**_KEY, 'description': 'File component key.'}, 'branch': _BRANCH, 'pullRequest': _PR,
           'from': {'type': 'integer', 'minimum': 1}, 'to': {'type': 'integer', 'minimum': 1}}, ('key',)),
    _tool('search_duplicated_files', 'Search for files with code duplications in a project.',
          {'projectKey': _KEY, 'branch': _BRANCH, 'pullRequest': _PR, 'p': _PAGE, 'ps': _SIZE}, ('projectKey',)),
    _tool('get_duplications', 'Get duplications for a file.', {'key': {**_KEY, 'description': 'File component key.'}, 'branch': _BRANCH, 'pullRequest': _PR}, ('key',)),
]
NAMES = {tool['name'] for tool in TOOLS}
_SCHEMAS = {tool['name']: tool['inputSchema'] for tool in TOOLS}

_DEFAULT_MEASURES = ['ncloc', 'complexity', 'violations', 'bugs', 'vulnerabilities', 'code_smells', 'security_hotspots',
                     'coverage', 'duplicated_lines_density', 'reliability_rating', 'security_rating', 'sqale_rating',
                     'alert_status']


def validate(name, arguments):
    schema = _SCHEMAS.get(name)
    if schema is None:
        raise SonarError('Unknown SonarQube tool.')
    if arguments is None:
        arguments = {}
    props = schema['properties']
    if type(arguments) is not dict or arguments.keys() - props.keys() or not arguments.keys() >= set(schema['required']):
        raise SonarError('Invalid arguments. Check the tool schema.')
    for key, value in arguments.items():
        if not _valid(props[key], value):
            raise SonarError(f'Invalid {key} argument. Check the tool schema.')
    if arguments.get('branch') and arguments.get('pullRequest'):
        raise SonarError('Pass branch or pullRequest, not both.')
    if name == 'change_security_hotspot_status' and arguments['status'] == 'REVIEWED' and not arguments.get('resolution'):
        raise SonarError('resolution is required when status is REVIEWED.')
    return arguments


def _valid(field, value):
    kind = field['type']
    if kind == 'string':
        return (type(value) is str and field.get('minLength', 0) <= len(value) <= field.get('maxLength', 4000)
                and ('enum' not in field or value in field['enum']) and value.isprintable())
    if kind in ('integer', 'number'):
        ok = type(value) is int or (kind == 'number' and type(value) is float)
        return ok and field.get('minimum', value) <= value <= field.get('maximum', value)
    if kind == 'array':
        return type(value) is list and len(value) <= field['maxItems'] and all(_valid(field['items'], item) for item in value)
    return False


class Session:
    """Signed in with a user token, or with the password when token is None."""

    def __init__(self, username, password=None, token=None):
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_default_certs()
        self.cookies = CookieJar()
        self.token = token
        self.opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), urllib.request.HTTPSHandler(context=context),
            _login.NoRedirect(), urllib.request.HTTPCookieProcessor(self.cookies))
        if token is None:
            form = urlencode({'login': _login._login_name(username), 'password': password}).encode('ascii')
            try:
                _login.fetch(self.opener, '/api/authentication/login', form)
            except _login.QueryError:
                raise SonarError('SonarQube sign-in failed for the requesting account.') from None
            if not list(self.cookies):
                raise SonarError('SonarQube login returned no session cookie.')
        user = self.get('/api/users/current')
        if user.get('isLoggedIn') is not True or not (_login._identity_matches(username, user.get('login'))
                                                      or _login._identity_matches(username, user.get('externalIdentity'))):
            raise SonarError('The authenticated SonarQube login does not match the requested account.', 401)
        self.login = user.get('login')

    def _send(self, method, path, params):
        query = urlencode([(k, v) for k, v in params.items() if v is not None and v != ''])
        headers = {'Accept': 'application/json'}
        data = None
        url = f'https://{HOST}{path}'
        if method == 'GET':
            if query:
                url += '?' + query
        else:
            data = query.encode()
            headers['Content-Type'] = 'application/x-www-form-urlencoded'
            xsrf = next((c.value for c in self.cookies if c.name == 'XSRF-TOKEN'), None)
            if xsrf:
                headers['X-XSRF-TOKEN'] = xsrf
        if self.token is not None:
            headers['Authorization'] = 'Basic ' + base64.b64encode((self.token + ':').encode()).decode('ascii')
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with self.opener.open(req, timeout=30) as reply:
                body = reply.read(RESPONSE_LIMIT + 1)
        except urllib.error.HTTPError as exc:
            message = ''
            try:
                errors = json.loads(exc.read(65536)).get('errors') or []
                message = '; '.join(str(e.get('msg', ''))[:300] for e in errors if isinstance(e, dict))
            except Exception:
                pass
            exc.close()
            raise SonarError(f'SonarQube returned HTTP {exc.code}' + (f': {message}' if message else '.'), exc.code) from None
        except (OSError, urllib.error.URLError):
            raise SonarError('SonarQube is unreachable from the relay station.') from None
        if len(body) > RESPONSE_LIMIT:
            raise SonarError('SonarQube answer exceeds 2 MiB; use a smaller page size.')
        if not body.strip():
            return {}
        try:
            return json.loads(body)
        except ValueError:
            raise SonarError('SonarQube returned a non-JSON answer.') from None

    def get(self, path, params=None):
        return self._send('GET', path, params or {})

    def post(self, path, params):
        return self._send('POST', path, params)

    def close(self):
        if self.token is None:
            try:
                self.post('/api/authentication/logout', {})
            except SonarError:
                pass
        self.cookies.clear()


def open_session(account):
    """Sign in with the cached user token; issue a new one when SonarQube rejects it."""
    if account.token:
        try:
            return Session(account.username, token=account.token)
        except SonarError as exc:
            if exc.status != 401:
                raise
    login = Session(account.username, account.secret)
    try:
        try:
            login.post('/api/user_tokens/revoke', {'name': TOKEN_NAME})
        except SonarError:
            pass
        token = login.post('/api/user_tokens/generate', {'name': TOKEN_NAME}).get('token')
    finally:
        login.close()
    if not _account.valid_token(token):
        raise SonarError('SonarQube did not issue a user token for the requesting account.')
    account.issue(token)
    return Session(account.username, token=token)


def basic(name, arguments, account):
    """The relay's original project search and quality gate tools."""
    keyword, detail = (arguments.get('query'), None) if name == 'sonarqube_search_projects' else (None, arguments.get('project_key'))
    session = open_session(account)
    try:
        return _login.query_projects(lambda path: session.get(path), account.username, keyword, detail)
    except _login.QueryError as exc:
        raise SonarError(str(exc)) from None
    finally:
        session.close()


def _scope(args):
    return {'branch': args.get('branch'), 'pullRequest': args.get('pullRequest')}


def _csv(values):
    return ','.join(values) if values else None


def run(session, name, args):
    if name == 'search_my_sonarqube_projects':
        return session.get('/api/components/search', {'qualifiers': 'TRK', 'q': args.get('q'), 'p': args.get('page', 1), 'ps': args.get('pageSize', 100)})
    if name == 'list_branches':
        return session.get('/api/project_branches/list', {'project': args['projectKey']})
    if name == 'list_pull_requests':
        return session.get('/api/project_pull_requests/list', {'project': args['projectKey']})
    if name == 'search_sonar_issues_in_projects':
        return session.get('/api/issues/search', {
            'componentKeys': _csv(args.get('projects')), **_scope(args), 'impactSeverities': _csv(args.get('severities')),
            'impactSoftwareQualities': _csv(args.get('impactSoftwareQualities')), 'issueStatuses': _csv(args.get('issueStatuses')),
            'issues': args.get('issueKey'), 'files': _csv(args.get('files')), 'rules': _csv(args.get('rules')),
            'tags': _csv(args.get('tags')), 'p': args.get('p', 1), 'ps': args.get('ps', 100)})
    if name == 'change_sonar_issue_status':
        session.post('/api/issues/do_transition', {'issue': args['key'], 'transition': args['status']})
        return {'issue': args['key'], 'transition': args['status'], 'done': True}
    if name == 'search_security_hotspots':
        return session.get('/api/hotspots/search', {'project': args['projectKey'], **_scope(args), 'files': _csv(args.get('files')),
                                                    'status': args.get('status'), 'resolution': args.get('resolution'),
                                                    'p': args.get('p', 1), 'ps': args.get('ps', 100)})
    if name == 'show_security_hotspot':
        return session.get('/api/hotspots/show', {'hotspot': args['hotspotKey']})
    if name == 'change_security_hotspot_status':
        session.post('/api/hotspots/change_status', {'hotspot': args['hotspotKey'], 'status': args['status'],
                                                      'resolution': args.get('resolution') if args['status'] == 'REVIEWED' else None,
                                                      'comment': args.get('comment')})
        return {'hotspot': args['hotspotKey'], 'status': args['status'], 'resolution': args.get('resolution'), 'done': True}
    if name == 'get_project_quality_gate_status':
        if not (args.get('projectKey') or args.get('analysisId') or args.get('projectId')):
            raise SonarError('Pass projectKey, analysisId or projectId.')
        return session.get('/api/qualitygates/project_status', {'projectKey': args.get('projectKey'), 'analysisId': args.get('analysisId'),
                                                                'projectId': args.get('projectId'), **_scope(args)})
    if name == 'list_quality_gates':
        return session.get('/api/qualitygates/list')
    if name == 'show_rule':
        return session.get('/api/rules/show', {'key': args['key']})
    if name == 'get_component_measures':
        return session.get('/api/measures/component', {'component': args['projectKey'], **_scope(args),
                                                       'metricKeys': _csv(args.get('metricKeys') or _DEFAULT_MEASURES),
                                                       'additionalFields': 'metrics'})
    if name == 'search_metrics':
        return session.get('/api/metrics/search', {'p': args.get('p', 1), 'ps': args.get('ps', 100)})
    if name == 'search_files_by_coverage':
        result = session.get('/api/measures/component_tree', {
            'component': args['projectKey'], **_scope(args), 'qualifiers': 'FIL',
            'metricKeys': 'coverage,lines_to_cover,uncovered_lines,line_coverage,branch_coverage,uncovered_conditions',
            's': 'metric', 'metricSort': 'coverage', 'metricSortFilter': 'withMeasuresOnly', 'asc': 'true',
            'p': args.get('p', 1), 'ps': args.get('ps', 100)})
        limit = args.get('maxCoverage')
        if limit is not None and isinstance(result.get('components'), list):
            def coverage(component):
                for measure in component.get('measures') or []:
                    if measure.get('metric') == 'coverage':
                        try:
                            return float(measure.get('value'))
                        except (TypeError, ValueError):
                            return None
                return None
            result['components'] = [c for c in result['components'] if (coverage(c) is not None and coverage(c) <= limit)]
        return result
    if name == 'get_file_coverage_details':
        lines = session.get('/api/sources/lines', {'key': args['key'], **_scope(args), 'from': args.get('from'), 'to': args.get('to')})
        sources = lines.get('sources') if isinstance(lines, dict) else None
        if not isinstance(sources, list):
            return lines
        uncovered, partial = [], []
        for line in sources:
            if not isinstance(line, dict):
                continue
            if line.get('lineHits') == 0:
                uncovered.append(line.get('line'))
            if isinstance(line.get('conditions'), int) and line.get('coveredConditions', 0) < line['conditions']:
                partial.append({'line': line.get('line'), 'conditions': line['conditions'], 'covered': line.get('coveredConditions', 0)})
        return {'key': args['key'], 'uncoveredLines': uncovered, 'partiallyCoveredBranches': partial,
                'lines': [{k: l.get(k) for k in ('line', 'lineHits', 'conditions', 'coveredConditions', 'code')} for l in sources if isinstance(l, dict)]}
    if name == 'search_duplicated_files':
        return session.get('/api/measures/component_tree', {
            'component': args['projectKey'], **_scope(args), 'qualifiers': 'FIL',
            'metricKeys': 'duplicated_lines,duplicated_blocks,duplicated_lines_density', 's': 'metric',
            'metricSort': 'duplicated_lines', 'metricSortFilter': 'withMeasuresOnly', 'asc': 'false',
            'p': args.get('p', 1), 'ps': args.get('ps', 100)})
    if name == 'get_duplications':
        return session.get('/api/duplications/show', {'key': args['key'], **_scope(args)})
    raise SonarError('Unknown SonarQube tool.')


def call(name, arguments, account):
    args = validate(name, arguments)
    session = open_session(account)
    try:
        return run(session, name, args)
    finally:
        session.close()
