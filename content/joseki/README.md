# content/joseki — 정석 요청 · 초안 · 엔진 사실

2026-12-06 부터 이 폴더는 **커밋한다**(관리자 결정). CI(`.github/workflows/joseki-facts.yml`)가 저장소의 초안을 읽어
엔진 사실을 모으기 때문이다. 저장소가 공개라 승인 전 초안도 보인다. 학습자에게 나가는 것은 여전히 스튜디오 →
`public/joseki/curriculum.json` → `pnpm curriculum:publish` 뿐이다. 절차는 [`docs/공식-정석-관리.md`](../../docs/공식-정석-관리.md)
«초안 검토», 설계는 [`docs/정석-확장-계획.md`](../../docs/정석-확장-계획.md) §4 · §8.

```
content/joseki/
  requests/<id>.json         요청 — «이런 레슨을 만들어 달라»(zenyth-joseki-request)
  drafts/<id>.spec.json      원고 — 수순 글 + 마디별 해설(zenyth-joseki-spec, joseki-draft 스킬이 쓴다)
  drafts/<id>.json           초안 — 배포본에 얹을 코스 · 레슨(zenyth-joseki-draft)
  drafts/<id>.facts.json     초안의 엔진 사실(CI 또는 pnpm joseki:facts 가 쓴다 — 다음 실행의 캐시)
  facts/curriculum.facts.json  배포본의 엔진 사실(pnpm joseki:facts 를 인자 없이)
  .engine/config.toml        네이티브 엔진용으로 고쳐 쓴 설정(joseki:facts 가 만든다, gitignore)
```

```bash
pnpm joseki:draft new content/joseki/requests/<id>.json     # 요청 → 원고 뼈대 + 초안(Claude: /joseki-draft)
pnpm joseki:draft build content/joseki/drafts/<id>.spec.json # 원고 → 초안
gh workflow run joseki-facts.yml -f draft=content/joseki/drafts/<id>.json   # 사실(CI, 깊이 30, 러너 4대)
gh run download <run id> -n facts-<id> -D content/joseki/drafts            # 받은 사실
pnpm joseki:draft show content/joseki/drafts/<id>.json      # 마디마다 엔진 사실 한 줄
pnpm joseki:facts content/joseki/drafts/<id>.json --check-only  # 해설 검사(엔진은 돌리지 않음)
pnpm joseki:facts content/joseki/drafts/<id>.json --check   # 로컬로 사실 모으기(느리다) + 검사
pnpm studio                                                 # 스튜디오 ▸ 초안 검토 ▸ 승인
```

형식의 예: `scripts/fixtures/joseki-draft.json`(초안) · `scripts/fixtures/joseki-draft.facts.json`(사실).
