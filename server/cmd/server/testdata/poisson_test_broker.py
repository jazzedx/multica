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


_ones.Client = OnesService
_ones.login = login
server = make_server('127.0.0.1', 0, from_environment(),
                     ssl_context=(sys.argv[1], sys.argv[2]))
print(server.server_port, flush=True)
server.serve_forever()
