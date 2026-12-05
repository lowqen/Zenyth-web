# content/joseki — 정석 요청 · 초안 · 엔진 사실 (이 PC 에만)

이 폴더의 하위 폴더는 **gitignore** 다(`/content/joseki/requests/` · `drafts/` · `facts/`). 저장소가 공개라 승인하기
전의 글이 올라가지 않게 한다. 이 README 만 커밋된다. 절차는 [`docs/공식-정석-관리.md`](../../docs/공식-정석-관리.md)
«초안 검토», 설계는 [`docs/정석-확장-계획.md`](../../docs/정석-확장-계획.md) §4.

```
content/joseki/
  requests/<id>.json         요청 — «이런 레슨을 만들어 달라»(zenyth-joseki-request)
  drafts/<id>.json           초안 — 배포본에 얹을 코스 · 레슨(zenyth-joseki-draft)
  drafts/<id>.facts.json     초안의 엔진 사실(pnpm joseki:facts 가 쓴다)
  facts/curriculum.facts.json  배포본의 엔진 사실(pnpm joseki:facts 를 인자 없이)
```

```bash
pnpm joseki:facts content/joseki/drafts/<id>.json --check   # 사실 모으기 + 해설 검사
pnpm studio                                                 # 스튜디오 ▸ 초안 검토 ▸ 승인
```

형식의 예: `scripts/fixtures/joseki-draft.json`(초안) · `scripts/fixtures/joseki-draft.facts.json`(사실).
