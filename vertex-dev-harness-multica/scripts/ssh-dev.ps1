param(
    [Parameter(Mandatory = $true)]
    [string] $RemoteCommand
)

$ErrorActionPreference = 'Stop'
$OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Security

$credentialFile = Join-Path $PSScriptRoot 'ssh-login.dpapi'
$python = Join-Path $PSScriptRoot 'venv\Scripts\python.exe'
$transport = Join-Path $PSScriptRoot 'ssh-dev.py'
$data = [System.Security.Cryptography.ProtectedData]::Unprotect(
    [System.IO.File]::ReadAllBytes($credentialFile),
    $null,
    [System.Security.Cryptography.DataProtectionScope]::CurrentUser
)
try {
    [System.Text.Encoding]::UTF8.GetString($data) | & $python -X utf8 $transport $RemoteCommand
    $code = $LASTEXITCODE
} finally {
    [Array]::Clear($data, 0, $data.Length)
}
exit $code
