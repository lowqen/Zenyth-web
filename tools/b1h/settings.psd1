@{
    # =====================================================================
    # vast-b1h.ps1 설정 (비밀값 없음 — 비밀값은 KataGomo 와 같은 %USERPROFILE%\.kata-vast\secrets.psd1)
    # =====================================================================

    # --- 예산 (2026-12-07 결정: 한 번 실행 상한 $6.5) ----------------------
    BudgetUsd      = 6.5
    ReserveUsd     = 0.4      # 켜기 · 업로드 · 마지막 업로드 몫. 마감 = (예산 - 이것) ÷ 시간당 합계
    MaxParts       = 4

    # --- 엔진 릴리스 (b1h-engine.yml 이 올린다) -----------------------------
    Repo           = 'lowqen/Zenyth-web'
    ReleaseTag     = ''       # 비우면 가장 최근 b1h-engine-* 릴리스

    # --- R2 (KataGomo 의 kata-bundle 버킷, b1h/<실행 id>/ 아래. down 이 지운다) ---
    R2Bucket       = 'kata-bundle'
    R2Prefix       = 'b1h'

    # --- 인스턴스 ---------------------------------------------------------
    Image          = 'node:26'   # node · curl · tar 가 들어 있는 데비안 이미지
    DiskGB         = 24
    Label          = 'b1h'
    GoWaitMin      = 40       # 만든 뒤 이 안에 업로드(GO)가 안 끝나면 서버가 스스로 지움

    # --- 오퍼 조건 (Rapfi 는 CPU 만 쓴다 — GPU 는 보지 않는다) ---------------
    MinCpu         = 64       # cpu_cores_effective (Vast 가 이 인스턴스에 주는 vCPU)
    MinRamPerCpuGB = 0.35     # 엔진 하나 ≈ 100MB + 옛 엔진(표본에서만)
    MinReliability = 0.97
    MinInetDownMbps = 100
    ExcludeRegions = @('CN')  # GitHub 접속이 막히거나 느릴 수 있음
    MaxDph         = 3.0

    # --- CPU 계열별 vCPU 하나의 상대 속도 (Zen2 = 1). 파일럿에서 잰 값으로 고친다 ---
    #  위에서부터 처음 맞는 것. 정규식은 cpu_name 에 댄다.
    CpuFactor = @(
        @{ Re = 'EPYC 9[0-9]{3}|EPYC 4[0-9]{3}'; F = 1.5 }          # Zen4 · Zen5 (AVX-512 VNNI)
        @{ Re = 'Ryzen 9 [79]9[0-9]0X|Threadripper (PRO )?7'; F = 1.7 }
        @{ Re = 'EPYC 7[0-9]{2}3|EPYC 7[A-Z0-9]{2}3|EPYC 7C13|EPYC 7B13'; F = 1.25 }   # Zen3
        @{ Re = 'Ryzen 9 5950X|Threadripper (PRO )?5'; F = 1.35 }
        @{ Re = 'EPYC 7[0-9A-Z]{2}2|EPYC 7B12|EPYC 7K62|EPYC 7H12'; F = 1.0 }           # Zen2
        @{ Re = '(Platinum|Gold) [86][45][0-9]{2}'; F = 1.3 }       # Sapphire/Emerald Rapids
        @{ Re = '(Platinum|Gold) [86]3[0-9]{2}'; F = 1.1 }          # Ice Lake
        @{ Re = '(Platinum|Gold|Silver) [4-8][12][0-9]{2}'; F = 0.9 } # Skylake · Cascade Lake
        @{ Re = 'E5-2[0-9]{3}.*v[34]|E7-[0-9]{4}'; F = 0.7 }        # Haswell · Broadwell
    )
    DefaultCpuFactor = 0.8

    # --- 일의 양 추정 (파일럿에서 고친다) ------------------------------------
    #  Zen2 vCPU 하나가 하이퍼스레딩까지 다 찬 상태에서 내는 nps × 효율
    NpsPerZen2Vcpu = 212000
    #  국면 하나의 평균 노드(1차 훑기 + 본 채점 + 후보 밖 수 + 표본). 노드 20만 기준, 로컬 시험의 비율로 계산
    NodesPerPosition = 265000
}
