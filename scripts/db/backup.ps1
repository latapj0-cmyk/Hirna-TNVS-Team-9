# Backs up the Team 9 database. Reads only. See docs/backup-and-restore.md.
# Needs Docker Desktop running. The password is asked for here and is never written to disk or history.
# The output is UNMASKED (emails, password hashes, driver data): keep it outside the repository.
param(
  [Parameter(Mandatory)] [string] $DbHost,          # "Session pooler" host from the dashboard's Connect panel
  [string] $DbUser = 'postgres.oxxfdpaitbjzemsjakil',
  [int] $DbPort = 5432,
  [string] $OutRoot = (Join-Path $env:USERPROFILE 'hirna-backups'),
  [string] $SslMode = 'require'
)
$ErrorActionPreference = 'Stop'

if ($DbPort -eq 6543) { throw 'Port 6543 is the transaction pooler, which pg_dump cannot use. Use the session pooler (5432).' }
if ($DbHost -match '://|@') { throw 'Give the host name only, not a connection string.' }
$workspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$out = [IO.Path]::GetFullPath((Join-Path $OutRoot (Get-Date -Format 'yyyyMMdd-HHmmss')))
if ($out.StartsWith($workspace, [StringComparison]::OrdinalIgnoreCase)) { throw "Choose a folder outside $workspace" }
docker info --format '{{.ServerVersion}}' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Start Docker Desktop first.' }

New-Item -ItemType Directory -Force $out | Out-Null
# Only your Windows account can read the folder.
icacls $out /inheritance:r /grant:r "$($env:USERDOMAIN)\$($env:USERNAME):(OI)(CI)F" | Out-Null

$askedHere = -not $env:PGPASSWORD
try {
  if ($askedHere) {
    $secure = Read-Host 'Database password' -AsSecureString
    $env:PGPASSWORD = [Net.NetworkCredential]::new('', $secure).Password
  }
  # "-e PGPASSWORD" passes the variable by name, so the value is not part of any command line.
  docker run --rm -e PGPASSWORD -e "PGHOST=$DbHost" -e "PGPORT=$DbPort" -e "PGUSER=$DbUser" -e PGDATABASE=postgres `
    -e "PGSSLMODE=$SslMode" -e PGCONNECT_TIMEOUT=20 -v "${out}:/backup" -v "${PSScriptRoot}:/scripts:ro" postgres:17 sh /scripts/dump.sh
  if ($LASTEXITCODE -ne 0) { throw "Backup FAILED. Do not use the files in $out" }
} finally {
  if ($askedHere) { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
}

"`nBackup folder: $out"
Get-Content (Join-Path $out 'SHA256SUMS')
"SHA256SUMS itself: " + (Get-FileHash (Join-Path $out 'SHA256SUMS') -Algorithm SHA256).Hash.ToLower()
"Record that last value somewhere else, then run restore-verify.ps1 on this folder."
