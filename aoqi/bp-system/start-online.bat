@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动跨网 BP 服务，请保持此窗口开启...
node server\online.js
pause
