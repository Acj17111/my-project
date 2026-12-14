@echo off
chcp 65001 >nul
setlocal

REM ============================================================
REM  室内家装工程项目智能管理平台 · 本地文件模式启动（30 组）
REM
REM  为什么用这个脚本：
REM    config/cloud.json 里 enabled=true，直接 node server/index.js
REM    会连云端（云端仍是 90 组旧数据）。本脚本以 OPS_STORE=file
REM    强制走本地 data/store.json（30 组 / 67 账号 / 270 档案）。
REM
REM  不修改 config/cloud.json，随时可切回云端：
REM    - 本脚本           → 本地 30 组（file 模式）
REM    - node server/index.js → 云端数据（cloud 模式，当前仍 90 组）
REM
REM  用法：双击本文件，或在本目录执行 start-local-30.bat
REM
REM  提示文案里的口令与 shared/seed.js:147-148 同源（经 shared/demo_credentials.mjs
REM  统一入口）。.bat 无法 import ESM，故此处的 echo 文案仍需手写 —— 改口令时
REM  请同步改这两行，唯一权威值以 shared/seed.js 为准。
REM ============================================================

set OPS_STORE=file
set PORT=4174

echo.
echo ============================================================
echo   家装工程云 · 本地文件模式（30 组）
echo ------------------------------------------------------------
echo   数据模式 : file（读 data/store.json，不连云端）
echo   预期规模 : 30 项目组 / 67 账号 / 270 档案
echo   访问地址 : http://127.0.0.1:4174
echo   管理员   : admin / Admin@12345
echo   业务账号 : 如 own001 / Demo@12345
echo ------------------------------------------------------------
echo   关闭本窗口即停止服务（Ctrl+C 亦可）
echo ============================================================
echo.

node server/index.js

if errorlevel 1 (
  echo.
  echo [错误] 启动失败，请检查 Node 是否已安装、4174 端口是否被占用。
  pause
)

endlocal
