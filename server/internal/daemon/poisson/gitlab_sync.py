"""Fixed-source, create-only GitLab synchronization. No checkout or subprocess."""
import base64
from dataclasses import dataclass
from datetime import datetime
import hashlib
import http.client
from io import BytesIO
import json
import re
import ssl
from urllib.parse import quote, urlencode, urlsplit

from dulwich.client import AbstractHttpGitClient
from dulwich.objects import Blob, Commit, Tree
from dulwich.pack import pack_objects_to_data
from dulwich.repo import MemoryRepo

GITEA_REPO = 'Vertex-Harness/ps-vertex-solution'
GITLAB = 'https://gl.poissonsoft.com'
COMPONENTS = ('ps-vertex-actor', 'ps-vertex-agent-service', 'ps-vertex-agent-tool',
              'ps-vertex-ai-algorithm', 'ps-vertex-cad-kernel', 'ps-vertex-webs')
ARGS = {'component': '(?:' + '|'.join(COMPONENTS) + ')', 'pr': '[1-9][0-9]{0,8}',
        'before': '[0-9a-f]{40}', 'merge': '[0-9a-f]{40}', 'ticket': 'VERT-[1-9][0-9]{0,8}',
        'reviewers': '[a-zA-Z0-9_.-]{1,64}(?:,[a-zA-Z0-9_.-]{1,64}){0,7}',
        'test_evidence': '[^\\x00-\\x1f\\x7f-\\x9f]{1,512}'}
LIMIT = 8 << 20


class Blocked(Exception):
    """Only constant operator-safe messages are passed to the caller."""


def require(condition, message='Unexpected service data or unsupported change.'):
    if not condition:
        raise Blocked(message)


def oid(value):
    require(isinstance(value, str) and re.fullmatch('[0-9a-f]{40}', value))
    return value.encode('ascii')


def safe_path(path):
    require(isinstance(path, str) and 0 < len(path.encode()) <= 1024 and path.isprintable())
    parts = path.split('/')
    require(len(parts) <= 32 and all(part and part not in ('.', '..') and part.lower() != '.git'
                                     and '\\' not in part for part in parts))
    return parts


def request(origin, method, path, headers, body=None, *, source_tunnel=False):
    """Use direct TLS or the operator's pre-established loopback Gitea tunnel."""
    dest = urlsplit(origin)
    loopback = (source_tunnel and method == 'GET' and path.startswith(Source.root + '/') and
                dest.scheme == 'http' and dest.hostname == '127.0.0.1' and dest.port is not None)
    require((dest.scheme == 'https' or loopback) and dest.hostname and not dest.username and not dest.password
            and not dest.path and not dest.query and not dest.fragment and path.startswith('/')
            and not path.startswith('//'))
    if loopback:
        conn = http.client.HTTPConnection(dest.hostname, dest.port, timeout=15)
    else:
        conn = http.client.HTTPSConnection(dest.hostname, dest.port, timeout=15, context=ssl.create_default_context())
    try:
        conn.request(method, path, body=body, headers=headers)
        resp = conn.getresponse()
        require(resp.status == 200, 'Service refused the operation. Check account access and deployment configuration.')
        data = resp.read(LIMIT + 1)
        require(len(data) <= LIMIT, 'Service response exceeded the sync limit.')
        return resp.getheader('Content-Type', '').split(';')[0], data
    finally:
        conn.close()


class Source:
    root = '/api/v1/repos/' + GITEA_REPO

    def __init__(self, origin, token):
        self.origin = origin
        self.headers = {'Accept': 'application/json'}
        if token:
            self.headers['Authorization'] = 'token ' + token
        self.calls = 0

    def get(self, suffix):
        self.calls += 1
        require(self.calls <= 160, 'Too many source objects for one review.')
        _, data = request(self.origin, 'GET', self.root + suffix, self.headers, source_tunnel=True)
        return json.loads(data)

    def tree(self, sha):
        if sha is None:
            return Tree()
        raw = self.get('/git/trees/' + sha.decode())
        require(not raw.get('truncated') and raw['sha'].encode() == sha)
        tree = Tree()
        for item in raw['tree']:
            name = item['path']
            require(len(safe_path(name)) == 1)
            tree.add(name.encode(), int(item['mode'], 8), oid(item['sha']))
        require(tree.id == sha, 'Incomplete source tree. Manual review required.')
        return tree

    def blob(self, sha):
        raw = self.get('/git/blobs/' + sha.decode())
        require(raw['encoding'] == 'base64')
        blob = Blob.from_string(base64.b64decode(''.join(raw['content'].split()), validate=True))
        require(blob.id == sha, 'Source blob failed object verification.')
        return blob

    def changes(self, args):
        pr = self.get('/pulls/' + args['pr'])
        require(pr['merged'] is True and str(pr['number']) == args['pr'] and pr['base']['ref'] == 'main'
                and pr['base']['repo']['full_name'] == GITEA_REPO and pr['merge_commit_sha'] == args['merge'],
                'PR is not the specified merge into the aggregate main branch.')
        merged = self.get('/git/commits/' + args['merge'])
        before = self.get('/git/commits/' + args['before'])
        require(merged['sha'] == args['merge'] and before['sha'] == args['before'] and
                [parent['sha'] for parent in merged['parents']] == [args['before'], pr['head']['sha']],
                'Only verified two-parent merges with the recorded first parent are supported.')
        old = self.tree(oid(before['commit']['tree']['sha']))
        new = self.tree(oid(merged['commit']['tree']['sha']))
        component = args['component'].encode()
        roots = changed_names(old, new)
        mapped = {item.encode() for item in COMPONENTS}
        require(component in roots and set(roots) <= mapped and
                all(n in old and n in new and old[n][0] == new[n][0] == 0o40000 for n in roots),
                'Unmapped root, whole-component change, or selected component is outside this PR.')
        changes = []

        def walk(prefix, old_sha, new_sha):
            left, right = self.tree(old_sha), self.tree(new_sha)
            for name in changed_names(left, right):
                path = prefix + name.decode('utf-8')
                safe_path(path)
                a = left[name] if name in left else None
                b = right[name] if name in right else None
                modes = {v[0] for v in (a, b) if v}
                if modes == {0o40000}:
                    walk(path + '/', a and a[1], b and b[1])
                else:
                    require(modes <= {0o100644, 0o100755}, 'Changed links, submodules and file/directory conversions need manual review.')
                    changes.append((path, a, b))
                    require(len(changes) <= 100, 'More than 100 changed files. Split the review.')
        walk('', old[component][1], new[component][1])
        require(changes)
        when = datetime.fromisoformat(merged['commit']['committer']['date'].replace('Z', '+00:00'))
        return int(when.timestamp()), changes, [name.decode() for name in roots]


def changed_names(left, right):
    return sorted(n for n in set(left) | set(right) if n not in left or n not in right or left[n] != right[n])


class FixedGitHTTP(AbstractHttpGitClient):
    """Frame a single fixed smart HTTP service on the chosen allowlisted project."""
    service = None

    def __init__(self, component, token, transport=request):
        require(component in COMPONENTS)
        self.path = '/yf25006/' + component + '.git'
        self.repo_url = GITLAB + self.path
        super().__init__(self.repo_url, quiet=True, thin_packs=False)
        self.authorization = 'Basic ' + base64.b64encode(('oauth2:' + token).encode()).decode()
        self.transport = transport

    def _http_request(self, url, headers=None, data=None, raise_for_status=True):
        route = '/info/refs?service=' + self.service if data is None else '/' + self.service
        require(url == self.repo_url + route, 'Unexpected Git transport destination.')
        body = data if data is None or isinstance(data, bytes) else b''.join(data)
        kind, raw = self.transport(GITLAB, 'GET' if data is None else 'POST', self.path + route,
                                   {**(headers or {}), 'Authorization': self.authorization}, body)
        require(kind == 'application/x-' + self.service + ('-advertisement' if data is None else '-result'))
        response = BytesIO(raw)
        response.content_type = kind
        response.redirect_location = ''
        return response, response.read


class FixedReceivePack(FixedGitHTTP):
    service = 'git-receive-pack'


class FixedUploadPack(FixedGitHTTP):
    service = 'git-upload-pack'


class Target:
    def __init__(self, component, username, password, publish):
        require(component in COMPONENTS)
        self.component = component
        form = urlencode({'grant_type': 'password', 'username': username, 'password': password,
                          'scope': 'read_api write_repository' if publish else 'read_api read_repository'}).encode()
        _, raw = request(GITLAB, 'POST', '/oauth/token', {'Content-Type': 'application/x-www-form-urlencoded'}, form)
        self.token = json.loads(raw)['access_token']
        require(isinstance(self.token, str) and self.token.isascii() and self.token.isprintable())
        self.project = '/api/v4/projects/' + quote('yf25006/' + component, safe='')

    def verify_identity(self, username):
        self.username = self.get('/api/v4/user')['username']
        require(re.fullmatch('[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}', self.username) and
                self.username.casefold() == username.casefold(), 'GitLab identity did not match the member account.')

    def close(self):
        request(GITLAB, 'POST', '/oauth/revoke', {'Content-Type': 'application/x-www-form-urlencoded'},
                urlencode({'token': self.token}).encode())

    def get(self, path):
        _, data = request(GITLAB, 'GET', path, {'Authorization': 'Bearer ' + self.token})
        return json.loads(data)

    def base(self):
        project = self.get(self.project)
        require(project['path_with_namespace'] == 'yf25006/' + self.component)
        branch = project['default_branch']
        require(branch in ('main', 'master'), 'Unrecognized GitLab default branch.')
        return branch, self.branch_sha(branch)

    def branch_sha(self, name):
        branch = self.get(self.project + '/repository/branches/' + quote(name, safe=''))
        require(branch['name'] == name)
        return oid(branch['commit']['id']).decode()

    def root_id(self, base, branch):
        sha = oid(base)
        ref = ('refs/heads/' + branch).encode()

        def want_base(refs, depth=None):
            require(refs.get(ref) == sha, 'GitLab base moved. Request a new preview.')
            return [sha]

        repo = MemoryRepo()
        FixedUploadPack(self.component, self.token).fetch('', repo, determine_wants=want_base,
            depth=1, ref_prefix=[ref], filter_spec=b'tree:0', protocol_version=2)
        commit = repo[sha]
        require(isinstance(commit, Commit) and commit.id == sha)
        return commit.tree

    def tree(self, base, path):
        tree = Tree()
        for page in range(1, 12):
            query = urlencode({'ref': base, 'path': path, 'per_page': 100, 'page': page})
            rows = self.get(self.project + '/repository/tree?' + query)
            require(isinstance(rows, list) and len(rows) <= 100)
            for row in rows:
                name = row['name']
                require(len(safe_path(name)) == 1 and name.encode() not in tree and
                        row['path'] == ((path + '/') if path else '') + name)
                tree.add(name.encode(), int(row['mode'], 8), oid(row['id']))
            if len(rows) < 100:
                return tree
        raise Blocked('GitLab directory exceeded review size limit.')

    def publish(self, plan):
        git = FixedReceivePack(self.component, self.token)
        result = git.send_pack('', plan.update_refs,
                               lambda have, want, **kwargs: pack_objects_to_data(list(plan.objects.values())))
        require(not any((result.ref_status or {}).values()), 'GitLab rejected the personal branch.')
        require(self.branch_sha(plan.review['branch']) == plan.commit.id.decode(), 'Verify remote branch SHA before retrying.')


@dataclass
class Plan:
    review: dict
    commit: Commit
    objects: dict

    def update_refs(self, refs):
        base = ('refs/heads/' + self.review['default_branch']).encode()
        branch = ('refs/heads/' + self.review['branch']).encode()
        require(refs.get(base) == self.review['base'].encode(), 'GitLab base moved. Request a new preview.')
        if branch in refs:
            require(refs[branch] == self.commit.id, 'The personal branch already contains another commit.')
            return {}
        return {branch: self.commit.id}


def plan(source, target, args, scope):
    timestamp, changes, components = source.changes(args)
    default, base = target.base()
    objects = {}
    size = 0
    paths = {}
    files = []
    for path, old, new in changes:
        parts = safe_path(path)
        node = paths
        for part in parts[:-1]:
            node = node.setdefault(part, {})
        node[parts[-1]] = (old, new)
        files.append({'path': path, 'before': [oct(old[0]), old[1].decode()] if old else None,
                      'after': [oct(new[0]), new[1].decode()] if new else None})

    def rebuild(path, edits, old_id=None, empty=False):
        nonlocal size
        tree = Tree() if empty else target.tree(base, path)
        require(old_id is None or old_id == tree.id, 'Incomplete GitLab directory listing.')
        for name, edit in edits.items():
            key = name.encode()
            existing = tree[key] if key in tree else None
            if isinstance(edit, dict):
                require(not existing or existing[0] == 0o40000, 'GitLab directory conflicts with source.')
                subtree = rebuild((path + '/' if path else '') + name, edit, existing and existing[1], not existing)
                new = (0o40000, subtree.id) if len(subtree) else None
            else:
                old, new = edit
                require(old == existing, 'A changed GitLab path differs from the source baseline.')
                if new:
                    blob = source.blob(new[1])
                    size += blob.raw_length()
                    require(size <= LIMIT, 'Changed content exceeded the sync limit.')
                    objects[blob.id] = blob
            if new:
                tree.add(key, *new)
            elif existing:
                del tree[key]
        objects[tree.id] = tree
        return tree

    commit = Commit()
    commit.tree = rebuild('', paths, target.root_id(base, default)).id
    commit.parents = [oid(base)]
    commit.author = commit.committer = f'{target.username} <{target.username}@users.noreply.gl.poissonsoft.com>'.encode()
    commit.author_time = commit.commit_time = timestamp
    commit.author_timezone = commit.commit_timezone = 0
    message = f"{args['ticket']} 【同步】{args['component']} Gitea PR #{args['pr']} [skip ci]\n\nGitea-Merge: {args['merge']}\n"
    commit.message = message.encode()
    objects[commit.id] = commit
    review = dict(args, project='yf25006/' + args['component'], base=base, default_branch=default,
                  branch=f"{target.username}/fea_{args['ticket']}_pr{args['pr']}", commit=commit.id.decode(),
                  files=files, message=message, touched_components=components)
    review['digest'] = hashlib.sha256(json.dumps([scope, review], sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    return Plan(review, commit, objects)


def run(name, args, scope, username, password, source):
    require(name in ('gitlab_sync_preview', 'gitlab_sync_publish') and type(args) is dict and scope)
    patterns = ARGS if name == 'gitlab_sync_preview' else {**ARGS, 'digest': '[0-9a-f]{64}'}
    require(args.keys() == patterns.keys() and all(type(args[k]) is str and re.fullmatch(p, args[k])
                                                   for k, p in patterns.items()), 'Invalid sync parameters.')
    target = Target(args['component'], username, password, name == 'gitlab_sync_publish')
    try:
        target.verify_identity(username)
        built = plan(source, target, {key: args[key] for key in ARGS}, scope)
        if name == 'gitlab_sync_preview':
            return {'status': 'preview', **built.review}
        require(args['digest'] == built.review['digest'], 'The reviewed plan changed. Request a new preview.')
        target.publish(built)
        return {'status': 'verified', **built.review}
    finally:
        target.close()
