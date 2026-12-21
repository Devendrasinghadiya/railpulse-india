$ErrorActionPreference = "Stop"

# Auto-detect JDK 21 (Android Studio JBR or ~/.jdks)
$candidates = @(
  "$env:USERPROFILE\.jdks\jbr-21.0.11",
  "C:\Program Files\Android\Android Studio1\jbr"
)
$jdk = $candidates | Where-Object { Test-Path "$_\bin\java.exe" } | Select-Object -First 1
if (-not $jdk) {
  throw "No valid JDK found. Please set JAVA_HOME."
}
$env:JAVA_HOME = $jdk
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"

npx tsc --noEmit
if ($LASTEXITCODE -ne 0) { exit 1 }

npm run build
if ($LASTEXITCODE -ne 0) { exit 1 }

npx cap sync android
if ($LASTEXITCODE -ne 0) { exit 1 }

$gradleBat = Get-ChildItem "$env:USERPROFILE\.gradle\wrapper\dists\gradle-8.14.3-all" -Recurse -Filter "gradle.bat" -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
Push-Location android
try {
  if ($gradleBat) {
    & $gradleBat assembleDebug --no-daemon
  } else {
    .\gradlew.bat assembleDebug --no-daemon
  }
  if ($LASTEXITCODE -ne 0) { exit 1 }
} finally {
  Pop-Location
}

New-Item -ItemType Directory -Force -Path "release" | Out-Null
Copy-Item "android\app\build\outputs\apk\debug\app-debug.apk" "release\RailPulse-India-debug.apk" -Force
Get-Item "release\RailPulse-India-debug.apk" | Select-Object FullName, Length
