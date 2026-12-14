# Loads .env into the current session and runs the full Vitest suite against the
# real local PostgreSQL. Used for local verification; CI sets the same variables
# via the workflow (see .github/workflows/ci.yml).
$ErrorActionPreference = 'Stop'

$envLines = Get-Content .env | Where-Object { $_ -match '^[A-Z_]+=' -and $_ -notmatch '^#' }
foreach ($line in $envLines) {
  $idx = $line.IndexOf('=')
  $name = $line.Substring(0, $idx)
  $value = $line.Substring($idx + 1)
  [System.Environment]::SetEnvironmentVariable($name, $value, 'Process')
}

$env:TEST_DATABASE_URL = $env:DATABASE_URL
$env:NODE_ENV = 'test'
$env:LOG_LEVEL = 'silent'

$testArgs = if ($args.Count -gt 0) { $args } else { @('run') }
npx vitest @testArgs
exit $LASTEXITCODE
