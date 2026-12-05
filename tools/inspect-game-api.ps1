param([string[]]$Types = @('Game.Citizens.Citizen','Game.Citizens.Household','Game.Citizens.Worker','Game.UI.NameSystem+Name','Game.UI.InGame.ChirperUISystem','Game.Prefabs.StatisticsData','Game.Prefabs.StatisticParameterData','Game.Simulation.CityStatisticsSystem'))
$ErrorActionPreference = 'Stop'
$managed = if ($env:GameDllPath) { Split-Path -Parent $env:GameDllPath } elseif ($env:CS2_GAME_DIR) { Join-Path $env:CS2_GAME_DIR 'Cities2_Data\Managed' } else { throw 'Set CS2_GAME_DIR to the game installation directory or GameDllPath to Game.dll.' }
[void][Reflection.Assembly]::LoadFrom((Join-Path $managed 'Colossal.Mono.Cecil.dll'))
$resolver = New-Object Colossal.Mono.Cecil.DefaultAssemblyResolver
$resolver.AddSearchDirectory($managed)
$parameters = New-Object Colossal.Mono.Cecil.ReaderParameters
$parameters.AssemblyResolver = $resolver
$assembly = [Colossal.Mono.Cecil.AssemblyDefinition]::ReadAssembly((Join-Path $managed 'Game.dll'), $parameters)
foreach ($typeName in $Types) {
  $outer = ($typeName -split '\+')[0]
  $type = $assembly.MainModule.Types | Where-Object FullName -eq $outer | Select-Object -First 1
  if ($typeName.Contains('+') -and $type) { $type = $type.NestedTypes | Where-Object Name -eq ($typeName -split '\+')[1] | Select-Object -First 1 }
  if (-not $type) { Write-Output "MISSING $typeName"; continue }
  Write-Output "TYPE $($type.FullName)"
  Write-Output " BASE $($type.BaseType.FullName)"
  $type.Fields | ForEach-Object { Write-Output " FIELD $($_.FieldType.FullName) $($_.Name)" }
  $type.Methods | Where-Object { $_.IsPublic -or $_.Name -match 'Chirp|Message|Text|Format|Name|Address|Statistic' } | ForEach-Object {
    Write-Output " METHOD $($_.FullName)"
    if ($_.Name -match 'BindChirp|GetChirp|GetMessage|GetText|GetStatisticArray|GetStatisticValueLong|GetName|GetRenderedLabelName|BindFormattedName|LateInitialize|GetCellCenter') {
      $_.Body.Instructions | ForEach-Object { Write-Output "  $_" }
    }
  }
}
