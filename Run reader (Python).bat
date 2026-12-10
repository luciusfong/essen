@echo off
cd /d "%~dp0"
title Essentials reader
echo Starting the Essentials reader. Keep this window open while reading.
echo To read on your phone over Wi-Fi, run:  python reader_server.py --lan
python reader_server.py
pause
