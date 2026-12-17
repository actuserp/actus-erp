@echo off
rem ======================================================================
rem Actus ERP - start.bat
rem
rem Double-click this after dropping in a new Actus zip to run the new
rem code in the installed Actus ERP desktop app, with no rebuild:
rem
rem   1. Stops if port 3000 is already in use. If the desktop app (or an
rem      earlier server) is already running, a new server could not bind
rem      port 3000 and the app would show the OLD code.
rem   2. Installs dependencies if node_modules is missing.
rem   3. Starts the dev server (npm run dev) from this folder in its own
rem      window. The server runs with this folder as its working
rem      directory, because the database lives at data\actus.db here.
rem   4. Waits until the server answers GET /api/state (up to 90 seconds,
rem      the same timeout the desktop shell uses).
rem   5. Opens the installed Actus ERP desktop app. The app sees port
rem      3000 already answering and reuses this server, so its window
rem      shows the new code.
rem
rem If the desktop app is not installed, the server still starts and this
rem script opens http://localhost:3000/erp in your browser instead.
rem Running it from a terminal works the same way as double-clicking it.
rem ======================================================================

setlocal EnableDelayedExpansion
cd /d "%~dp0"

if not exist package.json (
  echo ERROR: package.json was not found in %CD%.
  echo This start.bat belongs in the Actus folder, next to package.json.
  echo Move it there and run it again.
  pause
  exit /b 1
)

rem ---- Node.js and npm must be on the PATH ------------------------------
where node >nul 2>&1
if errorlevel 1 (
  echo ERROR: Node.js was not found on this computer.
  echo Install Node.js LTS from https://nodejs.org, then run start.bat again.
  pause
  exit /b 1
)
where npm >nul 2>&1
if errorlevel 1 (
  echo ERROR: npm was not found, even though Node.js is installed.
  echo Reinstall Node.js LTS from https://nodejs.org, then run start.bat again.
  pause
  exit /b 1
)

rem ---- Health-check tool: curl when present, PowerShell otherwise -------
set "CURL_OK=0"
where curl >nul 2>&1
if not errorlevel 1 set "CURL_OK=1"

rem ---- Step 1: stop if port 3000 is already in use ----------------------
rem If anything answers GET /api/state, a server is already running. A
rem new dev server could not bind port 3000, and launching the desktop
rem app would show the OLD code, so stop here and say so.
call :SERVER_READY
if not errorlevel 1 (
  echo Actus is already running on port 3000.
  echo.
  echo If the Actus ERP desktop app is open, right-click its icon in the
  echo system tray and choose Quit, then run start.bat again.
  echo If you only started the server earlier with start.bat, that server
  echo is still running. Open http://localhost:3000/erp in your browser.
  echo.
  pause
  exit /b 1
)
call :PORT_BUSY
if not errorlevel 1 (
  echo ERROR: Something else is already using port 3000, but it is not
  echo answering as Actus. Stop that program, then run start.bat again.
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
    echo then run start.bat again.
    pause
    exit /b 1
  )
)

rem ---- Step 2b: local widget signing key ------------------------------
rem Generates ACTUS_WIDGET_SIGNING_SECRET into .env.local once when it
rem is missing, so health does not fail 1/6. Value is never printed.
node scripts\local-secret.mjs

rem Apply only pending, tracked schema migrations. Never reseed on startup.
call npm run db:migrate
if errorlevel 1 (
  echo ERROR: Database migration failed. Check the database target and connection above.
  pause
  exit /b 1
)

rem ---- Step 3: start the dev server in its own window ------------------
rem start gives the window a title so it can be found again. cmd /k keeps
rem the window open if the server stops, so its error stays visible.
echo Starting the Actus server from %CD% ...
start "Actus ERP server" /d "%~dp0" cmd /k npm run dev

rem ---- Step 4: wait until the server answers ---------------------------
set /a WAITED=0
:WAIT_LOOP
call :SERVER_READY
if not errorlevel 1 goto :SERVER_UP
if !WAITED! geq 90 (
  echo ERROR: The server did not answer at http://localhost:3000/api/state
  echo within 90 seconds.
  echo Look at the Actus ERP server window for the error, fix it, then
  echo run start.bat again.
  pause
  exit /b 1
)
timeout /t 2 /nobreak >nul
set /a WAITED+=2
goto :WAIT_LOOP

:SERVER_UP
echo Server is answering at http://localhost:3000/api/state.

rem ---- Step 5: find the installed Actus ERP desktop app ----------------
rem The installer is a per-user NSIS install (see src-tauri/tauri.conf.json:
rem productName "Actus ERP", installMode currentUser), so the program
rem normally lives under %LOCALAPPDATA%\Actus ERP. Check the other places
rem it could be, then the Start Menu shortcut.
set "ACTUS_EXE="
set "PF86=%ProgramFiles(x86)%"
for %%P in (
  "%LOCALAPPDATA%\Actus ERP\Actus ERP.exe"
  "%LOCALAPPDATA%\Programs\Actus ERP\Actus ERP.exe"
  "%ProgramFiles%\Actus ERP\Actus ERP.exe"
  "%PF86%\Actus ERP\Actus ERP.exe"
) do (
  if not defined ACTUS_EXE if exist %%P set "ACTUS_EXE=%%~P"
)
if not defined ACTUS_EXE call :RESOLVE_SHORTCUT "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Actus ERP\Actus ERP.lnk"
if not defined ACTUS_EXE call :RESOLVE_SHORTCUT "%ProgramData%\Microsoft\Windows\Start Menu\Programs\Actus ERP\Actus ERP.lnk"

if defined ACTUS_EXE if exist "!ACTUS_EXE!" (
  echo.
  echo Opening the Actus ERP desktop app ...
  start "" "!ACTUS_EXE!"
  echo Done. The Actus window should open showing the new code.
  echo The server keeps running in its own window. To stop it, close
  echo that window, or Quit Actus from the tray icon and then close it.
  exit /b 0
)

rem ---- Fallback: server only, no desktop app found ---------------------
echo.
echo NOTE: The installed Actus ERP desktop app was not found, so the
echo desktop window was not opened. The server is still running with
echo the new code.
echo Opening http://localhost:3000/erp in your browser instead.
start "" "http://localhost:3000/erp"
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
  curl -s -f --max-time 3 http://127.0.0.1:3000/api/state -o nul 2>nul
  if not errorlevel 1 exit /b 0
  exit /b 1
)
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:3000/api/state' -UseBasicParsing -TimeoutSec 3; if (($r.StatusCode -ge 200) -and ($r.StatusCode -lt 300)) { exit 0 } else { exit 1 } } catch { exit 1 }"
if errorlevel 1 exit /b 1
exit /b 0

:PORT_BUSY
rem Returns errorlevel 0 when something is listening on TCP port 3000,
rem errorlevel 1 when the port is free. Used to tell a non-Actus program
rem apart from an Actus server that is already running.
powershell -NoProfile -Command "try { $c = New-Object System.Net.Sockets.TcpClient; $c.Connect('127.0.0.1', 3000); $c.Close(); exit 0 } catch { exit 1 }"
if errorlevel 1 exit /b 1
exit /b 0

:RESOLVE_SHORTCUT
rem %1 is the full path to a Start Menu shortcut (.lnk). Reads the program
rem it points to into ACTUS_EXE. Leaves ACTUS_EXE alone when the shortcut
rem is missing or has no target.
if not exist "%~1" goto :EOF
set "ACTUS_TARGET_FILE=%TEMP%\actus-exe-path.txt"
if exist "%ACTUS_TARGET_FILE%" del "%ACTUS_TARGET_FILE%"
powershell -NoProfile -Command "$s = (New-Object -ComObject WScript.Shell).CreateShortcut('%~1'); if ($s.TargetPath) { Set-Content -Path '%ACTUS_TARGET_FILE%' -Value $s.TargetPath }"
if not exist "%ACTUS_TARGET_FILE%" goto :EOF
set /p ACTUS_EXE=<"%ACTUS_TARGET_FILE%"
del "%ACTUS_TARGET_FILE%"
goto :EOF
