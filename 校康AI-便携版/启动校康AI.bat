@echo off
chcp 65001 >nul
title 校康 AI - 校园健康助手
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [!] 没有检测到 Node.js
  echo.
  echo   请先安装 Node.js 18 或更高版本： https://nodejs.org
  echo   安装完成后重新双击本文件即可。
  echo.
  pause
  exit /b 1
)

echo.
echo   正在启动 校康 AI ...
node server.mjs
pause
