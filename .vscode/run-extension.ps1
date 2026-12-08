$chromeCandidates = @()

if ($env:ProgramFiles) {
  $chromeCandidates += Join-Path $env:ProgramFiles "Google\Chrome\Application\chrome.exe"
}

if (${env:ProgramFiles(x86)}) {
  $chromeCandidates += Join-Path ${env:ProgramFiles(x86)} "Google\Chrome\Application\chrome.exe"
}

if ($env:LOCALAPPDATA) {
  $chromeCandidates += Join-Path $env:LOCALAPPDATA "Google\Chrome\Application\chrome.exe"
}

$chromePath = $chromeCandidates |
  Where-Object { $_ -and (Test-Path $_) } |
  Select-Object -First 1

if (-not $chromePath) {
  throw "Chrome 실행 파일을 찾을 수 없습니다. Chrome 데스크톱 버전을 설치해 주세요."
}

$extensionPath = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$profilePath = Join-Path $env:TEMP "naver-webtoon-helper-dev-profile"
$chromeArguments = @(
  "--user-data-dir=`"$profilePath`"",
  "--load-extension=`"$extensionPath`"",
  "https://comic.naver.com"
)

Start-Process -FilePath $chromePath -ArgumentList $chromeArguments
Write-Output "Chrome에서 확장 프로그램을 실행했습니다. 툴바의 확장 프로그램 아이콘을 눌러 사이드 패널을 여세요."
