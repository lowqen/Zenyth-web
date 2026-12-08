#Requires -Version 7
<#
B1h 임대 서버 실행기 (Vast.ai, CPU 전용) — docs/봇-대국-설계.md §5 · §8.
KataGomo 의 vast\local\vast.ps1 에서 오퍼 검색 · 생성 · Vast API · R2 서명 · 자기 삭제 방식을 가져와 CPU 작업에 맞게 고쳤다.

  pwsh tools/b1h/vast-b1h.ps1 offers [-Parts 2] [-Top 15]   오퍼와 예상 시간 · 비용 (아무것도 만들지 않음)
  pwsh tools/b1h/vast-b1h.ps1 up -Parts 2 [-OfferIds 1,2] -Yes   서버를 만들고 올리고 채점을 시작 (-Yes 없으면 계획만 보여 줌)
  pwsh tools/b1h/vast-b1h.ps1 status                      진행 · 남은 시간 · 비용
  pwsh tools/b1h/vast-b1h.ps1 watch                       status 를 1분마다, 끝난 청크를 10분마다 받아 옴. 다 끝나면 멈춤
  pwsh tools/b1h/vast-b1h.ps1 pull [-All]                 끝난 청크(-All 은 도는 청크까지)를 work/b1h/out 으로
  pwsh tools/b1h/vast-b1h.ps1 down -Yes                   전부 받아 온 뒤 서버 삭제 · R2 의 b1h/<실행 id>/ 삭제
  pwsh tools/b1h/vast-b1h.ps1 pack                        올릴 묶음만 만들어 크기 확인 (work/b1h/pkg.tar.gz)

원본 기보는 서버의 /dev/shm(메모리)에만 올리고, R2 에는 파생 결과(판 id · 수 번호 · 엔진 값)만 오간다.
서버는 마감(예산 ÷ 시간당 합계) · 끝남 · 업로드 실패 때 스스로 지운다(tools/b1h/server/watchdog.sh).
#>
param(
    [Parameter(Position = 0)][ValidateSet('offers', 'up', 'status', 'watch', 'pull', 'down', 'clean', 'pack', 'help')][string]$Command = 'help',
    [int]$Parts = 1,
    [int]$Top = 15,
    [long[]]$OfferIds,
    [switch]$Yes,
    [switch]$All,
    [string]$Rif,
    [int]$WatchSec = 60
)
$ErrorActionPreference = 'Stop'
$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Work = Join-Path $Repo 'work\b1h'
$Cfg = Import-PowerShellDataFile (Join-Path $PSScriptRoot 'settings.psd1')
$KvDir = Join-Path $env:USERPROFILE '.kata-vast'
$StatePath = Join-Path $KvDir 'b1h-state.json'
$Known = Join-Path $KvDir 'b1h_known_hosts'
$OutDir = Join-Path $Work 'out'
$PlanPath = Join-Path $Work 'plan.json'
$VastApi = 'https://console.vast.ai/api/v0'
# 윈도 기본 도구를 쓴다 — Git Bash 의 GNU tar 는 C:\ 경로를 원격 호스트로 읽는다.
function Tool([string]$win, [string]$name) { if (Test-Path $win) { return $win } return $name }
$TarExe = Tool "$env:SystemRoot\System32\tar.exe" 'tar'
$SshExe = Tool "$env:SystemRoot\System32\OpenSSH\ssh.exe" 'ssh'
$ScpExe = Tool "$env:SystemRoot\System32\OpenSSH\scp.exe" 'scp'

function Say([string]$m, [string]$c = 'Gray') { Write-Host $m -ForegroundColor $c }
function Ok([string]$m) { Write-Host "[OK] $m" -ForegroundColor Green }
function Warn([string]$m) { Write-Host "[!] $m" -ForegroundColor Yellow }
function Fail([string]$m) { Write-Host "[X] $m" -ForegroundColor Red; exit 1 }
function Now { [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }
function Fmt-H([double]$h) { if ($h -lt 1) { '{0:N0}분' -f ($h * 60) } else { '{0:N1}시간' -f $h } }

# ── 비밀값 (KataGomo 와 같은 파일) ──────────────────────────────────────
$SecretsPath = Join-Path $KvDir 'secrets.psd1'
if (-not (Test-Path $SecretsPath)) { Fail "비밀값 파일이 없습니다: $SecretsPath (KataGomo_VastAI_가이드.md 5장)" }
$Sec = Import-PowerShellDataFile $SecretsPath
foreach ($k in 'VastApiKey', 'R2AccountId', 'R2RwKeyId', 'R2RwSecret') {
    if ([string]::IsNullOrWhiteSpace([string]$Sec[$k])) { Fail "secrets.psd1 에 $k 가 없습니다" }
}

# ── R2 (S3 SigV4 쿼리 서명 — KataGomo vast.ps1 과 같다) ─────────────────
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
function R2-Delete([string]$Key) { Invoke-WebRequest -Method Delete -Uri (Get-R2Url 'DELETE' $Key) -TimeoutSec 60 | Out-Null }

# ── Vast API ────────────────────────────────────────────────────────
function Invoke-Vast([string]$Method, [string]$Path, $Body = $null) {
    $h = @{ Authorization = "Bearer $($Sec.VastApiKey)" }
    for ($i = 0; ; $i++) {
        try {
            if ($null -ne $Body) {
                return Invoke-RestMethod -Uri "$VastApi$Path" -Method $Method -Headers $h -Body ($Body | ConvertTo-Json -Depth 8 -Compress) -ContentType 'application/json' -TimeoutSec 60
            }
            return Invoke-RestMethod -Uri "$VastApi$Path" -Method $Method -Headers $h -TimeoutSec 60
        } catch {
            $code = 0; try { $code = [int]$_.Exception.Response.StatusCode } catch {}
            if (($code -eq 429 -or $code -ge 500 -or $code -eq 0) -and $i -lt 5) { Start-Sleep -Seconds (2 + 2 * $i); continue }
            throw "Vast API $Method $Path 실패: $($_.Exception.Message) $($_.ErrorDetails.Message)"
        }
    }
}
function Get-Instance($Id) { try { return (Invoke-Vast 'GET' "/instances/$Id/").instances } catch { return $null } }

# ── 상태 파일 ─────────────────────────────────────────────────────────
function Load-State { if (Test-Path $StatePath) { return Get-Content $StatePath -Raw | ConvertFrom-Json -AsHashtable } return $null }
function Save-State($s) { New-Item -ItemType Directory -Force $KvDir | Out-Null; $s | ConvertTo-Json -Depth 8 | Set-Content $StatePath -Encoding utf8 }

# ── 일의 양 ──────────────────────────────────────────────────────────
function Get-Plan { if (-not (Test-Path $PlanPath)) { Fail "계획이 없습니다: $PlanPath (pnpm exec tsx scripts/b1h/plan.ts …)" }; return Get-Content $PlanPath -Raw | ConvertFrom-Json }
function Remaining-Positions($plan) {
    $done = 0
    foreach ($c in $plan.chunks) {
        $f = Join-Path $OutDir ('chunk-{0:D4}.done' -f $c.id)
        if (Test-Path $f) { $done += $c.games.Count }
    }
    return [double]$plan.positions * (1 - $done / [double]$plan.games)
}
function Zen2-Hours($plan) {
    $scale = [double]$plan.params.nodes / 200000.0
    return (Remaining-Positions $plan) * $Cfg.NodesPerPosition * $scale / $Cfg.NpsPerZen2Vcpu / 3600.0
}
function Cpu-Factor([string]$name) {
    foreach ($r in $Cfg.CpuFactor) { if ($name -match $r.Re) { return [double]$r.F } }
    return [double]$Cfg.DefaultCpuFactor
}

# ── 오퍼 ──────────────────────────────────────────────────────────────
function Find-Offers {
    $q = @{
        rentable            = @{ eq = $true }
        rented              = @{ eq = $false }
        reliability         = @{ gte = $Cfg.MinReliability }
        cpu_cores_effective = @{ gte = $Cfg.MinCpu }
        disk_space          = @{ gte = $Cfg.DiskGB }
        inet_down           = @{ gte = $Cfg.MinInetDownMbps }
        direct_port_count   = @{ gte = 1 }
        dph_total           = @{ lte = $Cfg.MaxDph }
        cpu_arch            = @{ eq = 'amd64' }
        type                = 'on-demand'
        limit               = 1000
        order               = @(, @('dph_total', 'asc'))
    }
    $r = Invoke-Vast 'POST' '/bundles/' $q
    $seen = @{}
    $out = foreach ($o in @($r.offers)) {
        if (-not $o) { continue }
        $code = (([string]$o.geolocation) -split ',')[-1].Trim()
        if ($code -in @($Cfg.ExcludeRegions)) { continue }
        $cpu = [double]$o.cpu_cores_effective
        if ([double]$o.cpu_ram / 1024 -lt $cpu * $Cfg.MinRamPerCpuGB) { continue }
        if ($seen.ContainsKey([string]$o.machine_id)) { continue }
        $seen[[string]$o.machine_id] = 1
        $f = Cpu-Factor ([string]$o.cpu_name)
        [pscustomobject]@{
            Id = [long]$o.id; Machine = [string]$o.machine_id; Cpu = [int][Math]::Floor($cpu); CpuName = ([string]$o.cpu_name) -replace '\s+Processor|\(R\)|®', ''
            Factor = $f; Units = $cpu * $f; Dph = [double]$o.dph_total; RamGB = [int]([double]$o.cpu_ram / 1024)
            Geo = [string]$o.geolocation; Rel = [double]($o.reliability2 ?? $o.reliability); Ver = [string]$o.verification
            Score = [double]$o.dph_total / ($cpu * $f)
        }
    }
    return @($out | Sort-Object Score)
}
function Show-Offers($offers, $plan) {
    $h0 = Zen2-Hours $plan
    Say ('   {0,-10} {1,4} {2,-32} {3,4} {4,7} {5,5} {6,8} {7,8} {8,-18}' -f 'id', 'vCPU', 'CPU', '계수', '$/h', 'RAM', '혼자 시간', '혼자 비용', '지역')
    foreach ($o in $offers) {
        $h = $h0 / $o.Units
        Say ('   {0,-10} {1,4} {2,-32} {3,4:N2} {4,7:N3} {5,5} {6,8} {7,8:N2} {8,-18}' -f $o.Id, $o.Cpu, ($o.CpuName.Substring(0, [Math]::Min(32, $o.CpuName.Length))), $o.Factor, $o.Dph, $o.RamGB, (Fmt-H $h), ($h * $o.Dph), $o.Geo)
    }
}
function Plan-Summary($picked, $plan) {
    $units = ($picked | Measure-Object Units -Sum).Sum
    $dph = ($picked | Measure-Object Dph -Sum).Sum
    $h = (Zen2-Hours $plan) / $units
    $cap = ($Cfg.BudgetUsd - $Cfg.ReserveUsd) / $dph
    return [pscustomobject]@{ Hours = $h; Cost = $h * $dph + 0.25 * $dph; Dph = $dph; CapHours = $cap }
}

# ── SSH ──────────────────────────────────────────────────────────────
function Ssh-Endpoint($inst) {
    $p = $null
    try { $p = $inst.ports.'22/tcp'[0].HostPort } catch {}
    if ($p -and $inst.public_ipaddr) { return @{ Host = ([string]$inst.public_ipaddr).Trim(); Port = [int]$p } }
    if ($inst.ssh_host -and $inst.ssh_port) { return @{ Host = [string]$inst.ssh_host; Port = [int]$inst.ssh_port } }
    return $null
}
function Ssh-Args($ep) { @('-p', "$($ep.Port)", '-o', 'StrictHostKeyChecking=no', '-o', "UserKnownHostsFile=$Known", '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=30', '-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR', "root@$($ep.Host)") }
function Ssh-Run($ep, [string]$cmd, [int]$TimeoutSec = 120) {
    $o = & $SshExe @(Ssh-Args $ep) $cmd 2>&1
    return @{ Code = $LASTEXITCODE; Out = ($o -join "`n") }
}
function Ssh-Fetch($ep, [string]$cmd, [string]$file) {
    # 바이너리 출력은 PowerShell 파이프를 거치지 않게 파일로 바로 받는다
    $a = (Ssh-Args $ep) + @($cmd)
    $p = Start-Process -FilePath $SshExe -ArgumentList $a -RedirectStandardOutput $file -RedirectStandardError "$file.err" -NoNewWindow -PassThru -Wait
    return $p.ExitCode -eq 0
}
function Scp-Put($ep, [string]$local, [string]$remote) {
    & $ScpExe -P "$($ep.Port)" -o StrictHostKeyChecking=no -o "UserKnownHostsFile=$Known" -o ConnectTimeout=15 -o BatchMode=yes -o LogLevel=ERROR -q $local "root@$($ep.Host):$remote"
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
function Release-Tag {
    if ($Cfg.ReleaseTag) { return $Cfg.ReleaseTag }
    $rel = Invoke-RestMethod "https://api.github.com/repos/$($Cfg.Repo)/releases?per_page=50" -TimeoutSec 30
    $t = @($rel | Where-Object { $_.tag_name -like 'b1h-engine-*' } | Sort-Object { [int]($_.tag_name -replace '\D', '') } -Descending)[0]
    if (-not $t) { Fail 'b1h-engine-* 릴리스가 없습니다 (.github/workflows/b1h-engine.yml 을 먼저 돌리세요)' }
    return $t.tag_name
}
function Build-Package($plan) {
    $deploy = Join-Path $Work 'deploy'
    Push-Location $Repo
    try { & pnpm exec tsx scripts/b1h/bundle.ts | Out-Host; if ($LASTEXITCODE) { Fail '묶음 빌드 실패' } } finally { Pop-Location }
    $rifPath = Latest-Rif
    $sha = (Get-FileHash $rifPath -Algorithm SHA256).Hash.ToLower()
    if ($sha -ne $plan.rif.sha256) { Fail "rif 가 계획을 만든 파일과 다릅니다 ($rifPath)" }
    $stage = Join-Path $Work 'pkg-stage'
    Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force (Join-Path $stage 'old') | Out-Null
    Copy-Item -Recurse "$deploy\*" $stage
    Copy-Item $PlanPath (Join-Path $stage 'plan.json')
    Copy-Item $rifPath (Join-Path $stage 'renjunet.rif')
    $old = Old-EngineDir
    foreach ($f in 'pbrain-rapfi-linux-clang-sse', 'pbrain-rapfi-linux-clang-avx2', 'pbrain-rapfi-linux-clang-avx512vnni', 'config.toml', 'mix9svqfreestyle_bsmix.bin.lz4', 'mix9svqstandard_bs15.bin.lz4', 'mix9svqrenju_bs15_black.bin.lz4', 'mix9svqrenju_bs15_white.bin.lz4', 'model210901.bin') {
        Copy-Item (Join-Path $old $f) (Join-Path $stage "old\$f")
    }
    if (Test-Path $OutDir) { Copy-Item -Recurse $OutDir (Join-Path $stage 'out') }
    $pkg = Join-Path $Work 'pkg.tar.gz'
    Remove-Item $pkg -ErrorAction SilentlyContinue
    & $TarExe -czf $pkg -C $stage .
    if ($LASTEXITCODE) { Fail '묶기 실패' }
    Remove-Item -Recurse -Force $stage
    Ok ("묶음 {0:N1}MB (rif · 계획 · 채점기 · 옛 엔진{1})" -f ((Get-Item $pkg).Length / 1MB), $(if (Test-Path $OutDir) { ' · 이어 돌릴 결과' } else { '' }))
    return $pkg
}

$Onstart = @"
mkdir -p /root/b1h
cat > /root/b1h/watchdog.sh <<'B1HEOF'
$((Get-Content (Join-Path $PSScriptRoot 'server\watchdog.sh') -Raw) -replace "`r", '')
B1HEOF
nohup bash /root/b1h/watchdog.sh > /dev/null 2>&1 &
"@ -replace "`r", ''

# ── 명령 ──────────────────────────────────────────────────────────────
function Cmd-Offers {
    $plan = Get-Plan
    $offers = Find-Offers
    Say ("남은 일: 국면 {0:N0} · Zen2 vCPU 기준 {1:N0} 시간 (노드 {2:N0}, 국면당 {3:N0} 노드 · vCPU 당 {4:N0} nps 추정)" -f (Remaining-Positions $plan), (Zen2-Hours $plan), $plan.params.nodes, $Cfg.NodesPerPosition, $Cfg.NpsPerZen2Vcpu) Cyan
    Show-Offers ($offers | Select-Object -First $Top) $plan
    # 빠른 쪽: 혼자 돌려도 예산의 80% 안에 드는 오퍼 중 큰 순(조합의 비용은 대략 일 × 시간당 합 ÷ 속도 합이라 각자가 예산 안이면 조합도 안이다)
    $h0 = Zen2-Hours $plan
    $cap = ($Cfg.BudgetUsd - $Cfg.ReserveUsd) * 0.8
    $fast = @($offers | Where-Object { ($h0 / $_.Units + 0.25) * $_.Dph -le $cap } | Sort-Object Units -Descending | Select-Object -First 6)
    Say "빠른 쪽(혼자 돌려도 `$$('{0:N2}' -f $cap) 안에 드는 것 중 큰 순):" Cyan
    Show-Offers $fast $plan
    $fs = Plan-Summary @($fast | Select-Object -First $Parts) $plan
    Say ("  큰 {0}대(-OfferIds {1}): 예상 {2}, 약 `${3:N2} (시간당 `${4:N3})" -f [Math]::Min($Parts, $fast.Count), ((@($fast | Select-Object -First $Parts) | ForEach-Object Id) -join ','), (Fmt-H $fs.Hours), $fs.Cost, $fs.Dph) Cyan
    $picked = @($offers | Select-Object -First $Parts)
    $s = Plan-Summary $picked $plan
    Say ("값 효율 상위 {0}대: 예상 {1}, 약 `${2:N2} (시간당 `${3:N3}) · 예산 `${4} 마감 {5}" -f $picked.Count, (Fmt-H $s.Hours), $s.Cost, $s.Dph, $Cfg.BudgetUsd, (Fmt-H $s.CapHours)) Cyan
}

function Cmd-Up {
    $st = Load-State
    if ($st -and @($st.parts | Where-Object { Get-Instance $_.id }).Count) { Fail "실행 $($st.run) 의 서버가 아직 있습니다 (status · down)" }
    if ($Parts -lt 1 -or $Parts -gt $Cfg.MaxParts) { Fail "-Parts 는 1~$($Cfg.MaxParts)" }
    $plan = Get-Plan
    $tag = Release-Tag
    $offers = Find-Offers
    $picked = if ($OfferIds) { @($offers | Where-Object { $_.Id -in $OfferIds }) } else { @($offers | Select-Object -First $Parts) }
    if ($picked.Count -lt $Parts) { Fail "고를 오퍼가 모자랍니다 ($($picked.Count)/$Parts)" }
    $s = Plan-Summary $picked $plan
    Say "엔진 릴리스 $tag · 노드 $($plan.params.nodes) · 남은 국면 $([int](Remaining-Positions $plan))" Cyan
    Show-Offers $picked $plan
    Say ("예상 {0}, 약 `${1:N2} · 시간당 `${2:N3} · 예산 `${3} 에서 마감 {4} 뒤 (넘으면 그때까지의 결과만 — 판 순서를 섞어 두어 고른 표본이 된다)" -f (Fmt-H $s.Hours), $s.Cost, $s.Dph, $Cfg.BudgetUsd, (Fmt-H $s.CapHours)) Cyan
    if ($s.Cost -gt $Cfg.BudgetUsd) { Warn "예상 비용이 예산을 넘습니다 — 마감에서 멈춥니다" }
    if (-not $Yes) { Say '만들려면 -Yes 를 붙여 다시 실행하세요 (지금은 아무것도 만들지 않았습니다)' Yellow; return }

    $pkg = Build-Package $plan
    $run = (Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmss')
    $created = Now
    $deadline = $created + [long]($s.CapHours * 3600)
    $state = @{ run = $run; tag = $tag; created = $created; deadline = $deadline; budget = $Cfg.BudgetUsd; parts = @() }
    $k = 0
    foreach ($o in $picked) {
        $label = "$($Cfg.Label)-$run-p$k"
        $body = @{
            client_id = 'me'; image = $Cfg.Image; disk = $Cfg.DiskGB; label = $label
            runtype = 'ssh_direct'; onstart = $Onstart
            env = @{ B1H_DEADLINE = [string]$deadline; B1H_GO_MIN = [string]$Cfg.GoWaitMin }
        }
        $r = Invoke-Vast 'PUT' "/asks/$($o.Id)/" $body
        if (-not $r.success -or -not $r.new_contract) { Fail "생성 실패: $($r | ConvertTo-Json -Compress)" }
        Ok "p$k 생성 #$($r.new_contract) · $($o.CpuName) $($o.Cpu) vCPU · `$$('{0:N3}' -f $o.Dph)/h · $($o.Geo)"
        $state.parts += @{ k = $k; id = [long]$r.new_contract; label = $label; dph = $o.Dph; cpu = $o.Cpu; cpuName = $o.CpuName; units = $o.Units; geo = $o.Geo; machine = $o.Machine }
        $k++
    }
    $state.parts | ForEach-Object { $_.uploaded = $false }
    Save-State $state

    $t0 = Now
    $left = @($state.parts)
    while ($left.Count) {
        if ((Now) - $t0 -gt 900) { Warn "15분 안에 SSH 가 열리지 않은 서버: $(($left | ForEach-Object { "p$($_.k)" }) -join ', ') — 서버가 $($Cfg.GoWaitMin)분 뒤 스스로 지웁니다. down 으로 지우세요"; break }
        Start-Sleep -Seconds 10
        foreach ($p in @($left)) {
            $inst = Get-Instance $p.id
            if (-not $inst) { continue }
            if ($inst.actual_status -ne 'running') { Say "   p$($p.k): $($inst.actual_status) $($inst.status_msg)" DarkGray; continue }
            $ep = Ssh-Endpoint $inst
            if (-not $ep) { continue }
            if ((Ssh-Run $ep 'true').Code -ne 0) { Say "   p$($p.k): SSH 대기" DarkGray; continue }
            $p.ssh = $ep
            $conf = @(
                "export REPO='$($Cfg.Repo)'", "export TAG='$tag'", "export PART='$($p.k)'", "export PARTS='$($state.parts.Count)'",
                "export DPH='$($p.dph)'", "export CREATED='$created'", "export B1H_DEADLINE='$deadline'", "export AUTO_DESTROY=1",
                "export OUT_PUT='$(Get-R2Url 'PUT' "$($Cfg.R2Prefix)/$run/p$($p.k)-out.tar.gz" 604800)'",
                "export STATUS_PUT='$(Get-R2Url 'PUT' "$($Cfg.R2Prefix)/$run/p$($p.k)-status.json" 604800)'",
                "export LOG_PUT='$(Get-R2Url 'PUT' "$($Cfg.R2Prefix)/$run/p$($p.k)-log.txt" 604800)'"
            ) -join "`n"
            $confFile = Join-Path $Work "conf-p$($p.k).env"
            [IO.File]::WriteAllText($confFile, $conf + "`n")
            Say "   p$($p.k): 업로드 중 ($($ep.Host):$($ep.Port))" DarkGray
            if (-not (Scp-Put $ep $pkg '/root/b1h/pkg.tar.gz') -or -not (Scp-Put $ep $confFile '/root/b1h/conf.env')) { Warn "p$($p.k): 업로드 실패 — 다시 시도"; continue }
            Remove-Item $confFile
            $setup = 'set -e; cd /root/b1h; mkdir -p pkg; tar -xzf pkg.tar.gz -C pkg; rm -f pkg.tar.gz; ' +
            'a=$(df -k /dev/shm | awk ''NR==2{print $4}''); if [ "${a:-0}" -gt 150000 ]; then mkdir -p /dev/shm/b1h; mv pkg/renjunet.rif /dev/shm/b1h/; fi; ' +
            '[ -d pkg/out ] && [ ! -d out ] && mv pkg/out out; touch GO; nohup bash pkg/server/go.sh > /dev/null 2>&1 & echo started'
            $r = Ssh-Run $ep $setup
            if ($r.Code -ne 0) { Warn "p$($p.k): 시작 실패 $($r.Out)"; continue }
            $p.uploaded = $true
            Ok "p$($p.k): 채점 시작 (엔진 받기 · ISA 검사 · 이력 탐침 뒤 채점)"
            $left = @($left | Where-Object { $_.k -ne $p.k })
            Save-State $state
        }
    }
    Save-State $state
    Say "마감: $([DateTimeOffset]::FromUnixTimeSeconds($deadline).ToLocalTime().ToString('MM-dd HH:mm')) · 진행은 status / watch" Cyan
}

function Part-Status($p, $st) {
    $inst = Get-Instance $p.id
    $s = $null
    if ($inst -and $p.ssh) {
        $r = Ssh-Run $p.ssh 'cat /root/b1h/out/status.json 2>/dev/null; echo; echo "@@"; tail -n 3 /root/b1h/go.log 2>/dev/null; echo "@@"; cat /root/b1h/FINISHED 2>/dev/null'
        if ($r.Code -eq 0) {
            $parts = $r.Out -split '@@'
            try { $s = $parts[0] | ConvertFrom-Json } catch {}
            $p.lastLog = $parts[1].Trim(); $p.finished = $parts[2].Trim()
        }
    }
    if (-not $s) {
        $tmp = Join-Path $Work "p$($p.k)-status.json"
        if (R2-Get "$($Cfg.R2Prefix)/$($st.run)/p$($p.k)-status.json" $tmp) { $s = Get-Content $tmp -Raw | ConvertFrom-Json }
    }
    return @{ Inst = $inst; S = $s }
}

function Cmd-Status([switch]$Quiet) {
    $st = Load-State
    if (-not $st) { Say '실행 기록이 없습니다'; return $null }
    $el = ((Now) - $st.created) / 3600.0
    $cost = 0.0; $alive = 0; $doneParts = 0
    Say ("실행 {0} · 경과 {1} · 마감까지 {2}" -f $st.run, (Fmt-H $el), (Fmt-H ([Math]::Max(0, ($st.deadline - (Now)) / 3600.0)))) Cyan
    foreach ($p in $st.parts) {
        $x = Part-Status $p $st
        $cost += $p.dph * $el
        if ($x.Inst) { $alive++ }
        $s = $x.S
        $line = "   p$($p.k) #$($p.id) $($p.cpuName) $($p.cpu)vCPU · " + $(if ($x.Inst) { $x.Inst.actual_status } else { '삭제됨' })
        if ($s) {
            $line += (" · 국면 {0:N0}/{1:N0} ({2:P1}) · 엔진당 {3:N0} nps · 남은 {4} · 서버 집계 `${5}{6}" -f $s.positionsDone, $s.positionsTotal, ($s.positionsDone / [Math]::Max(1, $s.positionsTotal)), $s.npsPerEngine, $(if ($s.etaSec) { Fmt-H ($s.etaSec / 3600.0) } else { '?' }), $s.costUsd, $(if ($s.projectedUsd) { " (예상 `$$($s.projectedUsd))" } else { '' }))
            if ($s.final) { $doneParts++ }
        } elseif ($p.lastLog) { $line += " · $($p.lastLog -replace "`n", ' / ')" }
        if (-not $x.Inst) { $doneParts++ }
        Say $line
    }
    Say ("   비용(시간 × 시간당, 서버가 있던 동안의 상한) 약 `${0:N2} / 예산 `${1}" -f $cost, $st.budget) Cyan
    Save-State $st
    return @{ State = $st; Alive = $alive; DoneParts = $doneParts }
}

function Merge-Chunks([string]$from) {
    # 청크 파일은 더 긴 쪽(끝난 판이 더 많은 쪽)을 남긴다. .done 은 있으면 그대로.
    New-Item -ItemType Directory -Force $OutDir | Out-Null
    $n = 0
    foreach ($f in Get-ChildItem $from -File) {
        $dst = Join-Path $OutDir $f.Name
        if ($f.Name -like 'chunk-*.jsonl') {
            if (-not (Test-Path $dst) -or (Get-Item $dst).Length -lt $f.Length) { Copy-Item $f.FullName $dst -Force; $n++ }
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
        $tmp = Join-Path $Work "pull-p$($p.k)"
        Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
        New-Item -ItemType Directory -Force $tmp | Out-Null
        $tgz = Join-Path $Work "pull-p$($p.k).tar.gz"
        $got = $false
        if ((Get-Instance $p.id) -and $p.ssh) {
            $have = @(Get-ChildItem $OutDir -Filter 'chunk-*.done' -ErrorAction SilentlyContinue | ForEach-Object { $_.BaseName })
            $r = Ssh-Run $p.ssh 'cd /root/b1h/out 2>/dev/null && ls'
            if ($r.Code -eq 0) {
                $names = @($r.Out -split "`n" | Where-Object { $_ })
                $want = foreach ($n in $names) {
                    if ($n -match '^(chunk-\d+)\.done$' -and $Matches[1] -notin $have) { $n; "$($Matches[1]).jsonl" }
                    elseif ($All -and $n -match '^chunk-\d+\.jsonl$' -and ($n -replace '\.jsonl$', '') -notin $have) { $n }
                    elseif ($n -notlike 'chunk-*') { $n }
                }
                $want = @($want | Select-Object -Unique)
                if ($want.Count) {
                    $list = Join-Path $Work "pull-p$($p.k).list"
                    [IO.File]::WriteAllText($list, (($want -join "`n") + "`n"))
                    if ((Scp-Put $p.ssh $list '/root/b1h/pull.list') -and (Ssh-Fetch $p.ssh 'cd /root/b1h/out && tar -czf - -T /root/b1h/pull.list' $tgz)) {
                        & $TarExe -xzf $tgz -C $tmp; $got = ($LASTEXITCODE -eq 0)
                    }
                    Remove-Item $list -ErrorAction SilentlyContinue
                } else { $got = $true }
            }
        }
        if (-not $got) {
            if (R2-Get "$($Cfg.R2Prefix)/$($st.run)/p$($p.k)-out.tar.gz" $tgz) {
                & $TarExe -xzf $tgz -C $tmp
                if (Test-Path (Join-Path $tmp 'out')) { Get-ChildItem (Join-Path $tmp 'out') | Move-Item -Destination $tmp }
                $got = $true; Say "   p$($p.k): R2 체크포인트에서" DarkGray
            }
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
    $done = @(Get-ChildItem $OutDir -Filter 'chunk-*.done').Count
    $plan = Get-Plan
    Say "   로컬 결과: 끝난 청크 $done / $($plan.chunks.Count) ($OutDir)" Cyan
}

function Cmd-Watch {
    $lastPull = 0
    while ($true) {
        $x = Cmd-Status
        if (-not $x) { return }
        if ((Now) - $lastPull -ge 600) { Cmd-Pull; $lastPull = Now }
        if ($x.DoneParts -ge $x.State.parts.Count) { $script:All = [switch]$true; Cmd-Pull; Ok '모든 파트가 끝났습니다 — down -Yes 로 정리하세요'; return }
        Start-Sleep -Seconds $WatchSec
    }
}

function Cmd-Clean($st) {
    $keys = R2-List "$($Cfg.R2Prefix)/$($st.run)/"
    foreach ($k in $keys) { R2-Delete $k }
    Ok "R2 $($Cfg.R2Prefix)/$($st.run)/ 지움 ($($keys.Count)개)"
}

function Cmd-Down {
    $st = Load-State
    if (-not $st) { Fail '실행 기록이 없습니다' }
    if (-not $Yes) { Say '서버를 지우려면 -Yes 를 붙이세요 (먼저 모든 결과를 받아 옵니다)' Yellow; return }
    $script:All = [switch]$true
    Cmd-Pull
    foreach ($p in $st.parts) {
        if (Get-Instance $p.id) { Invoke-Vast 'DELETE' "/instances/$($p.id)/" | Out-Null; Ok "p$($p.k) #$($p.id) 삭제" }
    }
    Cmd-Clean $st
    Remove-Item $StatePath
    Ok '정리 끝 (원본 기보는 서버와 함께 사라졌고, R2 의 중간 파일도 지웠습니다)'
}

switch ($Command) {
    'offers' { Cmd-Offers }
    'up' { Cmd-Up }
    'status' { Cmd-Status | Out-Null }
    'watch' { Cmd-Watch }
    'pull' { Cmd-Pull }
    'down' { Cmd-Down }
    'clean' { $st = Load-State; if ($st) { Cmd-Clean $st } }
    'pack' { Build-Package (Get-Plan) | Out-Null }
    default { Get-Help $PSCommandPath; (Get-Content $PSCommandPath -TotalCount 20) -join "`n" | Out-Host }
}
