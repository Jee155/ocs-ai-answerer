@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
set "PROJECT_DIR=%~dp0"
cd /d "%PROJECT_DIR%"

echo ============================================================
echo  OCS ^<-^> DeepSeek 本地中转服务 启动器
echo ============================================================
echo.

rem ---------- 1. 检查 config.json ----------
if not exist "config.json" (
    if exist "config.example.json" (
        echo [初始化] 未找到 config.json，正在从模板复制...
        copy /y "config.example.json" "config.json" >nul
        echo.
        echo ============================================================
        echo  ！请先填写 API Key ！
        echo ============================================================
        echo  已为你生成 config.json。
        echo  请用记事本打开它，把这一行：
        echo      "apiKey": "在这里填入你的 DeepSeek API Key",
        echo  改成你的真实 Key，例如：
        echo      "apiKey": "sk-你的真实key",
        echo.
        echo  保存后重新运行本脚本即可。
        echo ============================================================
        echo.
        start "" notepad.exe "config.json"
        pause
        exit /b 0
    ) else (
        echo [错误] 既没有 config.json 也没有 config.example.json，项目文件不完整。
        pause
        exit /b 1
    )
)

rem ---------- 2. 定位 node.exe ----------
set "NODE_EXE="
where node >nul 2>nul
if %errorlevel%==0 (
    set "NODE_EXE=node"
) else (
    rem 兜底：扫描常见安装位置（不写死个人路径）
    for %%D in ("%ProgramFiles%\nodejs" "%ProgramFiles(x86)%\nodejs" "%LOCALAPPDATA%\Programs\nodejs") do (
        if not defined NODE_EXE if exist "%%~D\node.exe" set "NODE_EXE=%%~D\node.exe"
    )
)

if not defined NODE_EXE (
    echo [错误] 找不到 Node.js。
    echo        请先安装 Node.js（https://nodejs.org/ 选 LTS 版本），安装时保持默认选项。
    echo        安装完成后重新打开本窗口再运行。
    pause
    exit /b 1
)

echo [信息] 使用 Node: !NODE_EXE!
echo [信息] 工作目录: %PROJECT_DIR%
echo.
echo 提示：服务会一直运行，请保持本窗口开启。
echo       要停止服务，按 Ctrl + C 或直接关闭本窗口。
echo.

rem ---------- 3. 启动服务 ----------
"!NODE_EXE!" server.js %*

echo.
echo [服务已退出]
pause
