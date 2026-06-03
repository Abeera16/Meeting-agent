@echo off
echo.
echo  Meeting ^> Action Pipeline  [Powered by Groq]
echo  ================================================
echo.

where node >nul 2>&1
if %errorlevel% neq 0 (
  echo  ERROR: Node.js is not installed.
  echo  Download from: https://nodejs.org
  pause
  exit /b 1
)

if not exist ".env" (
  echo  ERROR: .env file not found.
  echo  Make sure you are running this from inside the meeting-agent folder.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo  Installing dependencies ^(first run only^)...
  npm install
  echo.
)

if not exist ".env" (
  echo  WARNING: .env file not found.
  echo  Starting in offline heuristic mode.
  echo.
) else (
  echo  Reading API key from .env ...
)

echo  Starting server...
echo  Open http://localhost:3000 in your browser
echo  Press Ctrl+C to stop.
echo.

node server.js
pause
