# パーソナライズ・スケジューラー セットアップ
# 管理者権限は不要です（ユーザーごとのインストール）。
$ErrorActionPreference = 'Stop'
$AppName = 'パーソナライズ・スケジューラー'
$Version = '1.0.0'
$Src  = Join-Path $PSScriptRoot 'app'
$Dest = Join-Path $env:LOCALAPPDATA 'Programs\PersonalScheduler'
$Exe  = Join-Path $Dest "$AppName.exe"

Write-Host ''
Write-Host "  $AppName $Version をインストールします" -ForegroundColor Cyan
Write-Host "  インストール先: $Dest"
Write-Host ''

if (-not (Test-Path (Join-Path $Src "$AppName.exe"))) {
  Write-Host 'app フォルダが見つかりません。zip をすべて展開してから setup.bat を実行してください。' -ForegroundColor Red
  exit 1
}

# 起動中なら終了する
Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($Dest, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object {
  Write-Host '  起動中のアプリを終了します…'
  $_ | Stop-Process -Force
}
Start-Sleep -Milliseconds 800

# 以前のバージョンがあれば置き換える（予定・タスクなどのデータは %APPDATA%\personal-scheduler にあり、消えません）
if (Test-Path $Dest) {
  if (Test-Path $Exe) {
    Remove-Item -LiteralPath $Dest -Recurse -Force
  } elseif ((Get-ChildItem -LiteralPath $Dest -Force | Measure-Object).Count -gt 0) {
    Write-Host "  $Dest に別のファイルがあるため中止しました。" -ForegroundColor Red
    exit 1
  }
}

Write-Host '  ファイルをコピーしています…'
New-Item -ItemType Directory -Path $Dest -Force | Out-Null
Copy-Item -Path (Join-Path $Src '*') -Destination $Dest -Recurse -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'uninstall.ps1') -Destination $Dest -Force
# インターネットから取得した zip の「ブロック」を解除
Get-ChildItem -LiteralPath $Dest -Recurse -File | Unblock-File -ErrorAction SilentlyContinue

Write-Host '  ショートカットを作成しています…'
$shell = New-Object -ComObject WScript.Shell
foreach ($dir in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
  $lnk = $shell.CreateShortcut((Join-Path $dir "$AppName.lnk"))
  $lnk.TargetPath = $Exe
  $lnk.WorkingDirectory = $Dest
  $lnk.IconLocation = "$Exe,0"
  $lnk.Description = '性格・行動特性連動型スケジュール管理アプリ'
  $lnk.Save()
}

# 「設定 → アプリ」に表示し、そこからアンインストールできるようにする
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PersonalScheduler'
New-Item -Path $key -Force | Out-Null
$size = [int]((Get-ChildItem -LiteralPath $Dest -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1KB)
$props = @{
  DisplayName     = $AppName
  DisplayVersion  = $Version
  Publisher       = 'Personal'
  InstallLocation = $Dest
  DisplayIcon     = "$Exe,0"
  UninstallString = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$Dest\uninstall.ps1`""
}
foreach ($k in $props.Keys) { Set-ItemProperty -Path $key -Name $k -Value $props[$k] }
Set-ItemProperty -Path $key -Name EstimatedSize -Value $size -Type DWord
Set-ItemProperty -Path $key -Name NoModify -Value 1 -Type DWord
Set-ItemProperty -Path $key -Name NoRepair -Value 1 -Type DWord

Write-Host ''
Write-Host '  インストールが完了しました。' -ForegroundColor Green
Write-Host '  スタートメニューとデスクトップの「パーソナライズ・スケジューラー」から起動できます。'
Write-Host ''
Start-Process -FilePath $Exe -WorkingDirectory $Dest
