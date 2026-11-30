@echo off
chcp 65001 >nul
title cobalt - tai YouTube cho Phucboo Agents
setlocal
set "DIR=%USERPROFILE%\cobalt"

echo ============================================================
echo   cobalt - may chu tai YouTube chay tren may tinh cua ban
echo   Giu cua so nay MO trong luc tai video YouTube tren website.
echo ============================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [!] Chua co Node.js.
  echo     Tai ban LTS tai https://nodejs.org , cai xong mo lai file nay.
  start https://nodejs.org/en/download
  pause & exit /b 1
)
where git >nul 2>nul
if errorlevel 1 (
  echo [!] Chua co Git.
  echo     Tai tai https://git-scm.com/download/win , cai xong mo lai file nay.
  start https://git-scm.com/download/win
  pause & exit /b 1
)
where pnpm >nul 2>nul
if errorlevel 1 (
  echo Dang cai pnpm...
  call npm install -g pnpm
  if errorlevel 1 ( echo [!] Khong cai duoc pnpm. & pause & exit /b 1 )
)

if not exist "%DIR%\api\package.json" (
  echo Lan dau: dang tai cobalt ve %DIR% ...
  git clone --depth 1 https://github.com/imputnet/cobalt "%DIR%"
  if errorlevel 1 ( echo [!] Khong tai duoc cobalt. Kiem tra mang. & pause & exit /b 1 )
)

cd /d "%DIR%\api"
if not exist node_modules (
  echo Lan dau: dang cai thu vien, mat 1-3 phut...
  call pnpm install
  if errorlevel 1 ( echo [!] Cai thu vien loi. & pause & exit /b 1 )
)

rem Chi nghe tren may nay (127.0.0.1), may khac trong mang khong goi duoc
> .env echo API_URL=http://localhost:9000/
>> .env echo API_LISTEN_ADDRESS=127.0.0.1
>> .env echo API_PORT=9000

echo.
echo Dang chay cobalt tai http://localhost:9000
echo Thay dong "cobalt API" ben duoi la xong. Mo website va tai YouTube.
echo Dong cua so nay = tat cobalt.
echo.
call pnpm start
pause
