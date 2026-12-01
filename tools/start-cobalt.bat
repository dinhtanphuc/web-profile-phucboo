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
if errorlevel 1 goto NO_NODE
where git >nul 2>nul
if errorlevel 1 goto NO_GIT

rem --- Kiem tra phien ban Node.js: cobalt can Node.js 22 hoac 24 ---
for /f "tokens=1 delims=." %%v in ('node -v') do set "NODEV=%%v"
set "NODEV=%NODEV:v=%"
echo Node.js dang dung: v%NODEV%
if "%NODEV%"=="22" goto NODE_OK
if "%NODEV%"=="24" goto NODE_OK
goto BAD_NODE
:NODE_OK

where pnpm >nul 2>nul
if errorlevel 1 (
  echo Dang cai pnpm...
  call npm install -g pnpm
)
where pnpm >nul 2>nul
if errorlevel 1 goto NO_PNPM

if exist "%DIR%\api\package.json" goto HAVE_SRC
echo Lan dau: dang tai cobalt ve %DIR% ...
git clone --depth 1 https://github.com/imputnet/cobalt "%DIR%"
if errorlevel 1 goto CLONE_FAIL
:HAVE_SRC

rem --- Tu cap nhat cobalt moi lan chay: YouTube doi cach chan lien tuc, ban cu de bi loi file 0 B ---
echo Dang kiem tra ban cap nhat cobalt...
set "OLDHEAD="
set "NEWHEAD="
for /f %%h in ('git -C "%DIR%" rev-parse HEAD 2^>nul') do set "OLDHEAD=%%h"
git -C "%DIR%" fetch --depth 1 origin >nul 2>nul
if errorlevel 1 goto UPDATE_SKIP
git -C "%DIR%" reset --hard FETCH_HEAD >nul 2>nul
for /f %%h in ('git -C "%DIR%" rev-parse HEAD 2^>nul') do set "NEWHEAD=%%h"
if "%OLDHEAD%"=="%NEWHEAD%" goto UPDATE_SAME
echo Da cap nhat cobalt len ban moi nhat, se cai lai thu vien.
del /q "%DIR%\api\.installed-node*" >nul 2>nul
goto UPDATE_DONE
:UPDATE_SAME
echo cobalt dang la ban moi nhat.
goto UPDATE_DONE
:UPDATE_SKIP
echo Khong kiem tra duoc ban moi - mat mang? Van chay ban dang co.
:UPDATE_DONE

cd /d "%DIR%\api"
rem --- Cai thu vien (cai lai neu lan truoc loi hoac vua doi phien ban Node.js) ---
if exist ".installed-node%NODEV%" goto INSTALLED
echo Dang cai thu vien, mat 1-3 phut...
if exist "%DIR%\node_modules" rmdir /s /q "%DIR%\node_modules"
if exist "%DIR%\api\node_modules" rmdir /s /q "%DIR%\api\node_modules"
del /q ".installed-node*" >nul 2>nul
call pnpm install
if errorlevel 1 goto INSTALL_FAIL
echo ok> ".installed-node%NODEV%"
:INSTALLED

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
exit /b 0

:NO_NODE
echo [!] Chua co Node.js. Cai Node.js 24 (file .msi x64) tai trang vua mo, roi chay lai file nay.
start https://nodejs.org/dist/latest-v24.x/
pause & exit /b 1

:NO_GIT
echo [!] Chua co Git. Cai tai trang vua mo, roi chay lai file nay.
start https://git-scm.com/download/win
pause & exit /b 1

:BAD_NODE
echo.
echo [!] cobalt chi chay voi Node.js 22 hoac 24, may ban dang co v%NODEV%.
echo     1. Windows + I ^> Apps ^> Installed apps ^> Node.js ^> Uninstall
echo     2. Tai file node-v24.x.x-x64.msi o trang vua mo, cai dat
echo     3. Mo lai file nay (tu dong cai lai thu vien)
start https://nodejs.org/dist/latest-v24.x/
pause & exit /b 1

:NO_PNPM
echo [!] Khong cai duoc pnpm. Mo cmd moi va chay: npm install -g pnpm
pause & exit /b 1

:CLONE_FAIL
echo [!] Khong tai duoc cobalt tu GitHub. Kiem tra mang (VPN cong ty co the chan).
pause & exit /b 1

:INSTALL_FAIL
echo.
echo [!] Cai thu vien loi. Chup man hinh cua so nay gui cho Claude.
pause & exit /b 1
