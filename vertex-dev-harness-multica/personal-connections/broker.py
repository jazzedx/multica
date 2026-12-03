"""Private read-only query endpoint. Multica resolves the user before dispatch."""
import hmac
import os
from pathlib import Path
import re
import stat

from flask import Flask, jsonify, request
from werkzeug.exceptions import HTTPException

from query_tools import ToolExecutionError, ToolInputError, call_tool


def create_broker(token, query=call_tool):
    if not isinstance(token, str) or not re.fullmatch(r'[0-9a-fA-F]{64}', token):
        raise ValueError('Configure a dedicated 32-byte random service token encoded in hex.')
    app = Flask(__name__)
    app.config.update(MAX_CONTENT_LENGTH=32768)

    @app.errorhandler(HTTPException)
    def http_error(exc):
        return jsonify(error='Invalid request'), exc.code

    @app.after_request
    def no_cache(response):
        response.headers['Cache-Control'] = 'no-store'
        return response

    @app.post('/internal/query')
    def read():
        supplied = request.headers.get('Authorization', '')
        if not supplied.isascii() or not hmac.compare_digest(supplied, 'Bearer ' + token):
            return jsonify(error='Unauthorized'), 401
        if request.headers.get('Origin') or request.query_string:
            return jsonify(error='Invalid request'), 400
        body = request.get_json(silent=True)
        if type(body) is not dict or set(body) != {'name', 'arguments', 'username', 'password'}:
            return jsonify(error='Invalid request'), 400
        try:
            data = query(body['name'], body['arguments'], body['username'], body['password'])
        except ToolInputError:
            return jsonify(error='Invalid query'), 400
        except ToolExecutionError:
            return jsonify(error='Service query failed. Check your saved domain account and service access.'), 502
        except Exception:
            # Flask's default exception reporting may serialize third-party HTTP errors.
            return jsonify(error='Service query failed'), 500
        return jsonify(data)

    return app


def from_environment():
    path = Path(os.environ['POISSON_BROKER_TOKEN_FILE'])
    with path.open('rb') as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or (os.name == 'posix' and info.st_mode & 0o077):
            raise RuntimeError('Restrict the service token file to the broker service user.')
        return create_broker(handle.read(512).strip().decode('ascii'))
