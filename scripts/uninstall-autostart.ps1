$ErrorActionPreference = "Stop"
$startup = [Environment]::GetFolderPath("Startup")
foreach ($name in @("OmniGate Watchdog.vbs", "OmniGate Watchdog.lnk")) {
  $p = Join-Path $startup $name
  if (Test-Path $p) { Remove-Item $p -Force; Write-Output ("removed: " + $p) } else { Write-Output ("not installed: " + $p) }
}