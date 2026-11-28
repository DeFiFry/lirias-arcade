@echo off
rem Moonlight lists only Liria's Arcade, and exiting the arcade ends the stream.
rem Asks Windows for permission (Sunshine's settings live in Program Files).
powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-NoExit','-File','\"%~dp0set-sunshine-apps.ps1\"'"
