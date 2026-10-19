@echo off
chcp 65001 >nul
setlocal
set "PROJECT_DIR=%~dp0"
cd /d "%PROJECT_DIR%"

echo ============================================================
echo  OCS DeepSeek 答题服务 - 自检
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

echo ------------------------------------------------------------
echo  第 1 步：离线自检（验证算法移植与核心逻辑，不联网）
echo ------------------------------------------------------------
"%NODE_EXE%" test.js
if errorlevel 1 (
    echo.
    echo [失败] 离线自检未通过，请把上面的输出发给开发者。
    pause
    exit /b 1
)

echo.
echo ------------------------------------------------------------
echo  第 2 步：端到端联调（启动测试服务并模拟 OCS 请求，不联网）
echo ------------------------------------------------------------
"%NODE_EXE%" selftest.js
if errorlevel 1 (
    echo.
    echo [失败] 联调未通过，请把上面的输出发给开发者。
    pause
    exit /b 1
)

echo.
echo ============================================================
echo  ✅ 两步自检全部通过
echo ============================================================
echo.
echo  下一步：
echo    1. 若还没填 Key：编辑 config.json 里的 api.apiKey
echo    2. 运行 verify-api.js 做真机验证（需要 Key）：
echo         node verify-api.js
echo    3. 运行 start.cmd 启动服务
echo    4. 运行 node gen-ocs-config.js 生成 OCS 题库配置
echo.
pause
