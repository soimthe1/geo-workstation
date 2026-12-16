#Requires -Version 5.1
<#
.SYNOPSIS
    Developer commands for geo-workstation (Geo Workstation).

.DESCRIPTION
    The single entry point on Windows. Every command is safe to re-run.
    Run from anywhere: .\scripts\dev.ps1 <command>

.PARAMETER Command
    setup     Create backend\.venv (Python 3.11), install backend + frontend packages, create .env
              from .env.example.
    start     Stop leftovers, start the bundled PostGIS container if config/config.yaml points at a
              local database that is not running, then run the backend and the frontend together
              in THIS window, wait until both answer and open the browser. One Ctrl+C stops both.
    stop      Stop the dev servers started by start (and anything else on ports 8000 / 5173).
    status    Show what is listening on the dev ports and the database port.
    logs      Follow the logs of the bundled PostGIS container.
    test      Run backend pytest and frontend vitest. PostGIS integration tests run only when
              TEST_DATABASE_URL is set.
    build     Build the production images from docker-compose.prod.yaml and save them, with the
              PostGIS image, to dist\geo-workstation-<yyyyMMdd-HHmm>.tar.
    doctor    Check prerequisites and the database connection, and say what is missing.
    db-init   Prepare an EXISTING PostgreSQL server: create the role, database and PostGIS
              extension named in config/config.yaml (database:), with POSTGRES_PASSWORD from .env.
    db        Start the bundled PostGIS container (docker compose --profile bundled-db up -d).
    db-stop   Stop the bundled container (data is preserved in a named volume).
    streetmap Start the street-map tile server (OpenStreetMap pack, offline) on port 8090.
    streetmap-stop  Stop it.
    backend   Run only the FastAPI backend with hot reload on http://localhost:8000
    frontend  Run only the Vite dev server on http://localhost:5173
    symbology Install the MIL-STD-2525 symbol artwork. Uses milstd2525-symbols.zip from the
              repository root, downloading NASA WorldWind's copy (hash-checked) when it is not
              there. Expands it into frontend/public/symbology and writes the panel's index.
    clean     Remove build output and caches.
    geodata-setup   Create processor\.venv (Python 3.11) with the processor's pinned packages and
                    fetch the EGM2008 geoid grid (checksum-verified) into processor\grids.
    geodata-import  Verify and process transfer bundles, then publish the result:
                      .\scripts\dev.ps1 geodata-import <bundle.tar>   (one file)
                      .\scripts\dev.ps1 geodata-import                (everything in data\geodata\intake)
                    A rejected or failed bundle changes nothing that is published.
    geodata-status  Releases on disk, which one is active per layer, and every import's state.
    geodata-bundled Rebuild data\bundled (world terrain + Blue Marble; not in git, a volume) from the
                    sources pinned in processor\bundled-sources.lock.json: downloads what is missing
                    into data\geodata\world-sources (resumable, SHA-256 checked), then builds. Hours.

.EXAMPLE
    .\scripts\dev.ps1 setup
    .\scripts\dev.ps1 start
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('setup', 'start', 'stop', 'status', 'logs', 'test', 'build', 'doctor', 'db-init', 'db', 'db-stop', 'streetmap', 'streetmap-stop', 'backend', 'frontend', 'symbology', 'clean', 'geodata-setup', 'geodata-import', 'geodata-status', 'geodata-bundled', 'help')]
    [string]$Command = 'help',

    # geodata-import: the bundle to import (default: everything in data\geodata\intake).
    [Parameter(Position = 1)]
    [string]$File,

    # Administrative login used by db-init to create the role and database.
    [string]$AdminUser = 'postgres',
    [string]$AdminDb = 'postgres',
    # Optional. If omitted, db-init reads $env:ADMIN_PASSWORD, then prompts.
    [string]$AdminPassword
)

# Continue, not Stop: Windows PowerShell 5.1 turns any stderr line from a native tool
# (npm/pip/docker warnings) into a terminating error under Stop. Every native call below
# checks $LASTEXITCODE instead.
$ErrorActionPreference = 'Continue'

$RepoRoot    = Split-Path -Parent $PSScriptRoot
$BackendDir  = Join-Path $RepoRoot 'backend'
$FrontendDir = Join-Path $RepoRoot 'frontend'
$VenvDir     = Join-Path $BackendDir '.venv'
$VenvPython  = Join-Path $VenvDir 'Scripts\python.exe'
$ComposeFile = Join-Path $RepoRoot 'docker-compose.yaml'
$ProdCompose = Join-Path $RepoRoot 'docker-compose.prod.yaml'
$EnvFile     = Join-Path $RepoRoot '.env'
$PidFile     = Join-Path $RepoRoot '.dev-pids'
$Project     = 'geo-workstation'
$Images      = @("$Project-backend", "$Project-frontend", 'postgis/postgis:17-3.5', "$Project-processor")
$ProcessorDir    = Join-Path $RepoRoot 'processor'
$ProcessorPython = Join-Path $ProcessorDir '.venv\Scripts\python.exe'
$GeoidGrid       = Join-Path $ProcessorDir 'grids\us_nga_egm08_25.tif'
# EGM2008 2.5' grid from the PROJ data CDN (NGA, public domain). Pinned by hash; the processor image
# copies it from processor\grids, so the air-gapped side never downloads anything.
$GeoidUrl    = 'https://cdn.proj.org/us_nga_egm08_25.tif'
$GeoidSha256 = '4191d471eefebf24091b56dbc604353cb3b8cf8cc70e448bb9ae56a272bef17a'
# MIL-STD-2525C artwork as NASA WorldWind publishes it. Pinned by hash, fetched only when the zip is
# not already in the repository root, so an air-gapped machine just places the file by hand.
$SymbologyUrl    = 'https://worldwind.arc.nasa.gov/milstd2525c/rev1/milstd2525-symbols.zip'
$SymbologySha256 = '69c3c6456a4afc69be457785228755ceb1b9430fbd7e06e4c2d87c101df06079'
$Ports       = [ordered]@{ backend = 8000; frontend = 5173 }

function Write-Step { param([string]$Text) Write-Host "`n==> $Text" -ForegroundColor Cyan }
function Write-Ok   { param([string]$Text) Write-Host "    OK    $Text" -ForegroundColor Green }
function Write-Warn { param([string]$Text) Write-Host "    WARN  $Text" -ForegroundColor Yellow }
function Write-Bad  { param([string]$Text) Write-Host "    FAIL  $Text" -ForegroundColor Red }

function Test-Command {
    param([string]$Name)
    $null -ne (Get-Command $Name -ErrorAction SilentlyContinue)
}

# Database host and port from config/config.yaml, read through the backend's own loader so the
# answer is exactly what the backend will use.
function Get-DatabaseTarget {
    $target = @{ host = 'localhost'; port = 5432 }
    if (-not (Test-Path $VenvPython)) { return $target }
    Push-Location $BackendDir
    try {
        $line = & $VenvPython -c "from app.core.config import Settings; s = Settings(); print(s.database_host, s.database_port)" 2>$null
    } finally { Pop-Location }
    if ($LASTEXITCODE -eq 0 -and $line -match '^(\S+)\s+(\d+)$') {
        $target.host = $Matches[1]; $target.port = [int]$Matches[2]
    }
    return $target
}

function Test-LocalHost { param([string]$HostName) $HostName -in @('localhost', '127.0.0.1', '::1') }

function Test-DatabaseReachable {
    param([string]$HostName = '127.0.0.1', [int]$Port = 5432, [int]$TimeoutMs = 1500)
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect($HostName, $Port, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne($TimeoutMs)) { return $false }
        $client.EndConnect($async)
        return $true
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

function Test-Http {
    param([string]$Url)
    try { Invoke-WebRequest $Url -UseBasicParsing -TimeoutSec 2 | Out-Null; return $true } catch { return $false }
}

# ---------------------------------------------------------------------------- doctor

function Invoke-Doctor {
    Write-Step 'Checking prerequisites'
    $problems = 0

    if (Test-Command 'node') {
        $nodeVersion = (& node --version).TrimStart('v')
        if ([int]($nodeVersion -split '\.')[0] -ge 20) { Write-Ok "Node $nodeVersion" }
        else { Write-Bad "Node $nodeVersion is too old; Node 20+ required"; $problems++ }
    } else {
        Write-Bad 'Node.js not found on PATH. Install Node 20 or newer.'
        $problems++
    }

    if (Test-Command 'npm') { Write-Ok "npm $(& npm --version)" }
    else { Write-Bad 'npm not found on PATH.'; $problems++ }

    if (Test-Path $VenvPython) {
        $pyVersion = (& $VenvPython --version) -replace 'Python\s+', ''
        Write-Ok "Python virtual environment ready ($pyVersion)"
    } else {
        Write-Warn "No virtual environment yet at $VenvDir - run: .\scripts\dev.ps1 setup"
    }

    if (Test-Path (Join-Path $FrontendDir 'node_modules')) { Write-Ok 'Frontend dependencies installed' }
    else { Write-Warn 'frontend\node_modules missing - run: .\scripts\dev.ps1 setup' }

    if (Test-Path $EnvFile) { Write-Ok '.env present' }
    else { Write-Bad '.env missing - run: .\scripts\dev.ps1 setup'; $problems++ }

    Write-Step 'Checking the database'
    $db = Get-DatabaseTarget

    if (-not (Test-Path $VenvPython)) {
        # No interpreter yet, so fall back to a plain port probe.
        if (Test-DatabaseReachable -HostName $db.host -Port $db.port) { Write-Warn "Something is listening on $($db.host):$($db.port), but the virtual environment is missing so it cannot be verified." }
        else { Write-Warn "Nothing is listening on $($db.host):$($db.port) (database: in config/config.yaml)" }
        Write-Host '          Run .\scripts\dev.ps1 setup first.' -ForegroundColor DarkGray
    }
    else {
        # A real connection, because an open port proves nothing: it may be a different
        # PostgreSQL instance, or one without the geoworkstation role, database, or PostGIS extension.
        $facts = @{}
        $checkScript = Join-Path $PSScriptRoot 'check_db.py'
        & $VenvPython $checkScript 2>&1 | ForEach-Object {
            if ("$_" -match '^([a-z]+)=(.*)$') { $facts[$Matches[1]] = $Matches[2] }
        }

        if ($facts['url']) { Write-Host "    Using $($facts['url'])" -ForegroundColor DarkGray }
        if ($facts['source']) { Write-Host "    Source $($facts['source'])" -ForegroundColor DarkGray }

        switch ($facts['status']) {
            'connected' {
                Write-Ok "Connected to PostgreSQL $($facts['server']) - database '$($facts['database'])' as '$($facts['user'])'"
                $postgis = $facts['postgis']
                if ($postgis -eq 'missing') {
                    Write-Bad 'PostGIS is not installed and not available on this server.'
                    Write-Host '          This server cannot run the workstation. Use the bundled container instead:' -ForegroundColor DarkGray
                    Write-Host '          .\scripts\dev.ps1 db   (database.host: localhost, port: 5432)' -ForegroundColor DarkGray
                    $problems++
                }
                elseif ($postgis -like 'available-*') {
                    Write-Ok "PostGIS $($postgis -replace '^available-','') is available and will be enabled on first backend start"
                }
                else {
                    Write-Ok "PostGIS $postgis is installed"
                }
            }
            'failed' {
                $detail = $facts['detail']
                Write-Bad "Cannot connect: $detail"
                # Tailor the hint to the actual failure rather than always suggesting a container.
                if ($detail -match 'password authentication failed|role .* does not exist') {
                    Write-Host '          The server is running but the application role is missing or the' -ForegroundColor DarkGray
                    Write-Host '          password does not match POSTGRES_PASSWORD in .env. Create it with: .\scripts\dev.ps1 db-init' -ForegroundColor DarkGray
                }
                elseif ($detail -match 'database .* does not exist') {
                    Write-Host '          The server is running but the database does not exist.' -ForegroundColor DarkGray
                    Write-Host '          Create it with: .\scripts\dev.ps1 db-init' -ForegroundColor DarkGray
                }
                else {
                    Write-Host '          Nothing is answering at that address. Start your PostgreSQL server and run' -ForegroundColor DarkGray
                    Write-Host '          .\scripts\dev.ps1 db-init, start the bundled one with .\scripts\dev.ps1 db,' -ForegroundColor DarkGray
                    Write-Host '          or correct database: in config/config.yaml.' -ForegroundColor DarkGray
                }
                $problems++
            }
            default {
                Write-Warn "Database check did not complete: $($facts['detail'])"
            }
        }
    }

    Write-Host ''
    if ($problems -eq 0) { Write-Host 'No blocking problems found.' -ForegroundColor Green }
    else { Write-Host "$problems blocking problem(s) found - see FAIL lines above." -ForegroundColor Red }
}

# ---------------------------------------------------------------------------- setup

function Invoke-Setup {
    if (-not (Test-Path $EnvFile)) {
        Write-Step 'Creating .env from .env.example'
        # A fresh random password: the example deliberately ships none, so no two installs share one.
        $chars = [char[]]'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
        $bytes = [byte[]]::new(32); [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
        $password = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
        (Get-Content (Join-Path $RepoRoot '.env.example')) -replace '^POSTGRES_PASSWORD=$', "POSTGRES_PASSWORD=$password" |
            Set-Content -Encoding utf8 $EnvFile
        Write-Ok 'Created .env with a random database password (secrets only). Settings are in config\config.yaml.'
    }

    # The pre-push guard (release check + private paths) is part of every clone's setup.
    if (Test-Path (Join-Path $RepoRoot '.git')) { git -C $RepoRoot config core.hooksPath .githooks }

    Write-Step 'Setting up the Python environment (Python 3.11)'
    if (-not (Test-Path $VenvPython)) {
        & py -3.11 -m venv $VenvDir
        if ($LASTEXITCODE -ne 0) { throw 'Could not create the virtual environment - is Python 3.11 installed (py -3.11)?' }
    }
    & $VenvPython -m pip install --disable-pip-version-check --quiet -r (Join-Path $BackendDir 'requirements.txt')
    if ($LASTEXITCODE -ne 0) { throw 'Backend dependency installation failed.' }
    Write-Ok 'Backend dependencies installed'

    Write-Step 'Installing frontend dependencies'
    Push-Location $FrontendDir
    try { & npm ci } finally { Pop-Location }
    if ($LASTEXITCODE -ne 0) { throw 'npm ci failed.' }
    Write-Ok 'Frontend dependencies installed'

    Write-Host "`nSetup complete. Next: .\scripts\dev.ps1 start" -ForegroundColor Green
}

# ---------------------------------------------------------------------------- database

# Prepares a PostgreSQL server you already operate, rather than provisioning a new one.
function Invoke-DbInit {
    if (-not (Test-Path $VenvPython)) { throw "No virtual environment found. Run: .\scripts\dev.ps1 setup" }

    Write-Step 'Preparing an existing PostgreSQL server'
    Write-Host "    Target is database: in config/config.yaml, password POSTGRES_PASSWORD in .env" -ForegroundColor DarkGray
    Write-Host "    Administrative login: $AdminUser (override with -AdminUser)" -ForegroundColor DarkGray
    Write-Host ''

    $plain = $AdminPassword
    if (-not $plain) { $plain = $env:ADMIN_PASSWORD }
    if (-not $plain) {
        $secure = Read-Host -Prompt "Password for '$AdminUser'" -AsSecureString
        $plain = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto(
            [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
        )
    }

    $env:ADMIN_USER = $AdminUser
    $env:ADMIN_PASSWORD = $plain
    $env:ADMIN_DB = $AdminDb
    try {
        & $VenvPython (Join-Path $PSScriptRoot 'init_db.py')
        $ok = $LASTEXITCODE -eq 0
    } finally {
        # Do not leave the password in the session environment.
        Remove-Item Env:\ADMIN_PASSWORD -ErrorAction SilentlyContinue
        Remove-Item Env:\ADMIN_USER -ErrorAction SilentlyContinue
        Remove-Item Env:\ADMIN_DB -ErrorAction SilentlyContinue
    }
    if (-not $ok) { throw 'Database preparation failed. See the message above.' }
    Write-Host "`nNext: .\scripts\dev.ps1 doctor" -ForegroundColor Green
}

function Invoke-Db {
    if (-not (Test-Command 'docker')) {
        throw 'Docker is not on PATH. Install Docker Desktop, or point database: in config/config.yaml at an existing PostgreSQL server and run: .\scripts\dev.ps1 db-init'
    }

    Write-Step 'Starting the bundled PostGIS container'
    & docker compose -f $ComposeFile --profile bundled-db up -d
    if ($LASTEXITCODE -ne 0) { throw 'docker compose failed. Is Docker Desktop running?' }

    Write-Host '    Waiting for port 5432 ...' -NoNewline
    for ($i = 0; $i -lt 60; $i++) {
        if (Test-DatabaseReachable -Port 5432) {
            Write-Host ''
            Write-Ok 'PostGIS is ready on port 5432'
            return
        }
        Write-Host '.' -NoNewline
        Start-Sleep -Seconds 1
    }
    Write-Host ''
    throw "PostGIS did not become reachable on port 5432 within 60 seconds. Check: .\scripts\dev.ps1 logs"
}

function Invoke-DbStop {
    Write-Step 'Stopping PostGIS'
    & docker compose -f $ComposeFile --profile bundled-db stop
    if ($LASTEXITCODE -ne 0) { throw 'docker compose stop failed.' }
    Write-Ok 'Stopped. Data is preserved in the geoworkstation-postgis-dev volume.'
}

function Invoke-Streetmap {
    if (-not (Test-Path (Join-Path $RepoRoot 'data\bundled\osm-planet\config.json'))) {
        throw 'No street-map pack. Download it and run: python -m geoimport streetmap-config data/bundled/osm-planet (see docs/DATA_PACKS.md)'
    }
    Write-Step 'Starting the street-map tile server'
    & docker compose -f $ComposeFile --profile streetmap up -d
    if ($LASTEXITCODE -ne 0) { throw 'docker compose failed. Is Docker Desktop running?' }
    Write-Ok 'Street map on http://localhost:8090 (the app reaches it at /streetmap). Layers -> Base maps -> Street map.'
}

function Invoke-StreetmapStop {
    & docker compose -f $ComposeFile --profile streetmap stop
    if ($LASTEXITCODE -ne 0) { throw 'docker compose stop failed.' }
    Write-Ok 'Street map stopped.'
}

# Starts the bundled container only when the configured database is local and not running.
# An external server (any other database.host) is never touched.
function Confirm-Database {
    $db = Get-DatabaseTarget
    if (Test-DatabaseReachable -HostName $db.host -Port $db.port) { return }
    if ((Test-LocalHost $db.host) -and $db.port -eq 5432 -and (Test-Command 'docker')) {
        Write-Warn "Nothing is listening on $($db.host):$($db.port); starting the bundled PostGIS container."
        try { Invoke-Db } catch { Write-Warn "$_" }
    } else {
        Write-Warn "PostgreSQL at $($db.host):$($db.port) is not reachable. The API will start, but every database route will fail. Run .\scripts\dev.ps1 doctor."
    }
}

# ---------------------------------------------------------------------------- run

function Assert-Setup {
    if (-not (Test-Path $VenvPython)) { throw "No virtual environment found. Run: .\scripts\dev.ps1 setup" }
    if (-not (Test-Path (Join-Path $FrontendDir 'node_modules'))) { throw "Frontend dependencies missing. Run: .\scripts\dev.ps1 setup" }
    if (-not (Test-Path $EnvFile)) { throw ".env missing. Run: .\scripts\dev.ps1 setup" }
}

function Invoke-Backend {
    Assert-Setup
    Confirm-Database
    Write-Step 'Starting the backend on http://localhost:8000 (Ctrl+C to stop)'
    Push-Location $BackendDir
    try { & $VenvPython -m uvicorn app.main:app --reload --port 8000 }
    finally { Pop-Location }
}

function Invoke-Frontend {
    Assert-Setup
    Write-Step 'Starting the frontend on http://localhost:5173 (Ctrl+C to stop)'
    Push-Location $FrontendDir
    try { & npm run dev }
    finally { Pop-Location }
}

# Stops a server and everything it started.
#
# /T because neither server is a single process: `npm run dev` forks Vite, and uvicorn --reload
# runs the application itself in a second process and only supervises it from the first. Stopping
# the process we launched therefore leaves the real server running and the port held, and the next
# `start` fails with "address already in use" naming a process nobody can find.
function Stop-ServerTree {
    param([int]$ServerProcessId, [string]$Label)
    if (-not $ServerProcessId) { return }
    if (-not (Get-Process -Id $ServerProcessId -ErrorAction SilentlyContinue)) { return }
    & taskkill /PID $ServerProcessId /T /F *> $null
    if ($Label) { Write-Ok "$Label stopped" }
}

# Everything a previous start may have left: the recorded process trees, then whatever still
# listens on the dev ports.
function Stop-DevServers {
    if (Test-Path $PidFile) {
        foreach ($id in Get-Content $PidFile) { if ($id -match '^\d+$') { Stop-ServerTree -ServerProcessId ([int]$id) } }
        Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
    }
    foreach ($port in $Ports.Values) {
        Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
            ForEach-Object { Stop-ServerTree -ServerProcessId $_.OwningProcess }
    }
}

function Invoke-Start {
    Assert-Setup
    Write-Step 'Stopping any previous dev servers'
    Stop-DevServers
    Confirm-Database

    # `npm` may resolve to a PowerShell shim that Start-Process cannot launch, so the .cmd is
    # asked for by name.
    $npm = 'npm.cmd'
    $npmCommand = Get-Command 'npm.cmd' -ErrorAction SilentlyContinue
    if ($npmCommand) { $npm = $npmCommand.Source }

    <#
        Both servers run in THIS window, and one Ctrl+C stops both.

        Ctrl+C is read as *input* rather than left to the console, which is what makes that
        possible. With the normal behaviour the console raises CTRL_C_EVENT for every process
        attached to it, and three things go wrong at once: this script is torn down wherever it
        happens to be, so nothing gets cleaned up; `npm.cmd` answers with the "Terminate batch job
        (Y/N)?" prompt; and whichever child ignores the event keeps the port. Taking the keystroke
        as input instead means the shutdown below is ordinary code that always runs.

        The children get an empty file as standard input so they cannot swallow the keystroke.
        Vite puts the console into raw mode to offer its own shortcuts, and if it reads the Ctrl+C
        first, only Vite stops. Their output still goes straight to this console, uncaptured, so
        colours and progress lines look exactly as they do when each server is run on its own.
    #>
    $noInput = Join-Path ([System.IO.Path]::GetTempPath()) 'geoworkstation-dev-stdin.txt'
    Set-Content -Path $noInput -Value '' -NoNewline

    Write-Step 'Starting the backend and the frontend in this window'
    Write-Host '    Both servers share this terminal. Press Ctrl+C once to stop both.' -ForegroundColor DarkGray
    Write-Host '    Backend lines begin with INFO: or WARNING: ; the rest come from Vite.' -ForegroundColor DarkGray
    Write-Host ''

    $backend = $null
    $frontend = $null

    # A redirected or non-interactive host has no console to read keys from. Rather than fail,
    # fall back to waiting for the servers themselves.
    $interactive = $true
    try { [Console]::TreatControlCAsInput = $true } catch { $interactive = $false }

    # Reading .Handle straight after the start is what makes .ExitCode work later: PowerShell only
    # keeps the exit code of a process whose handle it opened while the process was alive. Without
    # it every unexpected exit was reported as "code " and could not be diagnosed.
    # -u because Python block-buffers its output when it is not writing to a terminal of its own,
    # and a backend whose first minute of log lines sit in a buffer looks like a hang.
    $startBackend = {
        $p = Start-Process -FilePath $VenvPython `
            -ArgumentList '-u', '-m', 'uvicorn', 'app.main:app', '--reload', '--port', $Ports.backend `
            -WorkingDirectory $BackendDir -NoNewWindow -PassThru -RedirectStandardInput $noInput
        $null = $p.Handle
        $p
    }
    $startFrontend = {
        $p = Start-Process -FilePath $npm -ArgumentList 'run', 'dev', '--', '--port', $Ports.frontend, '--strictPort' `
            -WorkingDirectory $FrontendDir -NoNewWindow -PassThru -RedirectStandardInput $noInput
        $null = $p.Handle
        $p
    }
    # Exit times per server. A server that dies on its own is restarted, so one crash does not take
    # the whole stack down; one that keeps dying (5 times in 10 minutes) is a real fault, and then
    # both stop as before so the error stays on screen instead of scrolling past in a restart loop.
    $exits = @{ backend = @(); frontend = @() }
    $restartable = {
        param([string]$name)
        $exits[$name] = @($exits[$name] | Where-Object { $_ -gt (Get-Date).AddMinutes(-10) }) + (Get-Date)
        $exits[$name].Count -le 5
    }

    try {
        $backend = & $startBackend

        # The backend gets a head start so its startup log is not shuffled into Vite's banner.
        Start-Sleep -Seconds 2

        $frontend = & $startFrontend
        Set-Content $PidFile @($backend.Id, $frontend.Id)

        $ready = $false
        $deadline = (Get-Date).AddSeconds(90)
        while ($true) {
            # A server that died on its own is restarted; one that keeps dying brings the other
            # down too, because half a stack left running is worse than none.
            if ($backend.HasExited) {
                $code = $backend.ExitCode
                # uvicorn's reloader leaves its worker behind when it is killed; free the port first.
                Stop-ServerTree -ServerProcessId $backend.Id
                Get-NetTCPConnection -LocalPort $Ports.backend -State Listen -ErrorAction SilentlyContinue |
                    ForEach-Object { Stop-ServerTree -ServerProcessId $_.OwningProcess }
                if (-not (& $restartable 'backend')) {
                    Write-Warn "The backend exited (code $code) 5 times in 10 minutes. Stopping the frontend."
                    break
                }
                Write-Warn "The backend exited (code $code) at $(Get-Date -Format T). Restarting it."
                $backend = & $startBackend
                Set-Content $PidFile @($backend.Id, $frontend.Id)
            }
            if ($frontend.HasExited) {
                $code = $frontend.ExitCode
                Stop-ServerTree -ServerProcessId $frontend.Id
                Get-NetTCPConnection -LocalPort $Ports.frontend -State Listen -ErrorAction SilentlyContinue |
                    ForEach-Object { Stop-ServerTree -ServerProcessId $_.OwningProcess }
                if (-not (& $restartable 'frontend')) {
                    Write-Warn "The frontend exited (code $code) 5 times in 10 minutes. Stopping the backend."
                    break
                }
                Write-Warn "The frontend exited (code $code) at $(Get-Date -Format T). Restarting it."
                $frontend = & $startFrontend
                Set-Content $PidFile @($backend.Id, $frontend.Id)
            }

            if (-not $ready) {
                if ((Test-Http "http://localhost:$($Ports.backend)/api/health") -and (Test-Http "http://localhost:$($Ports.frontend)")) {
                    $ready = $true
                    Write-Host ''
                    Write-Host "Ready: http://localhost:$($Ports.frontend)  (API http://localhost:$($Ports.backend)/docs). Ctrl+C stops both." -ForegroundColor Green
                    Write-Host 'First run: Open Workspace -> Load Geo Workstation Demo Workspace.' -ForegroundColor DarkGray
                    Write-Host ''
                    Start-Process "http://localhost:$($Ports.frontend)"
                } elseif ((Get-Date) -gt $deadline) {
                    Write-Warn 'The servers did not answer within 90 seconds - see the output above.'
                    $deadline = [datetime]::MaxValue
                }
            }

            if ($interactive -and [Console]::KeyAvailable) {
                $key = [Console]::ReadKey($true)
                if ((($key.Modifiers -band [ConsoleModifiers]::Control) -ne 0) -and ($key.Key -eq 'C')) {
                    Write-Host ''
                    break
                }
            }
            Start-Sleep -Milliseconds 150
        }
    }
    finally {
        # Restored first, so the window is usable again even if stopping a server throws.
        try { [Console]::TreatControlCAsInput = $false } catch { }

        Write-Step 'Stopping both servers'
        if ($frontend) { Stop-ServerTree -ServerProcessId $frontend.Id -Label 'Frontend' }
        if ($backend)  { Stop-ServerTree -ServerProcessId $backend.Id  -Label 'Backend' }
        Remove-Item $noInput, $PidFile -ErrorAction SilentlyContinue
        Write-Host ''
    }
}

function Invoke-Stop {
    Stop-DevServers
    Write-Ok 'Dev servers stopped. The bundled database keeps running; stop it with: .\scripts\dev.ps1 db-stop'
}

function Invoke-Status {
    $db = Get-DatabaseTarget
    $targets = [ordered]@{ backend = $Ports.backend; frontend = $Ports.frontend }
    foreach ($name in $targets.Keys) {
        $port = $targets[$name]
        $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($conn) { Write-Host ("    {0,-9} port {1}: running (PID {2})" -f $name, $port, $conn.OwningProcess) -ForegroundColor Green }
        else { Write-Host ("    {0,-9} port {1}: not running" -f $name, $port) -ForegroundColor Yellow }
    }
    if (Test-DatabaseReachable -HostName $db.host -Port $db.port) { Write-Host "    database  $($db.host):$($db.port): reachable" -ForegroundColor Green }
    else { Write-Host "    database  $($db.host):$($db.port): not reachable" -ForegroundColor Yellow }
}

function Invoke-Logs {
    # The dev servers log to the window running `start`; this follows the bundled database.
    & docker compose -f $ComposeFile --profile bundled-db logs -f
}

# ---------------------------------------------------------------------------- test / build

function Invoke-Test {
    Assert-Setup
    Write-Step 'Backend tests'
    Push-Location $BackendDir
    try {
        & $VenvPython -m pytest -q
        $backendOk = $LASTEXITCODE -eq 0
    } finally { Pop-Location }

    Write-Step 'Frontend tests'
    Push-Location $FrontendDir
    try {
        & npm run test -- --run
        $frontendOk = $LASTEXITCODE -eq 0
    } finally { Pop-Location }

    $processorOk = $true
    if (Test-Path $ProcessorPython) {
        Write-Step 'Processor tests (geodata import)'
        Push-Location $ProcessorDir
        try { & $ProcessorPython -m pytest -q; $processorOk = $LASTEXITCODE -eq 0 } finally { Pop-Location }
    } else { Write-Warn 'processor\.venv missing - processor tests skipped (run geodata-setup)' }

    if (-not ($backendOk -and $frontendOk -and $processorOk)) { throw 'Tests failed.' }
    Write-Host "`nAll tests passed." -ForegroundColor Green
}

function Invoke-Build {
    if (-not (Test-Command 'docker')) { throw 'Docker is not on PATH. Start Docker Desktop.' }
    # The bundled world terrain and imagery are not in git and not in the images. A deployment can
    # take them from a separate data server instead, so a workstation without them can
    # still produce the images; it only cannot ship a data\bundled folder alongside them.
    foreach ($part in @('terrain-world\layer.json', 'bluemarble\0\0\0.jpg')) {
        if (-not (Test-Path (Join-Path $RepoRoot "data\bundled\$part"))) {
            Write-Warning "data\bundled\$part not here - the deployment must get it from its data server."
        }
    }
    # Compose needs an env file to parse docker-compose.prod.yaml; the template has no real secrets.
    $envArgs = @('--env-file', (Join-Path $RepoRoot '.env.prod.example'))

    Write-Step 'Building the production images (docker-compose.prod.yaml)'
    # The build context is the repository root; .dockerignore keeps .venv, node_modules, config,
    # data/imports, *.tar and every .env* out of it.
    # --profile tools: the geodata processor image is only ever `run`, so it sits behind a profile.
    & docker compose -f $ProdCompose @envArgs --profile tools build
    if ($LASTEXITCODE -ne 0) { throw 'docker compose build failed.' }

    $postgis = $Images[2]
    & docker image inspect $postgis *> $null
    if ($LASTEXITCODE -ne 0) {
        Write-Step "Pulling $postgis (bundled database option)"
        & docker pull $postgis
        if ($LASTEXITCODE -ne 0) { throw "docker pull $postgis failed." }
    }

    $dist = Join-Path $RepoRoot 'dist'
    New-Item -ItemType Directory -Force $dist | Out-Null
    $tar = Join-Path $dist ("$Project-{0}.tar" -f (Get-Date -Format 'yyyyMMdd-HHmm'))
    Write-Step "Saving images to $tar"
    & docker save -o $tar @Images
    if ($LASTEXITCODE -ne 0) { throw 'docker save failed.' }
    Write-Host ("`nDone: {0} ({1:N0} MB)" -f $tar, ((Get-Item $tar).Length / 1MB)) -ForegroundColor Green
    Write-Host 'Copy to the target: the .tar, docker-compose.prod.yaml, .env.prod.example, config\, data\models\, FIRST_DEPLOYMENT.md' -ForegroundColor Green
}

# ---------------------------------------------------------------------------- geodata

function Invoke-GeodataSetup {
    if (-not (Test-Path $ProcessorPython)) {
        Write-Step 'Creating processor\.venv (Python 3.11)'
        & py -3.11 -m venv (Join-Path $ProcessorDir '.venv')
        if ($LASTEXITCODE -ne 0) { throw 'Could not create the venv - is Python 3.11 installed (py -3.11)?' }
    }
    Write-Step 'Installing the processor packages (processor\requirements.txt)'
    & $ProcessorPython -m pip install --disable-pip-version-check -q -r (Join-Path $ProcessorDir 'requirements.txt')
    if ($LASTEXITCODE -ne 0) { throw 'pip install failed.' }
    if (-not (Test-Path $GeoidGrid)) {
        Write-Step "Downloading the EGM2008 geoid grid ($GeoidUrl, ~80 MB)"
        New-Item -ItemType Directory -Force (Split-Path $GeoidGrid) | Out-Null
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest $GeoidUrl -OutFile "$GeoidGrid.part" -UseBasicParsing
        Move-Item -Force "$GeoidGrid.part" $GeoidGrid
    }
    $hash = (Get-FileHash $GeoidGrid -Algorithm SHA256).Hash.ToLower()
    if ($hash -ne $GeoidSha256) { Remove-Item $GeoidGrid; throw "Geoid grid checksum mismatch ($hash) - file removed, run again." }
    Write-Ok "Geoid grid verified: $GeoidGrid"
    if (-not (Test-Path (Join-Path $RepoRoot 'config\geodata-trust-store.json'))) {
        Write-Warn "config\geodata-trust-store.json missing: copy config\geodata-trust-store.example.json and put the aggregator's public key in it"
    }
}

function Invoke-GeodataImport {
    if (-not (Test-Path $ProcessorPython)) { throw 'processor\.venv missing - run: .\scripts\dev.ps1 geodata-setup' }
    Assert-Setup
    $importArgs = if ($File) { @('import', (Resolve-Path $File).Path) } else { @('import-intake') }
    Write-Step "Verifying and processing ($($importArgs -join ' '))"
    Push-Location $ProcessorDir
    try { & $ProcessorPython -m geoimport @importArgs; $code = $LASTEXITCODE } finally { Pop-Location }
    if ($code -ne 0) { throw 'Import rejected or failed - see above. Nothing published was changed.' }
    Write-Step 'Publishing (switching the map sources to the new releases)'
    Push-Location $BackendDir
    try { & $VenvPython -m app.geodata publish; $code = $LASTEXITCODE } finally { Pop-Location }
    if ($code -ne 0) { throw 'Publish failed - the previous releases are still active.' }
}

function Invoke-GeodataBundled {
    if (-not (Test-Path $ProcessorPython)) { throw 'processor\.venv missing - run: .\scripts\dev.ps1 geodata-setup' }
    $sources = Join-Path $RepoRoot 'data\geodata\world-sources'
    $bundled = Join-Path $RepoRoot 'data\bundled'
    Push-Location $ProcessorDir
    try {
        Write-Step 'Fetching the pinned sources (resumable; re-run if anything failed)'
        & $ProcessorPython -m geoimport bundled-fetch $sources
        if ($LASTEXITCODE -ne 0) { throw 'bundled-fetch failed.' }
        Write-Step "Building into $bundled (staged, swapped in when complete)"
        & $ProcessorPython -m geoimport bundled-build $sources $bundled
        if ($LASTEXITCODE -ne 0) { throw 'bundled-build failed - the previous bundled data is unchanged.' }
    } finally { Pop-Location }
    Write-Ok "Bundled data ready: $bundled"
}

function Invoke-GeodataStatus {
    Assert-Setup
    Push-Location $BackendDir
    try { & $VenvPython -m app.geodata status } finally { Pop-Location }
}

function Invoke-Clean {
    Write-Step 'Removing build output and caches'
    $targets = @(
        (Join-Path $FrontendDir 'dist'),
        (Join-Path $FrontendDir 'node_modules\.vite'),
        (Join-Path $BackendDir '.pytest_cache')
    )
    foreach ($target in $targets) {
        if (Test-Path $target) { Remove-Item -Recurse -Force $target; Write-Ok "Removed $target" }
    }
    Get-ChildItem -Path $FrontendDir -Filter '*.tsbuildinfo' -File -ErrorAction SilentlyContinue |
        ForEach-Object { Remove-Item -Force $_.FullName; Write-Ok "Removed $($_.Name)" }
    Get-ChildItem -Path $BackendDir -Filter '__pycache__' -Recurse -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -notlike "*\.venv\*" } |
        ForEach-Object { Remove-Item -Recurse -Force $_.FullName }
    Write-Ok 'Python caches removed'
}

function Invoke-Symbology {
    Write-Step 'Installing MIL-STD-2525 symbol artwork'

    $archive = Join-Path $RepoRoot 'milstd2525-symbols.zip'
    if (-not (Test-Path $archive)) {
        Write-Step "Downloading the artwork ($SymbologyUrl, ~21 MB)"
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            Invoke-WebRequest $SymbologyUrl -OutFile "$archive.part" -UseBasicParsing
            $hash = (Get-FileHash "$archive.part" -Algorithm SHA256).Hash.ToLower()
            if ($hash -ne $SymbologySha256) { Remove-Item "$archive.part"; throw "checksum mismatch ($hash)" }
            Move-Item -Force "$archive.part" $archive
            Write-Ok 'Downloaded and verified'
        } catch {
            Write-Bad "Download failed: $($_.Exception.Message)"
            Write-Host ''
            Write-Host '    No network here? Copy milstd2525-symbols.zip into the repository root by'
            Write-Host "    hand (from $SymbologyUrl) and run this again."
            Write-Host ''
            Write-Host '    Without it the symbology panel still works: frames, colours, status,'
            Write-Host '    echelon and headquarters marks are drawn by the built-in renderer, and only'
            Write-Host '    the inner function icon is a lettered stand-in.'
            return
        }
    }

    $target = Join-Path $FrontendDir 'public\symbology'
    if (Test-Path $target) {
        Write-Warn 'Replacing the previously installed package'
        Remove-Item -Recurse -Force $target
    }
    New-Item -ItemType Directory -Force -Path $target | Out-Null

    Expand-Archive -Path $archive -DestinationPath $target -Force
    Write-Ok "Expanded into $target"

    # The archive may wrap everything in a single top-level folder. Flatten it so the loader
    # always finds icons/ fills/ frames/ modifiers/ at a predictable depth.
    $entries = Get-ChildItem $target
    if ($entries.Count -eq 1 -and $entries[0].PSIsContainer) {
        $inner = $entries[0].FullName
        Get-ChildItem $inner | ForEach-Object { Move-Item $_.FullName $target }
        Remove-Item -Recurse -Force $inner
        Write-Ok 'Flattened the wrapper folder'
    }

    & node (Join-Path $PSScriptRoot 'index_symbology.mjs') $target
    if ($LASTEXITCODE -ne 0) { throw 'Failed to write the symbology index' }
    Write-Ok 'Index written. Reload the browser and open the Symbology panel.'
}

# ---------------------------------------------------------------------------- dispatch

switch ($Command) {
    'setup'     { Invoke-Setup }
    'start'     { Invoke-Start }
    'stop'      { Invoke-Stop }
    'status'    { Invoke-Status }
    'logs'      { Invoke-Logs }
    'test'      { Invoke-Test }
    'build'     { Invoke-Build }
    'doctor'    { Invoke-Doctor }
    'db-init'   { Invoke-DbInit }
    'db'        { Invoke-Db }
    'db-stop'   { Invoke-DbStop }
    'streetmap' { Invoke-Streetmap }
    'streetmap-stop' { Invoke-StreetmapStop }
    'backend'   { Invoke-Backend }
    'frontend'  { Invoke-Frontend }
    'symbology' { Invoke-Symbology }
    'geodata-setup'  { Invoke-GeodataSetup }
    'geodata-import' { Invoke-GeodataImport }
    'geodata-status' { Invoke-GeodataStatus }
    'geodata-bundled' { Invoke-GeodataBundled }
    'clean'     { Invoke-Clean }
    default     { Get-Help $PSCommandPath -Detailed }
}
