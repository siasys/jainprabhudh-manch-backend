@echo off
rem The backend needs Node 22 (Node 26 breaks the login token library).
set "NODE22=%LOCALAPPDATA%\Author Software\nvm\installs\v22.4.1\node.exe"
if not exist "%NODE22%" (
  echo Node 22 not found at "%NODE22%". Install it with: nvm install 22
  exit /b 1
)
"%NODE22%" %*
