$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$gameDll = if ($env:GameDllPath) { $env:GameDllPath } elseif ($env:CS2_GAME_DIR) { Join-Path $env:CS2_GAME_DIR 'Cities2_Data\Managed\Game.dll' } else { throw 'Set CS2_GAME_DIR to the game installation directory or GameDllPath to Game.dll.' }

Write-Host "Project: $projectRoot"
Write-Host "Game.dll: $gameDll"

if (-not (Test-Path $gameDll)) {
    throw "Game.dll not found: $gameDll"
}

$msbuild = Get-Command msbuild.exe -ErrorAction SilentlyContinue
if (-not $msbuild) {
    [string[]]$candidates = @(
        'C:\Program Files\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe',
        'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\MSBuild.exe',
        'C:\Program Files\Microsoft Visual Studio\2022\Community\MSBuild\Current\Bin\MSBuild.exe',
        'C:\Program Files (x86)\Microsoft Visual Studio\2022\Community\MSBuild\Current\Bin\MSBuild.exe'
    ) | Where-Object { Test-Path $_ }
    if ($candidates.Count -gt 0) { $msbuild = Get-Item $candidates[0] }
}

if (-not $msbuild) {
    throw 'MSBuild not found. Install Visual Studio Build Tools 2022 with the .NET desktop build tools workload.'
}

Write-Host "MSBuild: $($msbuild.FullName)"
New-Item -ItemType Directory -Force "$projectRoot\artifacts\mod" | Out-Null
& $msbuild.FullName "$projectRoot\mod\SkylineDailyMod.csproj" /p:Configuration=Release /p:GameDllPath="$gameDll" /p:OutputPath="$projectRoot\artifacts\mod\"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host 'Mod build completed.'
