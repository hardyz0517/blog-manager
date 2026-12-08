@echo off
setlocal
pushd "%~dp0"
powershell.exe -NoLogo -NoProfile -Command "$guid='{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'; $paths=@(('HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\'+$guid),('HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\'+$guid),('HKCU:\Software\Microsoft\EdgeUpdate\Clients\'+$guid)); $ok=$false; foreach($path in $paths){$v=(Get-ItemProperty -LiteralPath $path -ErrorAction SilentlyContinue).pv; if ($v -and $v -ne '0.0.0.0') {$ok=$true}}; if ($env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER -and (Test-Path -LiteralPath (Join-Path $env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER 'msedgewebview2.exe'))) {$ok=$true}; if ($ok) { Start-Process -FilePath (Join-Path (Get-Location) 'BlogManager.exe'); exit 0 }; Write-Host 'Microsoft Edge WebView2 Runtime is required.'; $choice=Read-Host 'Open the official Microsoft WebView2 download page? [Y/N]'; if ($choice -match '^[Yy]$') { Start-Process 'https://developer.microsoft.com/microsoft-edge/webview2/#download' }; exit 1"
popd
endlocal
