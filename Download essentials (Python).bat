@echo off
cd /d "%~dp0"
echo Essentials library: the full list (~1870 titles) of philosophy, history and literature.
echo Already-downloaded books are kept and skipped, so you can stop and resume any time.
echo.
set /p RESET="Reset (empty) the collection first? Type yes or press Enter to keep it: "
if /i "%RESET%"=="yes" (
  python download_essentials.py --reset --yes
) else (
  python download_essentials.py
)
echo.
pause
