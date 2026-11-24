@echo off
REM Keeps the WhatsApp sender running on a Windows computer: restarts it if it stops.
REM Double-click this file, or run start.bat in a Command Prompt in this folder.
cd /d "%~dp0"
:loop
node index.js
echo Sender stopped. Restarting in 10 s... (close this window to quit)
timeout /t 10 /nobreak >nul
goto loop
