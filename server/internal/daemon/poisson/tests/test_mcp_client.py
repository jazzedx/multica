import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from adapters import mcp_client


class Upstream(BaseHTTPRequestHandler):
    seen = []

    def log_message(self, *args):
        pass

    def do_POST(self):
        message = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        Upstream.seen.append((message.get('method'), self.headers.get('Authorization'), self.headers.get('Mcp-Session-Id'),
                              self.headers.get('MCP-Protocol-Version')))
        if self.headers.get('Authorization') != 'Bearer good':
            self.send_response(401)
            self.end_headers()
            return
        if 'id' not in message:
            self.send_response(202)
            self.end_headers()
            return
        result = {'protocolVersion': '2025-03-26'} if message['method'] == 'initialize' else {'tools': [{'name': 'who_am_i'}]}
        body = ('event: message\ndata: ' + json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'result': result}) + '\n\n').encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        if message['method'] == 'initialize':
            self.send_header('Mcp-Session-Id', 'session-1')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_DELETE(self):
        Upstream.seen.append(('DELETE', self.headers.get('Authorization'), self.headers.get('Mcp-Session-Id'), None))
        self.send_response(200)
        self.end_headers()


class MCPClientTest(unittest.TestCase):
    def setUp(self):
        Upstream.seen = []
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Upstream)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.shutdown)
        self.url = f'http://127.0.0.1:{self.server.server_port}/mcp'

    def test_http_session_handshake_and_sse(self):
        session = mcp_client.HTTPSession(self.url, 'good').open()
        reply = session.request('tools/list', {})
        session.close()
        self.assertEqual(reply['result']['tools'], [{'name': 'who_am_i'}])
        self.assertEqual(Upstream.seen, [
            ('initialize', 'Bearer good', None, None),
            ('notifications/initialized', 'Bearer good', 'session-1', '2025-03-26'),
            ('tools/list', 'Bearer good', 'session-1', '2025-03-26'),
            ('DELETE', 'Bearer good', 'session-1', None),
        ])

    def test_http_unauthorized(self):
        with self.assertRaises(mcp_client.Unauthorized):
            mcp_client.HTTPSession(self.url, 'bad').open()

    def test_stdio_session(self):
        script = '''
import json, sys
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m:
        continue
    print("log noise", flush=True)
    r = {"protocolVersion": "2025-06-18"} if m["method"] == "initialize" else {"echo": m["params"]}
    print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": r}), flush=True)
'''
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'server.py'
            path.write_text(script)
            session = mcp_client.StdioSession([sys.executable, str(path)], mcp_client.child_env({}), cwd=temp).open()
            reply = session.request('tools/call', {'name': 'x'})
            session.close()
        self.assertEqual(reply['result'], {'echo': {'name': 'x'}})

    def test_stdio_exit_is_reported(self):
        session = mcp_client.StdioSession([sys.executable, '-c', 'pass'], mcp_client.child_env({}))
        with self.assertRaises(mcp_client.UpstreamError):
            session.open()
        session.close()

    def test_child_env_drops_unlisted_secrets(self):
        import os
        os.environ['SOME_TOKEN_FOR_TEST'] = 'x'
        try:
            env = mcp_client.child_env({'CONFLUENCE_URL': 'u'})
        finally:
            del os.environ['SOME_TOKEN_FOR_TEST']
        self.assertNotIn('SOME_TOKEN_FOR_TEST', env)
        self.assertEqual(env['CONFLUENCE_URL'], 'u')


if __name__ == '__main__':
    unittest.main()
