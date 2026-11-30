<#
.SYNOPSIS
  Step 1 prototype (plans/web-app.md, "A recorded session and a replay tool"): replays a
  recorded stretch of Client.txt into a scratch log, at its original pace or faster.

.DESCRIPTION
  The exe's log reader starts at the end of the file it follows, so pointing --log-path at a
  recording replays nothing. Start the exe on the scratch log first (--log-path <Scratch>),
  then run this: it appends the recording's lines to the scratch log with the gaps between
  their timestamps (divided by -Speed, at most -MaxGap seconds each), as the game would.

  It also writes <Scratch>.times.csv: when each level-up and zone line was written (local
  time, ISO 8601), to compare with the exe log's "Engine view tip" times.

.EXAMPLE
  .\replay-log.ps1 -Recording .\recording-act2-3.txt -Scratch .\scratch-client.txt -Speed 10
#>
param(
  [Parameter(Mandatory)] [string]$Recording,
  [Parameter(Mandatory)] [string]$Scratch,
  [double]$Speed = 1,
  [double]$MaxGap = 20
)

$ErrorActionPreference = 'Stop'
# .NET resolves relative paths against the process folder, not PowerShell's: make them full.
$Recording = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Recording)
$Scratch = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Scratch)
$utf8 = New-Object System.Text.UTF8Encoding($false)
$lines = [IO.File]::ReadAllLines((Resolve-Path $Recording), $utf8)
$times = "$Scratch.times.csv"
[IO.File]::WriteAllText($times, "written,kind,detail`r`n", $utf8)
if (-not (Test-Path $Scratch)) { [IO.File]::WriteAllText($Scratch, '', $utf8) }

# "2026/11/13 15:19:39 ..." → its time.
function Get-LineTime([string]$line) {
  if ($line.Length -ge 19) {
    $parsed = [datetime]::MinValue
    if ([datetime]::TryParseExact($line.Substring(0, 19), 'yyyy/MM/dd HH:mm:ss', $null, 'None', [ref]$parsed)) { return $parsed }
  }
  return $null
}

$previous = $null
$count = 0
foreach ($line in $lines) {
  $at = Get-LineTime $line
  if ($at -and $previous) {
    $gap = [math]::Min(($at - $previous).TotalSeconds / $Speed, $MaxGap)
    if ($gap -gt 0) { Start-Sleep -Milliseconds ([int]($gap * 1000)) }
  }
  if ($at) { $previous = $at }
  [IO.File]::AppendAllText($Scratch, "$line`r`n", $utf8)
  $count++
  $kind = if ($line -match ' is now level (\d+)$') { 'level' }
          elseif ($line -match 'Generating level \d+ area "([^"]+)"') { 'area' }
          elseif ($line -match 'has been slain') { 'slain' }
          else { $null }
  if ($kind) {
    $detail = ($Matches[1] ?? '') -replace ',', ' '
    [IO.File]::AppendAllText($times, "$((Get-Date).ToString('o')),$kind,$detail`r`n", $utf8)
    Write-Host "$((Get-Date).ToString('HH:mm:ss')) $kind $detail"
  }
}
Write-Host "Replayed $count lines into $Scratch"
