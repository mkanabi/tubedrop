# Removes the Tubedrop helper. Downloaded videos are not touched.
$HostName = 'io.github.mkanabi.tubedrop'
foreach ($root in 'HKCU:\Software\Google\Chrome', 'HKCU:\Software\Microsoft\Edge', 'HKCU:\Software\BraveSoftware\Brave-Browser', 'HKCU:\Software\Chromium') {
    Remove-Item -Path "$root\NativeMessagingHosts\$HostName" -Force -ErrorAction SilentlyContinue
}
Remove-Item -Recurse -Force (Join-Path $env:LOCALAPPDATA 'Tubedrop') -ErrorAction SilentlyContinue
Write-Host 'Tubedrop helper removed. You can now remove the extension from chrome://extensions.'
