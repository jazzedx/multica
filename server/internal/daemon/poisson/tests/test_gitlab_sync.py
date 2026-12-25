"""Offline fixtures for the fixed Gitea -> GitLab operation."""
import base64
from io import BytesIO
import os
import subprocess
import tempfile
import sys
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from dulwich.objects import Blob, Tree
from dulwich.protocol import pkt_line
from dulwich.pack import PackData
from dulwich.object_format import SHA1
import gitlab_sync as sync


class SyncTest(unittest.TestCase):
    def setUp(self):
        self.content = Blob.from_string(b'new\n')
        self.old = Blob.from_string(b'old\n')
        self.other = Blob.from_string(b'independent change\n')
        self.component = 'ps-vertex-webs'
        self.args = dict(component=self.component, pr='7', before='b'*40, merge='c'*40, ticket='VERT-123')
        self.source = Mock()
        self.target = Mock()
        self.target.username = 'alice'
        self.target.base.return_value = ('main', 'd'*40)
        self.target.tree.side_effect = lambda *_: self.tree({'file.txt': self.old, 'local.txt': self.other})
        self.target.root_id.return_value = self.target.tree().id
        self.source.blob.return_value = self.content
        self.source.changes.return_value = (1700000000, [('file.txt', (0o100644, self.old.id), (0o100644, self.content.id))], [self.component])

    @staticmethod
    def tree(files):
        tree = Tree()
        for name, blob in files.items():
            tree.add(name.encode(), 0o100644, blob.id)
        return tree

    def plan(self, context='alice/chat'):
        return sync.plan(self.source, self.target, self.args, context)

    def test_component_projection_preserves_independent_files_and_binds_confirmation(self):
        plan = self.plan()
        self.assertEqual(plan.review['branch'], 'alice/fea_VERT-123_pr7')
        tree = plan.objects[plan.commit.tree]
        self.assertEqual(tree[b'local.txt'][1], self.other.id)
        self.assertEqual(tree[b'file.txt'][1], self.content.id)
        self.assertEqual(plan.review['digest'], self.plan().review['digest'])
        self.assertNotEqual(plan.review['digest'], self.plan('bob/chat').review['digest'])
        self.target.publish.assert_not_called()

    def test_conflicting_baseline_and_unsafe_paths_fail_closed(self):
        self.target.tree.side_effect = lambda *_: self.tree({'file.txt': self.other})
        with self.assertRaises(sync.Blocked):
            self.plan()
        for path in ('../secret', '.git/config', 'ok/.GiT/config', 'name\nfoo', '/tmp/file'):
            with self.subTest(path=path), self.assertRaises(sync.Blocked):
                sync.safe_path(path)

    def test_write_is_create_only_and_retry_requires_exact_commit(self):
        plan = self.plan()
        base = {b'refs/heads/main': b'd'*40}
        ref = b'refs/heads/alice/fea_VERT-123_pr7'
        self.assertEqual(plan.update_refs(base), {ref: plan.commit.id})
        self.assertEqual(plan.update_refs({**base, ref: plan.commit.id}), {})
        for refs in ({**base, ref: b'e'*40}, {b'refs/heads/main': b'f'*40}):
            with self.assertRaises(sync.Blocked):
                plan.update_refs(refs)

    def test_only_fixed_smart_http_routes_accept_the_oauth_token(self):
        request = Mock()
        git = sync.FixedReceivePack(self.component, 'fake-token', request)
        for url in ('https://external.test/', git.repo_url+'/other', git.repo_url+'/git-upload-pack',
                    git.repo_url.replace('yf25006','other')+'/git-receive-pack'):
            with self.assertRaises(sync.Blocked):
                git._http_request(url)
        request.assert_not_called()

    def test_real_pack_and_single_ref_command(self):
        plan = self.plan()
        branch = b'refs/heads/' + plan.review['branch'].encode()
        methods = []

        def exchange(origin, method, path, headers, data):
            methods.append(method)
            self.assertEqual(origin, sync.GITLAB)
            self.assertTrue(path.startswith('/yf25006/' + self.component + '.git/'))
            if method == 'GET':
                ads = pkt_line(b'# service=git-receive-pack\n') + b'0000'
                ads += pkt_line(b'd'*40 + b' refs/heads/main\x00report-status\n') + b'0000'
                return 'application/x-git-receive-pack-advertisement', ads
            header_len = int(data[:4], 16)
            self.assertEqual(data[4:header_len].split(b'\x00')[0], b'0'*40 + b' ' + plan.commit.id + b' ' + branch)
            self.assertEqual(data[header_len:header_len+4], b'0000')
            payload = data[header_len+4:]
            with PackData.from_file(BytesIO(payload), SHA1, len(payload)) as pack:
                pack.check()
                self.assertEqual(len(pack), len(plan.objects))
            return 'application/x-git-receive-pack-result', pkt_line(b'unpack ok\n') + pkt_line(b'ok ' + branch + b'\n') + b'0000'

        client = sync.FixedReceivePack(self.component, 'fake-token', exchange)
        self.target.component = self.component
        self.target.token = 'fake-token'
        self.target.branch_sha.return_value = plan.commit.id.decode()
        with patch.object(sync, 'FixedReceivePack', return_value=client):
            sync.Target.publish(self.target, plan)
        self.assertEqual(methods, ['GET', 'POST'])
        self.target.branch_sha.assert_called_once_with(plan.review['branch'])

    def test_git_base_tree_matches_local_upload_pack(self):
        # Test-only bare repo and local Git protocol peer. No network or checkout.
        from dulwich.repo import Repo
        plan = self.plan()
        plan.commit.parents = []
        with tempfile.TemporaryDirectory() as directory:
            with Repo.init_bare(directory) as repo:
                for obj in [*plan.objects.values(), self.other]:
                    repo.object_store.add_object(obj)
                repo.refs[b'refs/heads/main'] = plan.commit.id
            env = dict(os.environ, GIT_PROTOCOL='version=2', GIT_CONFIG_COUNT='0',
                       GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1')
            def exchange(origin, method, path, headers, data):
                command = ['git', '-c', 'uploadpack.allowFilter=true', 'upload-pack', '--stateless-rpc']
                kind = 'result'
                if method == 'GET':
                    command.append('--advertise-refs')
                    kind = 'advertisement'
                response = subprocess.run(command + [directory], input=data, env=env,
                                          capture_output=True, check=True).stdout
                return 'application/x-git-upload-pack-' + kind, response
            client = sync.FixedUploadPack(self.component, 'fake-token', exchange)
            with patch.object(sync, 'FixedUploadPack', return_value=client):
                root = sync.Target.root_id(self.target, plan.commit.id.decode(), 'main')
            self.assertEqual(root, plan.commit.tree)

    def test_truncated_root_tree_and_plaintext_remote_refused(self):
        self.target.root_id.return_value = b'0'*40
        with self.assertRaisesRegex(sync.Blocked, 'Incomplete GitLab'):
            self.plan()
        for origin, source in [('http://localhost:8080', True), ('http://192.0.2.1:8080', True),
                               ('http://127.0.0.1:8080', False)]:
            with self.assertRaises(sync.Blocked):
                sync.request(origin, 'GET', sync.Source.root + '/pulls/7', {}, source_tunnel=source)

    def test_source_blob_verified_against_object_id(self):
        src = sync.Source('https://source.example.test', None)
        with patch.object(src, 'get', return_value={'encoding':'base64','content':base64.b64encode(b'wrong').decode()}):
            with self.assertRaises(sync.Blocked):
                src.blob(self.content.id)
