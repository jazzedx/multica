"""Run the production broker against a closed, two-account ONES fixture."""
import os
import sys

from werkzeug.serving import make_server

sys.path.insert(0, os.environ['POISSON_BROKER_DIR'])
from broker import from_environment
from query_tools import _ones


def login(client, username, password):
    if username not in ('alice', 'bob') or password != 'fixture-' + username:
        raise ValueError('Invalid fixture login')
    return username


class OnesService:
    def request(self, path, *, bearer, body=None):
        if path == '/project/api/project/auth/token_info':
            return {'user': {'uuid': bearer}, 'teams': [{'uuid': 'team'}]}
        if (path != '/project/api/project/team/team/items/graphql' or
                body['variables']['filter'] != {'assign_in': [bearer]}):
            raise ValueError('Unexpected ONES query')
        return {'data': {'tasks': [{'uuid': bearer + '-task', 'displayId': '1',
                'name': bearer + ' ticket', 'assign': {'uuid': bearer},
                'project': {'name': 'Fixture'}, 'status': {'name': 'Open'}}]}}


# Replace only downstream adapters. Broker authentication, schema, projection,
# identity selection and the review digest use the production path.
import gitlab_sync as sync
from dulwich.objects import Blob, Tree


class FixtureSource:
    def __init__(self, origin, token):
        self.content = Blob.from_string(b'approved fixture')

    def changes(self, args):
        return 1700000000, [('file.txt', None, (0o100644, self.content.id))], [args['component']]

    def blob(self, sha):
        assert sha == self.content.id
        return self.content


class FixtureTarget:
    def __init__(self, component, username, password, publish):
        self.username = login(None, username, password)
        assert not publish

    def verify_identity(self, username):
        assert username == self.username

    def base(self):
        return 'main', 'd'*40

    def root_id(self, base, branch):
        return Tree().id

    def tree(self, base, path):
        return Tree()

    def close(self):
        pass


sync.Source = FixtureSource
sync.Target = FixtureTarget
os.environ['POISSON_SYNC_GITEA_ORIGIN'] = 'https://fixture.invalid'
_ones.Client = OnesService
_ones.login = login
if sys.argv[1:] == ['--stdio']:
    from runtime_helper import main
    sys.exit(main())
server = make_server('127.0.0.1', 0, from_environment(),
                     ssl_context=(sys.argv[1], sys.argv[2]))
print(server.server_port, flush=True)
server.serve_forever()
