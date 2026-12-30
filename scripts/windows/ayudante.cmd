@echo off
setlocal
title WhiteShadow
set "DEST=%USERPROFILE%\whiteshadow-clipper"
set "SALIDA=%USERPROFILE%\Videos\WhiteShadow\automaticos"
set "LOG=%USERPROFILE%\Videos\WhiteShadow\registro-ayudante.txt"
set "WHISPER_PYTHON=%DEST%\.venv\Scripts\python.exe"
set "PYTHONUTF8=1"
echo WhiteShadow trabaja aqui. Deja esta ventana minimizada.
echo Si la cierras, se detiene hasta que reinicies la PC o abras ACTIVAR-WHITESHADOW.
if not exist "%SALIDA%" mkdir "%SALIDA%"
call :rutas

:otra
echo === %DATE% %TIME% === > "%LOG%"
cd /d "%DEST%"
set "ANTES="
set "AHORA="
for /f %%H in ('git rev-parse HEAD:package-lock.json 2^>nul') do set "ANTES=%%H"
git fetch -q origin main >> "%LOG%" 2>&1 && git checkout -q --detach origin/main >> "%LOG%" 2>&1
for /f %%H in ('git rev-parse HEAD:package-lock.json 2^>nul') do set "AHORA=%%H"
if not "%ANTES%"=="%AHORA%" call npm ci --no-audit --no-fund >> "%LOG%" 2>&1
node node_modules\tsx\dist\cli.mjs --env-file-if-exists=.env.local scripts\ayudante.ts --videos "%USERPROFILE%\Videos" --out "%SALIDA%" >> "%LOG%" 2>&1
if errorlevel 3 if not errorlevel 4 exit /b 0
timeout /t 60 /nobreak >nul
goto :otra

:rutas
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('Path','Machine')+';'+[Environment]::GetEnvironmentVariable('Path','User')"`) do set "PATH=%%P"
set "PATH=%PATH%;%LOCALAPPDATA%\Microsoft\WinGet\Links;%ProgramFiles%\nodejs;%ProgramFiles%\Git\cmd"
for /d %%D in ("%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg_*") do for /d %%E in ("%%D\ffmpeg-*") do call :agrega "%%E\bin"
exit /b 0

:agrega
set "PATH=%~1;%PATH%"
exit /b 0
