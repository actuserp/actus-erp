@echo off
rem ======================================================================
rem Actus ERP - start-demo.bat
rem
rem Double-click this in a SECOND Actus copy to run the clean demo
rem instance for new-user testing, with no rebuild:
rem
rem   1. Stops if port 3001 is already in use. If the demo server is
rem      already running, a new server could not bind port 3001 and
rem      the browser would show the OLD code.
rem   2. Installs dependencies if node_modules is missing.
rem   3. Starts the dev server (npm run dev) from this folder in its own
rem      window, on port 3001. The server runs with this folder as its
rem      working directory.
rem   4. Waits until the server answers GET /api/state (up to 90 seconds,
rem      the same timeout the desktop shell uses).
rem   5. Opens http://localhost:3001/erp in your browser.
rem
rem Browser only. There is no desktop-app step: the installed Actus ERP
rem desktop app only talks to port 3000, so it can never open this
rem instance.
rem
rem This script belongs in the demo copy's own folder, next to its own
rem package.json, with its own database in that copy's .env.local
rem (DATABASE_URL pointing at its own database, never at the personal
rem install's database). It never touches the personal install on
rem port 3000.
rem Running it from a terminal works the same way as double-clicking it.
rem ======================================================================

setlocal EnableDelayedExpansion
cd /d "%~dp0"

if not exist package.json (
  echo ERROR: package.json was not found in %CD%.
  echo This start-demo.bat belongs in the demo Actus folder, next to package.json.
  echo Move it there and run it again.
  pause
  exit /b 1
)

rem ---- Node.js and npm must be on the PATH ------------------------------
where node >nul 2>&1
if errorlevel 1 (
  echo ERROR: Node.js was not found on this computer.
  echo Install Node.js LTS from https://nodejs.org, then run start-demo.bat again.
  pause
  exit /b 1
)
where npm >nul 2>&1
if errorlevel 1 (
  echo ERROR: npm was not found, even though Node.js is installed.
  echo Reinstall Node.js LTS from https://nodejs.org, then run start-demo.bat again.
  pause
  exit /b 1
)

rem ---- Health-check tool: curl when present, PowerShell otherwise -------
set "CURL_OK=0"
where curl >nul 2>&1
if not errorlevel 1 set "CURL_OK=1"

rem ---- Step 1: stop if port 3001 is already in use ----------------------
rem If anything answers GET /api/state, a server is already running. A
rem new dev server could not bind port 3001, and launching the browser
rem would show the OLD code, so stop here and say so.
call :SERVER_READY
if not errorlevel 1 (
  echo The Actus demo instance is already running on port 3001.
  echo Open http://localhost:3001/erp in your browser.
  echo.
  pause
  exit /b 1
)
call :PORT_BUSY
if not errorlevel 1 (
  echo ERROR: Something else is already using port 3001, but it is not
  echo answering as Actus. Stop that program, then run start-demo.bat again.
  echo.
  pause
  exit /b 1
)

rem ---- Step 2: dependencies --------------------------------------------
if not exist node_modules (
  echo Installing dependencies. This can take a few minutes the first time.
  call npm install
  if errorlevel 1 (
    echo ERROR: npm install failed. See the lines above, fix the problem,
    echo then run start-demo.bat again.
    pause
    exit /b 1
  )
)

rem ---- Step 3: start the dev server in its own window ------------------
rem start gives the window a title so it can be found again. cmd /k keeps
rem the window open if the server stops, so its error stays visible.
rem PORT=3001 makes the dev server listen on port 3001 instead of the
rem default 3000, so this instance never collides with the personal
rem install.
echo Starting the Actus demo server from %CD% ...
start "Actus demo server" /d "%~dp0" cmd /k "set PORT=3001 && npm run dev"

rem ---- Step 4: wait until the server answers ---------------------------
set /a WAITED=0
:WAIT_LOOP
call :SERVER_READY
if not errorlevel 1 goto :SERVER_UP
if !WAITED! geq 90 (
  echo ERROR: The server did not answer at http://localhost:3001/api/state
  echo within 90 seconds.
  echo Look at the Actus demo server window for the error, fix it, then
  echo run start-demo.bat again.
  pause
  exit /b 1
)
timeout /t 2 /nobreak >nul
set /a WAITED+=2
goto :WAIT_LOOP

:SERVER_UP
echo Server is answering at http://localhost:3001/api/state.

rem ---- Step 5: open the demo instance in your browser ------------------
echo.
echo Opening http://localhost:3001/erp in your browser.
start "" "http://localhost:3001/erp"
echo Done. The browser should open showing the demo instance.
echo The server keeps running in its own window. To stop it, close
echo that window.
exit /b 0

rem ======================================================================
rem Subroutines. The main flow above always ends with exit /b, so
rem execution never falls through into these.
rem ======================================================================

:SERVER_READY
rem Returns errorlevel 0 when GET /api/state answers with a 2xx status,
rem errorlevel 1 otherwise. curl -f fails on any non-2xx status, so a
rem plain exit code is enough. PowerShell is the fallback for machines
rem without curl.
if "%CURL_OK%"=="1" (
  curl -s -f --max-time 3 http://127.0.0.1:3001/api/state -o nul 2>nul
  if not errorlevel 1 exit /b 0
  exit /b 1
)
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:3001/api/state' -UseBasicParsing -TimeoutSec 3; if (($r.StatusCode -ge 200) -and ($r.StatusCode -lt 300)) { exit 0 } else { exit 1 } } catch { exit 1 }"
if errorlevel 1 exit /b 1
exit /b 0

:PORT_BUSY
rem Returns errorlevel 0 when something is listening on TCP port 3001,
rem errorlevel 1 when the port is free. Used to tell a non-Actus program
rem apart from an Actus server that is already running.
powershell -NoProfile -Command "try { $c = New-Object System.Net.Sockets.TcpClient; $c.Connect('127.0.0.1', 3001); $c.Close(); exit 0 } catch { exit 1 }"
if errorlevel 1 exit /b 1
exit /b 0
