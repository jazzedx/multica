export type RelayPlatform = "linux" | "windows";

// The navigation adapter supplies the public origin of the connected deployment.
// Only emit URL authorities that can be pasted literally in either shell.
export function relayHttpsOrigin(origin: string | null) {
  return origin && /^https:\/\/(?:[\w.-]+|\[[\da-f:]+\])(?::\d+)?$/i.test(origin) ? origin : null;
}

export function relayInstallCommand(origin: string, platform: RelayPlatform) {
  if (platform === "windows") {
    return `$env:MULTICA_SERVER_URL = '${origin}'\nInvoke-RestMethod "$env:MULTICA_SERVER_URL/api/cli/install.ps1" | Invoke-Expression`;
  }
  return `curl -fsSL '${origin}/api/cli/install.sh' | bash -s -- '${origin}'`;
}

const linuxExecutable = '"${MULTICA_INSTALL_DIR:-$HOME/.local/bin}/multica"';
const windowsExecutable = `$dir = if ($env:MULTICA_INSTALL_DIR) { $env:MULTICA_INSTALL_DIR } else { Join-Path $env:USERPROFILE '.multica\\bin' }\n$exe = Join-Path $dir 'multica.exe'`;

export function relayForegroundCommand(platform: RelayPlatform) {
  return platform === "windows" ? `${windowsExecutable}\n& $exe relay run` : `${linuxExecutable} relay run`;
}

export function relayHostCommands(origin: string, id: string, platform: RelayPlatform) {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return null;
  const profile = `relay-${id}`;
  if (platform === "windows") {
    const launch = `$log = Join-Path $env:USERPROFILE '.multica\\profiles\\${profile}'\nStart-Process -FilePath $exe -ArgumentList @('--profile', '${profile}', 'relay', 'run') -WindowStyle Hidden -RedirectStandardOutput (Join-Path $log 'relay.out.log') -RedirectStandardError (Join-Path $log 'relay.err.log')`;
    return {
      register: `${windowsExecutable}\n& $exe --profile '${profile}' relay register --server-url '${origin}'`,
      run: `${windowsExecutable}\n${launch}`,
      restart: `& {
$ErrorActionPreference = 'Stop'
${windowsExecutable}
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Relay executable not found.' }
$owner = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$path = [regex]::Escape($exe)
$pattern = '^(?:"' + $path + '"|' + $path + ')\\s+--profile\\s+${profile}\\s+relay\\s+run\\s*$'
$relay = @(Get-CimInstance Win32_Process | Where-Object {
  $_.ExecutablePath -in @($exe, "$exe.old") -and $_.CommandLine -match $pattern -and
  (Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid).Sid -eq $owner
})
if ($relay.Count -ne 1) { throw 'Expected exactly one running relay (${profile}).' }
$process = Get-Process -Id $relay[0].ProcessId
$null = $process.Handle
$current = Get-CimInstance Win32_Process -Filter "ProcessId = $($process.Id)"
if ($current.CreationDate -ne $relay[0].CreationDate) { throw 'Relay process changed.' }
$process.Kill()
if (-not $process.WaitForExit(15000)) { throw 'Relay is still stopping.' }
${launch}
}`,
    };
  }
  const run = `nohup ${linuxExecutable} --profile '${profile}' relay run </dev/null >"$HOME/.multica/profiles/${profile}/relay.log" 2>&1 &`;
  return {
    register: `${linuxExecutable} --profile '${profile}' relay register --server-url '${origin}'`,
    run,
    restart: `bash <<'RELAY_RESTART'
set -eu
exe=${linuxExecutable}
[[ -x "$exe" ]] || { echo "Relay executable not found: $exe" >&2; exit 1; }
profile='${profile}'
log="$HOME/.multica/profiles/$profile/relay.log"
pids=()
for proc in /proc/[0-9]*; do
  [[ -O "$proc" && "$proc/fd/1" -ef "$log" ]] || continue
  if cmp -s "$proc/cmdline" <(printf '%s\\0' "$exe" --profile "$profile" relay run); then
    pids+=("\${proc##*/}")
  fi
done
if (( \${#pids[@]} != 1 )); then
  echo "Expected exactly one running relay ($profile)." >&2
  exit 1
fi
kill -TERM "\${pids[0]}"
timeout 15 tail --pid="\${pids[0]}" -f /dev/null
${run}
RELAY_RESTART`,
  };
}
