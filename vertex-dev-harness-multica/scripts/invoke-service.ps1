[CmdletBinding(DefaultParameterSetName='Search')]
param(
    [Parameter(Mandatory=$true)][ValidateSet('ones','sonar','confluence')][string]$Service,
    [ValidateNotNullOrEmpty()][string]$Account = $env:VERTEX_DOMAIN_USER,
    [Parameter(ParameterSetName='Search')][string]$Query,
    [Parameter(ParameterSetName='Search')][switch]$Mine,
    [Parameter(ParameterSetName='Search')][ValidatePattern('^[A-Za-z0-9_-]{1,128}$')][string]$Team,
    [Parameter(Mandatory=$true,ParameterSetName='Detail')][string]$Detail
)

$ErrorActionPreference = 'Stop'
# Multica places this launcher next to the query script of the assigned skill.
$script = Join-Path $PSScriptRoot 'query.py'
if (-not (Test-Path -LiteralPath $script -PathType Leaf)) { throw 'Service skill attachment is missing from this run.' }
$python = Join-Path $env:LOCALAPPDATA 'VertexHarness\venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
    $python = (Get-Command python.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
}
$pythonArgs = @('-I','-B','-X','utf8',$script)
if ($PSBoundParameters.ContainsKey('Query')) { $pythonArgs += "--query=$Query" }
if ($Team) {
    if ($Service -ne 'ones') { throw 'Team selection is available for ONES work items.' }
    $pythonArgs += "--team=$Team"
}
if ($Mine) {
    if ($Service -ne 'ones') { throw 'The Mine filter is available for ONES work items.' }
    $pythonArgs += '--mine'
}
if ($PSBoundParameters.ContainsKey('Detail')) {
    if ($Service -eq 'ones') { throw 'Use the ONES work item search for this service.' }
    $pythonArgs += @('--detail', $Detail)
}
$login = $env:VERTEX_DOMAIN_USER
$password = $env:VERTEX_DOMAIN_PASSWORD
if (-not $login -or -not $password) { throw 'Set VERTEX_DOMAIN_USER and VERTEX_DOMAIN_PASSWORD in the private runtime or private agent settings, then start a new run.' }
if (-not [string]::Equals($Account, $login, [StringComparison]::OrdinalIgnoreCase)) { throw 'The requested account differs from the account bound to this run.' }
# Environment changes here only affect this wrapper and its child process.
Remove-Item Env:VERTEX_DOMAIN_PASSWORD
$OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $OutputEncoding
try {
    @{username=$login;password=$password} | ConvertTo-Json -Compress | & $python @pythonArgs
    $result = $LASTEXITCODE
} finally {
    $password = $null
}
exit $result
