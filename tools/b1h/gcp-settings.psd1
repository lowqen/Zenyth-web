@{
    # =====================================================================
    # gcp-b1h.ps1 설정 (비밀값 없음. R2 키는 %USERPROFILE%\.kata-vast\secrets.psd1)
    # =====================================================================
    Project        = 'project-36642432-dcba-43b6-ae9'

    # --- 예산 (2026-12-08: 크레딧 ₩401,504 ≈ $289 에서 N=300만 전수) ------
    #  마감 = 만든 때 + (BudgetUsd - ReserveUsd) ÷ 시간당 합계(예상 × 2 + 2시간, 6.5일을 넘지 않게). 서버가 마감에 스스로 지우고,
    #  GCP 도 HardStopExtraMin 뒤에 VM 을 끈다(termination-time). watch 는 마감 뒤에는 다시 켜지 않는다.
    BudgetUsd        = 230
    ReserveUsd       = 5
    HardStopExtraMin = 45

    # --- 계획 · 결과 (work/b1h 아래, git 에 올리지 않는다) -------------------
    Plan           = 'plan-3m.json'
    Out            = 'out-3m'

    # --- 엔진 릴리스 · R2 (vast-b1h 와 같다) ---------------------------------
    Repo           = 'lowqen/Zenyth-web'
    ReleaseTag     = 'b1h-engine-3'
    R2Bucket       = 'kata-bundle'
    R2Prefix       = 'b1h'

    # --- VM ---------------------------------------------------------------
    Image          = 'ubuntu-2404-lts-amd64'
    ImageProject   = 'ubuntu-os-cloud'
    DiskGB         = 20
    DiskType       = 'pd-balanced'
    Label          = 'b1h'
    GoWaitMin      = 40       # 만든 뒤 이 안에 업로드(GO)가 안 끝나면 서버가 스스로 지움
    ServiceAccount = 'b1h-runner'      # setup 이 만든다. 자기 VM · 디스크 삭제 권한만
    CustomRole     = 'b1hSelfDelete'
    SshUser        = 'b1h'

    # --- 속도 (2026-12-08 실측: c3d EPYC 9B14, 16 vCPU 를 다 채우고 노드 200만 · 후보 6) ---
    NpsPerVcpu     = 187000
    #  국면 하나의 평균 노드 = (QuickNodes + NodeFactor × N) × Margin  (로컬 200판 시험의 비율)
    QuickNodes     = 10000
    NodeFactor     = 1.113
    Margin         = 1.14

    # --- 리전 · Spot 단가 (Cloud Billing 카탈로그 2026-12-08, vCPU 하나 · 메모리 GB 하나 시간당 USD) ---
    #  c3d 가 없는 존은 빼 두었다. 디스크 · 외부 IP 는 VM 마다 시간당 DiskIpUsd.
    Regions = @{
        'australia-southeast1' = @{ Zones = @('australia-southeast1-c'); Core = 0.00404; Ram = 0.00054 }
        'us-central1'          = @{ Zones = @('us-central1-a', 'us-central1-b', 'us-central1-c', 'us-central1-f'); Core = 0.00709; Ram = 0.00095 }
        'us-east1'             = @{ Zones = @('us-east1-b', 'us-east1-c', 'us-east1-d'); Core = 0.00709; Ram = 0.00095 }
        # 2026-12-09 C3D 128 승인(us-west1 리전 CPUS 는 100). europe-west4 는 2.6배 비싸 마지막 수단
        'us-west1'             = @{ Zones = @('us-west1-a', 'us-west1-c'); Core = 0.00709; Ram = 0.00095 }
        'europe-west4'         = @{ Zones = @('europe-west4-a', 'europe-west4-b', 'europe-west4-c'); Core = 0.01862; Ram = 0.00249 }
    }
    RamPerVcpuGB   = 2        # highcpu
    DiskIpUsd      = 0.006

    # --- 대체 (배치의 VM 을 자리가 없어 못 만들면 이 순서로, 할당량 안에서 잃은 vCPU 만큼까지) ---
    Fallbacks = @(
        @{ Region = 'australia-southeast1'; Type = 'c3d-highcpu-30' }
        @{ Region = 'australia-southeast1'; Type = 'c3d-highcpu-30' }
        @{ Region = 'us-east1'; Type = 'c3d-highcpu-30' }
        @{ Region = 'us-east1'; Type = 'c3d-highcpu-16' }
        @{ Region = 'us-central1'; Type = 'c3d-highcpu-8' }
        @{ Region = 'us-east1'; Type = 'c3d-highcpu-4' }
    )

    # --- 도우미 (boost). 끝난 파트가 비운 할당량에 이 순서로 띄운다(같은 줄은 자리가 남는 만큼 여러 대) ---
    Boost = @(
        @{ Region = 'us-central1'; Type = 'c3d-highcpu-60' }
        @{ Region = 'us-east1'; Type = 'c3d-highcpu-60' }
        @{ Region = 'us-west1'; Type = 'c3d-highcpu-60' }
        @{ Region = 'australia-southeast1'; Type = 'c3d-highcpu-60' }
        @{ Region = 'us-central1'; Type = 'c3d-highcpu-30' }
        @{ Region = 'us-east1'; Type = 'c3d-highcpu-30' }
        @{ Region = 'us-west1'; Type = 'c3d-highcpu-30' }
        @{ Region = 'us-central1'; Type = 'c3d-highcpu-16' }
        @{ Region = 'us-east1'; Type = 'c3d-highcpu-16' }
        @{ Region = 'us-west1'; Type = 'c3d-highcpu-16' }
        # 16코어 미만은 청크 하나에 몇 시간이 걸려 막판 꼬리가 되므로 쓰지 않는다. 미국이 차면 유럽(2.6배 비싸지만 양이 작다)
        @{ Region = 'europe-west4'; Type = 'c3d-highcpu-60' }
        @{ Region = 'europe-west4'; Type = 'c3d-highcpu-30' }
        @{ Region = 'europe-west4'; Type = 'c3d-highcpu-16' }
    )

    # --- 배치 (-Layout). VM 하나가 파트 하나, 청크는 vCPU 비율로 나눈다 -----
    Layouts = @{
        'syd+us'   = @(
            @{ Region = 'australia-southeast1'; Type = 'c3d-highcpu-60' }
            @{ Region = 'australia-southeast1'; Type = 'c3d-highcpu-60' }
            @{ Region = 'us-central1'; Type = 'c3d-highcpu-60' }
            @{ Region = 'us-central1'; Type = 'c3d-highcpu-60' }
        )
        'us'       = @(
            @{ Region = 'us-central1'; Type = 'c3d-highcpu-60' }
            @{ Region = 'us-central1'; Type = 'c3d-highcpu-60' }
            @{ Region = 'us-east1'; Type = 'c3d-highcpu-60' }
            @{ Region = 'us-east1'; Type = 'c3d-highcpu-60' }
        )
        # 2026-12-08 시드니 C3D 는 70 만 승인(리전 CPUS 증설은 거절) → 시드니 60 한 대 + 미국 196
        'syd60+us' = @(
            @{ Region = 'australia-southeast1'; Type = 'c3d-highcpu-60' }
            @{ Region = 'us-central1'; Type = 'c3d-highcpu-60' }
            @{ Region = 'us-central1'; Type = 'c3d-highcpu-60' }
            @{ Region = 'us-east1'; Type = 'c3d-highcpu-60' }
            @{ Region = 'us-east1'; Type = 'c3d-highcpu-16' }
        )
        'us+syd16' = @(
            @{ Region = 'us-central1'; Type = 'c3d-highcpu-60' }
            @{ Region = 'us-central1'; Type = 'c3d-highcpu-60' }
            @{ Region = 'us-east1'; Type = 'c3d-highcpu-60' }
            @{ Region = 'us-east1'; Type = 'c3d-highcpu-60' }
            @{ Region = 'australia-southeast1'; Type = 'c3d-highcpu-16' }
        )
        # 흐름 시험: 작은 계획(-Plan)과 함께. 몇 분 안에 끝나고 스스로 지운다
        'smoke'    = @(
            @{ Region = 'us-central1'; Type = 'c3d-highcpu-4' }
        )
    }
}
