# Restores a backup made by backup.ps1 into a throwaway LOCAL Supabase stack and verifies it.
# Needs Docker Desktop and the Supabase CLI. Never connects to the hosted project.
# The restored copy holds real data; it is deleted at the end unless you pass -Keep.
param(
  [Parameter(Mandatory)] [string] $BackupDir,
  [switch] $Keep
)
$ErrorActionPreference = 'Stop'
$backup = (Resolve-Path $BackupDir).Path

"1. File checksums"
$bad = 0
foreach ($line in Get-Content (Join-Path $backup 'SHA256SUMS')) {
  $expected, $name = $line -split '\s+\*?', 2
  $actual = (Get-FileHash (Join-Path $backup $name) -Algorithm SHA256).Hash.ToLower()
  if ($actual -eq $expected) { "PASS  $name" } else { "FAIL  $name"; $bad++ }
}
if ($bad) { throw 'Checksums differ. Do not use this backup.' }

"2. Blank local Supabase stack (project hirna-restore, ports 573xx)"
$env:DO_NOT_TRACK = '1'; $env:SUPABASE_TELEMETRY_DISABLED = '1'
$stack = Join-Path $env:USERPROFILE 'hirna-restore-stack'
$config = Join-Path $stack 'supabase\config.toml'
if (-not (Test-Path $config)) {
  New-Item -ItemType Directory -Force $stack | Out-Null
  supabase init --workdir $stack | Out-Null
  $section = ''
  $lines = foreach ($line in [IO.File]::ReadAllLines($config)) {
    if ($line -match '^\[(.+)\]\s*$') { $section = $Matches[1] }
    if ($line -match '^project_id\s*=') { 'project_id = "hirna-restore"'; continue }
    if ($line -match '^port\s*=\s*5432(\d)') { "port = 5732$($Matches[1])"; continue }
    if ($line -match '^shadow_port\s*=') { 'shadow_port = 57320'; continue }
    if ($line -match '^enabled\s*=' -and $section -in 'realtime', 'studio', 'local_smtp', 'storage', 'storage.s3_protocol', 'storage.vector', 'edge_runtime', 'analytics', 'db.seed', 'db.migrations', 'experimental.pgdelta') { 'enabled = false'; continue }
    $line
  }
  [IO.File]::WriteAllLines($config, $lines)
}
# Logs contain only the stack's local demo keys; they are discarded.
function Invoke-Stack([string[]] $arguments) {
  $ErrorActionPreference = 'Continue'
  & supabase @arguments --workdir $stack 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "supabase $($arguments[0]) failed" }
}
Invoke-Stack @('stop', '--no-backup')
Invoke-Stack @('start', '-x', 'studio,imgproxy,edge-runtime,logflare,vector,realtime,storage-api,postgres-meta,mailpit')

$results = Join-Path $backup 'restore-results'
New-Item -ItemType Directory -Force $results | Out-Null
try {
  "3. Restore and verify"
  docker run --rm --network container:supabase_db_hirna-restore -v "${backup}:/backup:ro" -v "${results}:/results" `
    -v "${PSScriptRoot}:/scripts:ro" postgres:17 sh /scripts/restore.sh
  $ok = $LASTEXITCODE -eq 0
} finally {
  if ($Keep) { "Kept. Remove later with: supabase stop --no-backup --workdir `"$stack`"" }
  else { Invoke-Stack @('stop', '--no-backup'); 'Local restore copy deleted.' }
}
if ($ok) { "`nRESTORE VERIFIED. The lines above hold no personal data." } else { throw 'RESTORE NOT VERIFIED.' }
