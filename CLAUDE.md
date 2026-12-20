# Zenyth Web — 작업 규칙

브라우저에서 도는 오목 · 렌주 엔진 앱(Rapfi WASM, React + Vite, 서버 없음). 사용자와는 한국어로 이야기한다.
자세한 설계는 `docs/`(봇은 `docs/봇-대국-설계.md`, 도구 판은 `docs/toolchain.md`)에 있다.

## 진행 방식

- **일이 끝나면 바로 main 에 합친다.** 작업 브랜치에 push 한 뒤 main 으로 fast-forward push 한다(PR 은 요청할 때만).
  합치기 전에 `git fetch origin main` 으로 다른 세션이 올린 커밋이 있는지 보고, 있으면 덮지 말고 merge 한다.
- 합친 뒤 main 의 CI(`web` · `deploy` · `desktop` · `screenshots`)가 통과하는지 확인한다.
- 원래 PC 의 `work/` 에만 있는 자료가 필요한 일도, 판을 다시 둬서 되는 일이면 **GitHub Actions 로 돌린다**(대국은 판 번호에서
  씨앗이 나와 어디서 둬도 같은 판이다). 클라우드 세션에서는 Actions 아티팩트를 받을 수 없으니, 워크플로가 결과를 브랜치에
  커밋하게 한다(`bot-arena.yml` 의 `commit` · `with_run`, `bot-fix2-report.yml` 등). 그 워크플로가 도는 동안 같은 브랜치에
  push 하지 않는다.
- 판단 규칙(통과 기준)을 결과를 보고 바꾸지 않는다. 바꿔야 하면 사용자에게 묻고, 문서에 «사용자 결정(날짜)»로 적는다.

## 확인

```
pnpm typecheck && pnpm lint && pnpm format:check && pnpm test && pnpm build
```

- 화면을 바꾸면 `scripts/i18n-smoke.ts` · `scripts/smoke.ts`(빌드 후)도 돌린다. 영어 화면은 글이 길어 잘리기 쉽다.
- 새 한국어 문구는 `src/i18n/en.ts` 에 번역을 더하고, 안 쓰게 된 줄은 지운다(시험이 본다).
- 로컬 Node 가 22 면 소수 끝자리 차이로 몇 앵커(`1102L` · `1161L` · `2041g`)가 낡아 보일 수 있다. CI · PC 는 Node 26 이다.

## 봇 · 레이팅

- 봇 정의(`content/bots/roster.json` · `src/core/bots` · `scripts/arena/levels.ts`)를 바꾸면 정책 지문을 다시 쓴다:
  `pnpm exec tsx scripts/arena/fingerprint.ts --engine-dir public/engine --write`(그 뒤 prettier). 바뀐 봇 줄만 달라졌는지
  보고, `content/bots/arena-anchors.json` 의 `"policy"` 를 새 `policyHash()` 로 고친다.
- 명단 봇 레이팅은 `bot-arena.yml`(plan `roster` → 확인 차례 `roster2:<id,…>` + `with_run`)로 480판 잰다. 목표 ±50.
  두 차례를 함께 띄워도 된다(`with_run` 은 그 실행이 끝날 때까지 기다리고, 쉼표로 여럿을 받는다).
- 결과와 결정은 `docs/봇-대국-설계.md` 의 해당 절에 날짜와 실행 번호를 붙여 적는다.

## 커밋하지 않는 것

- RenjuNet 원본(`.rif`)과 거기서 나온 원자료, `work/` 아래 선수 · 대국 자료(이름이 들어 있다).
- 인증 정보 · 비밀 값.
