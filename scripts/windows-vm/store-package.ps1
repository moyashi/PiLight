# Make the Microsoft Store package from the release build (npx tauri build --bundles nsis first).
#   store-package.ps1 -Store   the package to upload in Partner Center (its identity is the one on the Product identity page)
#   store-package.ps1          a test package without a signature
# A test package installs with Add-AppxPackage -AllowUnsigned, from an administrator PowerShell on the desktop (not over ssh).
param(
  [switch]$Store
)
if ($Store) { $Name = "SteveMakesEverything.PiLightLaser"; $Publisher = "CN=6BB92C32-4C4E-4396-964C-999FDEF8706E"; $PublisherName = "SteveMakesEverything" }
else { $Name = "PiLight.StoreTest"; $Publisher = "CN=PiLight Test, OID.2.25.311729368913984317654407730594956997722=1"; $PublisherName = "PiLight Developers" }
$ErrorActionPreference = "Stop"
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$tauri = "$root\src-tauri"
$exe = "$root\target\release\pilight.exe"
if (-not (Test-Path $exe)) { "No release build at $exe"; exit 1 }
# the Store takes no version that starts with 0, and keeps the fourth number for itself: 1.2.3 is 1.2.3.0
$v = [version](Get-Content "$tauri\tauri.conf.json" -Raw | ConvertFrom-Json).version
if ($Store -and $v.Major -eq 0) { "The Store takes PiLight from 1.0.0 on, this is $v"; exit 1 }
$version = "$([Math]::Max(1, $v.Major)).$($v.Minor).$($v.Build).0"
$out = "$root\target\release\bundle\store"
$pkg = "$out\package"
if (Test-Path $pkg) { Remove-Item $pkg -Recurse -Force }
New-Item "$pkg\Assets" -ItemType Directory -Force | Out-Null
Copy-Item $exe $pkg
"StoreLogo", "Square44x44Logo", "Square150x150Logo" | ForEach-Object { Copy-Item "$tauri\icons\$_.png" "$pkg\Assets" }
$x = [IO.File]::ReadAllText("$tauri\windows-store\AppxManifest.xml")
$esc = { param($s) [Security.SecurityElement]::Escape($s) }
$x = $x.Replace('"@NAME@"', "`"$(& $esc $Name)`"").Replace('"@PUBLISHER@"', "`"$(& $esc $Publisher)`"").Replace('"@VERSION@"', "`"$version`"").Replace('>@PUBLISHERNAME@<', ">$(& $esc $PublisherName)<")
[IO.File]::WriteAllText("$pkg\AppxManifest.xml", $x)
$kit = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\makeappx.exe" | Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1
$msix = "$out\PiLight_$($v)_x64$(if (-not $Store) { "-test" }).msix"
& $kit.FullName pack /o /d $pkg /p $msix | Select-Object -Last 2
if ($LASTEXITCODE) { exit $LASTEXITCODE }
"$msix, package version $version"
