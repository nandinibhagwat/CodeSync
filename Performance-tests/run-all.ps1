# run-all.ps1: Runs all three benchmark suites in order
$ErrorActionPreference = "Stop"

Set-Location -Path $PSScriptRoot

if (-not $env:BASE_URL) {
    $env:BASE_URL = "http://localhost:4000"
}

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "Starting Full Benchmark Suite (CodeCollab)" -ForegroundColor Cyan
Write-Host "Target BASE_URL: $env:BASE_URL (Local Development Mode)" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

Write-Host "`n[1/3] Running CRDT Convergence Benchmark..." -ForegroundColor Yellow
node convergence.js
if ($LASTEXITCODE -ne 0) {
    Write-Error "convergence.js failed with exit code $LASTEXITCODE"
    exit $LASTEXITCODE
}

Write-Host "`n[2/3] Running Sync Latency Benchmark..." -ForegroundColor Yellow
node sync-latency.js
if ($LASTEXITCODE -ne 0) {
    Write-Error "sync-latency.js failed with exit code $LASTEXITCODE"
    exit $LASTEXITCODE
}

Write-Host "`n[3/3] Running Authenticated API Load Benchmark..." -ForegroundColor Yellow
node api-load.js
if ($LASTEXITCODE -ne 0) {
    Write-Error "api-load.js failed with exit code $LASTEXITCODE"
    exit $LASTEXITCODE
}

Write-Host "`n==========================================================" -ForegroundColor Green
Write-Host "ALL BENCHMARKS COMPLETED SUCCESSFULLY!" -ForegroundColor Green
Write-Host "Results stored under Performance-tests\results\:" -ForegroundColor Green
Get-ChildItem -Path ".\results\*.json" | Sort-Object LastWriteTime -Descending | Select-Object -First 10 Name, Length, LastWriteTime | Format-Table -AutoSize
Write-Host "==========================================================" -ForegroundColor Green
