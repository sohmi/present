@echo off
set "IP="
for /f %%i in ('powershell -NoProfile -Command "(Get-NetIPAddress -InterfaceAlias Wi-Fi -AddressFamily IPv4).IPAddress"') do set "IP=%%i"
if not defined IP (
  echo Could not find a Wi-Fi address. Is Wi-Fi connected?
  pause
  exit /b 1
)
if not exist "%~dp0.env" (
  echo .env not found. Put this file in the interactive-experience-platform folder.
  pause
  exit /b 1
)
powershell -NoProfile -Command "(Get-Content '%~dp0.env') -replace '(?<=http://)(?!127\.)\d+\.\d+\.\d+\.\d+(?=:8000)', '%IP%' | Set-Content '%~dp0.env'"
echo.
echo   Open this address:  http://%IP%:8000
echo.
start "" /min powershell -NoProfile -Command "Start-Sleep 5; Start-Process 'http://%IP%:8000'"
cd /d "%~dp0backend"
.venv\Scripts\python.exe scripts\backup_db.py
.venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1
pause
