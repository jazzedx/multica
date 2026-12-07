# Workspace servers

Use `multica server list` to find the server connection configured in this workspace. Select its `id`, using the name and protocol to identify the intended resource. The CLI uses the current task token. Administrators maintain connection credentials in Settings → Connections & extensions → Servers.

| Command | Result |
|---|---|
| `multica server sample <connection-id>` | Latest system sample with resource use, services, ports and collection status |
| `multica server files <connection-id> [path]` | Directory entries under the configured root |
| `multica server read <connection-id> <path>` | File content as base64 JSON, with a truncation flag |

Check the connection's capabilities and the sample timestamp before interpreting missing metrics. For a file operation, pass the path returned by the directory listing. File contents may be binary. When access is revoked, select a currently authorized connection or let the user know which resource is unavailable.
