@echo off
setlocal
chcp 65001 >nul
py -3 -X utf8 "%~dp0本机服务.py" --open
if errorlevel 1 (
    echo 如未安装 Python，请安装 Python 3 和 Windows Python 启动器。
    pause
)
