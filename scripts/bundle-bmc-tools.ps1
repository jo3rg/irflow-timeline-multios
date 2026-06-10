# bundle-bmc-tools.ps1 — Download bmc-tools for bundling into the app
#
# Usage: pwsh scripts/bundle-bmc-tools.ps1 [git-ref]
#   git-ref: branch, tag, or commit to fetch (default: master)
#
# PowerShell equivalent of bundle-bmc-tools.sh for native Windows execution.
# Mirrors the .sh version line-for-line where possible.

[CmdletBinding()]
param(
  [string]$Ref = $env:BMC_TOOLS_REF
)
if (-not $Ref) { $Ref = "master" }

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Resolve-Path (Join-Path $ScriptDir "..")
$DestDir = Join-Path $ProjectRoot "tools\bmc-tools"
$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("irflow-bundle-bmc-" + [System.Guid]::NewGuid().ToString("N"))

$RepoUrl = $env:BMC_TOOLS_REPO_URL
if (-not $RepoUrl) { $RepoUrl = "https://github.com/anssi-fr/bmc-tools.git" }

Write-Host "==> Bundling bmc-tools from $RepoUrl ($Ref)"

# Fetch the bmc-tools source as a tarball from GitHub's codeload endpoint.
# This works for branches, tags, and commit SHAs without requiring a local
# `git` install (which a fresh Windows machine may not have). The .sh
# variant in scripts/bundle-bmc-tools.sh still uses `git clone` because
# macOS/Linux dev hosts have git out of the box; on Windows, we fall back
# to a tarball here.
#
# URL pattern: https://codeload.github.com/<owner>/<repo>/tar.gz/<ref>
# Resolves to the same tree the .sh version would checkout.
$RepoPath = $RepoUrl -replace '^https?://github\.com/', '' -replace '\.git$', ''
$TarballUrl = "https://codeload.github.com/$RepoPath/tar.gz/$Ref"

New-Item -ItemType Directory -Path $TempDir -Force | Out-Null
try {
  Push-Location $TempDir
  $TarballPath = Join-Path $TempDir "bmc-tools.tar.gz"
  Write-Host "==> Downloading $TarballUrl"
  try {
    Invoke-WebRequest -Uri $TarballUrl -OutFile $TarballPath -UseBasicParsing
  } catch {
    Write-Error "Tarball download failed: $_"
    exit 1
  }
  # tar.exe is built into Windows 10 1803+ so no extra tooling needed.
  & tar.exe -xzf $TarballPath 2>&1 | Out-Null
  Remove-Item -Force $TarballPath
  # The tarball extracts into a single top-level dir named "<repo>-<ref>".
  # Find it dynamically instead of assuming the exact name (which depends on
  # whether $Ref is a branch, tag, or SHA — tags and SHAs use the bare ref,
  # but codeload normalises some characters).
  $ExtractedRoot = Get-ChildItem -Directory -Path $TempDir | Select-Object -First 1
  if (-not $ExtractedRoot) {
    Write-Error "Tarball did not produce a top-level directory"
    exit 1
  }
  Push-Location $ExtractedRoot.FullName
  # When a SHA is passed as $Ref, codeload returns that exact commit, so
  # $Ref IS the commit hash. For branches/tags it's the ref name; we record
  # it verbatim (the .bmc-tools-source.json consumers treat both as opaque
  # identifiers that can be re-resolved via the same codeload URL).
  $Commit = $Ref
  # GitHub's codeload endpoint serves a tarball for any ref the underlying
  # git repo knows about (branches, tags, commit SHAs). For repos without
  # tags (like anssi-fr/bmc-tools, which only has a `master` branch), only
  # branch / SHA refs work. If the user passes an unknown ref the download
  # above will 404; we leave the error to surface from Invoke-WebRequest
  # so the user can see which URL failed.

  if (-not (Test-Path "bmc-tools.py")) {
    Write-Error "bmc-tools.py was not found in $RepoUrl at $Commit"
    exit 1
  }

  if (Test-Path $DestDir) { Remove-Item -Recurse -Force $DestDir }
  New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
  Copy-Item "bmc-tools.py" (Join-Path $DestDir "bmc-tools.py") -Force
  Copy-Item "README.md" (Join-Path $DestDir "README.md") -Force
  if (Test-Path "LICENCE.txt") { Copy-Item "LICENCE.txt" (Join-Path $DestDir "LICENCE.txt") -Force }

  # Version line is the second whitespace-separated token of the first dated line
  # at the top of README.md (e.g. "12/06/2024  1.4.2"). The .sh version uses
  # the same heuristic.
  $VersionLine = ""
  if (Test-Path "README.md") {
    $FirstLine = Get-Content "README.md" -TotalCount 50 | Select-String -Pattern "^\d{2}/\d{2}/\d{4}\s+[\d.]+" | Select-Object -First 1
    if ($FirstLine) {
      $Tokens = $FirstLine.ToString() -split "\s+"
      if ($Tokens.Length -ge 2) { $VersionLine = $Tokens[1] }
    }
  }

  $BundledAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  $SourceJson = @{
    repo      = $RepoUrl
    ref       = $Ref
    commit    = $Commit
    version   = if ($VersionLine) { $VersionLine } else { "unknown" }
    bundledAt = $BundledAt
  } | ConvertTo-Json
  Set-Content -Path (Join-Path $DestDir ".bmc-tools-source.json") -Value $SourceJson -Encoding UTF8
  Set-Content -Path (Join-Path $DestDir ".bmc-tools-version") -Value $(if ($VersionLine) { $VersionLine } else { "unknown" }) -NoNewline -Encoding ASCII
} finally {
  Pop-Location
  Pop-Location
  Remove-Item -Recurse -Force $TempDir
}

Write-Host "==> Verifying bmc-tools..."
# The .sh version uses `python3 bmc-tools.py -h` to verify. On Windows the
# standard Python launcher is `py`, then `python` / `python3`. Probe in order.
$PyCmd = $null
foreach ($c in @("py", "python3", "python")) {
  if ($null -ne (Get-Command $c -ErrorAction SilentlyContinue)) { $PyCmd = $c; break }
}
if (-not $PyCmd) {
  Write-Warning "No Python interpreter on PATH (py/python3/python). Skipping bmc-tools self-test."
} else {
  & $PyCmd (Join-Path $DestDir "bmc-tools.py") -h *> $null
  if ($LASTEXITCODE -ne 0) {
    Write-Warning "bmc-tools self-test returned exit $LASTEXITCODE (continuing)."
  }
}

Write-Host ""
Write-Host "==> bmc-tools $(if ($VersionLine) { $VersionLine } else { 'unknown' }) bundled into $DestDir"
Write-Host "==> Commit: $Commit"
$Size = (Get-ChildItem $DestDir -Recurse | Measure-Object Length -Sum).Sum
Write-Host ("  {0:N1} KB" -f ($Size / 1KB))
Get-ChildItem $DestDir | ForEach-Object { Write-Host "  $($_.Name)" }
Write-Host ""
Write-Host "==> Ready for electron-builder (extraResources)"
