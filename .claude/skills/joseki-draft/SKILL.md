---
name: joseki-draft
description: 정석 요청(content/joseki/requests/<id>.json)으로 공식 커리큘럼 레슨 초안을 만든다 — 엔진 사실(GitHub Actions joseki-facts, 깊이 30 네이티브)을 모으고, 유형 템플릿 + 사실 + 관리자 메모로 한/영 제목·요약·해설·기호(!/?)·함정·응징을 쓰고, 해설 검사를 통과시켜 content/joseki/drafts/ 에 둔다. "정석 초안 만들어 줘", "/joseki-draft <요청 id>", "요청으로 레슨 써 줘" 같은 말에 쓴다.
---

# joseki-draft — 요청 → 엔진 사실 → 해설 → 검사 → 초안

정석 확장 P4(`docs/정석-확장-계획.md`). 결과물은 **초안**이다 — 관리자가 `pnpm studio` ▸ «초안 검토»에서 보고 승인해야
작업본에 들어간다. 이 스킬은 배포본(`public/joseki/curriculum.json`)을 **절대 고치지 않는다.** 요청 · 원고 · 초안 · 사실
(`content/joseki/requests` · `drafts`)은 커밋 · push 한다 — CI(`joseki-facts.yml`)가 저장소의 초안을 읽어 사실을 모으기
때문이다(2026-12-06 관리자 결정: 공개 저장소라 승인 전 초안도 보인다, 관리만 잘하면 된다).

## 절대 규칙 (어기면 초안을 버린다)

1. **근거는 엔진 사실 · 평가표 · 렌주 규칙 · 관리자 메모뿐이다.** `rifdb/renju.sqlite`, `renjunet_*.rif`,
   `test-yixin/renju_*.pack`, `freq_data.json` 등 **RenjuNet 파생 데이터는 열지도, 인용하지도, 근거로 삼지도 않는다**
   (라이선스: 비상업 · 오프라인 전용 · 재배포 금지). 기보 통계 · «실전에서 많이 둔다» 같은 빈도 주장도 쓰지 않는다.
2. **승패 · 형세 단정은 그 마디의 사실이 뒷받침할 때만.**
   - «흑승 · 필승 · Black wins»: 그 마디(또는 그 수순 안의 마디)에서 엔진이 **필승 읽기(`+M`/`−M`)** 를 냈거나 평가표
     등급이 ±5 일 때만. 승률 90% 는 «매우 유리»이지 «승»이 아니다.
   - «매우 유리 · 조금 유리 · 동등»: 흑 승률 띠를 따른다 — 80%↑ 매우 유리, 60~80% 조금 유리, 40~60% 동등(호각),
     아래는 백 쪽으로 뒤집어. 평가표 등급이 있으면 그 말(`+3 흑 매우 유리` …)을 우선한다.
   - 사실이 없거나(`사실 없음`) 얕은(`d` 가 요청 깊이보다 작고 필승도 아님) 마디에는 형세 주장을 쓰지 않는다 —
     모양 · 아이디어만 쓴다.
   - 엔진이 갈리는 곳(최선이 둘 이상이거나 승률이 50% 근처)은 «엔진 추정»이라고 밝힌다.
3. **기호는 손실로.** `!!` `!` 는 엔진 최선이거나 승률 손실 5%p 안쪽, `?!` 10~25%p, `?` 25%p↑, `??` 필승을 놓치거나
   필승을 내주는 수 · 흑의 금수. 학습자의 주 변화(`children[0]`)에는 `?` `??` · 함정수를 두지 않는다.
4. **흑의 금수(사실의 `금수`)에 흑이 두는 수는 `??` 갈래로만** 두고 «둘 수 없는 수(금수)»라고 해설한다.
5. 26주형 이름은 그 마디 사실의 `opening` 과 같아야 한다(검사가 오류로 짚는다). 좌표는 소문자 `h8` 꼴(스튜디오가 칩으로 바꾼다).
6. 영어 칸을 비우지 않는다. 한국어와 영어는 **같은 형세**를 말한다.
7. **글 모양 (관리자 결정, 2026-12-06).** 학습자가 읽는 한국어(제목 · 요약 · 해설)와 초안 `note` 는
   - **친절한 ~요 말투로 핵심만** 쓴다(토스 말투): «막아요», «셋을 만들어요», «백이 유리하다고 봐요». «~다» 로 끝내지 않는다.
   - **대시를 쓰지 않는다**: `—`, `–`, 띄어 쓴 ` - ` 모두. 문장을 나누거나 쉼표 · 괄호로 쓴다.
   - **좌표를 이어 쓰지 않는다**: «f10-g9-h8», «g8-h8-□-j8», «g7 → i10» 대신 방향과 모양을 말로 풀어 쓴다 —
     «h8에서 왼쪽 위로 대각선 셋», «가로로 한 칸 띄운 띈 삼», «대각선의 오른쪽 위 끝을 막아요». 판은 위가 15줄, 오른쪽이 o열이다
     (좌표 `x` 가 오른쪽, 줄 번호가 클수록 위). 방향을 쓰기 전에 좌표로 맞춰 본다.
   - 영어도 같은 원칙(«running up and to the left from h8»). 검사가 대시 · 이어 쓴 좌표를 경고로 짚는다.
   - 학습자 글에 승률 숫자 · 깊이 숫자를 늘어놓지 않는다 — 형세 띠의 말(«매우 유리» · «조금 유리»)로 쓴다. 숫자는 `note` 에.
8. `audit`(검사) **오류 0** 이어야 끝난다. 경고는 고치거나, 남기면 초안 `note` 에 이유를 적는다.

## 절차

```bash
# 0. 요청 — 관리자가 썼거나, 대화에서 받은 내용으로 만든다(형식은 아래)
# 1. 원고 뼈대 + 초안
pnpm joseki:draft new content/joseki/requests/<id>.json
# 2. 엔진 사실 — GitHub Actions(기본). 초안을 커밋 · push 한 뒤 러너 여러 대(각 4코어, AVX2 공식 빌드)에 나눠 푼다
git add content/joseki && git commit -m "joseki: draft <id>" && git push
gh workflow run joseki-facts.yml -f draft=content/joseki/drafts/<id>.json   # 러너 수 -f runners=4, 깊이 -f depth=30
gh run list -w joseki-facts.yml -L 1      # run id
gh run watch <run id> --exit-status       # 백그라운드로 기다린다(수십 분일 수 있다)
gh run download <run id> -n facts-<id> -D content/joseki/drafts   # <id>.facts.json 을 덮는다
#    로컬로 돌릴 때(CI 가 안 될 때만): pnpm joseki:facts content/joseki/drafts/<id>.json  (../test-yixin/engine.exe, 느리다)
# 3. 사실 읽기 — 마디마다 차례 · 최선 · 흑 승률(손실) · 평가 · 깊이 · 주형 · 등급 · 금수 · 수읽기
pnpm joseki:draft show content/joseki/drafts/<id>.json
# 4. 수순을 늘리거나 갈래를 더했으면 원고를 고치고 다시 build → push → 2단계(CI 는 새 마디만 푼다 — 받은 사실을
#    커밋해 두면 다음 실행의 캐시가 된다) → show
pnpm joseki:draft build content/joseki/drafts/<id>.spec.json
# 5. 해설을 원고에 쓰고 build → 검사(엔진은 돌리지 않는다 — 받은 사실로)
pnpm joseki:facts content/joseki/drafts/<id>.json --check-only
# 6. 원고 · 초안 · 사실을 커밋 · push
```

- **2단계의 기다림.** CI 실행 요약에 러너 CPU, «국면 n(캐시 m · 몫 k/n)», «국면당 평균 · 최대 초», 해설 검사가 찍힌다.
  실행이 실패하면(엔진을 못 받음 · 몫 실패) 요약과 로그(`gh run view <id> --log-failed`)를 관리자에게 알린다. CI · 로컬 모두 같은 엔진 · 깊이로 푼 국면은
  `content/joseki/` 의 다른 사실 파일에서도 다시 쓴다(주형의 앞 수순을 한 번만 푼다). «얕음 n»이 찍히면 `--timeout` 을
  넘긴 것 — 다시 돌리면 그 국면만 다시 푼다. 네이티브 엔진이 없다고 경고하면(WASM 으로 물러남) 관리자에게 알린다.
- **수순 고르기(4단계).** 요청의 `moves` 가 주 변화의 머리다. 그 뒤는 엔진의 `최선` · `pv` 를 따라 늘린다
  (유형마다 5~8수 더 — 필승 주형은 필승 읽기가 나올 때까지, 초보 가이드는 짧게). 갈래는 유형이 요구하는 것만:
  - 필승 주형(`winning`): 백의 대표 저항 1~2갈래(백 차례 마디에서 엔진 2순위에 가까운 수 — 사실에 없으면 모양으로 고르고
    facts 로 확인), 흑의 흔한 실수 1갈래(`?` + 응징).
  - 함정(`trap`): 걸려드는 수 갈래(`role: "trap"`, 기호 `?`/`??`) + 그 첫 자식으로 응징 수(`role: "refute"`, 엔진 최선).
  - 동등(`balanced`): 두 쪽의 대표 갈래, 형세는 «동등 · 호각» 띠 안에서만.
  - 백 방어(`defense`): 학습자 백, 흑의 위협 갈래마다 백의 막는 수를 주 변화로.
  - 초보 가이드(`guide`): 주 변화 하나 + 규칙 포인트(금수 · 5수 규칙)를 보이는 짧은 갈래.
- **글(5단계).** 뿌리 해설은 유형 템플릿의 굵은 단락 머리(`new` 가 넣어 둔 뼈대)를 채운다. 마디 해설은 «왜 이 수인가»를
  한두 문장, 좌표 · 위협(삼 · 사)을 들어 쓴다. 관리자 메모(`notes`)의 의도를 따르되, 메모가 사실과 어긋나면 사실을 따르고
  `note` 에 적는다. 수준이 입문이면 용어(삼 · 사 · 금수)를 풀어 쓴다.
- **note.** 초안 `note` 에 근거(엔진 이름 · 깊이 · 필승 읽기가 나온 마디), 남긴 경고와 이유, 관리자가 꼭 볼 곳을 적는다.

## 원고 형식 (`content/joseki/drafts/<id>.spec.json`, `src/core/curriculum/spec.ts`)

```json
{
  "format": "zenyth-joseki-spec",
  "id": "d4-winning", "title": "화월 필승 주형 (초안)", "request": "d4-winning", "author": "claude",
  "note": "근거 · 남긴 경고 · 볼 곳",
  "course": { "id": "d4-winning", "title": { "ko": "…", "en": "…" }, "summary": { "ko": "…", "en": "…" },
              "level": "intermediate", "kind": "winning", "openings": ["D4"], "side": "black" },
  "lessons": [{
    "id": "d4-winning-1", "title": { "ko": "주 변화", "en": "Main line" }, "summary": { "ko": "…", "en": "…" },
    "side": "black",
    "lines": ["h8 h9 g9 g8 g7 …", "h8 h9 g9 g8 g7 f8 …"],
    "nodes": {
      "": { "ko": "**결론**\n…", "en": "**Verdict**\n…" },
      "h8 h9 g9": { "ko": "**화월(D4)** …", "en": "**Kagetsu (D4)** …" },
      "h8 h9 g9 g8 g7 f8": { "ko": "…", "en": "…", "mark": "?", "role": "trap" }
    }
  }]
}
```

- `lines` 의 첫 줄이 주 변화, 뒤 줄은 갈라지는 곳에서 갈래로 붙는다. `nodes` 열쇠는 그 마디까지의 수순(사실 파일 · `show`
  의 `{…}` 과 같은 글). 빈 열쇠 `""` 는 뿌리. 레슨 · 코스 id 는 배포본과 겹치지 않게(`new` 가 고른다). 배포본에 있는 코스에
  넣는 요청이면 그 코스 정보를 바꾸지 않는다(제목 · 설명을 그대로 둔다).

## 요청 형식 (`content/joseki/requests/<id>.json`, `src/core/curriculum/draft.ts`)

```json
{ "format": "zenyth-joseki-request", "schema": 1, "id": "d4-winning", "kind": "winning", "opening": "D4",
  "level": "intermediate", "side": "black", "moves": "h8 h9 g9 g8 g7", "notes": "관리자 메모", "created": "2026-12-06" }
```

`kind`: guide · winning · balanced · trap · defense · free. `course` 를 주면 그 코스에 레슨을 더한다.

## 끝나면

관리자에게: 초안 경로, 레슨 · 수 수, 검사 결과(오류 0 · 경고 n과 남긴 이유), 엔진(이름 · 깊이)과 걸린 시간, 그리고
`pnpm studio` ▸ 목록 아래 «초안 검토» ▸ 초안 → «승인하고 작업본에 넣기» → «저장소에 저장» → `pnpm curriculum:publish`.
