@echo off
chcp 65001 >nul
cd /d "%~dp0"
title OmniGate 一键接入 WorkBuddy

echo ============================================
echo   OmniGate 一键接入 WorkBuddy
echo   做的事：拉起网关 -^> 取统一 Key -^> 写进 WorkBuddy
echo ============================================
echo.

node scripts\oneclick.mjs --client workbuddy %*

if errorlevel 1 (
  echo.
  echo [!] 没有完全成功，把上面的报错发给我。
  echo.
  pause
  exit /b 1
)

echo.
echo 完成。打开 WorkBuddy，模型列表里会多一个「OmniGate 自动（免费池优先）」。
echo.
pause
