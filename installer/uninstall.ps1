# パーソナライズ・スケジューラー アンインストール
$ErrorActionPreference = 'Continue'
$AppName = 'パーソナライズ・スケジューラー'
$Dest = Join-Path $env:LOCALAPPDATA 'Programs\PersonalScheduler'
$Data = Join-Path $env:APPDATA 'personal-scheduler'

Write-Host ''
Write-Host "  $AppName をアンインストールします" -ForegroundColor Cyan

Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($Dest, [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force
Start-Sleep -Milliseconds 800

foreach ($dir in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
  $l = Join-Path $dir "$AppName.lnk"
  if (Test-Path -LiteralPath $l) { Remove-Item -LiteralPath $l -Force }
}
Remove-Item -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PersonalScheduler' -Recurse -Force -ErrorAction SilentlyContinue

if (Test-Path -LiteralPath $Data) {
  Write-Host ''
  Write-Host "  予定・タスク・設定のデータ（$Data）も削除しますか？"
  $ans = Read-Host '  削除する場合は y を入力（Enter のみで残す）'
  if ($ans -eq 'y' -or $ans -eq 'Y') { Remove-Item -LiteralPath $Data -Recurse -Force; Write-Host '  データを削除しました。' }
  else { Write-Host '  データは残しました（再インストールすると引き継がれます）。' }
}

# このスクリプト自身がインストール先にあるため、終了後に別プロセスでフォルダを消す
if (Test-Path -LiteralPath $Dest) {
  Start-Process -FilePath 'cmd.exe' -ArgumentList "/c timeout /t 2 /nobreak >nul & rmdir /s /q `"$Dest`"" -WindowStyle Hidden
}
Write-Host ''
Write-Host '  アンインストールが完了しました。' -ForegroundColor Green
Start-Sleep -Seconds 2
