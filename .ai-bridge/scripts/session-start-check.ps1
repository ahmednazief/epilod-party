param(
    [switch]$SkipFetch
)

$ErrorActionPreference = "Stop"

function Emit-Message {
    param([string]$Text)
    $payload = @{
        injectSteps = @(
            @{
                systemMessage = @{
                    systemMessage = $Text
                }
            }
        )
    }
    $payload | ConvertTo-Json -Depth 5 -Compress
}

try {
    $repoRoot = (git rev-parse --show-toplevel 2>$null)
    if (-not $repoRoot) {
        Emit-Message "[AI Bridge] Not inside a Git repository; skipping discovery."
        exit 0
    }
    Set-Location $repoRoot

    $branch = (git rev-parse --abbrev-ref HEAD 2>$null).Trim()
    if ($branch -ne "ai-bridge/setup") {
        Emit-Message "[AI Bridge] Current branch is '$branch' (expected 'ai-bridge/setup'); skipping bridge discovery."
        exit 0
    }

    if (-not $SkipFetch) {
        $prevPref = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        git fetch origin ai-bridge/setup 2>$null
        $fetchExit = $LASTEXITCODE
        $ErrorActionPreference = $prevPref
        if ($fetchExit -ne 0) {
            Emit-Message "[AI Bridge] Warning: 'git fetch origin ai-bridge/setup' failed (exit $fetchExit). Check network/remote."
            exit 0
        }
    }

    $remoteRef = "origin/ai-bridge/setup"
    $statusRaw = git show "${remoteRef}:.ai-bridge/status/current.json" 2>$null
    $statusState = "unknown"
    if ($statusRaw) {
        $statusObj = $statusRaw | ConvertFrom-Json
        $statusState = $statusObj.state
    }

    $inboxFiles = @(git ls-tree --name-only "${remoteRef}:.ai-bridge/inbox" 2>$null | Where-Object { $_ -match '\.md$' })
    $outboxFiles = @(git ls-tree --name-only "${remoteRef}:.ai-bridge/outbox" 2>$null | Where-Object { $_ -match '\.md$' })
    $historyFiles = @(git ls-tree --name-only "${remoteRef}:.ai-bridge/history" 2>$null | Where-Object { $_ -match '\.md$' })

    $doneSet = @{}
    foreach ($f in ($outboxFiles + $historyFiles)) {
        if ($f) { $doneSet[$f] = $true }
    }

    $pending = @($inboxFiles | Where-Object { -not $doneSet.ContainsKey($_) })
    if ($pending.Count -gt 0) {
        $list = ($pending | Sort-Object) -join ", "
        Emit-Message "[AI Bridge] Remote status='$statusState'. Pending inbox tasks on origin/ai-bridge/setup: $list. Run 'git pull origin ai-bridge/setup' and process one task per AGENTS.md."
    } else {
        Emit-Message "[AI Bridge] Remote status='$statusState'. No pending inbox tasks on origin/ai-bridge/setup."
    }
} catch {
    Emit-Message "[AI Bridge] Discovery check error: $($_.Exception.Message)"
}
exit 0
