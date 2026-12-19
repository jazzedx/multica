# Workspace servers

Use `multica server list` to find the server connection configured in this workspace. Select its `id`, using the name and protocol to identify the intended resource. The CLI uses the current task token. Administrators maintain connection credentials in Settings → Infrastructure → Server connections.

| Command | Result |
|---|---|
| `multica server sample <connection-id>` | Latest system sample with resource use, services, ports and collection status |
| `multica server files <connection-id> [path]` | Directory entries under the configured root |
| `multica server read <connection-id> <path>` | File content as base64 JSON, with a truncation flag |
| `multica server exec <connection-id> [--timeout 30] -- <command>` | SSH only: runs one non-interactive command and returns `exit_code`, `stdout`, `stderr` and truncation/timeout flags |

`exec` runs as the connection's configured account through the login shell, with no terminal and no standard input. A command may run for at most 75 seconds and its output is capped (256 KiB stdout, 64 KiB stderr). Start longer jobs detached (`nohup ... > /tmp/job.log 2>&1 &`) and poll the log. Quote the command as one argument when it contains shell operators (`multica server exec <id> -- 'systemctl status nginx | head'`). Treat a server as shared infrastructure: inspect before you change, prefer reversible steps, and confirm destructive or service-affecting commands with the user unless the task explicitly asks for them. Never print credentials found on the server.

Check the connection's capabilities and the sample timestamp before interpreting missing metrics. For a file operation, pass the path returned by the directory listing. File contents may be binary. When access is revoked, select a currently authorized connection or let the user know which resource is unavailable.
