param(
    [switch]$SkipMpvFetch,
    [switch]$SkipFrontendBuild,
    [switch]$AllowUnsignedUpdates,
    [string]$PatchMinVersion = "",
    [string]$CorePatchComponents = "core",
    [switch]$SkipPatch,
    [switch]$Mandatory,
    [string]$MinRequiredVersion = "",
    [string]$MandatoryReason = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Push-Location $RepoRoot

try {
    if (-not (Get-Command cmake -ErrorAction SilentlyContinue) -and (Test-Path "C:\Program Files\CMake\bin\cmake.exe")) {
        $env:PATH = "C:\Program Files\CMake\bin;$env:PATH"
    }
    Write-Host "==> Checking Windows build prerequisites..."
    cargo --version
    node --version
    npm --version

    if (-not $SkipMpvFetch) {
        $MpvExe = Join-Path $RepoRoot "src-tauri\resources\mpv\mpv.exe"
        $FfmpegExe = Join-Path $RepoRoot "src-tauri\resources\mpv\ffmpeg.exe"
        if (-not (Test-Path $MpvExe) -or -not (Test-Path $FfmpegExe)) {
            Write-Host "==> mpv.exe and/or ffmpeg.exe missing; running fetch-mpv.ps1..."
            & (Join-Path $PSScriptRoot "fetch-mpv.ps1")
        }
    }

    # Hard gate: never produce an installer that is missing something the app needs at runtime.
    $RequiredResources = @(
        "src-tauri\resources\mpv\mpv.exe",
        "src-tauri\resources\mpv\ffmpeg.exe",
        "src-tauri\resources\fonts\Inter-Regular.ttf",
        "src-tauri\resources\fonts\Inter-Bold.ttf",
        "src-tauri\resources\fonts\NotoSansArabic-Regular.ttf",
        "src-tauri\resources\fonts\NotoSansArabic-Bold.ttf",
        "src-tauri\resources\licenses\GPL-3.0.txt",
        "src-tauri\resources\licenses\SOURCE_OFFER.txt",
        "crates\epilod-core\weights\campplus_sv_16k.epcw",
        "crates\epilod-core\weights\dec_icassp2022.epcw",
        "crates\epilod-core\weights\dpdfnet2_48khz_hr.epcw",
        "crates\epilod-core\weights\dpdfnet8_48khz_hr.epcw",
        "crates\epilod-core\weights\gtcrn_dereverb.epcw",
        "crates\epilod-core\weights\silero_vad.epcw",
        "THIRD_PARTY_NOTICES.md"
    )
    $MissingResources = $RequiredResources | Where-Object { -not (Test-Path (Join-Path $RepoRoot $_)) }
    if ($MissingResources) {
        throw "Refusing to build installer; required bundled files are missing:`n  $($MissingResources -join "`n  ")"
    }

    if (-not $SkipFrontendBuild) {
        Write-Host "==> Building main app and custom installer frontends..."
        if (-not (Test-Path (Join-Path $RepoRoot "node_modules"))) {
            npm ci
            if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
        }
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "npm run build failed" }
    }

    foreach ($DistFile in @("dist\index.html", "installer\dist\index.html")) {
        if (-not (Test-Path (Join-Path $RepoRoot $DistFile))) {
            throw "Frontend build output missing: $DistFile (run npm run build)."
        }
    }

    Write-Host "==> Compiling release Epilod Party binary (frontend embedded via custom-protocol)..."
    if (-not [string]::IsNullOrWhiteSpace($env:EPILOD_UPDATE_PUBKEY)) {
        cargo build --release -p epilod-party --features custom-protocol --features require-signed-updates
    } elseif ($AllowUnsignedUpdates) {
        Write-Warning "EPILOD_UPDATE_PUBKEY is unset; building WITHOUT require-signed-updates (-AllowUnsignedUpdates)."
        cargo build --release -p epilod-party --features custom-protocol
    } else {
        throw "EPILOD_UPDATE_PUBKEY is required for release builds to enforce signed updates (pass -AllowUnsignedUpdates only for local unsigned dev builds)."
    }
    if ($LASTEXITCODE -ne 0) { throw "cargo build epilod-party failed" }

    $ReleaseDir = Join-Path $RepoRoot "target\release"
    $AppExe = Join-Path $ReleaseDir "epilod-party.exe"
    if (-not (Test-Path $AppExe)) {
        throw "Expected release binary not found at $AppExe"
    }

    $StagingDir = Join-Path $RepoRoot "target\installer-staging"
    if (Test-Path $StagingDir) {
        Remove-Item -Recurse -Force $StagingDir
    }
    New-Item -ItemType Directory -Force -Path $StagingDir | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $StagingDir "resources\mpv") | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $StagingDir "resources\fonts") | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $StagingDir "resources\weights") | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $StagingDir "resources\licenses") | Out-Null

    Write-Host "==> Staging application payload..."
    Copy-Item -Path $AppExe -Destination (Join-Path $StagingDir "Epilod Party.exe") -Force

    $MpvSrc = Join-Path $RepoRoot "src-tauri\resources\mpv"
    Get-ChildItem -Path $MpvSrc -File | Where-Object { $_.Name -ne ".gitkeep" } | ForEach-Object {
        Copy-Item -Path $_.FullName -Destination (Join-Path $StagingDir "resources\mpv\$($_.Name)") -Force
    }

    $FontsSrc = Join-Path $RepoRoot "src-tauri\resources\fonts"
    Get-ChildItem -Path $FontsSrc -File | Where-Object { $_.Name -ne ".gitkeep" } | ForEach-Object {
        Copy-Item -Path $_.FullName -Destination (Join-Path $StagingDir "resources\fonts\$($_.Name)") -Force
    }

    $WeightsSrc = Join-Path $RepoRoot "crates\epilod-core\weights"
    Get-ChildItem -Path $WeightsSrc -File -Filter "*.epcw" | ForEach-Object {
        Copy-Item -Path $_.FullName -Destination (Join-Path $StagingDir "resources\weights\$($_.Name)") -Force
    }

    $LicensesSrc = Join-Path $RepoRoot "src-tauri\resources\licenses"
    Get-ChildItem -Path $LicensesSrc -File | Where-Object { $_.Name -ne ".gitkeep" } | ForEach-Object {
        Copy-Item -Path $_.FullName -Destination (Join-Path $StagingDir "resources\licenses\$($_.Name)") -Force
    }
    Copy-Item -Path (Join-Path $RepoRoot "THIRD_PARTY_NOTICES.md") -Destination (Join-Path $StagingDir "resources\licenses\THIRD_PARTY_NOTICES.md") -Force

    $TauriConfPath = Join-Path $RepoRoot "src-tauri\tauri.conf.json"
    $AppVersion = (Get-Content -Path $TauriConfPath -Raw | ConvertFrom-Json).version
    if (-not $AppVersion) {
        $AppVersion = "0.1.0"
    }

    $PayloadOut = Join-Path $RepoRoot "src-installer\resources\payload\epilod-payload.epkg"
    Write-Host "==> Packing SHA-256 verified payload archive (v$AppVersion)..."
    cargo run --release -p epilod-installer-core --bin epilod-pack -- $StagingDir $PayloadOut --version $AppVersion
    if ($LASTEXITCODE -ne 0) { throw "epilod-pack payload creation failed" }

    Write-Host "==> Compiling custom Windows setup GUI (epilod-setup.exe)..."
    cargo build --release -p epilod-setup --features custom-protocol
    if ($LASTEXITCODE -ne 0) { throw "cargo build epilod-setup failed" }

    $SetupStub = Join-Path $ReleaseDir "epilod-setup.exe"
    if (-not (Test-Path $SetupStub)) {
        throw "Expected installer binary not found at $SetupStub"
    }

    $FinalSetupExe = Join-Path $ReleaseDir "Epilod Party Setup.exe"
    Write-Host "==> Attaching standalone SFX payload overlay..."
    cargo run --release -p epilod-installer-core --bin epilod-pack -- --attach-sfx $SetupStub $PayloadOut $FinalSetupExe
    if ($LASTEXITCODE -ne 0) { throw "epilod-pack --attach-sfx failed" }

    $ManifestOut = Join-Path $ReleaseDir "epilod-update-manifest.json"
    $ReleaseAssetUrl = "https://github.com/ahmednazief/epilod-party/releases/download/v$AppVersion/Epilod.Party.Setup.exe"
    $ManifestArgs = @(
        "run", "--release", "-p", "epilod-installer-core", "--bin", "epilod-pack", "--",
        "--write-update-manifest", $FinalSetupExe, $AppVersion, $ReleaseAssetUrl, $ManifestOut
    )

    if (-not $SkipPatch) {
        $EffectivePatchMin = if ([string]::IsNullOrWhiteSpace($PatchMinVersion)) { $AppVersion } else { $PatchMinVersion.Trim().TrimStart('v', 'V') }
        $patchTokens = @($CorePatchComponents.Split(',') | ForEach-Object { $_.Trim().ToLowerInvariant() } | Where-Object { $_ })
        $allowedWireTokens = @("core", "mpv", "fonts", "syncplay")
        foreach ($tok in $patchTokens) {
            if ($allowedWireTokens -notcontains $tok) {
                throw "Unsafe CoreUpdate configuration: -CorePatchComponents contains non-legacy component '$tok'. Allowed wire IDs are: $($allowedWireTokens -join ', ')."
            }
        }
        $patchHasWeights = $patchTokens -contains "fonts"
        $minVerParsed = $null
        if ([Version]::TryParse(($EffectivePatchMin -replace '-.*$', ''), [ref]$minVerParsed)) {
            if (-not $patchHasWeights -and $minVerParsed -lt [Version]"0.4.4") {
                throw "Unsafe CoreUpdate configuration: -CorePatchComponents '$CorePatchComponents' omits 'fonts' (which includes resources/weights/*.epcw) while -PatchMinVersion is '$EffectivePatchMin' (< 0.4.4). Existing <=0.4.3 installs lack resources/weights/*.epcw. Pass -CorePatchComponents 'core,fonts' for the transition release or set -PatchMinVersion >= 0.4.4."
            }
        }

        $CorePayloadOut = Join-Path $RepoRoot "src-installer\resources\payload\epilod-core-payload.epkg"
        Write-Host "==> Packing Core-only patch payload archive (v$AppVersion, components=$CorePatchComponents)..."
        cargo run --release -p epilod-installer-core --bin epilod-pack -- $StagingDir $CorePayloadOut --version $AppVersion --components $CorePatchComponents
        if ($LASTEXITCODE -ne 0) { throw "epilod-pack core payload creation failed" }

        $FinalCoreExe = Join-Path $ReleaseDir "Epilod Party CoreUpdate.exe"
        Write-Host "==> Attaching Core-only SFX payload overlay..."
        cargo run --release -p epilod-installer-core --bin epilod-pack -- --attach-sfx $SetupStub $CorePayloadOut $FinalCoreExe
        if ($LASTEXITCODE -ne 0) { throw "epilod-pack --attach-sfx (CoreUpdate) failed" }

        $ReleasePatchUrl = "https://github.com/ahmednazief/epilod-party/releases/download/v$AppVersion/Epilod.Party.CoreUpdate.exe"
        $ManifestArgs += @("--patch-exe", $FinalCoreExe, "--patch-url", $ReleasePatchUrl, "--patch-min-version", $EffectivePatchMin)

        $CoreSizeMb = [Math]::Round(((Get-Item $FinalCoreExe).Length / 1MB), 2)
        Write-Host "==> Built Core-only patch updater: $FinalCoreExe ($CoreSizeMb MB, minVersion=$EffectivePatchMin)"
    }

    if ($Mandatory) {
        $ManifestArgs += "--mandatory"
    }
    if (-not [string]::IsNullOrWhiteSpace($MinRequiredVersion)) {
        $ManifestArgs += @("--min-required-version", $MinRequiredVersion.Trim().TrimStart('v', 'V'))
    }
    if (-not [string]::IsNullOrWhiteSpace($MandatoryReason)) {
        $ManifestArgs += @("--mandatory-reason", $MandatoryReason.Trim())
    }

    Write-Host "==> Generating verified release update manifest..."
    & cargo @ManifestArgs
    if ($LASTEXITCODE -ne 0) { throw "epilod-pack --write-update-manifest failed" }

    $SizeMb = [Math]::Round(((Get-Item $FinalSetupExe).Length / 1MB), 2)
    Write-Host "==> Built standalone custom Windows installer: $FinalSetupExe ($SizeMb MB)"
    Write-Host "==> Generated release update manifest: $ManifestOut"
}
finally {
    $StagingCleanup = Join-Path $RepoRoot "target\installer-staging"
    if (Test-Path $StagingCleanup) {
        Remove-Item -Recurse -Force $StagingCleanup -ErrorAction SilentlyContinue
    }
    $PayloadDirCleanup = Join-Path $RepoRoot "src-installer\resources\payload"
    if (Test-Path $PayloadDirCleanup) {
        Get-ChildItem -Path $PayloadDirCleanup -Filter "*.epkg" -File -ErrorAction SilentlyContinue |
            Remove-Item -Force -ErrorAction SilentlyContinue
    }
    Pop-Location
}
