@echo off
cd /d "%~dp0"
title Jaintva LOCAL backend (port 4000)
call node22.cmd start-backend.js
