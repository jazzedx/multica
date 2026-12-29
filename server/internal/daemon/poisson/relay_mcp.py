"""Handle one site-configured MCP adapter request from the relay's private pipe."""
import contextlib
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import query_tools
from adapters import account as _account, confluence_mcp, devops as _devops, mcp_client, nexus_tools, ones_official, ones_wiki, relay_wiki, sonar_tools

TOOLS = {
    'ones': {'ones_search_tasks'},
    'ones-wiki': {'wiki_tool_info', 'wiki_list_spaces', 'wiki_read_page', 'wiki_create_page',
                  'wiki_preview_edit', 'wiki_edit_page', 'wiki_operation_status'},
    'confluence': {'confluence_search_pages', 'confluence_get_page', 'confluence_sync_spaces',
                   'confluence_sync_pages', 'confluence_sync_page', 'confluence_sync_attachment'},
    'sonarqube': {'sonarqube_search_projects', 'sonarqube_get_quality_gate'},
    'devops': {'devops_list_apps', 'devops_get_options', 'devops_list_logs', 'devops_get_build',
               'devops_build', 'devops_merge', 'devops_stop_build', 'devops_get_ai_review'},
    'rbt': {'reviewboard_get_review', 'reviewboard_search_reviews', 'reviewboard_list_reviews',
            'reviewboard_create_review', 'reviewboard_update_review', 'reviewboard_add_comment',
            'reviewboard_ship_it'},
    'nexus': set(),
}
# Built-in Confluence reads. Everything else on this adapter is proxied to
# mcp-atlassian when it is installed; these stay local because the knowledge
# base sync needs them on every station.
CONFLUENCE_LOCAL = {'confluence_search_pages', 'confluence_sync_spaces', 'confluence_sync_pages',
                    'confluence_sync_page', 'confluence_sync_attachment'}
# Upstream MCP servers proxied with the requester's own sign-in.
UPSTREAM = {'ones': ones_official, 'confluence': confluence_mcp}
STATUS = {'ones': 'ones_official_status', 'confluence': 'confluence_full_status'}
# Result metadata: the listed tools are the built-in subset, not the service's own list.
PARTIAL_META = 'multica/partial'
VERSIONS = ('2025-06-18', '2025-03-26', '2024-11-05')
# relayclient rejects adapter stdout above 2 MiB; leave margin for JSON-RPC framing,
# optional {"reply": ..., "token": ...} wrapping, and relay headers.
RELAY_TOOLS_JSON_BUDGET = (2 << 20) - (64 << 10)
_DESCRIPTION_LIMIT = 2000
_DISCOVERY_SCHEMA = {'type': 'object', 'properties': {}, 'additionalProperties': True}
# A single schema above this size is replaced by the open discovery schema.
SCHEMA_LIMIT = 64 << 10


def _json_size(value):
    return len(json.dumps(value, ensure_ascii=False, allow_nan=False).encode())


def basic_tools(adapter):
    basic = [tool for tool in query_tools.list_tools() if tool['name'] in TOOLS[adapter]]
    return relay_wiki.tools(basic) if adapter == 'ones-wiki' else basic


def _status_tool(adapter):
    return {'name': STATUS[adapter], 'description': 'Explains why the full toolset of this service is unavailable right now.',
            'inputSchema': {'type': 'object', 'properties': {}, 'additionalProperties': False},
            'annotations': {'readOnlyHint': True}}


# Service catalogs can vary with the member and server version. Keep
# compatibility helpers callable without inflating a healthy upstream list.
BUILTIN_ONLY = {'ones': {'ones_search_tasks'},
                'ones-wiki': {'wiki_create_page', 'wiki_list_spaces'},
                'confluence': TOOLS['confluence'],
                'sonarqube': {'sonarqube_search_projects', 'sonarqube_get_quality_gate'}}


def _tools_list_reply_size(tools, rpc_id=1):
    payload = {'jsonrpc': '2.0', 'id': rpc_id, 'result': {'tools': tools}}
    return len(json.dumps(payload, ensure_ascii=False, allow_nan=False).encode())


def _sanitize_listed_tool(tool):
    if type(tool) is not dict:
        return None
    name = tool.get('name')
    if type(name) is not str or not name:
        return None
    clean = {'name': name}
    description = tool.get('description')
    if type(description) is str and description:
        clean['description'] = description[:_DESCRIPTION_LIMIT]
    # Agents need the real argument names and required fields; fall back
    # to the open schema only for a missing, non-object or oversized one.
    schema = tool.get('inputSchema')
    clean['inputSchema'] = _DISCOVERY_SCHEMA
    if type(schema) is dict and schema.get('type') == 'object':
        try:
            if _json_size(schema) <= SCHEMA_LIMIT:
                clean['inputSchema'] = schema
        except (TypeError, ValueError):
            pass
    annotations = tool.get('annotations')
    if type(annotations) is dict:
        try:
            if _json_size(annotations) <= SCHEMA_LIMIT:
                clean['annotations'] = annotations
        except (TypeError, ValueError):
            pass
    return clean


def _open_schemas_until_fit(pinned_names, sanitized):
    """Replace the largest schemas, other tools before pinned ones, until the reply fits."""
    try:
        size = _tools_list_reply_size(sanitized)
    except (TypeError, ValueError):
        return
    discovery = _json_size(_DISCOVERY_SCHEMA)
    detailed = [entry for entry in sanitized if entry['inputSchema'] is not _DISCOVERY_SCHEMA]
    detailed.sort(key=lambda entry: (entry['name'] in pinned_names, -_json_size(entry['inputSchema'])))
    for entry in detailed:
        if size <= RELAY_TOOLS_JSON_BUDGET:
            return
        size -= _json_size(entry['inputSchema']) - discovery
        entry['inputSchema'] = _DISCOVERY_SCHEMA


def _fit_tools_for_relay(pinned_names, tools):
    sanitized = [entry for entry in (_sanitize_listed_tool(tool) for tool in tools) if entry]
    # Schemas go before tools: an open schema still lets agents call a tool.
    _open_schemas_until_fit(pinned_names, sanitized)
    while sanitized:
        try:
            if _tools_list_reply_size(sanitized) <= RELAY_TOOLS_JSON_BUDGET:
                return sanitized
        except (TypeError, ValueError):
            break
        dropped = False
        for index in range(len(sanitized) - 1, -1, -1):
            if sanitized[index]['name'] not in pinned_names:
                sanitized.pop(index)
                dropped = True
                break
        if not dropped:
            break
    pinned = [entry for entry in sanitized if entry['name'] in pinned_names]
    try:
        if pinned and _tools_list_reply_size(pinned) <= RELAY_TOOLS_JSON_BUDGET:
            return pinned
    except (TypeError, ValueError):
        pass
    return None


def _degraded_upstream_list(adapter, basic):
    tools = list(basic)
    if adapter in STATUS:
        tools.append(_status_tool(adapter))
    return tools


def adapter_tools(adapter, username=None, secret=None, pat=None):
    """The tools this adapter advertises, which is exactly what it can dispatch."""
    return _advertised(adapter, username, secret, pat)[0]


def _advertised(adapter, username, secret, pat=None):
    """The advertised tools, and whether the service's own list is missing from them."""
    basic = basic_tools(adapter)
    if adapter == 'sonarqube':
        return basic + sonar_tools.TOOLS, False
    if adapter == 'nexus':
        return nexus_tools.TOOLS, False
    if adapter == 'ones-wiki':
        # The advertised nine are the ones-mcp-plus toolset. The built-in
        # implementations cover all nine; the Multica-only page creation and
        # space listing stay callable but uncounted.
        return [tool for tool in basic if tool['name'] not in BUILTIN_ONLY['ones-wiki']], False
    upstream = UPSTREAM.get(adapter)
    if upstream is None or not (pat or (username and secret)):
        return basic, False
    pinned = {tool['name'] for tool in basic}
    if adapter in STATUS:
        pinned.add(STATUS[adapter])
    try:
        extra = upstream.tools('', '', pat=pat) if pat else upstream.tools(username, secret)
    except ones_official.VerificationRequired as exc:
        fallback = _degraded_upstream_list(adapter, basic)
        fallback[-1]['description'] = str(exc)
        return fallback, True
    except Exception:
        return _degraded_upstream_list(adapter, basic), True
    if type(extra) is not list:
        return _degraded_upstream_list(adapter, basic), True
    # The service's own list is authoritative while it is reachable: the
    # built-in fallbacks are hidden so the advertised count stays truthful.
    # A fitted list already serialized within the relay budget.
    fitted = _fit_tools_for_relay(pinned, extra)
    if fitted is None:
        return _degraded_upstream_list(adapter, basic), True
    return fitted, False


def _local(adapter, name):
    if name not in TOOLS[adapter]:
        return False
    return adapter != 'confluence' or name in CONFLUENCE_LOCAL or not confluence_mcp.available()


def _upstream_status(adapter, username, secret, pat=None):
    try:
        if pat:
            try:
                UPSTREAM[adapter].tools('', '', pat=pat)
            except mcp_client.UpstreamError:
                if not (username and secret):
                    raise
                UPSTREAM[adapter].tools(username, secret)
        else:
            UPSTREAM[adapter].tools(username, secret)
    except mcp_client.UpstreamError as exc:
        return {'isError': True, 'content': [{'type': 'text', 'text': str(exc)}]}
    return {'content': [{'type': 'text', 'text': 'The full toolset is available; list the tools again.'}]}


def _proxy(adapter, reply, name, arguments, envelope):
    try:
        if envelope.get('pat') and adapter in ('ones', 'confluence'):
            upstream = UPSTREAM[adapter].call(name, arguments, '', '', pat=envelope['pat'])
        else:
            upstream = UPSTREAM[adapter].call(name, arguments, envelope['username'], envelope['secret'])
    except mcp_client.UpstreamError as exc:
        return {**reply, 'result': {'isError': True, 'content': [{'type': 'text', 'text': str(exc)}]}}
    if isinstance(upstream.get('result'), dict):
        return {**reply, 'result': upstream['result']}
    error = upstream.get('error') if isinstance(upstream.get('error'), dict) else {}
    code = error.get('code') if type(error.get('code')) is int else -32603
    return {**reply, 'error': {'code': code, 'message': str(error.get('message') or 'Upstream MCP error')[:500]}}


def _provision_confluence_pat(pat):
    """Check a personal access token through the wiki REST API."""
    import http.client
    import ssl
    from adapters import confluence as _confluence
    headers = {'Authorization': 'Bearer ' + pat, 'Accept': 'application/json'}
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs()
    connection = http.client.HTTPSConnection(_confluence.HOST, timeout=30, context=context)
    try:
        user = _confluence.get_json(connection, headers, '/rest/api/user/current')
    except _confluence.QueryError:
        raise ValueError('Confluence refused the personal access token. Check the token and its permissions.') from None
    except (OSError, http.client.HTTPException, ValueError):
        raise ValueError('Confluence is unreachable from the relay station.') from None
    finally:
        connection.close()
    if user.get('type') != 'known':
        raise ValueError('Confluence did not recognise the personal access token.')
    return {}


def _confluence_token_ok(username, token):
    """Whether a stored personal access token still belongs to the domain account."""
    import http.client
    import ssl
    from adapters import confluence as _confluence
    headers = {'Authorization': 'Bearer ' + token, 'Accept': 'application/json'}
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs()
    connection = http.client.HTTPSConnection(_confluence.HOST, timeout=20, context=context)
    try:
        user = _confluence.get_json(connection, headers, '/rest/api/user/current')
    except (_confluence.QueryError, OSError, http.client.HTTPException, ValueError):
        return False
    finally:
        connection.close()
    return user.get('type') == 'known' and _confluence._account_matches(username, user)


def _confluence_pat_create(username, secret):
    """Issue a personal access token for the signed-in domain account."""
    import base64
    import http.client
    import ssl
    from adapters import confluence as _confluence
    auth = base64.b64encode(f'{username}:{secret}'.encode('utf-8')).decode('ascii')
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs()
    payloads = ({'name': 'multica-relay'}, {'name': 'multica-relay', 'expirationDuration': 365})
    for payload in payloads:
        connection = http.client.HTTPSConnection(_confluence.HOST, timeout=30, context=context)
        try:
            connection.request('POST', '/rest/pat/latest/tokens', body=json.dumps(payload),
                               headers={'Authorization': 'Basic ' + auth, 'Accept': 'application/json',
                                        'Content-Type': 'application/json', 'X-Atlassian-Token': 'no-check'})
            with connection.getresponse() as response:
                status = response.status
                body = response.read(64 * 1024)
        except (OSError, http.client.HTTPException, ValueError):
            raise ValueError('Confluence is unreachable from the relay station.') from None
        finally:
            connection.close()
        if status in (200, 201):
            try:
                value = json.loads(body)
            except ValueError:
                value = None
            token = value.get('rawToken') if isinstance(value, dict) else None
            if _account.valid_token(token):
                return token
            break
        if status != 400:
            break
    raise ValueError('Confluence did not issue a personal access token.')


def _provision_confluence(username, secret, token=None):
    """Check the domain login and keep or issue a personal access token for later calls."""
    import base64
    import http.client
    import ssl
    from adapters import confluence as _confluence
    if token and _confluence_token_ok(username, token):
        return {'access_token': token}
    auth = base64.b64encode(f'{username}:{secret}'.encode('utf-8')).decode('ascii')
    headers = {'Authorization': 'Basic ' + auth, 'Accept': 'application/json'}
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs()
    connection = http.client.HTTPSConnection(_confluence.HOST, timeout=30, context=context)
    try:
        user = _confluence.get_json(connection, headers, '/rest/api/user/current')
    except _confluence.QueryError:
        raise ValueError('Confluence refused the sign-in. Check the account and its permissions.') from None
    except (OSError, http.client.HTTPException, ValueError):
        raise ValueError('Confluence is unreachable from the relay station.') from None
    finally:
        connection.close()
    # Confluence answers an anonymous visitor too when the site allows it.
    if user.get('type') != 'known':
        raise ValueError('Confluence did not recognise the account.')
    try:
        issued = _confluence_pat_create(username, secret)
    except ValueError:
        # Personal access tokens may be disabled for the site; the password login still works.
        return {}
    return {'access_token': issued}


def _provision_sonarqube(username, secret, account):
    login = sonar_tools.Session(username, secret)
    try:
        try:
            login.post('/api/user_tokens/revoke', {'name': sonar_tools.TOKEN_NAME})
        except sonar_tools.SonarError:
            pass
        token = login.post('/api/user_tokens/generate', {'name': sonar_tools.TOKEN_NAME}).get('token')
    finally:
        login.close()
    if not _account.valid_token(token):
        raise ValueError('SonarQube did not issue a user token for the account.')
    account.issue(token)
    return {'access_token': token}


def _provision_ones(username, secret):
    client, bearer, member, team = ones_official._login(username, secret)
    with ones_official._store(client.org_uuid, member) as store:
        mcp_token = ones_official._token(client, bearer, store, team, renew=True)
    with ones_wiki._member_store(client.org_uuid, member) as store:
        api_key = ones_wiki._api_key(client, bearer, store, team)
    return {'mcp_token': mcp_token, 'api_key': api_key}


def _provision_devops(username, secret):
    try:
        api = _devops.DevOpsClient(username, secret).login()
        api.apps()
    except _devops.QueryError as exc:
        raise ValueError(str(exc)) from None
    return {'access_token': api.token}


def _provision_rbt(username, secret):
    try:
        sess = _devops.ReviewBoardClient(username, secret).get('/session/')
    except _devops.QueryError as exc:
        raise ValueError(str(exc)) from None
    session = sess.get('session') or sess
    links = session.get('links') if isinstance(session, dict) else None
    title = ((links or {}).get('user') or {}).get('title') or (session.get('user') if isinstance(session, dict) else None)
    if not isinstance(title, str) or not title:
        raise ValueError('Review Board session did not return a user identity.')
    return {}


def _provision_nexus(username, secret):
    nexus_tools.verify_login(username, secret)
    return {}


def _site_provision(adapter, username, secret, account, token=None):
    if adapter == 'ones':
        return _provision_ones(username, secret)
    if adapter == 'confluence':
        return _provision_confluence(username, secret, token)
    if adapter == 'sonarqube':
        return _provision_sonarqube(username, secret, account)
    if adapter == 'devops':
        return _provision_devops(username, secret)
    if adapter == 'rbt':
        return _provision_rbt(username, secret)
    if adapter == 'nexus':
        return _provision_nexus(username, secret)
    raise ValueError('Unknown tool for this service')


def dispatch(envelope):
    return respond(envelope)[0]


PAT_KEYS = {'adapter', 'rpc', 'username', 'secret', 'token', 'pat'}


def _valid_pat(value):
    return type(value) is str and 0 < len(value) <= 4096 and value == value.strip() and all(0x20 <= ord(char) != 0x7f for char in value)


def respond(envelope):
    """Return the JSON-RPC reply and the service token issued while serving it."""
    if (type(envelope) is not dict or not {'adapter', 'rpc', 'username', 'secret'} <= set(envelope) <= PAT_KEYS
            or 'token' in envelope and not _account.valid_token(envelope['token'])
            or 'pat' in envelope and (not _valid_pat(envelope['pat']) or envelope['username'] or envelope['secret'])):
        raise ValueError('Invalid adapter envelope')
    account = _account.Account(envelope['username'], envelope['secret'], envelope.get('token'))
    return _dispatch(envelope, account), account.issued


def _dispatch(envelope, account):
    adapter, rpc = envelope['adapter'], envelope['rpc']
    if adapter not in TOOLS or type(rpc) is not dict or rpc.get('jsonrpc') != '2.0':
        raise ValueError('Invalid adapter request')
    method = rpc.get('method')
    if 'id' not in rpc and method == 'notifications/initialized':
        return None
    reply = {'jsonrpc': '2.0', 'id': rpc.get('id')}
    params = rpc.get('params', {})
    if type(reply['id']) not in (str, int) or type(params) is not dict:
        return {**reply, 'error': {'code': -32600, 'message': 'Invalid request'}}
    if method == 'initialize':
        version = params.get('protocolVersion')
        result = {'protocolVersion': version if version in VERSIONS else VERSIONS[0],
                  'serverInfo': {'name': adapter, 'version': '1'}, 'capabilities': {'tools': {}}}
    elif method == 'tools/list':
        if adapter == 'ones' and envelope.get('pat'):
            try:
                tools = _fit_tools_for_relay(set(), ones_official.tools('', '', pat=envelope['pat']))
            except mcp_client.UpstreamError:
                tools = None
            if not tools:
                return {**reply, 'error': {'code': -32603, 'message': 'Check your personal ONES authorization and connection.'}}
            return {**reply, 'result': {'tools': tools}}
        if adapter == 'confluence' and (envelope.get('pat') or envelope.get('token')):
            pat = envelope.get('pat') or envelope['token']
            tools, partial = _advertised(adapter, '', '', pat=pat)
            if partial and not envelope.get('pat') and envelope.get('username') and envelope.get('secret'):
                tools, partial = _advertised(adapter, envelope['username'], envelope['secret'])
            basic = basic_tools(adapter)
            names = {tool['name'] for tool in tools}
            merged = [tool for tool in basic if tool['name'] not in names] + tools
            fitted = _fit_tools_for_relay({tool['name'] for tool in basic}, merged) or basic
            result = {'tools': fitted}
            if partial:
                result['_meta'] = {PARTIAL_META: True}
        # Other personal access tokens cannot drive the upstream toolset, so only
        # the built-in tools are advertised.
        elif envelope.get('pat'):
            result = {'tools': basic_tools(adapter)}
        else:
            tools, partial = _advertised(adapter, envelope['username'], envelope['secret'])
            result = {'tools': tools}
            if partial:
                # The server keeps a partial list only briefly.
                result['_meta'] = {PARTIAL_META: True}
    elif method == 'tools/call':
        name = params.get('name')
        arguments = params.get('arguments', {})
        if type(name) is not str or not name:
            return {**reply, 'error': {'code': -32602, 'message': 'Unknown tool for this service'}}
        if name == 'site_provision' and envelope.get('pat'):
            if adapter == 'ones-wiki':
                try:
                    value = ones_wiki.provision_key(envelope['pat'])
                except Exception as exc:
                    message = str(exc) or 'Sign-in failed'
                    if not isinstance(exc, (ValueError, ones_wiki.WikiError, mcp_client.UpstreamError)):
                        message = 'Sign-in failed'
                    return {**reply, 'result': {'isError': True, 'content': [{'type': 'text', 'text': message[:500]}]}}
            elif adapter == 'confluence':
                try:
                    value = _provision_confluence_pat(envelope['pat'])
                except Exception as exc:
                    message = str(exc) or 'Sign-in failed'
                    if not isinstance(exc, (ValueError, mcp_client.UpstreamError)):
                        message = 'Sign-in failed'
                    return {**reply, 'result': {'isError': True, 'content': [{'type': 'text', 'text': message[:500]}]}}
            else:
                return {**reply, 'error': {'code': -32602, 'message': 'Unknown tool for this service'}}
            return {**reply, 'result': {'content': [{'type': 'text', 'text': json.dumps(value, ensure_ascii=False)}]}}
        if name == 'site_provision':
            if adapter not in ('ones', 'confluence', 'sonarqube', 'devops', 'rbt', 'nexus'):
                return {**reply, 'error': {'code': -32602, 'message': 'Unknown tool for this service'}}
            try:
                value = _site_provision(adapter, envelope['username'], envelope['secret'], account, envelope.get('token'))
            except Exception as exc:
                message = str(exc) or 'Sign-in failed'
                if not isinstance(exc, (ValueError, sonar_tools.SonarError, nexus_tools.NexusError, ones_wiki.WikiError, mcp_client.UpstreamError)):
                    message = 'Sign-in failed'
                return {**reply, 'result': {'isError': True, 'content': [{'type': 'text', 'text': message[:500]}]}}
            return {**reply, 'result': {'content': [{'type': 'text', 'text': json.dumps(value, ensure_ascii=False)}]}}
        stored_token = None
        if adapter == 'confluence' and not envelope.get('pat') and envelope.get('token'):
            if _confluence_token_ok(envelope['username'], envelope['token']):
                stored_token = envelope['token']
            elif envelope.get('username') and envelope.get('secret'):
                try:
                    stored_token = _confluence_pat_create(envelope['username'], envelope['secret'])
                    account.issue(stored_token)
                except ValueError:
                    stored_token = None
        if adapter == 'ones' and envelope.get('pat'):
            return _proxy(adapter, reply, name, arguments, envelope)
        if adapter in STATUS and name == STATUS[adapter]:
            return {**reply, 'result': _upstream_status(adapter, envelope['username'], envelope['secret'], envelope.get('pat') or stored_token)}
        if adapter == 'confluence' and (envelope.get('pat') or stored_token) and not _local('confluence', name):
            proxied = {**envelope, 'pat': envelope.get('pat') or stored_token}
            return _proxy(adapter, reply, name, arguments, proxied)
        if adapter in UPSTREAM and not _local(adapter, name):
            return _proxy(adapter, reply, name, arguments, envelope)
        if adapter == 'nexus' and name in nexus_tools.NAMES:
            try:
                value = nexus_tools.call(name, arguments, account)
                result = {'content': [{'type': 'text', 'text': json.dumps(value, ensure_ascii=False)}]}
            except nexus_tools.NexusError as exc:
                result = {'isError': True, 'content': [{'type': 'text', 'text': str(exc)}]}
            return {**reply, 'result': result}
        if adapter == 'sonarqube' and (name in sonar_tools.NAMES or name in TOOLS['sonarqube']):
            try:
                if name in sonar_tools.NAMES:
                    value = sonar_tools.call(name, arguments, account)
                else:
                    query_tools._validate_arguments(name, arguments)
                    value = sonar_tools.basic(name, arguments, account)
                result = {'content': [{'type': 'text', 'text': json.dumps(value, ensure_ascii=False)}]}
            except (sonar_tools.SonarError, query_tools.ToolInputError) as exc:
                result = {'isError': True, 'content': [{'type': 'text', 'text': str(exc)}]}
            return {**reply, 'result': result}
        tool = next((entry for entry in basic_tools(adapter) if entry['name'] == name), None)
        if tool is None:
            return {**reply, 'error': {'code': -32602, 'message': 'Unknown tool for this service'}}
        try:
            if envelope.get('pat'):
                # The source brought its own token; the adapter uses it directly.
                if adapter == 'ones-wiki':
                    value = relay_wiki.call(tool, arguments, '', '', envelope['pat'])
                else:
                    value = query_tools.call_tool(name, arguments, '', '', envelope['pat'])
            elif adapter == 'ones-wiki':
                value = relay_wiki.call(tool, arguments, envelope['username'], envelope['secret'])
            else:
                if adapter == 'devops':
                    value = query_tools.call_tool(name, arguments, envelope['username'], envelope['secret'], account=account)
                elif adapter == 'confluence' and stored_token:
                    value = query_tools.call_tool(name, arguments, '', '', stored_token)
                else:
                    value = query_tools.call_tool(name, arguments, envelope['username'], envelope['secret'])
            result = {'content': [{'type': 'text', 'text': json.dumps(value, ensure_ascii=False)}]}
        except (query_tools.ToolExecutionError, query_tools.ToolInputError) as exc:
            result = {'isError': True, 'content': [{'type': 'text', 'text': str(exc)}]}
    else:
        return {**reply, 'error': {'code': -32601, 'message': 'Method not found'}}
    return {**reply, 'result': result}


def main():
    try:
        limit = 1 << 20
        data = sys.stdin.buffer.read(limit + 1)
        if len(data) > limit:
            return 1
        with open(os.devnull, 'w') as quiet, contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
            reply, issued = respond(json.loads(data))
            if issued is not None:
                reply = {'reply': reply, 'token': issued}
            encoded = json.dumps(reply, ensure_ascii=False, allow_nan=False).encode() if reply is not None else b''
        if len(encoded) > 2 << 20:
            return 1
        sys.stdout.buffer.write(encoded)
        return 0
    except Exception:
        return 1


if __name__ == '__main__':
    sys.exit(main())
