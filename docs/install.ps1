# Laoban Install quick start. Run from normal Windows PowerShell.
& {
    $ProgressPreference = 'SilentlyContinue'
    $ErrorActionPreference = 'Stop'
    $source = Invoke-RestMethod -Uri 'https://laoban.dev/worker/bootstrap.ps1' -MaximumRedirection 0 -ErrorAction Stop
    & ([ScriptBlock]::Create([string]$source)) -Mode Install
}
