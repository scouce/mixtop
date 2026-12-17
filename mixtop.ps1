# Lanzador de mixtop desde PowerShell: relanza el comando por SSH al server de audio.
# Uso:   .\mixtop.ps1 status        (necesita $env:MIXTOP_REMOTE_HOST="usuario@host")
#        .\mixtop.ps1 tui
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Args)
if (-not $env:MIXTOP_REMOTE_HOST) {
    $env:MIXTOP_REMOTE_HOST = Read-Host "MIXTOP_REMOTE_HOST (usuario@host del server de audio)"
}
& node "$PSScriptRoot\dist\index.js" @Args
exit $LASTEXITCODE
