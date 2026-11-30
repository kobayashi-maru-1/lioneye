<#
Step 1 prototype: the engine view resilience test (plans/web-app.md, "Engine view
resilience"). Ends the engine view's WebView2 renderer or browser process, as a crash
would. Only the engine view's: the browser process whose data folder is engine-webview2
(log-api/src/engine-view.rs) and its own child processes; the bar, the poe.ninja window
and your guide use other folders and are never touched.

The exe notices within about 45 seconds (the page's heartbeat stops), makes the window
again, and the page resumes the log from its kept position. Its log
(%LOCALAPPDATA%\exile-leveling\*.log) shows "Engine view silent", then "Engine view
resume".

    pwsh -File kill-engine-webview.ps1 -Kind renderer
    pwsh -File kill-engine-webview.ps1 -Kind browser
#>
param(
    [ValidateSet('renderer', 'browser')]
    [string]$Kind = 'renderer'
)

$webviews = @(Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'")
$browsers = @($webviews | Where-Object {
    $_.CommandLine -match 'engine-webview2' -and $_.CommandLine -notmatch '--type='
})
if ($browsers.Count -eq 0) {
    Write-Output 'No engine view running. Start the test exe first.'
    exit 1
}

$targets = if ($Kind -eq 'browser') {
    $browsers
} else {
    $ids = $browsers.ProcessId
    @($webviews | Where-Object {
        $_.ParentProcessId -in $ids -and $_.CommandLine -match '--type=renderer' -and
        $_.CommandLine -notmatch '--extension-process'
    })
}
if ($targets.Count -eq 0) {
    Write-Output "No engine view $Kind process found."
    exit 1
}

foreach ($process in $targets) {
    Stop-Process -Id $process.ProcessId -Force -Confirm:$false
    Write-Output ("{0:HH:mm:ss} Ended {1} process {2}" -f (Get-Date), $Kind, $process.ProcessId)
}
