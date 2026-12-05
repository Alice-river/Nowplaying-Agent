# Prints one JSON line every 2 seconds about a running melonDS.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
while ($true) {
  $p = Get-Process -Name melonDS | Where-Object { $_.MainWindowTitle } | Select-Object -First 1
  if ($p) {
    @{ running = $true; id = $p.Id; exe = [string]$p.Path; window = [string]$p.MainWindowTitle } | ConvertTo-Json -Compress
  } else {
    '{"running":false}'
  }
  [Console]::Out.Flush()
  Start-Sleep -Seconds 2
}
