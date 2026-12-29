"""Member-scoped read operations for the Multica daemon."""

import base64
from copy import deepcopy
import http.client
import re
import ssl

from adapters import confluence as _confluence, devops as _devops, gitlab as _gitlab, ones as _ones, sonarqube as _sonar


class ToolInputError(ValueError):
    """Unknown tool, invalid arguments or missing/invalid broker credentials."""


class ToolExecutionError(RuntimeError):
    """The requested read failed, including authentication or identity checks."""


def _confluence_query(username, password, keyword, page_id, pat=None):
    # The packaged Confluence module's connection setup lives in its CLI main.
    # Keep the credential and the connection local to this invocation.
    if pat:
        headers = _pat_headers(pat)
    else:
        token = base64.b64encode(f'{username}:{password}'.encode('utf-8')).decode('ascii')
        headers = {'Authorization': 'Basic ' + token, 'Accept': 'application/json'}
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs()
    connection = http.client.HTTPSConnection(_confluence.HOST, timeout=20, context=context)
    try:
        if pat:
            username = _pat_account(headers, connection)
        return _confluence.query_pages(lambda path: _confluence.get_json(connection, headers, path),
                                       username, keyword, page_id)
    finally:
        connection.close()


def _pat_headers(pat):
    """A personal access token is sent as a bearer credential."""
    if type(pat) is not str or not pat or pat != pat.strip() or any(0x20 > ord(char) or ord(char) == 0x7f for char in pat):
        raise ToolInputError('A valid personal access token is required.')
    return {'Authorization': 'Bearer ' + pat, 'Accept': 'application/json'}


def _pat_account(headers, connection):
    """Resolve the token owner so the identity checks keep their meaning."""
    user = _confluence.get_json(connection, headers, '/rest/api/user/current')
    login = user.get('username')
    if type(login) is not str or not login or login != login.strip() or ':' in login:
        raise ToolExecutionError('The personal access token has no usable Confluence account.')
    return login


def _confluence_sync(username, password, action, arguments, pat=None):
    """Knowledge base sync reads: page tree, page body, attachment bytes."""
    if pat:
        headers = _pat_headers(pat)
    else:
        token = base64.b64encode(f'{username}:{password}'.encode('utf-8')).decode('ascii')
        headers = {'Authorization': 'Basic ' + token, 'Accept': 'application/json'}
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs()
    connection = http.client.HTTPSConnection(_confluence.HOST, timeout=20, context=context)
    try:
        get = lambda path: _confluence.get_json(connection, headers, path)
        if pat:
            username = _pat_account(headers, connection)
        if action == 'spaces':
            return _confluence.list_spaces(get, username)
        if action == 'pages':
            return _confluence.list_pages(get, username, arguments.get('space_key'), arguments.get('root_page_id'))
        if action == 'page':
            return _confluence.read_page(get, username, arguments['page_id'])
        fetch = lambda path: _confluence.get_bytes(connection, headers, path, _confluence.SYNC_ATTACHMENT_LIMIT)
        return _confluence.read_attachment(get, fetch, username, arguments['attachment_id'])
    finally:
        connection.close()


_QUERY = {'type': 'string', 'maxLength': 256,
          'pattern': r'^(?!.*//)[^\u0000-\u001f\u007f-\u009f\ud800-\udfff]*$',
          'description': 'Optional search text. Omit for the default list.'}
_TEAM = {'type': 'string', 'pattern': r'^[A-Za-z0-9_-]+$', 'minLength': 1, 'maxLength': 128,
         'description': 'Select a team UUID from the authenticated user’s memberships.'}
_PAGE = {'type': 'string', 'pattern': r'^[0-9]+$', 'minLength': 1, 'maxLength': 20,
         'description': 'Numeric Confluence page ID.'}
_SPACE_KEY = {'type': 'string', 'pattern': r'^[A-Za-z0-9_.:-]+$', 'minLength': 1, 'maxLength': 200,
              'description': 'Confluence space key. Omit when syncing one page subtree.'}
_PROJECT = {'type': 'string', 'pattern': r'^[A-Za-z0-9_.:-]+$', 'minLength': 1, 'maxLength': 400,
            'description': 'SonarQube project key.'}
_ID = {'type': 'string', 'pattern': r'^[A-Za-z0-9_-]+$', 'minLength': 1, 'maxLength': 128,
       'description': 'ONES identifier.'}
_TITLE = {'type': 'string', 'maxLength': 120, 'description': 'Page title.'}
_MARKDOWN = {'type': 'string', 'maxLength': 4000, 'description': 'Plain markdown paragraphs. Newlines separate blocks.'}
_REVISION = {'type': 'string', 'pattern': r'^[a-f0-9]{64}$', 'minLength': 64, 'maxLength': 64,
             'description': 'base_revision from wiki_read_page or wiki_preview_edit.'}
_OPS = {'type': 'array', 'maxItems': 8,
        'description': 'insert: {markdown}. edit: {block_id, old, new}. replace block: {block_id, markdown}.'}



_APP = {'type': 'string', 'pattern': r'^[A-Za-z0-9_.:-]{1,128}$', 'minLength': 1, 'maxLength': 128,
        'description': 'DevOps application name.'}
_REPO = {'type': 'string', 'pattern': r'^[A-Za-z0-9_.:-]{1,128}$', 'minLength': 1, 'maxLength': 128,
         'description': 'Git repository name mapped from the GitLab URL.'}
_BRANCH = {'type': 'string', 'pattern': r'^[A-Za-z0-9_./-]{1,200}$', 'minLength': 1, 'maxLength': 200,
           'description': 'Git branch name.'}
_NUM = {'type': 'string', 'pattern': r'^[1-9][0-9]{0,8}$', 'minLength': 1, 'maxLength': 9,
        'description': 'Numeric identifier.'}
_SIZE = {'type': 'string', 'pattern': r'^[1-9][0-9]{0,1}$', 'minLength': 1, 'maxLength': 2,
         'description': 'Result size 1-30.'}
_TAIL = {'type': 'string', 'pattern': r'^[0-9]{1,4}$', 'minLength': 1, 'maxLength': 4,
         'description': 'Console log tail line count.'}
_STAGES = {'type': 'string', 'pattern': r'^[A-Za-z0-9_,]{1,400}$', 'minLength': 1, 'maxLength': 400,
           'description': 'Comma-separated DevOps stage names.'}
_COMMIT = {'type': 'string', 'pattern': r'^[0-9a-f]{40}$', 'minLength': 40, 'maxLength': 40,
           'description': 'Full lowercase Git commit SHA.'}
_TEXT120 = {'type': 'string', 'maxLength': 120,
            'pattern': r'^(?!.*//)[^\u0000-\u001f\u007f-\u009f\ud800-\udfff]*$',
            'description': 'Short text field.'}
_TEXT2K = {'type': 'string', 'maxLength': 2000,
           'pattern': r'^(?!.*//)[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]*$',
           'description': 'Longer text field; newlines allowed.'}
_PEOPLE = {'type': 'string', 'pattern': r'^[A-Za-z0-9_.-]{1,64}(?:,[A-Za-z0-9_.-]{1,64}){0,7}$',
           'minLength': 1, 'maxLength': 600, 'description': 'Comma-separated Review Board reviewers.'}
_BUGS = {'type': 'string', 'pattern': r'^[A-Za-z0-9_-]{1,32}(?:,[A-Za-z0-9_-]{1,32}){0,15}$',
         'minLength': 1, 'maxLength': 600, 'description': 'Comma-separated bug/ticket ids.'}
_KIND = {'type': 'string', 'pattern': r'^(build|merge|deploy)$', 'minLength': 5, 'maxLength': 6,
         'description': 'DevOps log kind.'}
_RB_STATUS = {'type': 'string', 'pattern': r'^(pending|submitted|discarded|all)$', 'minLength': 3, 'maxLength': 10,
              'description': 'Review Board status filter.'}
_BOOL = {'type': 'boolean'}

_PROJECT_PATH = {'type': 'string', 'pattern': r'^[A-Za-z0-9_./-]{1,200}$', 'minLength': 1, 'maxLength': 200,
                 'description': 'GitLab project path_with_namespace, e.g. yf25006/ps-vertex-actor.'}
_REF = {'type': 'string', 'pattern': r'^[A-Za-z0-9_./-]{1,200}$', 'minLength': 1, 'maxLength': 200,
        'description': 'Branch, tag, or commit-ish.'}
_FILE = {'type': 'string', 'pattern': r'^(?!.*//)[A-Za-z0-9_./-]{1,400}$', 'minLength': 1, 'maxLength': 400,
         'description': 'Repository-relative file path.'}
_MR_STATE = {'type': 'string', 'pattern': r'^(opened|closed|merged|all)$', 'minLength': 3, 'maxLength': 7,
             'description': 'Merge request state filter.'}
_ACTIONS = {'type': 'string', 'maxLength': 120000,
            'pattern': r'^(?!.*//)[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]*$',
            'description': 'JSON array string of commit actions.'}
_SHA = {'type': 'string', 'pattern': r'^[0-9a-f]{40}$', 'minLength': 40, 'maxLength': 40,
        'description': 'Full lowercase Git commit SHA.'}

def _tool(name, description, properties, required=(), read_only=True):
    return {'name': name, 'description': description,
            'inputSchema': {'type': 'object', 'properties': properties, 'required': list(required),
                            'additionalProperties': False},
            'annotations': {'readOnlyHint': read_only}}


_TOOLS = {tool['name']: tool for tool in (
    _tool('ones_search_tasks', 'List up to 20 visible ONES tasks by title or number.',
          {'query': _QUERY, 'mine': {'type': 'boolean', 'description': 'Only tasks assigned to the caller.'},
           'team': _TEAM}),
    _tool('confluence_search_pages', 'Search visible Confluence page titles, newest update first.', {'query': _QUERY}),
    _tool('confluence_get_page', 'Read a Confluence page and its storage-format body.', {'page_id': _PAGE}, ('page_id',)),
    _tool('confluence_sync_spaces', 'List the Confluence spaces the caller can read, for a knowledge base sync.', {}),
    _tool('confluence_sync_pages', 'List the pages of a Confluence space or page subtree with their parent page, for a knowledge base sync.',
          {'space_key': _SPACE_KEY, 'root_page_id': _PAGE}),
    _tool('confluence_sync_page', 'Read one Confluence page body and attachment list for a knowledge base sync.',
          {'page_id': _PAGE}, ('page_id',)),
    _tool('confluence_sync_attachment', 'Download one Confluence attachment as base64 (1 MiB limit) for a knowledge base sync.',
          {'attachment_id': _PAGE}, ('attachment_id',)),
    _tool('sonarqube_search_projects', 'Search visible SonarQube projects by name or key.', {'query': _QUERY}),
    _tool('sonarqube_get_quality_gate', 'Read the default branch quality gate for a SonarQube project.',
          {'project_key': _PROJECT}, ('project_key',)),
    

    _tool('gitlab_whoami', 'Return the caller GitLab username after domain login.', {}),
    _tool('gitlab_list_projects', 'List GitLab projects visible to the caller.', {'query': _QUERY}),
    _tool('gitlab_get_project', 'Read one GitLab project by path_with_namespace.',
          {'project': _PROJECT_PATH}, ('project',)),
    _tool('gitlab_list_branches', 'List branches in a GitLab project.',
          {'project': _PROJECT_PATH, 'query': _QUERY}, ('project',)),
    _tool('gitlab_get_branch', 'Read one GitLab branch tip commit.',
          {'project': _PROJECT_PATH, 'branch': _BRANCH}, ('project', 'branch')),
    _tool('gitlab_create_branch', 'Preview or create a GitLab branch. confirm=true submits.',
          {'project': _PROJECT_PATH, 'branch': _BRANCH, 'ref': _REF, 'confirm': _BOOL},
          ('project', 'branch', 'ref', 'confirm'), read_only=False),
    _tool('gitlab_list_commits', 'List recent commits on a ref.',
          {'project': _PROJECT_PATH, 'ref': _REF, 'query': _QUERY}, ('project',)),
    _tool('gitlab_get_commit', 'Read one commit by full SHA.',
          {'project': _PROJECT_PATH, 'sha': _SHA}, ('project', 'sha')),
    _tool('gitlab_compare', 'Compare two refs (pull/diff equivalent): what source adds over target.',
          {'project': _PROJECT_PATH, 'source': _REF, 'target': _REF}, ('project', 'source', 'target')),
    _tool('gitlab_repository_tree', 'List files/directories at a path (pull tree equivalent).',
          {'project': _PROJECT_PATH, 'ref': _REF, 'path': _FILE}, ('project',)),
    _tool('gitlab_get_file', 'Read one text file from the repository (pull file equivalent).',
          {'project': _PROJECT_PATH, 'file_path': _FILE, 'ref': _REF}, ('project', 'file_path')),
    _tool('gitlab_list_merge_requests', 'List merge requests for a project or assigned to the caller.',
          {'project': _PROJECT_PATH, 'state': _MR_STATE, 'query': _QUERY}),
    _tool('gitlab_get_merge_request', 'Read one merge request by IID.',
          {'project': _PROJECT_PATH, 'iid': _NUM}, ('project', 'iid')),
    _tool('gitlab_create_merge_request', 'Preview or create a merge request. confirm=true submits.',
          {'project': _PROJECT_PATH, 'source_branch': _BRANCH, 'target_branch': _BRANCH,
           'title': _TEXT120, 'description': _TEXT2K, 'confirm': _BOOL},
          ('project', 'source_branch', 'target_branch', 'title', 'confirm'), read_only=False),
    _tool('gitlab_merge_merge_request', 'Preview or accept/merge a merge request. confirm=true submits.',
          {'project': _PROJECT_PATH, 'iid': _NUM, 'confirm': _BOOL},
          ('project', 'iid', 'confirm'), read_only=False),
    _tool('gitlab_create_commit', 'Preview or push a commit with file actions (Commits API). confirm=true submits.',
          {'project': _PROJECT_PATH, 'branch': _BRANCH, 'commit_message': _TEXT120,
           'actions': _ACTIONS, 'confirm': _BOOL},
          ('project', 'branch', 'commit_message', 'actions', 'confirm'), read_only=False),

    _tool('devops_check_logins', 'Verify domain login to GitLab, Review Board, and DevOps for the caller.', {}),
    _tool('devops_list_apps', 'List DevOps applications visible to the caller.', {'query': _QUERY}),
    _tool('devops_get_options', 'Read build/deploy options for a DevOps application.',
          {'app': _APP, 'repo': _REPO, 'branch': _BRANCH}),
    _tool('devops_list_logs', 'List recent DevOps build, merge, or deploy logs.',
          {'kind': _KIND, 'app': _APP, 'branch': _BRANCH, 'size': _SIZE}, ('kind',)),
    _tool('devops_get_build', 'Read one DevOps build status and optional console tail.',
          {'build_id': _NUM, 'tail': _TAIL}, ('build_id',)),
    _tool('devops_build', 'Preview or trigger a DevOps build. confirm=true submits.',
          {'app': _APP, 'repo': _REPO, 'branch': _BRANCH, 'env': _TEXT120, 'stages': _STAGES,
           'deploy': _TEXT120, 'confirm': _BOOL}, ('branch', 'confirm'), read_only=False),
    _tool('devops_merge', 'Preview or trigger DevOps build-and-merge. confirm=true submits.',
          {'app': _APP, 'repo': _REPO, 'branch': _BRANCH, 'trunk': _BRANCH, 'review_id': _NUM,
           'commit': _COMMIT, 'keep_branch': _BOOL, 'confirm': _BOOL}, ('branch', 'confirm'), read_only=False),
    _tool('devops_stop_build', 'Preview or stop a DevOps build. confirm=true submits.',
          {'build_id': _NUM, 'confirm': _BOOL}, ('build_id', 'confirm'), read_only=False),
    _tool('devops_get_ai_review', 'Read DevOps-hosted AI review status for a Review Board request.',
          {'review_id': _NUM}, ('review_id',)),
    _tool('reviewboard_get_review', 'Read a Review Board request status, latest diff and Ship It.',
          {'review_id': _NUM}, ('review_id',)),
    _tool('reviewboard_search_reviews', 'List recent Review Board requests for the caller.',
          {'query': _QUERY, 'status': _RB_STATUS}),
    _tool('reviewboard_create_review', 'Preview or create a Review Board request from a commit. confirm=true submits.',
          {'repository': _TEXT120, 'commit_id': _COMMIT, 'summary': _TEXT120, 'description': _TEXT2K,
           'testing_done': _TEXT2K, 'target_people': _PEOPLE, 'bugs_closed': _BUGS, 'confirm': _BOOL},
          ('repository', 'commit_id', 'summary', 'confirm'), read_only=False),
    _tool('reviewboard_update_review', 'Preview or update a Review Board request. confirm=true submits.',
          {'review_id': _NUM, 'commit_id': _COMMIT, 'summary': _TEXT120, 'description': _TEXT2K,
           'testing_done': _TEXT2K, 'target_people': _PEOPLE, 'bugs_closed': _BUGS, 'publish': _BOOL, 'confirm': _BOOL},
          ('review_id', 'confirm'), read_only=False),
    _tool('reviewboard_list_reviews', 'Read a Review Board request reviews, comments and replies.',
          {'review_id': _NUM}, ('review_id',)),
    _tool('reviewboard_add_comment', 'Preview or post a Review Board comment or reply. confirm=true submits.',
          {'review_id': _NUM, 'comment': _TEXT2K, 'reply_to': _NUM, 'confirm': _BOOL},
          ('review_id', 'comment', 'confirm'), read_only=False),
    _tool('reviewboard_ship_it', 'Preview or mark Ship It on a Review Board request with an optional comment. confirm=true submits.',
          {'review_id': _NUM, 'comment': _TEXT2K, 'confirm': _BOOL},
          ('review_id', 'confirm'), read_only=False),
    _tool('wiki_tool_info', 'Describe ONES wiki tools. Does not connect to ONES or return secrets.', {}),
    _tool('wiki_list_spaces', 'List ONES wiki spaces visible to the caller after domain login.', {'team': _TEAM}),
    _tool('wiki_read_page', 'Read an ONES wiki page outline and base_revision.',
          {'page_id': _ID, 'team': _TEAM, 'include_content': {'type': 'boolean', 'description': 'Include the Wiz document when it is small.'}},
          ('page_id',)),
    _tool('wiki_preview_edit', 'Preview an ONES wiki edit without saving.',
          {'page_id': _ID, 'team': _TEAM, 'title': _TITLE, 'base_revision': _REVISION, 'operations': _OPS},
          ('page_id', 'operations')),
    _tool('wiki_edit_page', 'Save an ONES wiki title or block edit and read it back. Requires base_revision.',
          {'page_id': _ID, 'team': _TEAM, 'request_id': _ID, 'base_revision': _REVISION, 'title': _TITLE, 'operations': _OPS},
          ('page_id', 'request_id', 'base_revision'), read_only=False),
    _tool('wiki_operation_status', 'Read the stored result of a previous wiki_edit_page or wiki_create_page request.',
          {'request_id': _ID}, ('request_id',)),
    _tool('wiki_create_page', 'Create an ONES collaboration page with the caller personal API key.',
          {'team': _TEAM, 'space_id': _ID, 'parent_page_id': _ID, 'title': _TITLE, 'markdown': _MARKDOWN, 'request_id': _ID},
          ('title', 'request_id'), read_only=False),
)}


def list_tools():
    """Return a fresh list of MCP tool descriptors, independent of broker identity."""
    return deepcopy(list(_TOOLS.values()))


def _validate_arguments(name, arguments):
    if type(name) is not str or name not in _TOOLS:
        raise ToolInputError('Unknown query tool.')
    if name.startswith('wiki_'):
        from adapters import ones_wiki
        try:
            ones_wiki.validate(name, arguments)
        except ValueError as exc:
            raise ToolInputError(str(exc)) from None
        return
    schema = _TOOLS[name]['inputSchema']
    properties = schema['properties']
    if (type(arguments) is not dict or arguments.keys() - properties.keys()
            or not arguments.keys() >= set(schema['required'])):
        raise ToolInputError('Invalid query arguments. Check the tool schema.')
    for key, value in arguments.items():
        field = properties[key]
        if field['type'] == 'boolean':
            valid = type(value) is bool
        else:
            valid = (type(value) is str and len(value) <= field['maxLength']
                     and re.fullmatch(field['pattern'], value) is not None)
        if not valid:
            # Only echo field names after matching against the trusted schema.
            raise ToolInputError(f'Invalid {key} argument. Check the tool schema.')

    # DevOps / Review Board argument rules beyond the generic schema loop.
    if name in ('devops_get_options', 'devops_build', 'devops_merge') and not (arguments.get('app') or arguments.get('repo')):
        raise ToolInputError('Provide app or repo.')

    if name in ('gitlab_create_branch', 'gitlab_create_merge_request', 'gitlab_merge_merge_request', 'gitlab_create_commit'):
        if 'confirm' not in arguments or type(arguments.get('confirm')) is not bool:
            raise ToolInputError('confirm boolean is required.')
    if name in ('devops_build', 'devops_merge', 'devops_stop_build', 'reviewboard_create_review', 'reviewboard_update_review',
                'reviewboard_add_comment', 'reviewboard_ship_it'):
        if 'confirm' not in arguments or type(arguments.get('confirm')) is not bool:
            raise ToolInputError('confirm boolean is required.')


def call_tool(name, arguments, username, password, pat=None, account=None):
    """Run a fixed service operation with the supplied identity and return a dict.

    `pat` is a personal access token standing in for username/password; it only
    covers the Confluence and ONES wiki operations.
    """
    _validate_arguments(name, arguments)
    if pat:
        _pat_headers(pat)
    elif (type(username) is not str or not username or username != username.strip()
            or ':' in username or not username.isprintable() or type(password) is not str or not password):
        raise ToolInputError('Valid broker credentials are required.')
    keyword = arguments.get('query')
    if name.startswith('wiki_'):
        from adapters import ones_wiki
        try:
            return ones_wiki.call(name, arguments, username, password, pat)
        except ones_wiki.WikiError as exc:
            raise ToolExecutionError(str(exc)) from None
        except Exception:
            raise ToolExecutionError('ONES wiki operation failed. Check account access, the personal API key quota, and page permissions.') from None
    try:
        if name == 'ones_search_tasks':
            if pat:
                raise ToolInputError('ONES task search does not accept a personal access token.')
            return _ones.run(username, password, keyword or '', arguments.get('mine', False), arguments.get('team'))
        if name == 'confluence_search_pages':
            return _confluence_query(username, password, keyword, None, pat)
        if name == 'confluence_get_page':
            return _confluence_query(username, password, None, arguments.get('page_id'), pat)
        if name == 'confluence_sync_spaces':
            return _confluence_sync(username, password, 'spaces', arguments, pat)
        if name == 'confluence_sync_pages':
            return _confluence_sync(username, password, 'pages', arguments, pat)
        if name == 'confluence_sync_page':
            return _confluence_sync(username, password, 'page', arguments, pat)
        if name == 'confluence_sync_attachment':
            return _confluence_sync(username, password, 'attachment', arguments, pat)
        if name == 'sonarqube_search_projects':
            return _sonar.run_query(username, password, keyword, None)
        if name == 'sonarqube_get_quality_gate':
            return _sonar.run_query(username, password, None, arguments.get('project_key'))

        if name == 'gitlab_whoami':
            return _gitlab.whoami(username, password)
        if name == 'gitlab_list_projects':
            return _gitlab.list_projects(username, password, keyword)
        if name == 'gitlab_get_project':
            return _gitlab.get_project(username, password, arguments['project'])
        if name == 'gitlab_list_branches':
            return _gitlab.list_branches(username, password, arguments['project'], keyword)
        if name == 'gitlab_get_branch':
            return _gitlab.get_branch(username, password, arguments['project'], arguments['branch'])
        if name == 'gitlab_create_branch':
            return _gitlab.create_branch(username, password, arguments['project'], arguments['branch'], arguments['ref'], bool(arguments.get('confirm')))
        if name == 'gitlab_list_commits':
            return _gitlab.list_commits(username, password, arguments['project'], arguments.get('ref'), keyword)
        if name == 'gitlab_get_commit':
            return _gitlab.get_commit(username, password, arguments['project'], arguments['sha'])
        if name == 'gitlab_compare':
            return _gitlab.compare(username, password, arguments['project'], arguments['source'], arguments['target'])
        if name == 'gitlab_repository_tree':
            return _gitlab.repository_tree(username, password, arguments['project'], arguments.get('ref'), arguments.get('path'))
        if name == 'gitlab_get_file':
            return _gitlab.get_file(username, password, arguments['project'], arguments['file_path'], arguments.get('ref'))
        if name == 'gitlab_list_merge_requests':
            return _gitlab.list_merge_requests(username, password, arguments.get('project'), arguments.get('state') or 'opened', keyword)
        if name == 'gitlab_get_merge_request':
            return _gitlab.get_merge_request(username, password, arguments['project'], arguments['iid'])
        if name == 'gitlab_create_merge_request':
            return _gitlab.create_merge_request(username, password, arguments['project'], arguments['source_branch'],
                                                arguments['target_branch'], arguments['title'],
                                                arguments.get('description') or '', bool(arguments.get('confirm')))
        if name == 'gitlab_merge_merge_request':
            return _gitlab.merge_merge_request(username, password, arguments['project'], arguments['iid'], bool(arguments.get('confirm')))
        if name == 'gitlab_create_commit':
            return _gitlab.create_commit(username, password, arguments['project'], arguments['branch'],
                                         arguments['commit_message'], arguments['actions'], bool(arguments.get('confirm')))

        if name == 'devops_check_logins':
            return _devops.check_logins(username, password, account=account)
        if name == 'devops_list_apps':
            return _devops.list_apps(username, password, keyword, account=account)
        if name == 'devops_get_options':
            return _devops.get_options(username, password, arguments.get('app'), arguments.get('repo'), arguments.get('branch'), account=account)
        if name == 'devops_list_logs':
            return _devops.list_logs(username, password, arguments['kind'], arguments.get('app'), arguments.get('branch'), arguments.get('size') or '10', account=account)
        if name == 'devops_get_build':
            return _devops.get_build(username, password, arguments['build_id'], arguments.get('tail') or '0', account=account)
        if name == 'devops_build':
            return _devops.build_job(username, password, app=arguments.get('app'), repo=arguments.get('repo'),
                                     branch=arguments['branch'], env=arguments.get('env'), stages=arguments.get('stages'),
                                     deploy=arguments.get('deploy'), confirm=bool(arguments.get('confirm')), account=account)
        if name == 'devops_merge':
            return _devops.merge_job(username, password, app=arguments.get('app'), repo=arguments.get('repo'),
                                     branch=arguments['branch'], trunk=arguments.get('trunk') or 'main',
                                     review_id=arguments.get('review_id'), commit=arguments.get('commit'),
                                     keep_branch=bool(arguments.get('keep_branch')), confirm=bool(arguments.get('confirm')), account=account)
        if name == 'devops_stop_build':
            return _devops.stop_build(username, password, arguments['build_id'], bool(arguments.get('confirm')), account=account)
        if name == 'devops_get_ai_review':
            return _devops.get_ai_review(username, password, arguments['review_id'], account=account)
        if name == 'reviewboard_get_review':
            return _devops.get_review(username, password, arguments['review_id'])
        if name == 'reviewboard_search_reviews':
            return _devops.search_reviews(username, password, keyword, arguments.get('status') or 'pending')
        if name == 'reviewboard_create_review':
            return _devops.create_review(username, password, repository=arguments['repository'], commit_id=arguments['commit_id'],
                                         summary=arguments['summary'], description=arguments.get('description') or '',
                                         testing_done=arguments.get('testing_done') or '',
                                         target_people=arguments.get('target_people') or '',
                                         bugs_closed=arguments.get('bugs_closed') or '',
                                         confirm=bool(arguments.get('confirm')))
        if name == 'reviewboard_update_review':
            return _devops.update_review(username, password, review_id=arguments['review_id'],
                                         commit_id=arguments.get('commit_id'), summary=arguments.get('summary'),
                                         description=arguments.get('description'), testing_done=arguments.get('testing_done'),
                                         target_people=arguments.get('target_people'), bugs_closed=arguments.get('bugs_closed'),
                                         publish=bool(arguments.get('publish')), confirm=bool(arguments.get('confirm')))
        if name == 'reviewboard_list_reviews':
            return _devops.list_reviews(username, password, arguments['review_id'])
        if name == 'reviewboard_add_comment':
            return _devops.add_comment(username, password, review_id=arguments['review_id'],
                                       comment=arguments['comment'], reply_to=arguments.get('reply_to'),
                                       confirm=bool(arguments.get('confirm')))
        if name == 'reviewboard_ship_it':
            return _devops.ship_it(username, password, review_id=arguments['review_id'],
                                   comment=arguments.get('comment') or '',
                                   confirm=bool(arguments.get('confirm')))
        raise ToolInputError('Unknown query tool.')
    except (_ones.QueryError, _confluence.QueryError, _sonar.QueryError, _devops.QueryError, _gitlab.QueryError) as exc:
        raise ToolExecutionError(str(exc)) from None
    except Exception:
        # HTTP, TLS and parsing errors can contain private URLs, credentials,
        # account data or response bodies. Drop the original exception chain.
        pass
    raise ToolExecutionError('Service query failed. Check account access and service availability.')
