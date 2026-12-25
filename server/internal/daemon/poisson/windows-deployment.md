# Windows daemon upgrade for personal tools

Use a Windows x64 host with the existing enrolled daemon, an administrator-controlled CPython 3.12 x64 installation and a verified HTTPS Multica endpoint. This bundle is for the host administrator. Members bind their individual accounts once through the Multica HTTPS settings page.

## Protect the host before enrollment

Run the existing daemon and its helper under a dedicated trusted Windows identity. Configure the agent runtime launcher so all model-controlled shells, tools and child processes run with a different, non-administrative Windows identity or with an equivalent enforced OS sandbox. From an ordinary agent job, check `whoami /user` against the daemon identity. Ensure the worker cannot read the host key, edit the daemon startup configuration or binaries, or obtain process inspection/debug access to the daemon and its helper. A different display name or a separate working directory does not enforce this boundary. Leave both host-key settings unset until these controls are verified. Ordinary jobs work without enrollment.

Use an administrator-owned release directory and Python installation, with read and execute access for the daemon account. Keep the host key under a separate administrator-controlled directory. On the key and its parent, give only SYSTEM and Administrators control, and grant read (directory traversal where needed) to the daemon identity. Remove inherited grants to worker identities and local Users. Check Windows effective access for the actual worker identity and check the daemon's effective access separately. Do not put keys or Python executables in any task worktree or a directory writable by the worker. Protect the source-repository token, CLI login files, parent directories, startup configuration, dump files and backups in the same manner.

## Install the bundle

1. Verify the archive SHA-256 through the release channel. Extract it into a new protected release directory. It contains `multica.exe`, `daemon/poisson/`, a Windows CPython 3.12 wheelhouse, and a content digest manifest. The standard Multica Windows CLI installer deploys only `multica.exe` under `%USERPROFILE%\.multica\bin` by default. Point the existing daemon startup entry to the new protected executable, preserving its working directory, runtime registration, login profile and daemon identity. Retain the current binary and startup settings for rollback.
2. From the extracted directory create a private venv with the administrator-managed interpreter, then install the included wheels offline. Run these commands under the installation administrator, replacing the first two paths as needed.

   ```powershell
   $python = 'C:\Program Files\Python312\python.exe'
   $venv = 'C:\Program Files\Multica\private-python'
   & $python -I -m venv $venv
   & "$venv\Scripts\python.exe" -I -m pip install --no-index --find-links '.\wheels' -r '.\daemon\poisson\requirements.txt'
   & "$venv\Scripts\python.exe" -I -c "from dulwich.repo import MemoryRepo"
   ```

3. Generate one cryptographically random 32-byte secret with the operator's secret manager. Export the same 64 hexadecimal characters to a protected file on the server and to a protected file on the Windows daemon host using the approved administrative secret-distribution channel. Keep it distinct from the server's JWT signing secret and account encryption key. Never copy it through a chat, a model terminal, task environment, CLI arguments, or an HTTP endpoint.
4. Set these variables in the existing trusted process startup configuration. Paths refer to files on the respective machine. The same runtime UUID and key apply to every eligible member on this host.

   | Process | Setting | Value |
   | --- | --- | --- |
   | Server and daemon | `MULTICA_POISSON_RUNTIME_ID` | Exact enrolled runtime UUID |
   | Server and daemon | `MULTICA_POISSON_RUNTIME_KEY_FILE` | Absolute path to the protected host key, POSIX mode `0600` or `0400` on Linux |
   | Server running `scripts/vertex-harness-deploy.sh` | `MULTICA_POISSON_RUNTIME_KEY_SOURCE` | Absolute path on the Docker host to the enrolled key. Set the server's `MULTICA_POISSON_RUNTIME_KEY_FILE` to `/run/secrets/multica-poisson-runtime-key` inside the backend. |
   | Server | `MULTICA_PUBLIC_URL` | Public HTTPS origin used by the daemon and task MCP client |
   | Server | `MULTICA_TRUSTED_PROXIES` | Only the actual TLS proxy addresses when terminating TLS upstream |
   | Server | `JWT_SECRET` | Existing strong server secret of at least 32 bytes |
   | Server | `MULTICA_POISSON_SYNC_AGENT_ID` | Code-sync agent UUID to enable the two GitLab tools |
   | Daemon | `MULTICA_SERVER_URL` | Verified HTTPS origin for the existing outbound daemon connection |
   | Daemon | `MULTICA_POISSON_PYTHON` | Absolute path to the private venv's `Scripts\python.exe` |
   | Daemon | `MULTICA_POISSON_HELPER` | Optional absolute override for `daemon\poisson\runtime_helper.py` next to the CLI |
   | Daemon | `POISSON_SYNC_GITEA_ORIGIN` | Approved source origin for sync |
   | Daemon | `POISSON_SYNC_GITEA_TOKEN_FILE` | Optional private file containing read-only source credentials, only with HTTPS source origin |

5. Ensure TLS proxy rules overwrite the forwarding scheme on every HTTP and HTTPS entry point. Keep the backend port reachable only from approved proxies. For multiple backend replicas, direct this daemon and its task MCP calls to the same backend instance. Personal dispatch is connection-local. Queue ordinary work until the current daemon is idle, stop it using the existing startup mechanism, switch its executable path and restart it once. Verify the running executable path, version, daemon ID and runtime ID. Check both an ordinary task and an interactive member query from the intended runtime. A healthy configuration endpoint alone cannot verify host authentication or upstream access.

The deployment script uses `jq` to check the effective Compose settings. It mounts the key read-only in the backend when both enrollment settings are present, then checks `/api/poisson/health` before switching traffic. Leave the enrollment settings unset on installations without this gateway. Keep the host key outside the checkout and pass only its path in the deployment environment.

The helper runs once per tool request. Its private input pipe closes after a maximum of 32 KiB, output is capped at 2 MiB, and execution times out after 32 seconds. Personal access requires the fresh host-key proof on the verified WSS socket. Legacy and HTTP-polling clients can still claim ordinary tasks. Upstream timeouts or disconnects return an unavailable result. For a write whose reply was interrupted, verify the remote branch state before retrying.

To roll back, drain the daemon, restore its previous executable and startup configuration, and restart the existing daemon. To revoke host enrollment, remove the server runtime-key configuration and restart the backend. Rotate the Windows and server key files together before re-enabling the route.
