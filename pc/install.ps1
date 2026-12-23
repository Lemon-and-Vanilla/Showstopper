# Puts the built Showstopper on this PC for the current user: no administrator needed.
# It starts with Windows (tray only) and gets a Start menu entry. "-Remove" undoes it (your shows are kept).
# OpenRGB must itself start with Windows (its installer can set it up as a service).
# "-Quiet" starts it in the tray, without its window.
# The version before is kept as showstopper-pc-before.exe: "-Undo" puts it back.
param([string]$Exe, [switch]$Remove, [switch]$Undo, [switch]$Quiet)
$ErrorActionPreference = 'Stop'
$dir = "$env:LOCALAPPDATA\Programs\Showstopper"
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$link = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Showstopper.lnk"
if ($Undo) { $Exe = "$dir\showstopper-pc-before.exe" }
elseif (-not $Exe) {
    # where cargo builds: a folder set for it, or its usual one
    $build = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } elseif (Test-Path "$env:USERPROFILE\.showstopper-build") { "$env:USERPROFILE\.showstopper-build" } else { "$PSScriptRoot\target" }
    $Exe = "$build\release\showstopper-pc.exe"
}
if (-not $Remove -and -not (Test-Path $Exe)) { throw "There is nothing to install at $Exe. The program that is installed was left alone." }
Get-Process showstopper-pc -ErrorAction SilentlyContinue | Where-Object Path -eq "$dir\showstopper-pc.exe" | Stop-Process -Force
if ($Remove) {
    Remove-ItemProperty $run Showstopper -ErrorAction SilentlyContinue
    Remove-Item $link, $dir -Recurse -Force -ErrorAction SilentlyContinue
    return "Showstopper removed."
}
New-Item -ItemType Directory -Force $dir | Out-Null
Start-Sleep -Milliseconds 500
# the same one again (say, installed twice) isn't a version before
if (-not $Undo -and (Test-Path "$dir\showstopper-pc.exe") -and (Get-FileHash $Exe).Hash -ne (Get-FileHash "$dir\showstopper-pc.exe").Hash) { Copy-Item "$dir\showstopper-pc.exe" "$dir\showstopper-pc-before.exe" -Force }
Copy-Item $Exe "$dir\showstopper-pc.exe" -Force
Set-ItemProperty $run Showstopper "`"$dir\showstopper-pc.exe`" --hidden"
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
$s.TargetPath = "$dir\showstopper-pc.exe"
$s.Save()
if ($Quiet) { Start-Process "$dir\showstopper-pc.exe" --hidden } else { Start-Process "$dir\showstopper-pc.exe" }
"Showstopper installed and started."
