# Builds the debug APK (local test server version) with Node 22.
# Output: Frontend\android\app\build\outputs\apk\debug\app-debug.apk
$node22 = Join-Path $env:LOCALAPPDATA 'Author Software\nvm\installs\v22.4.1'
$env:PATH = "$node22;$env:PATH"
Set-Location (Join-Path $PSScriptRoot '..\..\Frontend\android')
Write-Host "Node: $(node -v)"
.\gradlew.bat assembleDebug
if ($LASTEXITCODE -eq 0) {
  Write-Host "BUILD OK: $(Resolve-Path .\app\build\outputs\apk\debug\app-debug.apk)"
} else {
  Write-Host "BUILD FAILED (exit $LASTEXITCODE)"
}
