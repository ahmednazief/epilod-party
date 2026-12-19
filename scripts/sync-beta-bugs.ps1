param(
  [string]$BaseUrl = "https://epilod-sync.ahmednazief.workers.dev",
  [string]$Status = "open",
  [string]$Cookie = $env:EPILOD_ADMIN_COOKIE,
  [string]$OutDir = ".beta-reports"
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($Cookie)) {
  Write-Error "Missing admin session cookie. Pass -Cookie 'ep_admin_session=...' or set `$env:EPILOD_ADMIN_COOKIE."
  exit 1
}

$shotsDir = Join-Path $OutDir "screenshots"
New-Item -ItemType Directory -Force -Path $shotsDir | Out-Null

$headers = @{ Cookie = $Cookie }
$apiUrl = "$($BaseUrl.TrimEnd('/'))/admin/api/bugs?status=$([uri]::EscapeDataString($Status))&limit=200"
Write-Host "==> Fetching beta issues from $apiUrl ..."
$res = Invoke-RestMethod -Uri $apiUrl -Headers $headers -Method GET
if (-not $res.ok) {
  Write-Error "API returned error."
  exit 1
}

$mdLines = New-Object System.Collections.Generic.List[string]
$mdLines.Add("# Epilod Party Beta Bug & Error Report")
$mdLines.Add("")
$mdLines.Add("- Synced: ``$((Get-Date).ToUniversalTime().ToString('o'))``")
$mdLines.Add("- Filter: status=``$Status``")
$mdLines.Add("- Total returned: ``$($res.issues.Count)``")
$mdLines.Add("")
$mdLines.Add("---")
$mdLines.Add("")

foreach ($issue in $res.issues) {
  $mdLines.Add("## [$($issue.severity.ToUpper())] $($issue.title)")
  $mdLines.Add("- **ID:** ``$($issue.id)``")
  $mdLines.Add("- **Type / Category:** ``$($issue.kind)`` / ``$($issue.category)``")
  $mdLines.Add("- **Status:** ``$($issue.status)`` | **Occurrences:** ``$($issue.occurrenceCount)``")
  $mdLines.Add("- **App / OS:** ``$($issue.appVersion)`` / ``$($issue.osLabel)``")
  if ($issue.handle) {
    $mdLines.Add("- **Reporter:** ``$($issue.handle)``")
  }
  if ($issue.hasScreenshot) {
    $ext = if ($issue.r2ScreenshotKey -match '\.([a-z0-9]+)$') { $Matches[1] } else { "webp" }
    $localFile = Join-Path $shotsDir "$($issue.id).$ext"
    $shotUrl = "$($BaseUrl.TrimEnd('/'))/admin/api/bugs/$([uri]::EscapeDataString($issue.id))/screenshot"
    try {
      Invoke-WebRequest -Uri $shotUrl -Headers $headers -OutFile $localFile -UseBasicParsing
      $mdLines.Add("- **Screenshot:** [screenshots/$($issue.id).$ext](screenshots/$($issue.id).$ext)")
      Write-Host "  Downloaded screenshot: $localFile"
    } catch {
      $mdLines.Add("- **Screenshot:** _(failed to download: $($_.Exception.Message))_")
    }
  }
  if ($issue.description) {
    $mdLines.Add("")
    $mdLines.Add("**Description:**")
    $mdLines.Add($issue.description)
  }
  if ($issue.stackTrace) {
    $mdLines.Add("")
    $mdLines.Add("**Stack Trace:**")
    $mdLines.Add('```')
    $mdLines.Add($issue.stackTrace)
    $mdLines.Add('```')
  }
  if ($issue.breadcrumbs -and $issue.breadcrumbs.Count -gt 0) {
    $mdLines.Add("")
    $mdLines.Add("**Recent Breadcrumbs:**")
    $mdLines.Add('```json')
    $mdLines.Add(($issue.breadcrumbs | ConvertTo-Json -Depth 5))
    $mdLines.Add('```')
  }
  $mdLines.Add("")
  $mdLines.Add("---")
  $mdLines.Add("")
}

$summaryPath = Join-Path $OutDir "bugs-summary.md"
[System.IO.File]::WriteAllLines($summaryPath, $mdLines, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "OK: Exported $($res.issues.Count) issue(s) to $summaryPath"
