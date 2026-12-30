# 书源小助手（正式版）Windows 窗口宿主。
# 由 书源小助手.vbs 隐蔽启动：先用随包的 runtime\node.exe 启动只监听 127.0.0.1 的本地服务，
# 再由系统 Microsoft Edge 的应用模式直接打开独立窗口（Edge 由 PowerShell 启动，不由 Node 再派生）。
# 本文件保持纯 ASCII，兼容 Windows PowerShell 5.1；日志写入 %LOCALAPPDATA%\BookSourcePilot\launcher.log。
$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$appRoot = Split-Path -Parent $scriptDir
$resourcesDir = Split-Path -Parent $appRoot
$pkgRoot = Split-Path -Parent $resourcesDir
$nodeExe = Join-Path $pkgRoot 'runtime\node.exe'
$serverEntry = Join-Path $appRoot 'src\window-server.mjs'
$logDir = Join-Path $env:LOCALAPPDATA 'BookSourcePilot'
$logFile = Join-Path $logDir 'launcher.log'
$nodeProc = $null
$edgeProc = $null
$profileDir = $null

function Write-PilotLog([string]$message) {
  try {
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
    Add-Content -LiteralPath $logFile -Value ("[{0}] {1}" -f (Get-Date).ToString('o'), $message) -Encoding UTF8
  } catch { }
}
function Show-PilotError([string]$message) {
  try {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show($message, '书源小助手') | Out-Null
  } catch { }
}

try {
  $candidates = @()
  if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe') }
  if (${env:ProgramFiles(x86)}) { $candidates += (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe') }
  if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\Application\msedge.exe') }
  $edge = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  if (-not $edge) { throw '未找到 Microsoft Edge。请安装 Windows 10/11 自带的 Edge 后再运行。' }
  if (-not (Test-Path -LiteralPath $nodeExe)) { throw '安装包不完整：找不到 runtime\node.exe。请重新解压完整的正式版压缩包。' }

  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  $tcp = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
  $tcp.Start()
  $port = $tcp.LocalEndpoint.Port
  $tcp.Stop()
  $serverOut = Join-Path $logDir 'server.out.log'
  $serverErr = Join-Path $logDir 'server.err.log'
  $apiToken = ([guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N'))
  $bootNonce = [guid]::NewGuid().ToString('N')
  $priorApiToken = $env:PILOT_API_TOKEN
  $priorBootNonce = $env:PILOT_BOOT_NONCE
  $env:PILOT_API_TOKEN = $apiToken
  $env:PILOT_BOOT_NONCE = $bootNonce
  $nodeArgs = @(('"{0}"' -f $serverEntry), '--port', "$port")
  try {
    $nodeProc = Start-Process -FilePath $nodeExe -ArgumentList $nodeArgs -PassThru -WindowStyle Hidden -RedirectStandardOutput $serverOut -RedirectStandardError $serverErr
  } finally {
    if ($null -eq $priorApiToken) { Remove-Item Env:PILOT_API_TOKEN -ErrorAction SilentlyContinue }
    else { $env:PILOT_API_TOKEN = $priorApiToken }
    if ($null -eq $priorBootNonce) { Remove-Item Env:PILOT_BOOT_NONCE -ErrorAction SilentlyContinue }
    else { $env:PILOT_BOOT_NONCE = $priorBootNonce }
  }

  $ready = $false
  for ($i = 0; $i -lt 70; $i++) {
    try {
      $resp = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/api/health" -f $port) -UseBasicParsing -TimeoutSec 1
      if ($resp.StatusCode -eq 200) {
        try { $health = $resp.Content | ConvertFrom-Json } catch { $health = $null }
        if ($health -and $health.ok -eq $true -and $health.nonce -eq $bootNonce) { $ready = $true; break }
      }
    } catch { }
    if ($nodeProc.HasExited) { break }
    Start-Sleep -Milliseconds 150
  }
  if (-not $ready) { throw ('本机服务未能启动。请查看日志：' + $serverErr) }

  $stamp = [guid]::NewGuid().ToString('N').Substring(0, 12)
  $projectFallback = Join-Path (Split-Path -Parent (Split-Path -Parent $pkgRoot)) '.pilot-data\profiles'
  $profileBases = @((Join-Path $env:LOCALAPPDATA 'BookSourcePilot\profiles'), (Join-Path $env:TEMP 'BookSourcePilot\profiles'), $projectFallback)
  foreach ($base in $profileBases) {
    try {
      New-Item -ItemType Directory -Force -Path $base | Out-Null
      $candidate = Join-Path $base ('run-' + $stamp)
      New-Item -ItemType Directory -Path $candidate | Out-Null
      $profileDir = $candidate
      break
    } catch { }
  }
  if (-not $profileDir) { throw '无法创建本次运行所需的临时浏览器配置目录。' }

  $edgeArgs = @(
    ("--app=http://127.0.0.1:{0}/?token={1}" -f $port, $apiToken),
    ('--user-data-dir="{0}"' -f $profileDir),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--no-service-autorun',
    '--disable-features=msEdgeSidebarV2,msSyncPromo,EdgeSync,msPersonalityDesktopNudge,FirstRunExperience',
    '--window-size=1320,940',
    '--disable-background-mode'
  )
  if ($env:PILOT_LAUNCH_TEST_MODE -eq '1' -and $env:PILOT_LAUNCH_CDP_PORT) {
    $edgeArgs += @(("--remote-debugging-port={0}" -f [int]$env:PILOT_LAUNCH_CDP_PORT), '--remote-allow-origins=*')
  }
  Write-PilotLog ("launch {0} http://127.0.0.1:{1} profile={2}" -f $edge, $port, $profileDir)
  $edgeProc = Start-Process -FilePath $edge -ArgumentList $edgeArgs -PassThru
  $edgeProc.WaitForExit()
} catch {
  Write-PilotLog ('fatal: ' + $_.Exception.ToString())
  Show-PilotError ('书源小助手无法打开窗口：' + $_.Exception.Message + "`n`n日志：" + $logFile)
} finally {
  if ($nodeProc -and -not $nodeProc.HasExited) {
    try { Stop-Process -Id $nodeProc.Id -Force -ErrorAction SilentlyContinue } catch { }
  }
  if ($profileDir) {
    for ($i = 0; $i -lt 3; $i++) {
      try { Remove-Item -LiteralPath $profileDir -Recurse -Force -ErrorAction Stop; break } catch { Start-Sleep -Milliseconds 250 }
    }
  }
}
