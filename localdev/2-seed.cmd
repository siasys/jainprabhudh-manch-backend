@echo off
cd /d "%~dp0"
echo This WIPES the LOCAL test database and refills it with test data.
call node22.cmd seed.js
pause
