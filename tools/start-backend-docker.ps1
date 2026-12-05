$ErrorActionPreference = 'Stop'
docker compose up -d --build
if ($LASTEXITCODE -ne 0) { throw 'Docker Compose failed. Ensure Docker Desktop is running.' }
Invoke-WebRequest -UseBasicParsing http://127.0.0.1:3210/api/health | Select-Object StatusCode, Content
