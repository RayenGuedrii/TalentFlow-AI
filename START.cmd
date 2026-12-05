@echo off
setlocal
title TALENTFLOW AI
cd /d "%~dp0"

echo.
echo  ===========================================
echo    TALENTFLOW AI - avvio
echo  ===========================================

REM ---------------------------------------------------------------- Node.js
where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo  [X] Node.js non trovato.
  echo      Installalo da https://nodejs.org ^(versione 20 o superiore^),
  echo      poi riapri questa finestra.
  echo.
  pause
  exit /b 1
)
for /f "delims=" %%v in ('node -v') do set NODEV=%%v
echo  [OK] Node.js %NODEV%

REM ------------------------------------------------------------ dependencies
if not exist "node_modules\express\package.json" (
  echo.
  echo  [..] Installazione dipendenze ^(qualche minuto, solo la prima volta^)
  call npm install
  if errorlevel 1 (
    echo.
    echo  [X] npm install non riuscito. Leggi l'errore qui sopra.
    echo.
    pause
    exit /b 1
  )
) else (
  echo  [OK] Dipendenze presenti
)

REM ------------------------------------------------------------------- .env
call node scripts/bootstrap.js
if errorlevel 2 (
  echo  [X] Manca DB_PASSWORD in .env. Compilalo e riavvia.
  echo.
  start "" notepad "%~dp0.env"
  pause
  exit /b 1
)
if errorlevel 1 (
  echo  [X] Preparazione ambiente non riuscita.
  echo.
  pause
  exit /b 1
)

REM ----------------------------------------------------------------- schema
echo  [..] Verifica database
call node scripts/setup-db.js
if errorlevel 1 (
  echo.
  echo  [X] Database non raggiungibile o schema non creato.
  echo      Controlla DB_SERVER, DB_NAME, DB_USER, DB_PASSWORD in .env
  echo      e che SQL Server sia avviato con TCP/IP abilitato.
  echo.
  pause
  exit /b 1
)

REM ------------------------------------------------------------------ admin
call node scripts/ensure-admin.js
if errorlevel 1 (
  echo  [X] Account amministratore non creato. Correggi .env e riavvia.
  echo.
  pause
  exit /b 1
)

REM ------------------------------------------------------------------ server
REM Read PORT from .env, defaulting to 8000.
set PORT=8000
for /f "usebackq tokens=1,* delims==" %%a in ("%~dp0.env") do (
  if /i "%%a"=="PORT" set PORT=%%b
)
set PORT=%PORT: =%

echo.
echo  ===========================================
echo    http://localhost:%PORT%
echo    Chiudi questa finestra per fermare tutto.
echo  ===========================================
echo.

REM Give the listener a moment before the browser knocks.
start "" /b cmd /c "timeout /t 4 /nobreak >nul & start "" http://localhost:%PORT%"

call npm start

echo.
echo  Server terminato.
pause
