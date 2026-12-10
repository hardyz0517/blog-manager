param([switch]$SkipBuild, [string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
if (!$SkipBuild) {
    npm run tauri -- build --no-bundle
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
$architecture = switch ($env:PROCESSOR_ARCHITECTURE) {
    'AMD64' { 'x64' }
    'ARM64' { 'arm64' }
    default { throw 'Use an x64 or ARM64 build host.' }
}
$release = if ($OutputDirectory) { $OutputDirectory } else { Join-Path (Get-Location) 'release' }
$version = (Get-Content -Raw -LiteralPath 'package.json' | ConvertFrom-Json).version
$folder = Join-Path $release "BlogManager-${version}-windows-${architecture}-portable"
New-Item -ItemType Directory -Path $folder -Force | Out-Null
$exe = Join-Path (Get-Location) 'src-tauri/target/release/blog-manager.exe'
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw "Release binary not found at $exe" }
Copy-Item -LiteralPath $exe -Destination (Join-Path $folder 'BlogManager.exe') -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Start BlogManager.cmd') -Destination $folder -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Portable.md') -Destination (Join-Path $folder 'README.md') -Force
New-Item -ItemType File -Path (Join-Path $folder 'portable.flag') -Force | Out-Null

function Add-License($label, $license, $directory) {
    [void]$notices.AppendLine("===== $label ($license) =====")
    foreach ($file in (Get-ChildItem -LiteralPath $directory -File | Where-Object Name -Match '^(LICEN[CS]E|COPYING|NOTICE)([.-]|$)')) {
        [void]$notices.AppendLine((Get-Content -Raw -LiteralPath $file.FullName))
    }
    [void]$notices.AppendLine()
}
$notices = [Text.StringBuilder]::new("BlogManager third-party notices`r`n`r`n")
$npmList = npm ls --omit=dev --all --parseable
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
foreach ($directory in $npmList | Select-Object -Skip 1) {
    if (!(Test-Path -LiteralPath $directory -PathType Container)) { continue }
    $module = Get-Content -Raw -LiteralPath (Join-Path $directory 'package.json') | ConvertFrom-Json
    Add-License "$($module.name) $($module.version)" $module.license $directory
}
$platform = if ($architecture -eq 'arm64') { 'aarch64-pc-windows-msvc' } else { 'x86_64-pc-windows-msvc' }
$cargoOutput = cargo metadata --locked --manifest-path src-tauri/Cargo.toml --filter-platform $platform --format-version 1
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$cargoGraph = $cargoOutput | ConvertFrom-Json
$nodes = @{}
foreach ($node in $cargoGraph.resolve.nodes) { $nodes[$node.id] = $node }
$queue = [Collections.Generic.Queue[string]]::new()
$runtime = [Collections.Generic.HashSet[string]]::new()
$queue.Enqueue($cargoGraph.resolve.root)
while ($queue.Count) {
    $id = $queue.Dequeue()
    if (!$runtime.Add($id)) { continue }
    foreach ($dep in $nodes[$id].deps) {
        if ($dep.dep_kinds | Where-Object { $null -eq $_.kind }) { $queue.Enqueue($dep.pkg) }
    }
}
foreach ($crate in $cargoGraph.packages) {
    if (!$crate.source -or !$runtime.Contains($crate.id)) { continue }
    Add-License "$($crate.name) $($crate.version)" $crate.license (Split-Path -Parent $crate.manifest_path)
}
$noticeFile = Join-Path $folder 'THIRD_PARTY_NOTICES.txt'
[IO.File]::WriteAllText($noticeFile, $notices.ToString(), [Text.UTF8Encoding]::new($false))

$zip = "$folder.zip"
$components = @('BlogManager.exe', 'Start BlogManager.cmd', 'README.md', 'THIRD_PARTY_NOTICES.txt', 'portable.flag') | ForEach-Object { Join-Path $folder $_ }
Compress-Archive -LiteralPath $components -DestinationPath $zip -Force
$hash = Get-FileHash -LiteralPath $zip -Algorithm SHA256
Set-Content -LiteralPath "$zip.sha256" -Encoding ascii -Value "$($hash.Hash.ToLowerInvariant())  $([IO.Path]::GetFileName($zip))"
Get-Item -LiteralPath $zip, "$zip.sha256" | Select-Object FullName,Length
