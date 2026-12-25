@echo off
rem Lets the emulator / USB phone reach this PC as "localhost".
rem Run again after every reconnect or emulator restart.
adb reverse tcp:4000 tcp:4000
adb reverse tcp:4001 tcp:4001
adb reverse tcp:8081 tcp:8081
adb reverse --list
