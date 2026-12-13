@echo off
setlocal
pushd "%~dp0.."
if errorlevel 1 exit /b 1
node scripts\request-headers-editor.mjs --open %*
set "headers_exit=%errorlevel%"
popd
exit /b %headers_exit%
