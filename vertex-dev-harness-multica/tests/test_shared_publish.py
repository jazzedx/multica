"""Offline publisher tests. Fixtures contain only synthetic identities and state."""
import copy
import importlib.util
from pathlib import Path
import unittest
from types import SimpleNamespace
from unittest.mock import patch


PROJECT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("publish", PROJECT / "scripts/publish.py")
pub = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pub)


class FakeMultica:
    def __init__(self):
        self.config = pub.read_json(PROJECT / "multica.json")
        self.roles = pub.read_json(PROJECT / "agents/roles.json")
        self.protocol = (PROJECT / "harness-protocol.md").read_text().strip()
        self.reference = dict(name=self.config['reference_agent'], id=self.config['reference_agent_id'], runtime_id='old',
                              owner_id='owner', model='demo', thinking_level='', max_concurrent_tasks=1, service_tier='')
        self.agents = [dict(id=str(i), name=r['name'], workspace_id='ws', runtime_id='old', owner_id='owner',
                            permission_mode='private', invocation_targets=[], visibility='private',
                            instructions=pub.agent_instructions(r, self.protocol), skills=[dict(name=s) for s in r['skills']])
                       for i, r in enumerate(self.roles)]
        self.leader = self.agents[0]
        self.leader.update(custom_args=[], has_custom_env=False, custom_env_key_count=0, runtime_config={},
                           mcp_config=None, mcp_config_redacted=False, tool_details_visibility='everyone')
        self.squad = dict(id='s', name=self.config['squad']['name'], leader_id='0', instructions=self.protocol, handoff_mode='leader')
        self.runtimes = [dict(id=x, daemon_id='daemon-' + x, workspace_id='ws', owner_id='owner', status='online',
                              visibility='private', shared_with=[]) for x in ['old', 'new']]
        self.reads = {'/api/me': {'id': 'owner'}, '/api/workspaces': [{'slug': self.config['workspace'], 'id': 'ws'}],
                      '/api/agents/' + self.reference['id']: self.reference, '/api/agents': self.agents,
                      '/api/agents/0': self.leader, '/api/agents/0/apps': {'apps': []},
                      '/api/squads': [self.squad], '/api/squads/s': self.squad,
                      '/api/squads/s/members': [{'member_type': 'agent', 'member_id': str(i), 'role': r['role']}
                                                for i, r in enumerate(self.roles)],
                      '/api/workspaces/ws/members': [{'user_id': uid, 'role': 'member'} for uid in ['A', 'B']],
                      '/api/poisson/health': {'configured': True}, '/api/runtimes': self.runtimes}
        self.writes = []

    def request(self, method, path, body=None):
        if method == 'GET':
            return copy.deepcopy(self.reads[path])
        self.writes.append((method, path, body))
        if path == '/api/agents/0/skills':
            assert body == {'skill_ids': []}
            self.leader['skills'] = []
        else:
            self.reads[path].update(body)
            if body.get('permission_mode') == 'public_to':
                self.leader['visibility'] = 'workspace' if body['invocation_targets'][0]['target_type'] == 'workspace' else 'private'

    def run(self, mode='shared-stage', members=None, verified=False):
        options = SimpleNamespace(mode=mode, isolated_runtime='new', member=members, e2e_verified=verified)
        pub.shared_publish(self, options, self.config, self.roles, self.protocol, 'owner', 'ws', self.reference)


class SharedPublishTest(unittest.TestCase):
    def test_personal_query_skills_publish_only_chat_dispatch(self):
        for skill_name, tools in {
            'ones-mcp': ['ones_search_tasks'],
            'confluence-mcp': ['confluence_search_pages', 'confluence_get_page'],
            'sonarqube-mcp': ['sonarqube_search_projects', 'sonarqube_get_quality_gate'],
            'poissonsoft-devops': ['devops_check_logins', 'devops_list_apps', 'reviewboard_get_review', 'gitlab_list_projects'],
        }.items():
            with self.subTest(skill=skill_name):
                skill = pub.load_skill(skill_name, '')
                self.assertEqual(skill['files'], [])
                self.assertIn('poisson-services', skill['content'])
                for tool in tools:
                    self.assertIn(tool, skill['content'])

    def test_lifecycle_idempotency_and_private_roster(self):
        api = FakeMultica()
        original_workers = copy.deepcopy(api.agents[1:])
        api.run()
        self.assertEqual(api.leader['permission_mode'], 'private')
        self.assertEqual(api.leader['runtime_id'], 'new')
        self.assertEqual(api.leader['skills'], [])
        self.assertEqual(api.leader['instructions'], api.squad['instructions'])
        for name in ('ones_search_tasks', 'confluence_search_pages', 'confluence_get_page', 'sonarqube_search_projects', 'sonarqube_get_quality_gate'):
            self.assertIn(name, api.leader['instructions'])
        for value in ('VERTEX_DOMAIN_', 'invoke-service', 'ssh-dev', 'poisson-query', 'skills-src/'):
            self.assertNotIn(value, api.leader['instructions'])
        for mode, targets in [('shared-pilot', ['A', 'B']), ('shared-open', ['ws'])]:
            api.run(mode, members=['B', 'A'], verified=True)
            self.assertEqual([t['target_id'] for t in api.leader['invocation_targets']], targets)
            api.writes.clear()
            api.run(mode, members=['B', 'A'], verified=True)
            api.run('shared-stage')
            api.run('shared-verify')
            self.assertEqual(api.writes, [])
        self.assertEqual(api.agents[1:], original_workers)

    def test_reject_unstaged_activation_and_missing_evidence(self):
        api = FakeMultica()
        with self.assertRaises(RuntimeError):
            api.run('shared-open', verified=True)
        self.assertEqual(api.writes, [])
        api.run()
        api.writes.clear()
        with self.assertRaises(RuntimeError):
            api.run('shared-open')
        for members in [[], ['A', 'A'], ['A', 'foreign'], ['owner', 'A']]:
            with self.subTest(members=members), self.assertRaises(RuntimeError):
                api.run('shared-pilot', members)
        self.assertEqual(api.writes, [])

    def test_refuse_unsafe_inputs_before_writes(self):
        for change in [lambda a: a.runtimes[1].update(daemon_id='daemon-old'),
                       lambda a: a.agents[1].update(runtime_id='new'),
                       lambda a: a.agents[1].update(permission_mode='public_to'),
                       lambda a: a.leader.update(has_custom_env=True),
                       lambda a: a.leader.update(mcp_config_redacted=True),
                       lambda a: a.leader.update(runtime_config={'gateway': {}}),
                       lambda a: a.leader.update(instructions='foreign'),
                       lambda a: a.leader.update(custom_args=['custom']),
                       lambda a: a.reads['/api/agents/0/apps'].update(apps=[{'account_scope': 'team'}]),
                       lambda a: a.squad.update(instructions='foreign'),
                       lambda a: a.reads['/api/poisson/health'].update(configured=False)]:
            api = FakeMultica()
            change(api)
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                api.run()
            self.assertEqual(api.writes, [])

    def test_interrupted_stage_can_resume_while_private(self):
        api = FakeMultica()
        request = api.request
        def fail_skills(method, path, body=None):
            if path.endswith('/skills'):
                raise RuntimeError('interrupted')
            return request(method, path, body)
        with patch.object(api, 'request', fail_skills), self.assertRaises(RuntimeError):
            api.run()
        self.assertTrue(pub.private_access(api.leader))
        self.assertTrue(api.leader['instructions'].startswith(pub.SHARED_MARKER))
        api.run()
        api.run('shared-verify')

    def test_private_publish_guard_precedes_mutations(self):
        api = FakeMultica()
        api.run()
        api.writes.clear()
        with patch.object(pub.sys, 'argv', ['publish.py', 'apply']), patch.object(pub, 'Multica', return_value=api), \
                patch.object(pub, 'read_token', return_value='fixture'), self.assertRaises(RuntimeError):
            pub.main()
        self.assertEqual(api.writes, [])

    def test_public_drift_is_never_repaired_while_invokable(self):
        api = FakeMultica()
        api.run()
        api.run('shared-open', verified=True)
        api.leader.update(runtime_id='old')
        api.writes.clear()
        with self.assertRaises(RuntimeError):
            api.run()
        self.assertEqual(api.writes, [])

    def test_transport(self):
        for origin in ('https://multica.example', 'http://127.0.0.1:3000'):
            self.assertEqual(pub.shared_origin(origin + '/'), origin)
        for origin in ('http://multica.example', 'https://password@multica.example', 'https://host/path', 'https://host?x'):
            with self.subTest(origin=origin), self.assertRaises(RuntimeError):
                pub.shared_origin(origin)


if __name__ == '__main__':
    unittest.main()
