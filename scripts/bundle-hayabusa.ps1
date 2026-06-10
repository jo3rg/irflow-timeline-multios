# bundle-hayabusa.ps1 — Download Hayabusa binary + rules for bundling into the app
#
# Usage: pwsh scripts/bundle-hayabusa.ps1 [version]
#   version: Hayabusa release tag (default: latest)
#
# PowerShell equivalent of bundle-hayabusa.sh for native Windows execution
# (the .sh version still works under Git Bash / WSL, but the .ps1 is the
# default for Windows users). The script is intentionally a near-line-for-
# line port of the .sh version so the two stay in sync.
#
# Downloads the Hayabusa binary + full rules directory into ./hayabusa/ for
# electron-builder to pick up via extraResources. Run before `npm run dist`.

[CmdletBinding()]
param(
  [string]$Version = "latest"
)

$ErrorActionPreference = "Stop"

# --- resolve project root (one level up from /scripts) ---
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Resolve-Path (Join-Path $ScriptDir "..")
$DestDir = Join-Path $ProjectRoot "hayabusa"

# --- platform detection ---
# Windows is the only platform targeted by this script (Linux/macOS use the
# .sh variant). uname isn't available on Windows out of the box, so we read
# arch from $env:PROCESSOR_ARCHITECTURE. NOTE: do not assign to $IsWindows —
# it's a read-only automatic variable in PowerShell 7+ and any assignment
# raises "Cannot overwrite variable IsWindows because it is read-only or
# constant", aborting the script.
$Arch = switch ($env:PROCESSOR_ARCHITECTURE) {
  "AMD64"  { "x86_64" }
  "ARM64"  { "arm64"  }
  "x86"    { "x86"    }
  default  {
    Write-Error "Unsupported Windows arch: $env:PROCESSOR_ARCHITECTURE"
    exit 1
  }
}

# --- release URL + auth ---
$ReleaseUrl = if ($Version -eq "latest") {
  "https://api.github.com/repos/Yamato-Security/hayabusa/releases/latest"
} else {
  "https://api.github.com/repos/Yamato-Security/hayabusa/releases/tags/$Version"
}

$GhToken = $env:GH_TOKEN
if (-not $GhToken) { $GhToken = $env:GITHUB_TOKEN }

$Headers = @{ "Accept" = "application/vnd.github+json"; "User-Agent" = "irflow-bundle-hayabusa" }
if ($GhToken) {
  $Headers["Authorization"] = "Bearer $GhToken"
  Write-Host "==> Using authenticated GitHub API requests"
}

Write-Host "==> Fetching release info from $ReleaseUrl"
try {
  $Release = Invoke-RestMethod -Uri $ReleaseUrl -Headers $Headers -Method Get
} catch {
  Write-Error "GitHub release API call failed: $_"
  exit 1
}
$Tag = $Release.tag_name
if (-not $Tag) {
  Write-Error "GitHub release API did not return a tag_name (rate-limited or error response)."
  exit 1
}
Write-Host "==> Release: $Tag"

# --- asset pattern for Windows ---
# MUST stay in sync with electron/analyzers/sigma/evtx-scanner/binary-manager.js
# and the real Yamato-Security/hayabusa release asset names. Verified against
# the live GitHub API: win-x64, win-aarch64.
$Pattern = if ($Arch -eq "arm64") { "win-aarch64" } else { "win-x64" }
Write-Host "==> Bundling Hayabusa for Windows/$Arch ($Pattern)"

# --- pick the first asset whose name contains the pattern + ends in .zip ---
$Asset = $Release.assets | Where-Object {
  $_.name -like "*$Pattern*" -and $_.name -like "*.zip" -and
  $_.name -notlike "*live-response*" -and $_.name -notlike "*all-platforms*"
} | Select-Object -First 1
if (-not $Asset) {
  $Available = ($Release.assets | ForEach-Object { $_.name }) -join ", "
  Write-Error "No Hayabusa release found for $Pattern. Available: $Available"
  exit 1
}

# --- download + verify SHA-256 ---
$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("irflow-bundle-hayabusa-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null
$ZipPath = Join-Path $TempDir $Asset.name
Write-Host "==> Downloading $($Asset.name) ($([math]::Round($Asset.size / 1MB, 1)) MB)"
try {
  Invoke-WebRequest -Uri $Asset.browser_download_url -OutFile $ZipPath -UseBasicParsing
} catch {
  Write-Error "Download failed: $_"
  exit 1
}

$ExpectedDigest = $Asset.digest
if ($ExpectedDigest -and $ExpectedDigest.StartsWith("sha256:")) {
  $ExpectedSha = $ExpectedDigest.Substring(7).ToLower()
  $ActualSha = (Get-FileHash -Path $ZipPath -Algorithm SHA256).Hash.ToLower()
  if ($ExpectedSha -ne $ActualSha) {
    Write-Error "SHA-256 mismatch for $($Asset.name) -- refusing to bundle a corrupted/tampered binary"
    Write-Error "  expected: $ExpectedSha"
    Write-Error "  actual:   $ActualSha"
    Remove-Item -Recurse -Force $TempDir
    exit 1
  }
  Write-Host "==> SHA-256 verified: $ActualSha"
} else {
  Write-Host "==> WARNING: GitHub published no SHA-256 digest for $($Asset.name); skipping integrity verification"
}

# --- extract + flatten ---
if (Test-Path $DestDir) { Remove-Item -Recurse -Force $DestDir }
New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
Write-Host "==> Extracting to $DestDir"
Expand-Archive -Path $ZipPath -DestinationPath $DestDir -Force
Remove-Item -Recurse -Force $TempDir

# --- find the binary inside the extracted tree ---
# Hayabusa zips have hayabusa.exe at the root or under hayabusa-*/hayabusa.exe.
$Bin = Get-ChildItem -Path $DestDir -Recurse -Filter "hayabusa.exe" -File -ErrorAction SilentlyContinue |
  Where-Object { $_.Length -gt 1MB } |
  Select-Object -First 1
if (-not $Bin) {
  Write-Error "hayabusa.exe not found after extraction (or is < 1MB)."
  exit 1
}
$FinalBin = Join-Path $DestDir "hayabusa.exe"
if ($Bin.FullName -ne $FinalBin) {
  Move-Item -Force $Bin.FullName $FinalBin
}

# --- version file ---
Set-Content -Path (Join-Path $DestDir ".hayabusa-version") -Value $Tag -NoNewline -Encoding ASCII

# --- apply default noisy-rule tuning (NotPetya) ---
$ConfigDir = Join-Path $DestDir "rules\config"
$NoisyRules = Join-Path $ConfigDir "noisy_rules.txt"
$NotPetyaRuleId = "d372ec1b-8c88-6601-d01f-30886bc7ccc4"
New-Item -ItemType Directory -Path $ConfigDir -Force | Out-Null
if (-not (Test-Path $NoisyRules)) {
  Set-Content -Path $NoisyRules -Value "" -Encoding ASCII
}
$Existing = if (Test-Path $NoisyRules) { Get-Content $NoisyRules -Raw } else { "" }
if ($Existing -notmatch [regex]::Escape($NotPetyaRuleId)) {
  Add-Content -Path $NoisyRules -Value "$NotPetyaRuleId # NotPetya Ransomware Activity - noisy in broad enterprise hunts" -Encoding ASCII
  Write-Host "==> Applied IRFlow default noisy rule tuning: NotPetya Ransomware Activity"
}

# --- self-test ---
Write-Host "==> Verifying..."
try {
  $Out = & $FinalBin help 2>&1 | Select-Object -First 1
  if ($LASTEXITCODE -ne 0) { throw "hayabusa help exited $LASTEXITCODE" }
  Write-Host "  $Out"
} catch {
  Write-Error "Hayabusa self-test failed: $_"
  exit 1
}

Write-Host ""
Write-Host "==> Hayabusa $Tag bundled into $DestDir"
Write-Host "==> Contents:"
$Size = (Get-ChildItem $DestDir -Recurse | Measure-Object Length -Sum).Sum
Write-Host ("  {0:N1} MB" -f ($Size / 1MB))
Get-ChildItem $DestDir | ForEach-Object { Write-Host "  $($_.Name)" }
Write-Host ""
Write-Host "==> Ready for electron-builder (extraResources)"
