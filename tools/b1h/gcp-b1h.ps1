#Requires -Version 7
<#
B1h GCP 실행기 (Compute Engine Spot, c3d) — vast-b1h.ps1 과 같은 흐름(R2 kata-bundle · 청크 이어 돌리기 · 자기 삭제)을 GCP 에 맞췄다.

  pwsh tools/b1h/gcp-b1h.ps1 setup                         한 번만: IAM API · 자기 삭제 전용 서비스 계정 · SSH 키
  pwsh tools/b1h/gcp-b1h.ps1 estimate [-Layout auto]       배치별 할당량 · 시간 · 비용 · 마감 (아무것도 만들지 않음)
  pwsh tools/b1h/gcp-b1h.ps1 up -Layout auto -Yes          VM 을 만들고 묶음을 올려 채점 시작 (-Yes 없으면 계획만)
  pwsh tools/b1h/gcp-b1h.ps1 status                        진행 · 남은 시간 · 비용
  pwsh tools/b1h/gcp-b1h.ps1 watch                         1분마다 상태, Spot 회수로 꺼진 VM 은 다시 켬, 10분마다 받아 옴
  pwsh tools/b1h/gcp-b1h.ps1 boost [-Yes] [-Preview]       끝난 파트 자리에 도우미 VM (-Preview: -Yes 와 같이 써서 목록만 계산)
  pwsh tools/b1h/gcp-b1h.ps1 sync [-Yes]                   도우미 skip.txt · 청크 넘기기 한 번 (-Yes 없으면 계산만)
  pwsh tools/b1h/gcp-b1h.ps1 pull [-All]                   끝난 청크(-All 은 도는 청크까지)를 work/b1h/<Out> 으로
  pwsh tools/b1h/gcp-b1h.ps1 log [-Part 0] [-Tail 60]      R2 에 올라온 서버 로그 끝부분
  pwsh tools/b1h/gcp-b1h.ps1 down -Yes                     전부 받아 온 뒤 VM · 디스크 삭제 · R2 의 b1h/<실행 id>/ 삭제
  pwsh tools/b1h/gcp-b1h.ps1 pack                          올릴 묶음만 만들어 크기 확인

  -Plan plan-smoke.json -Out out-smoke -Layout smoke       흐름 시험(작은 계획, c3d-highcpu-4 한 대)

안전장치
  · 마감 = 만든 때 + 가장 짧은 것(예산 - 여유) ÷ 시간당 합계 · 예상 시간 × 2 + 2시간 · 6.5일(R2 서명 7일). 서버 watchdog 이 마감에 마지막 업로드 뒤 VM 을 지운다.
  · GCP 도 마감 + HardStopExtraMin 에 VM 을 끈다(termination-time, PC 가 꺼져 있어도). 꺼진 VM 은 디스크 요금만.
  · Spot 회수 때는 VM 이 꺼지기만 하고(STOP) 디스크가 남는다. watch 가 마감 전이면 다시 켜고, 부팅 스크립트가 이어 돌린다.
  · 끝나면 서버가 자기 VM 을 지운다(부팅 디스크도 같이). 서비스 계정에는 인스턴스 · 디스크 삭제 권한만 준다.
  · 원본 기보는 SSH 로 VM 디스크에만 올리고(R2 에는 올리지 않는다), VM 과 함께 지운다. R2 에는 파생 결과만 오간다.
#>
param(
    [Parameter(Position = 0)][ValidateSet('setup', 'estimate', 'up', 'boost', 'sync', 'status', 'watch', 'pull', 'log', 'down', 'clean', 'pack', 'help')][string]$Command = 'help',
    [string]$Layout = 'auto',
    [string]$Plan,
    [string]$Out,
    [switch]$Yes,
    [switch]$All,
    [string]$Rif,
    [int]$WatchSec = 60,
    [int]$Part = 0,
    [int]$Tail = 60,
    [switch]$AutoBoost,
    [switch]$Preview
)
$ErrorActionPreference = 'Stop'
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Work = Join-Path $Repo 'work\b1h'
$Cfg = Import-PowerShellDataFile (Join-Path $PSScriptRoot 'gcp-settings.psd1')
$KvDir = Join-Path $env:USERPROFILE '.kata-vast'
$StatePath = Join-Path $KvDir 'b1h-gcp-state.json'
$Known = Join-Path $KvDir 'b1h_gcp_known_hosts'
$KeyPath = Join-Path $KvDir 'b1h_gcp_ed25519'
$Project = $Cfg.Project
$SaEmail = "$($Cfg.ServiceAccount)@$Project.iam.gserviceaccount.com"
function Tool([string]$win, [string]$name) { if (Test-Path $win) { return $win } return $name }
$TarExe = Tool "$env:SystemRoot\System32\tar.exe" 'tar'
$SshExe = Tool "$env:SystemRoot\System32\OpenSSH\ssh.exe" 'ssh'
$ScpExe = Tool "$env:SystemRoot\System32\OpenSSH\scp.exe" 'scp'
$KeygenExe = Tool "$env:SystemRoot\System32\OpenSSH\ssh-keygen.exe" 'ssh-keygen'

function Say([string]$m, [string]$c = 'Gray') { Write-Host $m -ForegroundColor $c }
function Ok([string]$m) { Write-Host "[OK] $m" -ForegroundColor Green }
function Warn([string]$m) { Write-Host "[!] $m" -ForegroundColor Yellow }
function Fail([string]$m) { Write-Host "[X] $m" -ForegroundColor Red; exit 1 }
function Now { [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }
function Fmt-H([double]$h) { if ($h -lt 1) { '{0:N0}분' -f ($h * 60) } else { '{0:N1}시간' -f $h } }
function Local-Time([long]$t) { [DateTimeOffset]::FromUnixTimeSeconds($t).ToLocalTime().ToString('MM-dd HH:mm') }

# ── 상태 (실행 중이면 계획 · 결과 폴더는 상태 파일의 것을 쓴다) ──────────────
function Load-State { if (Test-Path $StatePath) { return Get-Content $StatePath -Raw | ConvertFrom-Json -AsHashtable } return $null }
function Save-State($s) {
    # 다른 프로세스(watch 와 boost)가 그사이 더한 파트를 지우지 않게 합친다
    if (Test-Path $StatePath) {
        $disk = Get-Content $StatePath -Raw | ConvertFrom-Json -AsHashtable
        if ($disk -and $disk.run -eq $s.run) { foreach ($dp in @($disk.parts)) { if (-not @($s.parts | Where-Object { $_.k -eq $dp.k }).Count) { $s.parts = @($s.parts) + @($dp) } } }
    }
    New-Item -ItemType Directory -Force $KvDir | Out-Null; $s | ConvertTo-Json -Depth 8 | Set-Content $StatePath -Encoding utf8 }
$St0 = Load-State
if (-not $Plan) { $Plan = if ($St0) { $St0.plan } else { $Cfg.Plan } }
if (-not $Out) { $Out = if ($St0) { $St0.out } else { $Cfg.Out } }
$PlanName = $Plan
$OutName = $Out
$PlanPath = Join-Path $Work $PlanName
$OutDir = Join-Path $Work $OutName

# ── 비밀값 (R2 만. KataGomo 와 같은 파일) ─────────────────────────────────
$SecretsPath = Join-Path $KvDir 'secrets.psd1'
if (-not (Test-Path $SecretsPath)) { Fail "비밀값 파일이 없습니다: $SecretsPath" }
$Sec = Import-PowerShellDataFile $SecretsPath
foreach ($k in 'R2AccountId', 'R2RwKeyId', 'R2RwSecret') { if ([string]::IsNullOrWhiteSpace([string]$Sec[$k])) { Fail "secrets.psd1 에 $k 가 없습니다" } }

# ── R2 (S3 SigV4 쿼리 서명. vast-b1h.ps1 과 같다) ────────────────────────
function UriEnc([string]$s) { [Uri]::EscapeDataString($s) }
function Sha256Hex([byte[]]$b) { (([Security.Cryptography.SHA256]::Create().ComputeHash($b)) | ForEach-Object { $_.ToString('x2') }) -join '' }
function HmacB([byte[]]$key, [string]$msg) { (New-Object Security.Cryptography.HMACSHA256(, $key)).ComputeHash([Text.Encoding]::UTF8.GetBytes($msg)) }
function Get-R2Url([string]$Method, [string]$Key, [int]$Expires = 3600, [hashtable]$Query = @{}) {
    $kid = $Sec.R2RwKeyId; $sk = $Sec.R2RwSecret
    $hostName = "$($Sec.R2AccountId).r2.cloudflarestorage.com"
    $path = '/' + $Cfg.R2Bucket
    if ($Key) { $path += '/' + ((($Key -split '/') | ForEach-Object { UriEnc $_ }) -join '/') }
    $now = [DateTime]::UtcNow
    $amz = $now.ToString('yyyyMMddTHHmmssZ'); $date = $now.ToString('yyyyMMdd')
    $scope = "$date/auto/s3/aws4_request"
    $q = @{}
    foreach ($k in $Query.Keys) { $q[$k] = [string]$Query[$k] }
    $q['X-Amz-Algorithm'] = 'AWS4-HMAC-SHA256'
    $q['X-Amz-Credential'] = "$kid/$scope"
    $q['X-Amz-Date'] = $amz
    $q['X-Amz-Expires'] = [string]$Expires
    $q['X-Amz-SignedHeaders'] = 'host'
    $keys = [string[]]@($q.Keys); [Array]::Sort($keys, [StringComparer]::Ordinal)
    $cq = ($keys | ForEach-Object { (UriEnc $_) + '=' + (UriEnc $q[$_]) }) -join '&'
    $canon = "$Method`n$path`n$cq`nhost:$hostName`n`nhost`nUNSIGNED-PAYLOAD"
    $sts = "AWS4-HMAC-SHA256`n$amz`n$scope`n" + (Sha256Hex ([Text.Encoding]::UTF8.GetBytes($canon)))
    $k1 = HmacB ([Text.Encoding]::UTF8.GetBytes("AWS4$sk")) $date
    $k1 = HmacB $k1 'auto'; $k1 = HmacB $k1 's3'; $k1 = HmacB $k1 'aws4_request'
    $sig = ((HmacB $k1 $sts) | ForEach-Object { $_.ToString('x2') }) -join ''
    return "https://$hostName$path`?$cq&X-Amz-Signature=$sig"
}
function R2-Get([string]$Key, [string]$OutFile) {
    try { Invoke-WebRequest -Uri (Get-R2Url 'GET' $Key) -OutFile $OutFile -TimeoutSec 600 | Out-Null; return $true } catch { return $false }
}
function R2-List([string]$Prefix) {
    $r = Invoke-WebRequest -Uri (Get-R2Url 'GET' '' 3600 @{ 'list-type' = '2'; prefix = $Prefix }) -TimeoutSec 60
    return @(([xml]$r.Content).ListBucketResult.Contents | Where-Object { $_ } | ForEach-Object { $_.Key })
}
function R2-ListFull([string]$Prefix) {
    $r = Invoke-WebRequest -Uri (Get-R2Url 'GET' '' 3600 @{ 'list-type' = '2'; prefix = $Prefix }) -TimeoutSec 60
    return @(([xml]$r.Content).ListBucketResult.Contents | Where-Object { $_ } | ForEach-Object { [pscustomobject]@{ Key = $_.Key; Size = [long]$_.Size; At = [DateTime]::Parse($_.LastModified).ToUniversalTime() } })
}
function R2-Delete([string]$Key) { Invoke-WebRequest -Method Delete -Uri (Get-R2Url 'DELETE' $Key) -TimeoutSec 60 | Out-Null }

# ── gcloud ───────────────────────────────────────────────────────────
function Invoke-Gc {
    $o = & gcloud @args --project $Project --quiet 2>&1 | ForEach-Object { "$_" }
    return @{ Code = $LASTEXITCODE; Out = ($o -join "`n") }
}
function GcJson {
    $o = & gcloud @args --project $Project --format=json 2>$null
    if ($LASTEXITCODE) { return $null }
    return ($o -join "`n") | ConvertFrom-Json
}
# VM 조회: "없음"(지워짐)과 일시 오류를 가른다. 일시 오류를 없음으로 보면 끝난 파트로 세거나 할당량을 잘못 센다.
function Get-Vm($p) {
    for ($t = 1; ; $t++) {
        $err = $null
        $o = & gcloud compute instances describe $p.name --zone $p.zone --project $Project --format=json 2>&1 | ForEach-Object { if ($_ -is [Management.Automation.ErrorRecord]) { $err += "$_`n" } else { $_ } }
        if (-not $LASTEXITCODE) { return ($o -join "`n") | ConvertFrom-Json }
        if ($err -match 'was not found|notFound') { return $null }
        if ($t -ge 3) { throw "p$($p.k) VM 조회 실패: $($err.Trim())" }
        Start-Sleep -Seconds 5
    }
}
function Token { return (& gcloud auth print-access-token 2>$null | Select-Object -First 1).Trim() }

# ── 일의 양 · 값 ─────────────────────────────────────────────────────
function Get-Plan { if (-not (Test-Path $PlanPath)) { Fail "계획이 없습니다: $PlanPath (scripts/b1h/plan.ts --nodes …)" }; return Get-Content $PlanPath -Raw | ConvertFrom-Json }
function Remaining-Positions($plan) {
    $done = 0
    foreach ($c in $plan.chunks) { if (Test-Path (Join-Path $OutDir ('chunk-{0:D4}.done' -f $c.id))) { $done += $c.games.Count } }
    return [double]$plan.positions * (1 - $done / [double]$plan.games)
}
function Vcpu-Hours($plan) {
    $npp = ($Cfg.QuickNodes + $Cfg.NodeFactor * [double]$plan.params.nodes) * $Cfg.Margin
    return (Remaining-Positions $plan) * $npp / $Cfg.NpsPerVcpu / 3600.0
}
function Type-Cpu([string]$type) { return [int]($type -replace '^.*-', '') }
function Vm-Dph([string]$region, [string]$type) {
    $r = $Cfg.Regions[$region]; $cpu = Type-Cpu $type
    return $cpu * ($r.Core + $Cfg.RamPerVcpuGB * $r.Ram) + $Cfg.DiskIpUsd
}
function Layout-Summary($entries, $plan) {
    $cpu = ($entries | ForEach-Object { Type-Cpu $_.Type } | Measure-Object -Sum).Sum
    $dph = ($entries | ForEach-Object { Vm-Dph $_.Region $_.Type } | Measure-Object -Sum).Sum
    $h = (Vcpu-Hours $plan) / $cpu
    $cap = ($Cfg.BudgetUsd - $Cfg.ReserveUsd) / $dph
    return [pscustomobject]@{ Cpu = $cpu; Dph = $dph; Hours = $h; Cost = ($h + 0.3) * $dph; CapHours = [Math]::Min([Math]::Min($cap, 156), 2 * $h + 2) }
}

# ── 할당량 ──────────────────────────────────────────────────────────
$script:QuotaCache = $null
function Get-Quotas {
    if ($script:QuotaCache) { return $script:QuotaCache }
    $q = @{ global = 0; globalUse = 0; cpus = @{}; cpusUse = @{}; c3d = @{} }
    $pi = GcJson compute project-info describe
    $g = $pi.quotas | Where-Object metric -EQ 'CPUS_ALL_REGIONS'
    $q.global = [int]$g.limit; $q.globalUse = [int]$g.usage
    foreach ($r in $Cfg.Regions.Keys) {
        $rd = GcJson compute regions describe $r
        $c = $rd.quotas | Where-Object metric -EQ 'CPUS'
        $q.cpus[$r] = [int]$c.limit; $q.cpusUse[$r] = [int]$c.usage
    }
    $h = @{ Authorization = "Bearer $(Token)"; 'x-goog-user-project' = $Project }
    $info = Invoke-RestMethod -Headers $h -Uri "https://cloudquotas.googleapis.com/v1/projects/$Project/locations/global/services/compute.googleapis.com/quotaInfos/CPUS-PER-VM-FAMILY-per-project-region"
    $def = 0
    foreach ($d in $info.dimensionsInfos) {
        if ($d.dimensions.vm_family -ne 'C3D') { continue }
        $v = if ($null -ne $d.details.value) { [int]$d.details.value } else { 0 }
        if ($d.dimensions.region) { $q.c3d[$d.dimensions.region] = $v } else { $def = $v }
    }
    foreach ($r in $Cfg.Regions.Keys) { if (-not $q.c3d.ContainsKey($r)) { $q.c3d[$r] = $def } }
    $script:QuotaCache = $q
    return $q
}
function Quota-Problems($entries) {
    $q = Get-Quotas
    $bad = @()
    $total = ($entries | ForEach-Object { Type-Cpu $_.Type } | Measure-Object -Sum).Sum
    if ($q.globalUse + $total -gt $q.global) { $bad += "전체 CPUS_ALL_REGIONS $($q.global)(사용 중 $($q.globalUse)) < $total" }
    foreach ($g in ($entries | Group-Object Region)) {
        $need = ($g.Group | ForEach-Object { Type-Cpu $_.Type } | Measure-Object -Sum).Sum
        if ($q.cpusUse[$g.Name] + $need -gt $q.cpus[$g.Name]) { $bad += "$($g.Name) CPUS $($q.cpus[$g.Name])(사용 중 $($q.cpusUse[$g.Name])) < $need" }
        if ($need -gt $q.c3d[$g.Name]) { $bad += "$($g.Name) C3D $($q.c3d[$g.Name]) < $need" }
    }
    return $bad
}
function Pick-Layout {
    if ($Layout -ne 'auto') {
        if (-not $Cfg.Layouts.ContainsKey($Layout)) { Fail "배치 $Layout 이 gcp-settings.psd1 에 없습니다" }
        return $Layout
    }
    foreach ($n in 'syd+us', 'syd60+us', 'us+syd16', 'us') { if (-not (Quota-Problems $Cfg.Layouts[$n])) { return $n } }
    Fail '할당량 안에 드는 배치가 없습니다 (estimate 로 확인)'
}

# ── SSH ──────────────────────────────────────────────────────────────
function Vm-Ip($vm) { try { return [string]$vm.networkInterfaces[0].accessConfigs[0].natIP } catch { return $null } }
# -n: 대화형 창에서 돌릴 때 Windows ssh 가 콘솔 입력을 기다리며 멈추지 않게 stdin 을 막는다.
function Ssh-Args([string]$ip) { @('-n', '-i', $KeyPath, '-o', 'StrictHostKeyChecking=no', '-o', "UserKnownHostsFile=$Known", '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4', '-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR', "$($Cfg.SshUser)@$ip") }
# 시간 제한이 있는 ssh. 넘기면 죽이고 Code 124 를 돌려준다(watch 가 한 VM 때문에 멈추지 않게).
function Ssh-Run([string]$ip, [string]$cmd, [int]$TimeoutSec = 900) {
    $psi = [Diagnostics.ProcessStartInfo]::new($SshExe)
    foreach ($a in @(Ssh-Args $ip) + @($cmd)) { $psi.ArgumentList.Add($a) }
    $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
    $psi.UseShellExecute = $false
    $psi.StandardOutputEncoding = [Text.Encoding]::UTF8; $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
    $pr = [Diagnostics.Process]::Start($psi)
    $pr.StandardInput.Close()
    $out = $pr.StandardOutput.ReadToEndAsync(); $err = $pr.StandardError.ReadToEndAsync()
    if (-not $pr.WaitForExit($TimeoutSec * 1000)) {
        try { $pr.Kill($true) } catch {}
        return @{ Code = 124; Out = "ssh 시간 초과(${TimeoutSec}초)" }
    }
    $pr.WaitForExit()
    return @{ Code = $pr.ExitCode; Out = (($out.Result + $err.Result) -replace "`r", '').TrimEnd() }
}
function Ssh-Fetch([string]$ip, [string]$cmd, [string]$file) {
    $a = (Ssh-Args $ip) + @($cmd)
    $p = Start-Process -FilePath $SshExe -ArgumentList $a -RedirectStandardOutput $file -RedirectStandardError "$file.err" -NoNewWindow -PassThru -Wait
    Remove-Item "$file.err" -ErrorAction SilentlyContinue
    return $p.ExitCode -eq 0
}
function Scp-Put([string]$ip, [string]$local, [string]$remote) {
    $null | & $ScpExe -i $KeyPath -o StrictHostKeyChecking=no -o "UserKnownHostsFile=$Known" -o ConnectTimeout=15 -o BatchMode=yes -o LogLevel=ERROR -q $local "$($Cfg.SshUser)@${ip}:$remote"
    return $LASTEXITCODE -eq 0
}

# ── 묶음 ──────────────────────────────────────────────────────────────
function Latest-Rif {
    if ($Rif) { return (Resolve-Path $Rif).Path }
    $f = Get-ChildItem (Join-Path $Repo '..') -Filter 'renjunet_v10_*.rif' | Sort-Object Name -Descending | Select-Object -First 1
    if (-not $f) { Fail 'renjunet_v10_*.rif 가 없습니다 (-Rif 로 주세요)' }
    return $f.FullName
}
function Old-EngineDir {
    foreach ($d in @((Join-Path $Repo '..\..\Rapfi-engine'), (Join-Path $Repo '..\Rapfi-engine'))) {
        if (Test-Path (Join-Path $d 'pbrain-rapfi-linux-clang-sse')) { return (Resolve-Path $d).Path }
    }
    Fail 'Rapfi-engine(0.43.01 리눅스 판)을 찾지 못했습니다'
}
function Build-Package($plan, [switch]$NoOut) {
    $deploy = Join-Path $Work 'deploy'
    Push-Location $Repo
    try { & pnpm exec tsx scripts/b1h/bundle.ts | Out-Host; if ($LASTEXITCODE) { Fail '묶음 빌드 실패' } } finally { Pop-Location }
    $rifPath = Latest-Rif
    if ((Get-FileHash $rifPath -Algorithm SHA256).Hash.ToLower() -ne $plan.rif.sha256) { Fail "rif 가 계획을 만든 파일과 다릅니다 ($rifPath)" }
    $stage = Join-Path $Work 'pkg-gcp-stage'
    Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force (Join-Path $stage 'old') | Out-Null
    Copy-Item -Recurse "$deploy\*" $stage
    Copy-Item $PlanPath (Join-Path $stage 'plan.json')
    Copy-Item $rifPath (Join-Path $stage 'renjunet.rif')
    $old = Old-EngineDir
    foreach ($f in 'pbrain-rapfi-linux-clang-sse', 'pbrain-rapfi-linux-clang-avx2', 'pbrain-rapfi-linux-clang-avx512vnni', 'config.toml', 'mix9svqfreestyle_bsmix.bin.lz4', 'mix9svqstandard_bs15.bin.lz4', 'mix9svqrenju_bs15_black.bin.lz4', 'mix9svqrenju_bs15_white.bin.lz4', 'model210901.bin') {
        Copy-Item (Join-Path $old $f) (Join-Path $stage "old\$f")
    }
    if (-not $NoOut -and (Test-Path $OutDir)) {
        New-Item -ItemType Directory -Force (Join-Path $stage 'out') | Out-Null
        Get-ChildItem $OutDir -File -Filter 'chunk-*' | Copy-Item -Destination (Join-Path $stage 'out')
    }
    $pkg = Join-Path $Work 'pkg-gcp.tar.gz'
    Remove-Item $pkg -ErrorAction SilentlyContinue
    & $TarExe -czf $pkg -C $stage .
    if ($LASTEXITCODE) { Fail '묶기 실패' }
    Remove-Item -Recurse -Force $stage
    Ok ("묶음 {0:N1}MB (rif · 계획 · 채점기 · 옛 엔진{1})" -f ((Get-Item $pkg).Length / 1MB), $(if (-not $NoOut -and (Test-Path $OutDir)) { ' · 이어 돌릴 결과' } else { '' }))
    return $pkg
}
function Lf-Copy([string]$src, [string]$dst) { [IO.File]::WriteAllText($dst, ((Get-Content $src -Raw) -replace "`r", '')) }

# ── 명령 ──────────────────────────────────────────────────────────────
function Cmd-Setup {
    $r = Invoke-Gc services enable iam.googleapis.com
    if ($r.Code) { Fail "IAM API 켜기 실패: $($r.Out)" }
    Ok 'IAM API 켜짐'
    $perms = 'compute.instances.delete,compute.instances.get,compute.disks.delete,compute.zoneOperations.get'
    if (-not (GcJson iam roles describe $Cfg.CustomRole)) {
        $r = Invoke-Gc iam roles create $Cfg.CustomRole --title 'B1h self delete' --description 'B1h VM deletes itself and its boot disk' --permissions $perms --stage GA
        if ($r.Code) { Fail "역할 만들기 실패: $($r.Out)" }
    }
    Ok "역할 $($Cfg.CustomRole) ($perms)"
    if (-not (GcJson iam service-accounts describe $SaEmail)) {
        $r = Invoke-Gc iam service-accounts create $Cfg.ServiceAccount --display-name 'B1h runner (self delete only)'
        if ($r.Code) { Fail "서비스 계정 만들기 실패: $($r.Out)" }
        Start-Sleep -Seconds 10
    }
    $r = Invoke-Gc projects add-iam-policy-binding $Project --member "serviceAccount:$SaEmail" --role "projects/$Project/roles/$($Cfg.CustomRole)" --condition=None
    if ($r.Code) { Fail "권한 묶기 실패: $($r.Out)" }
    Ok "서비스 계정 $SaEmail"
    if (-not (Test-Path $KeyPath)) {
        New-Item -ItemType Directory -Force $KvDir | Out-Null
        & $KeygenExe -q -t ed25519 -N '' -C 'b1h-gcp' -f $KeyPath | Out-Null
    }
    if (-not (Test-Path "$KeyPath.pub")) { Fail 'SSH 키를 만들지 못했습니다' }
    Ok "SSH 키 $KeyPath"
}

function Show-Layout([string]$name, $plan) {
    $e = $Cfg.Layouts[$name]
    $s = Layout-Summary $e $plan
    $bad = Quota-Problems $e
    $desc = ($e | Group-Object Region, Type | ForEach-Object { "$($_.Group[0].Region) $($_.Group[0].Type)×$($_.Count)" }) -join ' + '
    Say ("  {0,-9} {1,4} vCPU · 시간당 `${2:N2} · 예상 {3} · 약 `${4:N0} · 마감 {5} 뒤 · {6}" -f $name, $s.Cpu, $s.Dph, (Fmt-H $s.Hours), $s.Cost, (Fmt-H $s.CapHours), $(if ($bad) { '할당량 부족: ' + ($bad -join ', ') } else { '할당량 OK' })) $(if ($bad) { 'DarkYellow' } else { 'Gray' })
    Say "            $desc" DarkGray
    return $s
}

function Cmd-Estimate {
    $plan = Get-Plan
    $q = Get-Quotas
    Say ("계획 {0} · 노드 {1:N0} · 남은 국면 {2:N0} · vCPU-시간 {3:N0} (vCPU 당 {4:N0} nps) · 예산 `${5}" -f $PlanName, $plan.params.nodes, (Remaining-Positions $plan), (Vcpu-Hours $plan), $Cfg.NpsPerVcpu, $Cfg.BudgetUsd) Cyan
    Say (("할당량: 전체 {0}(사용 {1}) · " -f $q.global, $q.globalUse) + (($Cfg.Regions.Keys | Sort-Object | ForEach-Object { "$_ CPUS $($q.cpus[$_]) C3D $($q.c3d[$_])" }) -join ' · ')) Cyan
    $names = if ($Layout -eq 'auto') { @('syd+us', 'syd60+us', 'us+syd16', 'us') } else { @($Layout) }
    foreach ($n in $names) { Show-Layout $n $plan | Out-Null }
    if ($Layout -eq 'auto') { Say "auto 가 고를 배치: $(Pick-Layout)" Cyan }
}

function Create-Vm($p, [string]$region, [string]$tt, [string]$deadline) {
    $tmp = Join-Path $Work 'gcp-meta'
    New-Item -ItemType Directory -Force $tmp | Out-Null
    Lf-Copy (Join-Path $PSScriptRoot 'server\gce-boot.sh') (Join-Path $tmp 'boot.sh')
    Lf-Copy (Join-Path $PSScriptRoot 'server\watchdog.sh') (Join-Path $tmp 'watchdog.sh')
    [IO.File]::WriteAllText((Join-Path $tmp 'ssh-keys'), "$($Cfg.SshUser):" + ((Get-Content "$KeyPath.pub" -Raw).Trim()) + "`n")
    $mf = "startup-script=$tmp\boot.sh,b1h-watchdog=$tmp\watchdog.sh,ssh-keys=$tmp\ssh-keys"
    foreach ($z in $Cfg.Regions[$region].Zones) {
        $r = Invoke-Gc compute instances create $p.name --zone $z --machine-type $p.type `
            --provisioning-model SPOT --instance-termination-action STOP --termination-time $tt `
            --image-family $Cfg.Image --image-project $Cfg.ImageProject --boot-disk-size "$($Cfg.DiskGB)GB" --boot-disk-type $Cfg.DiskType `
            --service-account $SaEmail --scopes cloud-platform `
            --metadata-from-file $mf --metadata "b1h-deadline=$deadline,b1h-go-min=$($Cfg.GoWaitMin)" `
            --labels "$($Cfg.Label)=$($p.run)" --format=none
        if ($r.Code -eq 0) { $p.zone = $z; return $true }
        $msg = ($r.Out -split "`n" | Where-Object { $_ -match 'ERROR' } | Select-Object -First 1)
        Say "   p$($p.k): $z 실패 — $msg" DarkGray
        if ($r.Out -match 'Quota') { break }
    }
    return $false
}

# 만든 VM 에 묶음 · 설정을 올리고 채점을 띄운다. 도우미(chunks 가 있는 파트)는 맡을 청크 목록도 올린다.
function Upload-Parts($state, $left, [string]$pkg) {
    $t0 = Now
    $run = $state.run
    while ($left.Count) {
        if ((Now) - $t0 -gt 1200) { Warn "20분 안에 시작하지 못한 VM: $(($left | ForEach-Object { "p$($_.k)" }) -join ', ') — 서버가 $($Cfg.GoWaitMin)분 뒤 스스로 지웁니다"; break }
        Start-Sleep -Seconds 15
        foreach ($p in @($left)) {
            $vm = try { Get-Vm $p } catch { $null }
            if (-not $vm -or $vm.status -ne 'RUNNING') { Say "   p$($p.k): $($vm.status)" DarkGray; continue }
            $ip = Vm-Ip $vm
            if (-not $ip -or (Ssh-Run $ip 'true' 60).Code -ne 0) { Say "   p$($p.k): SSH 대기" DarkGray; continue }
            $helper = $null -ne $p.chunks
            $conf = @(
                "export REPO='$($Cfg.Repo)'", "export TAG='$($Cfg.ReleaseTag)'", "export PART='$($p.k)'"
                if ($helper) { "export PARTS='$($p.k + 1)'"; "export CHUNKS_FILE='chunks.txt'" }
                else { "export PARTS='$(@($state.parts | Where-Object { $null -eq $_.chunks }).Count)'"; "export WEIGHTS='$($state.weights)'" }
                "export DPH='$($p.dph)'", "export CREATED='$(if ($p.created) { $p.created } else { $state.created })'", "export B1H_DEADLINE='$($state.deadline)'", "export AUTO_DESTROY=1"
                "export OUT_PUT='$(Get-R2Url 'PUT' "$($Cfg.R2Prefix)/$run/p$($p.k)-out.tar.gz" 604800)'"
                "export STATUS_PUT='$(Get-R2Url 'PUT' "$($Cfg.R2Prefix)/$run/p$($p.k)-status.json" 604800)'"
                "export LOG_PUT='$(Get-R2Url 'PUT' "$($Cfg.R2Prefix)/$run/p$($p.k)-log.txt" 604800)'"
            ) -join "`n"
            $confFile = Join-Path $Work "conf-gcp-p$($p.k).env"
            [IO.File]::WriteAllText($confFile, $conf + "`n")
            Say "   p$($p.k): 업로드 중 ($ip)" DarkGray
            $okUp = (Scp-Put $ip $pkg '/tmp/pkg.tar.gz') -and (Scp-Put $ip $confFile '/tmp/conf.env')
            Remove-Item $confFile
            if ($okUp -and $helper) {
                $cf = Join-Path $Work "chunks-gcp-p$($p.k).txt"
                [IO.File]::WriteAllText($cf, ((@($p.chunks) -join "`n") + "`n"))
                $okUp = Scp-Put $ip $cf '/tmp/chunks.txt'
                Remove-Item $cf
            }
            if (-not $okUp) { Warn "p$($p.k): 업로드 실패 — 다시 시도"; continue }
            $setup = "sudo bash -c 'set -e; B=/root/b1h; mkdir -p `$B; mv /tmp/pkg.tar.gz /tmp/conf.env `$B/; if [ -f /tmp/chunks.txt ]; then mv /tmp/chunks.txt `$B/; fi; cd `$B; mkdir -p pkg; tar -xzf pkg.tar.gz -C pkg; rm -f pkg.tar.gz; " +
            "if [ -d pkg/out ] && [ ! -d out ]; then mv pkg/out out; fi; touch GO; " +
            "for i in `$(seq 120); do [ -x `$B/start.sh ] && [ -x /opt/node/bin/node ] && break; sleep 5; done; bash `$B/start.sh'"
            $r = Ssh-Run $ip $setup
            if ($r.Code -ne 0 -or $r.Out -notmatch 'started') { Warn "p$($p.k): 시작 실패 $($r.Out)"; continue }
            $p.uploaded = $true
            Ok "p$($p.k): 채점 시작 (엔진 받기 · ISA 검사 · 이력 탐침 뒤 채점)"
            $left = @($left | Where-Object { $_.k -ne $p.k })
            Save-State $state
        }
    }
}

function Cmd-Up {
    $st = Load-State
    if ($st -and @($st.parts | Where-Object { Get-Vm $_ }).Count) { Fail "실행 $($st.run) 의 VM 이 아직 있습니다 (status · down)" }
    if (-not (Test-Path "$KeyPath.pub") -or -not (GcJson iam service-accounts describe $SaEmail)) { Fail '먼저 setup 을 실행하세요' }
    $plan = Get-Plan
    $name = Pick-Layout
    $entries = $Cfg.Layouts[$name]
    Say "엔진 릴리스 $($Cfg.ReleaseTag) · 계획 $PlanName · 노드 $($plan.params.nodes) · 남은 국면 $([int](Remaining-Positions $plan))" Cyan
    $s = Show-Layout $name $plan
    $bad = Quota-Problems $entries
    if ($bad) { Fail "할당량 부족: $($bad -join ', ')" }
    if ($s.Cost -gt $Cfg.BudgetUsd - $Cfg.ReserveUsd) { Warn "예상 비용이 예산을 넘습니다 — 마감에서 멈춥니다(그때까지 끝난 판만)" }
    if (-not $Yes) { Say '만들려면 -Yes 를 붙여 다시 실행하세요 (지금은 아무것도 만들지 않았습니다)' Yellow; return }

    $pkg = Build-Package $plan
    $run = (Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmss')
    $created = Now
    $deadline = $created + [long]($s.CapHours * 3600)
    $tt = [DateTimeOffset]::FromUnixTimeSeconds($deadline + 60 * $Cfg.HardStopExtraMin).ToString('yyyy-MM-ddTHH:mm:ssZ')
    $state = @{ run = $run; layout = $name; plan = $PlanName; out = $OutName; created = $created; deadline = $deadline; hardStop = $tt; budget = $Cfg.BudgetUsd; parts = @() }
    $made = [Collections.ArrayList]::new()
    $seq = @{ n = 0 }
    $usedFb = @{}
    $try = {
        param($region, $type)
        $p = @{ k = -1; run = $run; name = "$($Cfg.Label)-$run-p$($seq.n)"; type = $type; region = $region; zone = ''; cpu = (Type-Cpu $type); dph = (Vm-Dph $region $type); uploaded = $false; restarts = 0 }
        $seq.n++
        if (Create-Vm $p $region $tt $deadline) { [void]$made.Add($p); Ok "$($p.name) · $type · $($p.zone) · `$$('{0:N3}' -f $p.dph)/h"; return $true }
        return $false
    }
    foreach ($e in $entries) {
        if (& $try $e.Region $e.Type) { continue }
        # 자리가 없으면 대체(설정의 Fallbacks 순서, 할당량 안에서 잃은 vCPU 만큼까지)
        $lost = Type-Cpu $e.Type
        Warn "$($e.Region) $($e.Type) 를 만들지 못했습니다 — 대체를 찾습니다 (잃은 $lost vCPU)"
        for ($i = 0; $i -lt $Cfg.Fallbacks.Count -and $lost -ge 8; $i++) {
            if ($usedFb[$i]) { continue }
            $f = $Cfg.Fallbacks[$i]
            $fc = Type-Cpu $f.Type
            if ($fc -gt $lost) { continue }
            $set = @($made | ForEach-Object { @{ Region = $_.region; Type = $_.type } }) + @($f)
            if (Quota-Problems $set) { continue }
            $usedFb[$i] = $true
            if (& $try $f.Region $f.Type) { $lost -= $fc }
        }
        if ($lost -ge 8) { Warn "대체하지 못한 $lost vCPU 만큼 느려집니다(청크는 만든 VM 끼리 나눕니다)" }
    }
    if (-not $made.Count) { Fail 'VM 을 하나도 만들지 못했습니다' }
    # 파트 번호 · 청크 비율은 실제로 만든 VM 기준
    for ($i = 0; $i -lt $made.Count; $i++) { $made[$i].k = $i }
    $state.parts = @($made)
    $weights = ($made | ForEach-Object { $_.cpu }) -join ','
    $state.weights = $weights
    $dphAll = ($made | Measure-Object -Property dph -Sum).Sum
    Say ("만든 VM {0}대 · {1} vCPU · 시간당 `${2:N2} · 청크 비율 {3}" -f $made.Count, (($made | Measure-Object -Property cpu -Sum).Sum), $dphAll, $weights) Cyan
    Save-State $state

    Upload-Parts $state @($state.parts) $pkg
    Save-State $state
    Say "마감 $(Local-Time $deadline) · GCP 강제 정지 $tt · 진행은 status / watch (watch 가 Spot 회수된 VM 을 다시 켭니다)" Cyan
}

function Part-Status($p, $st) {
    $vm = Get-Vm $p
    $s = $null; $p.lastLog = ''
    if ($vm -and $vm.status -eq 'RUNNING' -and (Vm-Ip $vm)) {
        $r = Ssh-Run (Vm-Ip $vm) 'sudo sh -c "cat /root/b1h/out/status.json 2>/dev/null; echo; echo @@; tail -n 2 /root/b1h/go.log 2>/dev/null; echo @@; cat /root/b1h/FINISHED 2>/dev/null"' 90
        if ($r.Code -eq 0) {
            $x = $r.Out -split '@@'
            try { $s = $x[0] | ConvertFrom-Json } catch {}
            $p.lastLog = $x[1].Trim(); $p.finished = $x[2].Trim()
        }
    }
    if (-not $s) {
        $tmp = Join-Path $Work "gcp-p$($p.k)-status.json"
        # 서버가 쓰는 도중의 잘린 파일일 수 있다: 그러면 이번 회차는 상태 없이 넘어간다
        if (R2-Get "$($Cfg.R2Prefix)/$($st.run)/p$($p.k)-status.json" $tmp) { try { $s = Get-Content $tmp -Raw | ConvertFrom-Json } catch {}; Remove-Item $tmp -ErrorAction SilentlyContinue }
    }
    return @{ Vm = $vm; S = $s }
}

function Cmd-Status {
    $st = Load-State
    if (-not $st) { Say '실행 기록이 없습니다'; return $null }
    $el = ((Now) - $st.created) / 3600.0
    $cost = 0.0; $done = 0; $stopped = @()
    Say ("실행 {0} ({1}) · 경과 {2} · 마감 {3}(남은 {4})" -f $st.run, $st.layout, (Fmt-H $el), (Local-Time $st.deadline), (Fmt-H ([Math]::Max(0, ($st.deadline - (Now)) / 3600.0)))) Cyan
    foreach ($p in $st.parts) {
        $x = Part-Status $p $st
        $vs = if ($x.Vm) { $x.Vm.status } else { '삭제됨' }
        if ($x.Vm) { $cost += $p.dph * $(if ($p.created) { ((Now) - $p.created) / 3600.0 } else { $el }) }
        $s = $x.S
        $line = "   p$($p.k) $($p.type) $($p.zone)" + $(if ($null -ne $p.donor) { " (p$($p.donor) 돕는 중)" } else { '' }) + " · $vs" + $(if ($p.restarts) { " · 재시작 $($p.restarts)" } else { '' })
        if ($s) {
            $line += (" · 국면 {0:N0}/{1:N0} ({2:P1}) · 엔진당 {3:N0} nps · 남은 {4}" -f $s.positionsDone, $s.positionsTotal, ($s.positionsDone / [Math]::Max(1, $s.positionsTotal)), $s.npsPerEngine, $(if ($s.etaSec) { Fmt-H ($s.etaSec / 3600.0) } else { '?' }))
        } elseif ($p.lastLog) { $line += " · $($p.lastLog -replace "`n", ' / ')" }
        # status.json 의 final 은 "채점 프로세스가 끝났다" 일 뿐이다 — Spot 회수로 멈춰도 true 가 된다.
        # 다 끝났는지는 청크 수로 본다(다 끝난 VM 은 스스로 지워지므로 -not Vm 도 끝).
        $final = (-not $x.Vm) -or ($s -and $s.final -and $s.chunksTotal -and $s.chunksDone -ge $s.chunksTotal)
        if ($final) { $done++ }
        elseif ($x.Vm -and $x.Vm.status -eq 'TERMINATED') { $stopped += $p }
        Say $line
    }
    try {
        $ck = @(R2-ListFull "$($Cfg.R2Prefix)/$($st.run)/" | Where-Object { $_.Key -like '*-out.tar.gz' } | Sort-Object Key)
        $txt = if ($ck.Count) { ($ck | ForEach-Object { '{0} {1:N1}MB({2:N0}분 전)' -f (($_.Key -split '/')[-1] -replace '-out.tar.gz', ''), ($_.Size / 1MB), (([DateTime]::UtcNow - $_.At).TotalMinutes) }) -join ' · ' } else { '아직 없음(채점 시작 16분 뒤부터)' }
        Say "   R2 체크포인트: $txt" DarkCyan
    } catch { Say "   R2 체크포인트: 조회 실패" DarkYellow }
    Say ("   비용 상한(VM 이 있던 시간 × 시간당) 약 `${0:N2} / 예산 `${1}" -f $cost, $st.budget) Cyan
    Save-State $st
    return @{ State = $st; Done = $done; Stopped = $stopped }
}

# 가운데서 만난 청크는 같은 판이 두 번 적힐 수 있다 — 판 id(첫 키 g)로 한 번만 남긴다.
function Write-Dedup([string]$src, [string]$dst) {
    $seen = [Collections.Generic.HashSet[string]]::new()
    $keep = @(foreach ($l in [IO.File]::ReadAllLines($src)) {
            if (-not $l) { continue }
            $id = if ($l -match '^\{"g":(\d+),') { $Matches[1] } else { $l }
            if ($seen.Add($id)) { $l }
        })
    [IO.File]::WriteAllText($dst, $(if ($keep.Count) { ($keep -join "`n") + "`n" } else { '' }))
}
function Merge-Chunks([string]$from) {
    New-Item -ItemType Directory -Force $OutDir | Out-Null
    $n = 0
    foreach ($f in Get-ChildItem $from -File) {
        $dst = Join-Path $OutDir $f.Name
        if ($f.Name -like 'chunk-*.jsonl') {
            if (-not (Test-Path $dst) -or (Get-Item $dst).Length -lt $f.Length) { Write-Dedup $f.FullName $dst; $n++ }
        } elseif ($f.Name -like 'chunk-*.done') {
            if (-not (Test-Path $dst)) { Copy-Item $f.FullName $dst; $n++ }
        }
    }
    return $n
}

function Cmd-Pull {
    $st = Load-State
    if (-not $st) { Fail '실행 기록이 없습니다' }
    New-Item -ItemType Directory -Force $OutDir | Out-Null
    foreach ($p in $st.parts) {
        $tmp = Join-Path $Work "gcp-pull-p$($p.k)"
        Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
        New-Item -ItemType Directory -Force $tmp | Out-Null
        $tgz = Join-Path $Work "gcp-pull-p$($p.k).tar.gz"
        $got = $false
        $vm = try { Get-Vm $p } catch { Warn "$_"; $null }
        $ip = if ($vm -and $vm.status -eq 'RUNNING') { Vm-Ip $vm } else { $null }
        if ($ip) {
            $have = @(Get-ChildItem $OutDir -Filter 'chunk-*.done' -ErrorAction SilentlyContinue | ForEach-Object { $_.BaseName })
            $r = Ssh-Run $ip 'sudo ls /root/b1h/out'
            if ($r.Code -eq 0) {
                $names = @($r.Out -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                $want = foreach ($n in $names) {
                    if ($n -match '^(chunk-\d+)\.done$' -and $Matches[1] -notin $have) { $n; "$($Matches[1]).jsonl" }
                    elseif ($All -and $n -match '^chunk-\d+\.jsonl$' -and ($n -replace '\.jsonl$', '') -notin $have) { $n }
                    elseif ($n -notlike 'chunk-*') { $n }
                }
                $want = @($want | Select-Object -Unique)
                if ($want.Count) {
                    $list = Join-Path $Work "gcp-pull-p$($p.k).list"
                    [IO.File]::WriteAllText($list, (($want -join "`n") + "`n"))
                    if ((Scp-Put $ip $list '/tmp/pull.list') -and (Ssh-Fetch $ip 'sudo tar -czf - -C /root/b1h/out -T /tmp/pull.list' $tgz)) {
                        & $TarExe -xzf $tgz -C $tmp; $got = ($LASTEXITCODE -eq 0)
                    }
                    Remove-Item $list -ErrorAction SilentlyContinue
                } else { $got = $true }
            }
        }
        if (-not $got -and (R2-Get "$($Cfg.R2Prefix)/$($st.run)/p$($p.k)-out.tar.gz" $tgz)) {
            & $TarExe -xzf $tgz -C $tmp
            if (Test-Path (Join-Path $tmp 'out')) { Get-ChildItem (Join-Path $tmp 'out') | Move-Item -Destination $tmp }
            $got = $true; Say "   p$($p.k): R2 체크포인트에서" DarkGray
        }
        if ($got) {
            $n = Merge-Chunks $tmp
            foreach ($meta in 'status.json', 'run-meta.json', "summary-part$($p.k).json", 'failed.jsonl') {
                $m = Join-Path $tmp $meta; if (Test-Path $m) { Copy-Item $m (Join-Path $OutDir "p$($p.k)-$meta") -Force }
            }
            Ok "p$($p.k): 파일 $n 개 받음"
        } else { Warn "p$($p.k): 받지 못함" }
        Remove-Item -Recurse -Force $tmp, $tgz -ErrorAction SilentlyContinue
    }
    $plan = Get-Plan
    Say "   로컬 결과: 끝난 청크 $(@(Get-ChildItem $OutDir -Filter 'chunk-*.done').Count) / $($plan.chunks.Count) ($OutDir)" Cyan
}

function Cmd-Watch {
    $lastPull = 0
    $lastSync = 0
    while ($true) {
        # 한 회차의 일시 오류(ssh · R2 · 잘린 JSON)로 watch 가 꺼지지 않게 한다
        try { $x = Cmd-Status } catch { Warn "상태 확인 실패, 1분 뒤 다시: $_"; Start-Sleep -Seconds 60; continue }
        if (-not $x) { return }
        $st = $x.State
        foreach ($p in $x.Stopped) {
            if ((Now) -ge $st.deadline - 1800) { Say "   p$($p.k): 꺼져 있음 · 마감이 가까워 다시 켜지 않음" DarkYellow; continue }
            $r = Invoke-Gc compute instances start $p.name --zone $p.zone --format=none
            if ($r.Code -eq 0) { $p.restarts++; Ok "p$($p.k): Spot 회수 뒤 다시 켬 (부팅 스크립트가 이어 돌림)" }
            else { Say "   p$($p.k): 다시 켜기 실패(자리 없음일 수 있음) — 다음 회차에 다시" DarkYellow }
        }
        Save-State $st
        if (@($st.parts | Where-Object { $null -ne $_.donor }).Count -and (Now) - $lastSync -ge 300) { try { Sync-Groups $st } catch { Warn "동기화 실패: $_" }; $lastSync = Now }
        if ((Now) - $lastPull -ge 600) {
            try { Cmd-Pull } catch { Warn "받기 실패, 다음 회차에 다시: $_" }; $lastPull = Now
            # -AutoBoost: 끝난 파트가 비운 자리에 도우미를 띄운다(10분마다 확인)
            if ($AutoBoost -and $x.Done -lt $st.parts.Count) { $script:Yes = [switch]$true; try { Cmd-Boost } catch { Warn "도우미 띄우기 실패: $_" } }
        }
        if ($x.Done -ge $st.parts.Count) { $script:All = [switch]$true; Cmd-Pull; Ok '모든 파트가 끝났습니다 — down -Yes 로 정리하세요'; return }
        Start-Sleep -Seconds $WatchSec
    }
}

function Cmd-Log {
    $st = Load-State
    if (-not $st) { Fail '실행 기록이 없습니다' }
    $tmp = Join-Path $Work "gcp-p$Part-log.txt"
    if (-not (R2-Get "$($Cfg.R2Prefix)/$($st.run)/p$Part-log.txt" $tmp)) { Fail "p$Part 로그가 R2 에 아직 없습니다" }
    Get-Content $tmp -Tail $Tail -Encoding utf8 | Out-Host
    Remove-Item $tmp
}

function Cmd-Clean($st) {
    $keys = R2-List "$($Cfg.R2Prefix)/$($st.run)/"
    foreach ($k in $keys) { R2-Delete $k }
    Ok "R2 $($Cfg.R2Prefix)/$($st.run)/ 지움 ($($keys.Count)개)"
}

# ── 도우미 (boost) ───────────────────────────────────────────────────
#  끝난 파트가 비운 할당량으로 도우미 VM 을 띄워, 가장 늦게 끝날 파트의 남은 청크를 뒤에서부터 맡긴다.
#  원래 파트는 앞에서부터, 도우미는 뒤에서부터 돌아 가운데서 만난다. watch 가 5분마다(Sync-Groups)
#   · 도우미가 끝낸 청크를 원래 파트에 넣어 주고(원래 파트는 받은 청크를 건너뛴다),
#   · 다른 서버가 시작했거나 끝낸 청크를 도우미의 skip.txt 에 적는다(도우미는 그 청크를 주지 않는다).
#  원래 파트의 채점기는 바꾸지 않는다. 만나는 곳에서 청크 한두 개를 두 번 돌 수 있지만 값이 같고, 받기에서 판 id 로 한 번만 남긴다.
#  배정은 "모든 묶음이 같은 시각에 끝나게"가 목표다(끝나는 시각은 가장 늦은 묶음이 정한다):
#   · 남은 일은 실제로 끝난 청크로 세고, 큰 VM 부터 그때 가장 늦을 묶음에 준다.
#   · 새 도우미는 [원래 몫 | 새 도우미들 | 기존 도우미 몫] 중 자기 칸 끝에서 내려가 모두가 동시에 만나게 한다.
#   · 목록 뒤에 다른 늦은 묶음의 청크를 이어 붙여, 자기 묶음이 끝나도 지워졌다 다시 뜨지 않고 바로 옮겨 간다.
function Part-Owners([int]$n, [int]$parts, [double[]]$w) {
    $cnt = New-Object double[] $parts
    $own = New-Object int[] $n
    for ($i = 0; $i -lt $n; $i++) {
        $best = 0
        for ($q = 1; $q -lt $parts; $q++) { if (($cnt[$q] + 1) / $w[$q] -lt ($cnt[$best] + 1) / $w[$best]) { $best = $q } }
        $cnt[$best]++; $own[$i] = $best
    }
    return , $own
}
function Out-Files($p) {
    $vm = try { Get-Vm $p } catch { $null }
    if (-not $vm -or $vm.status -ne 'RUNNING') { return $null }
    $ip = Vm-Ip $vm
    $r = Ssh-Run $ip 'sudo ls /root/b1h/out' 90
    if ($r.Code) { return $null }
    $o = @{ ip = $ip; done = [Collections.Generic.HashSet[int]]::new(); started = [Collections.Generic.HashSet[int]]::new() }
    foreach ($n in $r.Out -split "`n") {
        if ($n.Trim() -match '^chunk-(\d+)\.(jsonl|done)$') { if ($Matches[2] -eq 'done') { [void]$o.done.Add([int]$Matches[1]) } else { [void]$o.started.Add([int]$Matches[1]) } }
    }
    return $o
}
#  느린 도우미(SlowCpu 미만): 청크 하나에 몇 시간이 걸려 막판 꼬리가 된다. 그래서
#   · 이미 잡은 청크만 마치고 물러나게 하고(나머지 목록을 skip 에 넣는다 → 다 끝나면 스스로 지워진다),
#   · 그들이 잡은 청크는 다른 서버의 skip 에 넣지 않는다(빠른 서버가 같이 돌아 먼저 끝난 쪽을 쓴다).
$SlowCpu = 16
function Chunk-Pos($plan, [int]$id) { [Math]::Round($plan.positions * $plan.chunks[$id].games.Count / $plan.games) }
function Orig-Owners($st, $plan) { Part-Owners $plan.chunks.Count @($st.parts | Where-Object { $null -eq $_.chunks }).Count ([double[]]($st.weights -split ',')) }
function Sync-Groups($st, [switch]$DryRun) {
    $hs = @($st.parts | Where-Object { $null -ne $_.donor })
    if (-not $hs.Count) { return }
    $own = Orig-Owners $st (Get-Plan)
    $files = @{}
    foreach ($p in $st.parts) { $files[$p.k] = Out-Files $p }
    # 느린 도우미가 잡고 아직 못 끝낸 청크 (어디서도 끝나지 않은 것)
    $doneAny = [Collections.Generic.HashSet[int]]::new()
    foreach ($f in $files.Values) { if ($f) { $doneAny.UnionWith($f.done) } }
    $slowHeld = [Collections.Generic.HashSet[int]]::new()
    foreach ($p in $hs) { $f = $files[$p.k]; if ($f -and $p.cpu -lt $SlowCpu) { $slowHeld.UnionWith($f.started) } }
    $slowHeld.ExceptWith($doneAny)
    foreach ($h in $hs) {
        $hf = $files[$h.k]
        if (-not $hf) { continue }
        # 도우미 skip.txt: 다른 서버가 시작했거나 끝낸 청크 (잠깐 연결이 안 되는 서버 몫도 잊지 않게 지난 값에 더한다)
        $skip = [Collections.Generic.HashSet[int]]::new()
        foreach ($p in $st.parts) {
            if ($p.k -eq $h.k -or -not $files[$p.k]) { continue }
            $skip.UnionWith($files[$p.k].started); $skip.UnionWith($files[$p.k].done)
        }
        foreach ($x in @($h.skipKeep)) { if ($null -ne $x) { [void]$skip.Add([int]$x) } }
        $skip.ExceptWith($slowHeld)
        $retire = $h.cpu -lt $SlowCpu
        if ($retire) { foreach ($c in @($h.chunks)) { if (-not $hf.started.Contains([int]$c)) { [void]$skip.Add([int]$c) } } }
        $skip.ExceptWith($hf.done); $skip.ExceptWith($hf.started)
        $h.skipKeep = @($skip)
        $open = @(@($h.chunks) | Where-Object { -not $skip.Contains([int]$_) -and -not $hf.done.Contains([int]$_) -and -not $hf.started.Contains([int]$_) }).Count
        if ($DryRun) { Say ("   p{0}({1}코어{2}): skip {3}개 · 아직 안 잡은 몫 {4}개 · 돌리는 중 {5}개" -f $h.k, $h.cpu, $(if ($retire) { ', 물러남' } else { '' }), $skip.Count, $open, (@($hf.started | Where-Object { -not $hf.done.Contains($_) }).Count)) }
        else {
            $txt = (@($skip) | Sort-Object) -join ' '
            $r = Ssh-Run $hf.ip "sudo sh -c 'echo $txt > /root/b1h/out/skip.tmp && mv /root/b1h/out/skip.tmp /root/b1h/out/skip.txt'" 60
            if ($r.Code) { Warn "p$($h.k): skip.txt 쓰기 실패" }
        }
        # 도우미가 끝낸 청크를 그 청크의 원래 파트에 (원래 파트가 아직 손대지 않은 것만, 덮어쓰지 않게 mv -n)
        foreach ($gg in @($hf.done | Group-Object { $own[$_] })) {
            $donor = $st.parts | Where-Object { $_.k -eq [int]$gg.Name } | Select-Object -First 1
            $d = if ($donor) { $files[$donor.k] } else { $null }
            if (-not $d) { continue }
            $give = @($gg.Group | Where-Object { -not $d.started.Contains($_) -and -not $d.done.Contains($_) } | Sort-Object)
            if (-not $give.Count) { continue }
            if ($DryRun) { Say "   p$($h.k) → p$($donor.k): 넘길 청크 $($give.Count)개" DarkCyan; continue }
            $names = foreach ($x in $give) { 'chunk-{0:D4}.jsonl' -f $x; 'chunk-{0:D4}.done' -f $x }
            $list = Join-Path $Work "sync-p$($h.k).list"
            $tgz = Join-Path $Work "sync-p$($h.k).tar.gz"
            [IO.File]::WriteAllText($list, (($names -join "`n") + "`n"))
            $ok = (Scp-Put $hf.ip $list '/tmp/sync.list') -and (Ssh-Fetch $hf.ip 'sudo tar -czf - -C /root/b1h/out -T /tmp/sync.list' $tgz) -and (Scp-Put $d.ip $tgz '/tmp/sync.tar.gz')
            if ($ok) {
                $r = Ssh-Run $d.ip "sudo sh -c 'rm -rf /tmp/sync && mkdir /tmp/sync && tar -xzf /tmp/sync.tar.gz -C /tmp/sync && for f in /tmp/sync/*.jsonl /tmp/sync/*.done; do mv -n `$f /root/b1h/out/; done; rm -rf /tmp/sync /tmp/sync.tar.gz'" 120
                $ok = $r.Code -eq 0
            }
            Remove-Item $list, $tgz -ErrorAction SilentlyContinue
            if ($ok) { Say "   p$($h.k) → p$($donor.k): 끝낸 청크 $($give.Count)개 넘김" DarkCyan } else { Warn "p$($h.k) → p$($donor.k): 청크 넘기기 실패(다음 회차에 다시)" }
        }
    }
    if (-not $DryRun) { Save-State $st }
}
function Cmd-Boost {
    $st = Load-State
    if (-not $st) { Fail '실행 기록이 없습니다' }
    $plan = Get-Plan
    if ((Now) -ge $st.deadline - 3 * 3600) { Say '마감 3시간 전부터는 도우미를 띄우지 않습니다' DarkYellow; return }
    # watch 가 10분마다 부르므로 할당량은 매번 새로 읽는다(실행 중에 늘어날 수 있다)
    $script:QuotaCache = $null
    $q = Get-Quotas
    # 할당량: 꺼진(회수된) VM 도 다시 켤 자리가 있어야 하므로 상태와 무관하게 센다
    $live = @(); $info = @{}
    foreach ($p in $st.parts) {
        $x = Part-Status $p $st
        if (-not $x.Vm) { continue }
        $live += $p; $info[$p.k] = $x
    }
    $used = [int](($live | Measure-Object -Property cpu -Sum).Sum)
    $useR = @{}; foreach ($p in $live) { $useR[$p.region] = [int]$useR[$p.region] + $p.cpu }
    $free = $q.global - $used
    Say "할당량 전체 $($q.global) · 지금 VM $used vCPU(꺼진 VM 포함) · 남는 자리 $free" Cyan
    # vCPU 하나의 국면 속도: 돌고 있는 파트들의 평균
    $rateAll = 0.0; $cpuAll = 0
    foreach ($p in $live) { $s = $info[$p.k].S; if ($s -and $s.posPerSec -gt 0 -and $info[$p.k].Vm.status -eq 'RUNNING') { $rateAll += $s.posPerSec; $cpuAll += $p.cpu } }
    $perCpu = if ($cpuAll) { $rateAll / $cpuAll } else { 3.8 / 60 }
    # 남은 일은 원래 파트 혼자의 status 가 아니라 실제로 끝난 청크로 센다(도우미가 넘겨준 몫이 status 에 안 잡힌다).
    $own = Orig-Owners $st $plan
    $files = @{}
    foreach ($p in $live) { if ($info[$p.k].Vm.status -eq 'RUNNING') { $files[$p.k] = Out-Files $p } }
    $doneAll = [Collections.Generic.HashSet[int]]::new()
    Get-ChildItem $OutDir -Filter 'chunk-*.done' -ErrorAction SilentlyContinue | ForEach-Object { if ($_.Name -match '^chunk-(\d+)\.') { [void]$doneAll.Add([int]$Matches[1]) } }
    foreach ($f in $files.Values) { if ($f) { $doneAll.UnionWith($f.done) } }
    # 손댄 청크: 끝났거나, 빠른 서버가 돌리는 중인 것 (느린 도우미가 잡은 청크는 새 도우미도 맡을 수 있다)
    $touched = [Collections.Generic.HashSet[int]]::new($doneAll)
    foreach ($p in $live) { $f = $files[$p.k]; if ($f -and $p.cpu -ge $SlowCpu) { $touched.UnionWith($f.started) } }
    # 도울 묶음: 원래 파트가 아직 살아 있는 것. 속도 = 원래 파트 + 그 묶음의 빠른 도우미
    $donors = @()
    foreach ($p in $live) {
        if ($null -ne $p.donor) { continue }
        $left = 0.0
        for ($i = 0; $i -lt $own.Count; $i++) { if ($own[$i] -eq $p.k -and -not $doneAll.Contains($i)) { $left += Chunk-Pos $plan $i } }
        if ($left -le 0) { continue }
        $base = $p.cpu * $perCpu
        $hrate = 0.0; foreach ($h in @($live | Where-Object { $_.donor -eq $p.k -and $_.cpu -ge $SlowCpu })) { $hrate += $h.cpu * $perCpu }
        # 1시간 안에 끝날 묶음은 돕지 않는다(도우미가 부팅 · 검사에 15~20분 쓴다)
        if ($left / ($base + $hrate) -lt 3600) { continue }
        $donors += [pscustomobject]@{ P = $p; Left = $left; Base = $base; Old = $hrate; Rate = $base + $hrate; Hs = [Collections.ArrayList]::new() }
    }
    if (-not $donors.Count) { Ok '도울 묶음이 없습니다(모두 1시간 안에 끝남)'; return }
    # 띄울 VM: 설정의 Boost 순서로, 할당량(전체 · 리전 C3D) 안에서.
    #  리전 CPUS 한도는 C3D 를 세지 않는다(C3D 만 돌 때 사용량 0) — 그래서 보지 않는다.
    $picks = @()
    foreach ($c in $Cfg.Boost) {
        $cpu = Type-Cpu $c.Type
        if ($cpu -lt $SlowCpu) { continue }
        $r = $c.Region
        while ($free -ge $cpu) {
            if ([int]$useR[$r] + $cpu -gt $q.c3d[$r]) { break }
            $picks += [pscustomobject]@{ Region = $r; Type = $c.Type }
            $useR[$r] = [int]$useR[$r] + $cpu; $free -= $cpu
        }
    }
    if (-not $picks.Count) { Ok "남는 자리($free vCPU)에 띄울 수 있는 VM 이 없습니다"; return }
    # 배정: 큰 VM 부터, 그때 가장 늦게 끝날 묶음으로
    foreach ($pk in @($picks | Sort-Object { Type-Cpu $_.Type } -Descending)) {
        $d = $donors | Sort-Object { $_.Left / $_.Rate } -Descending | Select-Object -First 1
        [void]$d.Hs.Add($pk); $d.Rate += (Type-Cpu $pk.Type) * $perCpu
    }
    $dphAdd = ($picks | ForEach-Object { Vm-Dph $_.Region $_.Type } | Measure-Object -Sum).Sum
    foreach ($d in ($donors | Sort-Object { $_.P.k })) {
        $tag = if ($d.Hs.Count) { '+ ' + (($d.Hs | ForEach-Object { "$($_.Region) $($_.Type)" }) -join ', ') } else { '그대로' }
        Say ("   p{0} 묶음: 남은 국면 {1:N0} · 지금 {2} → {3} · {4}" -f $d.P.k, $d.Left, (Fmt-H ($d.Left / ($d.Base + $d.Old) / 3600)), (Fmt-H ($d.Left / $d.Rate / 3600)), $tag)
    }
    Say ("도우미 {0}대 · {1} vCPU · 시간당 `${2:N2} 추가 (같은 일을 나눠 맡으므로 총비용은 거의 그대로)" -f $picks.Count, (($picks | ForEach-Object { Type-Cpu $_.Type } | Measure-Object -Sum).Sum), $dphAdd) Cyan
    if (-not $Yes) { Say '띄우려면 -Yes 를 붙여 다시 실행하세요 (지금은 아무것도 만들지 않았습니다)' Yellow; return }

    $nextK = [int](($st.parts | ForEach-Object { $_.k } | Measure-Object -Maximum).Maximum) + 1
    # 묶음마다 아직 아무도 손대지 않은 청크, 원래 순서로
    $Ls = @{}
    foreach ($d in $donors) { $Ls[$d.P.k] = @(for ($i = 0; $i -lt $own.Count; $i++) { if ($own[$i] -eq $d.P.k -and -not $touched.Contains($i)) { $i } }) }
    $new = @()
    foreach ($d in @($donors | Where-Object { $_.Hs.Count })) {
        $dp = $d.P
        $L = $Ls[$dp.k]
        # 나누기(만나는 곳이 동시에 끝나게): 원래 파트는 앞에서 올라가고, 기존 도우미는 맨 뒤에서 내려온다.
        #  새 도우미 j 는 그 사이 [원래 몫 | 새1 | 새2 | … | 기존 도우미 몫] 의 자기 칸 끝에서 내려간다.
        #  (기존 도우미와 같은 곳에서 출발하면 같은 방향으로 나란히 가며 계속 부딪힌다)
        $sum = $d.Rate
        $acc = $d.Base
        for ($j = 0; $j -lt $d.Hs.Count; $j++) {
            $pk = $d.Hs[$j]
            $acc += (Type-Cpu $pk.Type) * $perCpu
            $end = [Math]::Min($L.Count, [int][Math]::Round($L.Count * $acc / $sum))
            $mine = @(for ($i = $end - 1; $i -ge 0; $i--) { $L[$i] })
            # 자기 묶음을 다 돌면 다른 늦은 묶음의 남은 청크로 이어 간다(뒤에서부터) — 끝나고 놀거나 지워졌다 다시 뜨지 않게
            $seen = [Collections.Generic.HashSet[int]]::new([int[]]$mine)
            foreach ($o in @($donors | Where-Object { $_.P.k -ne $dp.k } | Sort-Object { $_.Left / $_.Rate } -Descending)) {
                $Lo = $Ls[$o.P.k]
                for ($i = $Lo.Count - 1; $i -ge 0; $i--) { if ($seen.Add([int]$Lo[$i])) { $mine += $Lo[$i] } }
            }
            $p = @{ k = $nextK; run = $st.run; name = "$($Cfg.Label)-$($st.run)-p$nextK"; type = $pk.Type; region = $pk.Region; zone = ''; cpu = (Type-Cpu $pk.Type); dph = (Vm-Dph $pk.Region $pk.Type); uploaded = $false; restarts = 0; donor = $dp.k; chunks = $mine; created = (Now); skipKeep = @() }
            $nextK++
            if (-not $mine.Count) { Warn "p$($dp.k) 에 넘길 청크가 없습니다"; continue }
            if ($Preview) { Say ("   (미리 보기) p{0} {1} → p{2}: 첫 청크 {3} · 자기 묶음 {4}개 · 전체 목록 {5}개" -f $p.k, $p.type, $dp.k, $mine[0], $end, $mine.Count) DarkGray; continue }
            if (-not (Create-Vm $p $pk.Region $st.hardStop $st.deadline)) { Warn "$($pk.Region) $($pk.Type) 를 만들지 못했습니다"; continue }
            Ok "$($p.name) · $($p.type) · $($p.zone) · p$($dp.k) 의 청크 $end 개를 가운데서부터(다 돌면 다른 묶음으로 이어 감)"
            $st.parts = @($st.parts) + @($p)
            $new += $p
            Save-State $st
        }
    }
    if (-not $new.Count) { Warn '도우미를 하나도 만들지 못했습니다'; return }
    $pkg = Build-Package $plan -NoOut
    Upload-Parts $st $new $pkg
    Save-State $st
    Sync-Groups $st
    Ok '도우미가 돌기 시작했습니다 — watch 가 5분마다 청크를 맞춰 줍니다 (돌고 있는 watch 는 껐다 켜야 새 코드가 적용됩니다)'
}

function Cmd-Down {
    $st = Load-State
    if (-not $st) { Fail '실행 기록이 없습니다' }
    if (-not $Yes) { Say 'VM 을 지우려면 -Yes 를 붙이세요 (먼저 모든 결과를 받아 옵니다)' Yellow; return }
    $script:All = [switch]$true
    Cmd-Pull
    foreach ($p in $st.parts) {
        if (Get-Vm $p) {
            $r = Invoke-Gc compute instances delete $p.name --zone $p.zone
            if ($r.Code) { Warn "p$($p.k) 삭제 실패: $($r.Out)" } else { Ok "p$($p.k) $($p.name) 삭제" }
        }
    }
    $disks = @(GcJson compute disks list --filter "name~^$($Cfg.Label)-$($st.run)-")
    foreach ($d in $disks) {
        $z = ($d.zone -split '/')[-1]
        $r = Invoke-Gc compute disks delete $d.name --zone $z
        if ($r.Code) { Warn "디스크 $($d.name) 삭제 실패" } else { Ok "남은 디스크 $($d.name) 삭제" }
    }
    $left = @(GcJson compute instances list --filter "labels.$($Cfg.Label)=$($st.run)")
    if ($left.Count) { Warn "아직 남은 VM: $(($left | ForEach-Object name) -join ', ')" }
    Cmd-Clean $st
    Remove-Item $StatePath
    Ok '정리 끝 (원본 기보는 VM 디스크와 함께 사라졌고, R2 의 중간 파일도 지웠습니다)'
}

switch ($Command) {
    'setup' { Cmd-Setup }
    'estimate' { Cmd-Estimate }
    'up' { Cmd-Up }
    'boost' { Cmd-Boost }
    'sync' { $st = Load-State; if ($st) { Sync-Groups $st -DryRun:(-not $Yes) } }
    'status' { Cmd-Status | Out-Null }
    'watch' { Cmd-Watch }
    'pull' { Cmd-Pull }
    'log' { Cmd-Log }
    'down' { Cmd-Down }
    'clean' { $st = Load-State; if ($st) { Cmd-Clean $st } }
    'pack' { Build-Package (Get-Plan) | Out-Null }
    default { (Get-Content $PSCommandPath -TotalCount 24) -join "`n" | Out-Host }
}
