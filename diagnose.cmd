@echo off
chcp 65001 >nul
setlocal
set "PROJECT_DIR=%~dp0"
cd /d "%PROJECT_DIR%"

echo ============================================================
echo  OCS DeepSeek 答题服务 - 连接问题诊断
echo ============================================================
echo.

set "NODE_EXE="
where node >nul 2>nul
if %errorlevel%==0 (
    set "NODE_EXE=node"
) else (
    for %%D in ("%ProgramFiles%\nodejs" "%ProgramFiles(x86)%\nodejs" "%LOCALAPPDATA%\Programs\nodejs") do (
        if not defined NODE_EXE if exist "%%~D\node.exe" set "NODE_EXE=%%~D\node.exe"
    )
)

if not defined NODE_EXE (
    echo [错误] 找不到 Node.js。请先安装 Node.js（https://nodejs.org/ 选 LTS 版本）。
    pause
    exit /b 1
)

"%NODE_EXE%" diagnose.js %*

echo.
pause
