"""One private operation per daemon child. Read stdin to EOF, then exit."""
import contextlib
import json
import os
from pathlib import Path
import stat
import sys
from urllib.parse import urlsplit

# -I omits the script directory. Import exclusively from the admin-owned bundle.
sys.path.insert(0, str(Path(__file__).resolve().parent))


def source_token():
    filename = os.environ.get('POISSON_SYNC_GITEA_TOKEN_FILE')
    if not filename:
        return None
    with open(filename, 'rb') as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or (os.name == 'posix' and info.st_mode & 0o077):
            raise ValueError()
        data = handle.read(513)
        if len(data) > 512:
            raise ValueError()
        return data.strip().decode('ascii')


def dispatch(body):
    from query_tools import ToolExecutionError, ToolInputError, call_tool
    if type(body) is not dict:
        raise ValueError()
    name = body.get('name')
    sync = name in ('gitlab_sync_preview', 'gitlab_sync_publish')
    fields = {'name', 'arguments', 'username', 'password'}
    if sync:
        fields.add('scope')
    if set(body) != fields or any(type(body[k]) is not str or not body[k] for k in fields - {'arguments'}) or type(body['arguments']) is not dict:
        raise ValueError()
    if not sync:
        try:
            return call_tool(name, body['arguments'], body['username'], body['password'])
        except (ToolInputError, ToolExecutionError) as exc:
            return {'error': str(exc)}
    from gitlab_sync import Blocked, Source, run
    origin = os.environ.get('POISSON_SYNC_GITEA_ORIGIN')
    if not origin:
        return {'status': 'blocked', 'reason': 'GitLab sync source is not configured.'}
    if os.environ.get('POISSON_SYNC_GITEA_TOKEN_FILE'):
        source = urlsplit(origin)
        if (source.scheme != 'https' or not source.hostname or source.username is not None
                or source.path or source.query or source.fragment):
            return {'status': 'blocked', 'reason': 'GitLab sync source configuration is unavailable.'}
    try:
        return run(name, body['arguments'], body['scope'], body['username'], body['password'], Source(origin, source_token()))
    except Blocked as exc:
        return {'status': 'blocked', 'reason': str(exc)}


def main():
    try:
        raw = sys.stdin.buffer.read(32769)
        if len(raw) > 32768:
            return 1
        # Libraries must never write diagnostics into the daemon response.
        with open(os.devnull, 'w') as quiet, contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            body = json.loads(raw.decode('utf-8'))
            result = dispatch(body)
            if type(result) is not dict:
                return 1
            data = json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode('utf-8')
            if len(data) > 2 << 20:
                return 1
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
        return 0
    except Exception:
        return 1


if __name__ == '__main__':
    sys.exit(main())
