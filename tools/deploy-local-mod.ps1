param([string]$Destination = "$env:USERPROFILE\AppData\LocalLow\Colossal Order\Cities Skylines II\.cache\Mods\local\SkylineDailyMod")
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $root 'artifacts\mod\SkylineDailyMod.dll'
if (-not (Test-Path -LiteralPath $source)) { throw 'Build the mod first.' }
if (Get-Process Cities2 -ErrorAction SilentlyContinue) { throw 'Close Cities: Skylines II before replacing the loaded mod.' }
$version = [Reflection.AssemblyName]::GetAssemblyName($source).Version

$Destination = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
$modDirectory = [IO.DirectoryInfo]::new($Destination)
$archiveParent = $modDirectory.Parent
if ($null -eq $archiveParent) { throw 'Choose an installation folder below the drive root.' }
# The game scans subdirectories of Mods, including folders used for backups.
for ($folder = $modDirectory; $null -ne $folder.Parent; $folder = $folder.Parent) {
  if ($folder.Name -eq 'Mods') { $archiveParent = $folder.Parent }
}
$recycleName = [string][char]0x56de + [char]0x6536 + [char]0x7ad9
$archive = Join-Path (Join-Path $archiveParent.FullName $recycleName) $modDirectory.Name
$legacy = Join-Path $Destination $recycleName
$target = Join-Path $Destination 'SkylineDailyMod.dll'
if (Test-Path -LiteralPath $target -PathType Container) { throw "Expected a DLL file at $target" }
$stamp = '{0}-{1}' -f (Get-Date -Format 'yyyyMMdd-HHmmss-fff'), $PID
New-Item -ItemType Directory -Force -Path $Destination, $archive | Out-Null
if (Test-Path -LiteralPath $legacy -PathType Container) {
  $legacyItems = @(Get-ChildItem -LiteralPath $legacy -Force)
  if ($legacyItems.Count -gt 0) {
    $legacyArchive = Join-Path $archive "legacy-$stamp"
    New-Item -ItemType Directory -Path $legacyArchive | Out-Null
    foreach ($item in $legacyItems) {
      Move-Item -LiteralPath $item.FullName -Destination $legacyArchive
    }
    Write-Output "Migrated backups to $legacyArchive"
  }
}

$staged = Join-Path $archive "SkylineDailyMod-$stamp.pending"
$backup = $null
Copy-Item -LiteralPath $source -Destination $staged
if (Test-Path -LiteralPath $target -PathType Leaf) {
  $backup = Join-Path $archive "SkylineDailyMod-$stamp.dll"
  Move-Item -LiteralPath $target -Destination $backup
  Write-Output "Archived previous DLL to $backup"
}
try {
  Move-Item -LiteralPath $staged -Destination $target
} catch {
  if ($backup -and -not (Test-Path -LiteralPath $target)) {
    Move-Item -LiteralPath $backup -Destination $target
  }
  throw
}
Write-Output "Installed: $target"
Write-Output "Version: $version"
