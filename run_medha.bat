@echo off
rem MEDHA launcher - always runs the app with the project's venv Python,
rem so ai-edge-litert (the real X-ray model runtime) is available.
cd /d "%~dp0"

if not exist "venv\Scripts\python.exe" (
    echo [MEDHA] First run: creating virtual environment...
    python -m venv venv
    venv\Scripts\python.exe -m pip install -r requirements.txt
    venv\Scripts\python.exe -m pip install ai-edge-litert
)

echo [MEDHA] Starting on http://127.0.0.1:5000  (Ctrl+C to stop)
venv\Scripts\python.exe app.py
pause
