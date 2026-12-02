$ErrorActionPreference='Continue'
$repo = Split-Path $PSScriptRoot -Parent
$target = Join-Path $repo '.tmp\installer-test'
$setup = Join-Path $repo 'dist\OmniGate-Setup-0.2.0.exe'
if (Test-Path $target) { Remove-Item $target -Recurse -Force }
$trace = Join-Path $env:TEMP 'omnigate-setup-trace.log'
if (Test-Path $trace) { Remove-Item $trace -Force }

Write-Output '=== 1. silent install to custom dir ==='
$p = Start-Process -FilePath $setup -ArgumentList ('--silent','--dir=' + $target) -Wait -PassThru
Write-Output ('setup exit=' + $p.ExitCode)
Write-Output ('OmniGate.exe: ' + (Test-Path (Join-Path $target 'OmniGate.exe')))
Write-Output ('uninstall.exe: ' + (Test-Path (Join-Path $target 'uninstall.exe')))
Write-Output ('app/server.mjs: ' + (Test-Path (Join-Path $target 'app\src\server.mjs')))
Write-Output ('app/runtime/node.exe: ' + (Test-Path (Join-Path $target 'app\runtime\node.exe')))
Write-Output ('file count: ' + (Get-ChildItem $target -Recurse -File | Measure-Object).Count)
$w = Join-Path $target 'install-warnings.log'
if (Test-Path $w) { Write-Output '--- install warnings ---'; Get-Content $w -Encoding UTF8 } else { Write-Output '(no warnings)' }
if (Test-Path $trace) { Write-Output '--- trace ---'; Get-Content $trace -Encoding UTF8 | Select-Object -Last 12 }

Write-Output '=== 2. start installed app (no browser) ==='
$lp = Start-Process -FilePath (Join-Path $target 'OmniGate.exe') -ArgumentList '--no-open' -Wait -PassThru
Write-Output ('launcher exit=' + $lp.ExitCode)
$ok = $false
for ($i = 0; $i -lt 40; $i++) {
  try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8787/health' -TimeoutSec 2; if ($r.StatusCode -eq 200) { Write-Output ('health=' + $r.Content); $ok = $true; break } } catch { Start-Sleep -Milliseconds 500 }
}
if (-not $ok) { Write-Output 'HEALTH FAILED'; $log = Join-Path $target 'data\server.log'; if (Test-Path $log) { Get-Content $log -Encoding UTF8 | Select-Object -Last 25 } }
if ($ok) {
  $g = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8787/admin/api/guide' -TimeoutSec 5
  Write-Output ('guide bytes=' + $g.Content.Length)
  $m = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8787/v1/models' -TimeoutSec 5
  Write-Output ('models bytes=' + $m.Content.Length)
  $c = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8787/' -TimeoutSec 5
  Write-Output ('console bytes=' + $c.Content.Length + ' hasTitle=' + ($c.Content -like '*OmniGate*'))
}

Write-Output '=== 3. stop server ==='
$sp = Start-Process -FilePath (Join-Path $target 'OmniGate.exe') -ArgumentList '--stop' -Wait -PassThru
Start-Sleep -Seconds 2
try { $r2 = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8787/health' -TimeoutSec 2; Write-Output ('still up: ' + $r2.StatusCode) } catch { Write-Output 'health after stop: DOWN (expected)' }

Write-Output '=== 4. uninstall (keepdata default) ==='
$up = Start-Process -FilePath (Join-Path $target 'uninstall.exe') -ArgumentList ('--silent','--dir=' + $target) -Wait -PassThru
Write-Output ('uninstall exit=' + $up.ExitCode)
Start-Sleep -Seconds 4
Write-Output ('install dir gone: ' + (-not (Test-Path $target)))
Write-Output ('desktop link gone: ' + (-not (Test-Path (Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'OmniGate.lnk'))))