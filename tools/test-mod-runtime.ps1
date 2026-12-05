$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$compiler = 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\Roslyn\csc.exe'
$output = Join-Path $root 'artifacts\tests'
New-Item -ItemType Directory -Force $output | Out-Null
$managed = if ($env:GameDllPath) { Split-Path -Parent $env:GameDllPath } elseif ($env:CS2_GAME_DIR) { Join-Path $env:CS2_GAME_DIR 'Cities2_Data\Managed' } else { throw 'Set CS2_GAME_DIR to the game installation directory or GameDllPath to Game.dll.' }
$sources = @(
    'tests\RuntimeTests.cs', 'tests\RuntimeRobustnessTests.cs', 'src\ModInfo.cs',
    'src\Models\CaptureEnvelope.cs', 'src\Runtime\GameTimeScheduler.cs', 'src\Runtime\ReadWorkQueue.cs',
    'src\Runtime\HouseholdSampling.cs', 'src\Runtime\RuntimeStats.cs', 'src\Runtime\ScanAdmission.cs', 'src\Runtime\ChirpDiscovery.cs',
    'src\Infrastructure\CollectorClient.cs', 'src\Infrastructure\PostResult.cs', 'src\Infrastructure\GzipJson.cs'
    'src\Models\FlatGeometry.cs', 'src\Infrastructure\JsonSize.cs', 'src\Runtime\SliceBudget.cs', 'src\Runtime\CapturePage.cs', 'tests\Phase5Tests.cs'
    'src\Runtime\RoadScanProbe.cs', 'src\Models\TenancyRecord.cs'
) | ForEach-Object { Join-Path "$root\mod" $_ }
Copy-Item (Join-Path $managed 'Newtonsoft.Json.dll') (Join-Path $output 'Newtonsoft.Json.dll') -Force
$facade = 'C:\Program Files (x86)\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.8\Facades\netstandard.dll'
& $compiler /nologo /target:exe /langversion:7.3 /reference:System.Net.Http.dll "/reference:$facade" "/reference:$managed\Newtonsoft.Json.dll" "/out:$output\RuntimeTests.exe" @sources
if ($LASTEXITCODE -ne 0) { throw 'Runtime tests did not compile' }
& "$output\RuntimeTests.exe"
if ($LASTEXITCODE -ne 0) { throw 'Runtime tests failed' }
