"""Nexus Repository Manager tools over the REST API, signed in as the requesting account.

The connector reaches https://nexus.poissonsoft.com through the relay station
so an agent running outside the intranet can search and download dependency
packages (npm-group, ps-public Maven, and other repositories).
"""
import base64
import json
import re
import ssl
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from urllib.parse import quote, urlencode

HOST = "nexus.poissonsoft.com"
BASE = "https://" + HOST
RESPONSE_LIMIT = 2 * 1024 * 1024
DOWNLOAD_LIMIT = 1024 * 1024
DEFAULT_NPM_REPOSITORY = "npm-group"
DEFAULT_MAVEN_REPOSITORY = "ps-public"


class NexusError(Exception):
    """Safe for the model: never carries credentials."""

    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_REPO = {'type': 'string', 'minLength': 1, 'maxLength': 200, 'pattern': r'^[A-Za-z0-9_.-]+$'}
_QUERY = {'type': 'string', 'maxLength': 256}
_NAME = {'type': 'string', 'minLength': 1, 'maxLength': 400}
_GROUP = {'type': 'string', 'minLength': 1, 'maxLength': 400, 'pattern': r'^[A-Za-z0-9_.-]+$'}
_ARTIFACT = {'type': 'string', 'minLength': 1, 'maxLength': 200, 'pattern': r'^[A-Za-z0-9_.-]+$'}
_VERSION = {'type': 'string', 'maxLength': 200}
_EXTENSION = {'type': 'string', 'maxLength': 32, 'pattern': r'^[A-Za-z0-9_.-]+$'}
_CLASSIFIER = {'type': 'string', 'maxLength': 100, 'pattern': r'^[A-Za-z0-9_.-]+$'}
_LIMIT = {'type': 'integer', 'minimum': 1, 'maximum': 100}
_PATH = {'type': 'string', 'minLength': 1, 'maxLength': 1000, 'pattern': r'^[A-Za-z0-9_./@+~%-]+$'}
_PACKAGE = {'type': 'string', 'minLength': 1, 'maxLength': 400, 'pattern': r'^(@[A-Za-z0-9_.-]+/)?[A-Za-z0-9_.-]+$'}


def _tool(name, description, properties, required=()):
    return {'name': name, 'description': description,
            'inputSchema': {'type': 'object', 'properties': properties, 'required': list(required),
                            'additionalProperties': False},
            'annotations': {'readOnlyHint': True}}


TOOLS = [
    _tool('list_repositories',
          'List Nexus repositories visible to the connected account, with name, format, type and URL.',
          {'query': {**_QUERY, 'description': 'Optional repository name filter.'},
           'format': {**_EXTENSION, 'description': 'Optional repository format filter, e.g. npm or maven2.'}}),
    _tool('search_components',
          'Search components (packages) in a Nexus repository by keyword, group, name or version.',
          {'repository': {**_REPO, 'description': 'Repository name, e.g. npm-group or ps-public.'},
           'query': {**_QUERY, 'description': 'Optional keyword to search for.'},
           'group': {**_GROUP, 'description': 'Optional Maven groupId or npm scope.'},
           'name': {**_NAME, 'description': 'Optional package or artifact name.'},
           'version': {**_VERSION, 'description': 'Optional version.'},
           'limit': {**_LIMIT, 'description': 'Maximum results (1-100, default 25).'}}),
    _tool('search_assets',
          'Search asset files in a Nexus repository by keyword, group, name, version or Maven extension.',
          {'repository': {**_REPO, 'description': 'Repository name, e.g. npm-group or ps-public.'},
           'query': {**_QUERY, 'description': 'Optional keyword to search for.'},
           'group': {**_GROUP, 'description': 'Optional Maven groupId or npm scope.'},
           'name': {**_NAME, 'description': 'Optional package or artifact name.'},
           'version': {**_VERSION, 'description': 'Optional version.'},
           'maven_extension': {**_EXTENSION, 'description': 'Optional Maven file extension, e.g. jar or pom.'},
           'maven_classifier': {**_CLASSIFIER, 'description': 'Optional Maven classifier.'},
           'limit': {**_LIMIT, 'description': 'Maximum results (1-100, default 25).'}}),
    _tool('get_npm_package',
          'Read npm package metadata (versions, dist-tags and tarball path) from a Nexus npm repository.',
          {'package': {**_PACKAGE, 'description': 'npm package name, e.g. lodash or @scope/name.'},
           'repository': {**_REPO, 'description': 'npm repository name (default npm-group).'},
           'version': {**_VERSION, 'description': 'Optional exact version to return its manifest.'}},
          ('package',)),
    _tool('get_maven_metadata',
          'Read Maven group/artifact metadata (versions, latest and release) from a Nexus Maven repository.',
          {'group': {**_GROUP, 'description': 'Maven groupId, e.g. com.poisson.'},
           'artifact': {**_ARTIFACT, 'description': 'Maven artifactId.'},
           'repository': {**_REPO, 'description': 'Maven repository name (default ps-public).'}},
          ('group', 'artifact')),
    _tool('download_asset',
          'Download one file from a Nexus repository by repository name and asset path (from search results), returned as base64 (1 MiB limit).',
          {'repository': {**_REPO, 'description': 'Repository name, e.g. npm-group or ps-public.'},
           'path': {**_PATH, 'description': 'Asset path inside the repository, e.g. com/acme/app/1.0/app-1.0.jar.'}},
          ('repository', 'path')),
]
NAMES = {tool['name'] for tool in TOOLS}
_SCHEMAS = {tool['name']: tool['inputSchema'] for tool in TOOLS}


def _valid(field, value):
    kind = field['type']
    if kind == 'string':
        if type(value) is not str or not field.get('minLength', 0) <= len(value) <= field.get('maxLength', 4000):
            return False
        if not value.isprintable():
            return False
        if 'enum' in field and value not in field['enum']:
            return False
        if 'pattern' in field and re.fullmatch(field['pattern'], value) is None:
            return False
        return True
    if kind in ('integer', 'number'):
        ok = type(value) is int or (kind == 'number' and type(value) is float)
        return ok and field.get('minimum', value) <= value <= field.get('maximum', value)
    if kind == 'array':
        return type(value) is list and len(value) <= field['maxItems'] and all(_valid(field['items'], item) for item in value)
    return False


def validate(name, arguments):
    schema = _SCHEMAS.get(name)
    if schema is None:
        raise NexusError('Unknown Nexus tool.')
    if arguments is None:
        arguments = {}
    props = schema['properties']
    if type(arguments) is not dict or arguments.keys() - props.keys() or not arguments.keys() >= set(schema['required']):
        raise NexusError('Invalid arguments. Check the tool schema.')
    for key, value in arguments.items():
        if not _valid(props[key], value):
            raise NexusError(f'Invalid {key} argument. Check the tool schema.')
    if name == 'download_asset':
        path = arguments['path']
        if path.startswith('/') or '//' in path or '..' in path.split('/'):
            raise NexusError('Invalid path argument. Check the tool schema.')
    if name == 'get_maven_metadata':
        if any(not segment or segment in ('.', '..') for segment in arguments['group'].split('.')):
            raise NexusError('Invalid group argument. Check the tool schema.')
    return arguments


class Session:
    """HTTP Basic session for one requesting account."""

    def __init__(self, username, password):
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_default_certs()
        credentials = f'{username}:{password}'.encode('utf-8')
        self.auth = 'Basic ' + base64.b64encode(credentials).decode('ascii')
        self.opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), urllib.request.HTTPSHandler(context=context), _NoRedirect())

    def request(self, path, params=None, limit=RESPONSE_LIMIT, raw=False):
        url = BASE + path
        if params:
            query = urlencode([(key, value) for key, value in params.items() if value is not None and value != ''])
            if query:
                url += '?' + query
        request = urllib.request.Request(url, headers={'Authorization': self.auth, 'Accept': 'application/json'})
        try:
            with self.opener.open(request, timeout=30) as reply:
                content_type = reply.headers.get('Content-Type') or ''
                body = reply.read(limit + 1)
        except urllib.error.HTTPError as exc:
            status = exc.code
            exc.close()
            if status == 401:
                raise NexusError('Nexus rejected the sign-in. Check the account and its permissions.', 401) from None
            if status == 403:
                raise NexusError('The Nexus account is not allowed to read this resource.', 403) from None
            if status == 404:
                raise NexusError('The requested Nexus item was not found.', 404) from None
            raise NexusError(f'Nexus returned HTTP {status}.', status) from None
        except (OSError, urllib.error.URLError):
            raise NexusError('Nexus is unreachable from the relay station.') from None
        if len(body) > limit:
            raise NexusError('Nexus answer exceeds the size limit.')
        if raw:
            return body, content_type
        if not body.strip():
            return {}
        try:
            return json.loads(body)
        except ValueError:
            raise NexusError('Nexus returned a non-JSON answer.') from None


def verify_login(username, password):
    """Verify the account pair against Nexus. 403 still proves the login worked."""
    session = Session(username, password)
    try:
        session.request('/service/rest/v1/repositories')
    except NexusError as exc:
        if exc.status != 403:
            raise
    return True


def _asset_size(asset):
    value = asset.get('contentLength')
    if value is None:
        value = asset.get('fileSize')
    return value


def run(session, name, args):
    if name == 'list_repositories':
        data = session.request('/service/rest/v1/repositories')
        if not isinstance(data, list):
            raise NexusError('Unexpected Nexus answer.')
        query = (args.get('query') or '').lower()
        wanted_format = (args.get('format') or '').lower()
        repositories = []
        for item in data:
            if not isinstance(item, dict):
                continue
            repo_name = item.get('name')
            if not isinstance(repo_name, str) or not repo_name:
                continue
            repo_format = item.get('format')
            if query and query not in repo_name.lower():
                continue
            if wanted_format and (not isinstance(repo_format, str) or repo_format.lower() != wanted_format):
                continue
            repositories.append({'name': repo_name, 'format': repo_format, 'type': item.get('type'), 'url': item.get('url')})
        return {'repositories': repositories}

    if name in ('search_components', 'search_assets'):
        limit = args.get('limit', 25)
        params = {'repository': args.get('repository'), 'group': args.get('group'), 'name': args.get('name'),
                  'version': args.get('version'), 'q': args.get('query')}
        if name == 'search_assets':
            params['maven.extension'] = args.get('maven_extension')
            params['maven.classifier'] = args.get('maven_classifier')
            path = '/service/rest/v1/search/assets'
        else:
            path = '/service/rest/v1/search'
        data = session.request(path, params)
        if not isinstance(data, dict) or not isinstance(data.get('items'), list):
            raise NexusError('Unexpected Nexus search answer.')
        items = []
        for item in data['items'][:limit]:
            if not isinstance(item, dict):
                continue
            if name == 'search_components':
                assets = []
                for asset in item.get('assets') or []:
                    if not isinstance(asset, dict):
                        continue
                    assets.append({'id': asset.get('id'), 'path': asset.get('path'), 'size': _asset_size(asset),
                                   'last_modified': asset.get('lastModified'), 'checksum': asset.get('checksum')})
                items.append({'id': item.get('id'), 'repository': item.get('repository'), 'format': item.get('format'),
                              'group': item.get('group'), 'name': item.get('name'), 'version': item.get('version'),
                              'assets': assets})
            else:
                items.append({'id': item.get('id'), 'repository': item.get('repository'), 'format': item.get('format'),
                              'path': item.get('path'), 'size': _asset_size(item),
                              'last_modified': item.get('lastModified'), 'checksum': item.get('checksum')})
        result = {'components' if name == 'search_components' else 'assets': items}
        if isinstance(data.get('continuationToken'), str) and data['continuationToken']:
            result['next_token'] = data['continuationToken']
        return result

    if name == 'get_npm_package':
        repository = args.get('repository') or DEFAULT_NPM_REPOSITORY
        package = args['package']
        encoded = quote(package, safe='@')
        data = session.request(f'/repository/{quote(repository, safe="")}/{encoded}')
        if not isinstance(data, dict) or not isinstance(data.get('versions'), dict):
            raise NexusError('Unexpected npm package metadata.')
        dist_tags = data.get('dist-tags') if isinstance(data.get('dist-tags'), dict) else {}
        version = args.get('version')
        if version:
            manifest = data['versions'].get(version)
            if not isinstance(manifest, dict):
                raise NexusError(f'Version {version} was not found for {package}.')
            return {'name': data.get('name') or package, 'version': version, 'dist_tags': dist_tags,
                    'manifest': _npm_manifest(manifest)}
        return {'name': data.get('name') or package, 'dist_tags': dist_tags,
                'versions': sorted(data['versions'].keys())}

    if name == 'get_maven_metadata':
        repository = args.get('repository') or DEFAULT_MAVEN_REPOSITORY
        group, artifact = args['group'], args['artifact']
        path = f'/repository/{quote(repository, safe="")}/{group.replace(".", "/")}/{artifact}/maven-metadata.xml'
        body, _ = session.request(path, raw=True)
        try:
            root = ET.fromstring(body)
        except ET.ParseError:
            raise NexusError('Nexus returned unreadable Maven metadata.') from None

        def text(tag, base=root):
            node = base.find(tag)
            return node.text.strip() if node is not None and isinstance(node.text, str) else ''

        versioning = root.find('versioning')
        versions = [node.text.strip() for node in root.findall('./versioning/versions/version')
                    if isinstance(node.text, str) and node.text.strip()]
        return {'group': text('groupId') or group, 'artifact': text('artifactId') or artifact,
                'latest': text('latest', versioning) if versioning is not None else '',
                'release': text('release', versioning) if versioning is not None else '',
                'last_updated': text('lastUpdated', versioning) if versioning is not None else '',
                'versions': versions}

    if name == 'download_asset':
        repository, path = args['repository'], args['path']
        encoded = quote(path, safe='/@+~.-_')
        body, content_type = session.request(f'/repository/{quote(repository, safe="")}/{encoded}', raw=True,
                                             limit=DOWNLOAD_LIMIT)
        return {'repository': repository, 'path': path, 'content_type': content_type, 'size': len(body),
                'content_base64': base64.b64encode(body).decode('ascii')}

    raise NexusError('Unknown Nexus tool.')


def _npm_manifest(manifest):
    keys = ('version', 'dependencies', 'peerDependencies', 'optionalDependencies', 'deprecated', 'bin', 'engines')
    out = {key: manifest[key] for key in keys if key in manifest}
    dist = manifest.get('dist')
    if isinstance(dist, dict):
        out['dist'] = {key: dist[key] for key in ('tarball', 'shasum', 'integrity') if key in dist}
    return out


def call(name, arguments, account):
    args = validate(name, arguments)
    session = Session(account.username, account.secret)
    return run(session, name, args)
