# Puts the built Showstopper on this PC for the current user: no administrator needed.
# It starts with Windows (tray only) and gets a Start menu entry. "-Remove" undoes it (your shows are kept).
# OpenRGB must itself start with Windows (its installer can set it up as a service).
param([string]$Exe = "$env:USERPROFILE\.showstopper-build\release\showstopper-pc.exe", [switch]$Remove)
$ErrorActionPreference = 'Stop'
$dir = "$env:LOCALAPPDATA\Programs\Showstopper"
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$link = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Showstopper.lnk"
Get-Process showstopper-pc -ErrorAction SilentlyContinue | Where-Object Path -eq "$dir\showstopper-pc.exe" | Stop-Process -Force
if ($Remove) {
    Remove-ItemProperty $run Showstopper -ErrorAction SilentlyContinue
    Remove-Item $link, $dir -Recurse -Force -ErrorAction SilentlyContinue
    return "Showstopper removed."
}
New-Item -ItemType Directory -Force $dir | Out-Null
Start-Sleep -Milliseconds 500
Copy-Item $Exe "$dir\showstopper-pc.exe" -Force
Set-ItemProperty $run Showstopper "`"$dir\showstopper-pc.exe`" --hidden"
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
$s.TargetPath = "$dir\showstopper-pc.exe"
$s.Save()
Start-Process "$dir\showstopper-pc.exe"
"Showstopper installed and started."
