/**
 * B1h 채점 실행 — 계획(`plan.ts`)의 청크를 엔진 W 개로 나눠 채점하고, 끝난 판은 청크 파일에 한 줄씩 붙인다.
 *
 *   pnpm exec tsx scripts/b1h/run.ts --rif ../renjunet_v10_20261205.rif --plan work/b1h/plan.json \
 *     --engine work/b1h/engine/pbrain-rapfi [--old-engine <0.43.01 pbrain>] --out work/b1h/out \
 *     [--engines 2] [--per-worker 16] [--part 0/1 [--weights 60,16]] [--budget-usd 6.5 --dph 0.8 --spent-usd 0]
 *     [--deadline <unix 초>]
 *
 * 파트: 청크를 파트 수로 나눠 서버마다 하나씩 맡는다. `--weights` 를 주면 서버 크기(vCPU) 비율로 나눠
 * 크기가 다른 서버가 비슷한 때 끝난다(`partOwners`). 없으면 청크 id 를 파트 수로 나눈 나머지.
 * `--chunks-file` 을 주면 파트 나누기 대신 그 파일의 청크를 적힌 순서대로 맡는다(도우미 서버).
 * `out/skip.txt` 에 적힌 청크는 다른 서버가 맡았다는 뜻이라 주지 않고 끝난 것으로 센다(돌면서 다시 읽는다).
 *
 * 구조: 이 프로세스(지휘)가 워커 프로세스 ⌈W / per-worker⌉ 개를 띄우고, 워커마다 엔진 슬롯 여러 개를 몬다.
 * 지휘는 끝나지 않은 청크를 워커가 달라고 할 때마다 하나씩 준다. W 는 `--engines` → cgroup 할당량 → 코어 수.
 *
 * 이어 돌리기: 청크 파일 `chunk-NNNN.jsonl` 의 한 줄이 끝난 판 하나다(`GameRec`). 다시 시작하면 그 판은 건너뛰고,
 * 다 끝난 청크에는 `.done` 이 있다. 같은 국면은 늘 같은 값이라(§2) 반쯤 돈 판을 처음부터 다시 돌려도 결과가 같다.
 * 그래서 서버가 바뀌어도 `out/` 만 옮기면 이어진다.
 *
 * 멈춤: 예산(`--budget-usd`, 시작부터 지난 시간 × `--dph` + `--spent-usd`)이나 마감(`--deadline`)에 닿으면 새 판을
 * 주지 않고, 돌던 판을 마치면 끝낸다(종료 코드 3). 다 끝나면 0.
 */
import { fork, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Engine } from "../../bench/sprt/engine.mjs";
import {
  SALT,
  cgroupCpus,
  decidedByQuick,
  sampleU,
  type B1hPlan,
  type GameRec,
  type PosRec,
} from "./common";
import { querier, type Querier } from "./query";
import { gameCells, gameIndex, loadRif } from "./rif-load";

const args = process.argv.slice(2);
const opt = (k: string, d?: string): string | undefined => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const has = (k: string) => args.includes(`--${k}`);

const rifPath = resolve(opt("rif")!);
const planPath = resolve(opt("plan")!);
const enginePath = resolve(opt("engine")!);
const oldEnginePath = opt("old-engine") ? resolve(opt("old-engine")!) : null;
const outDir = resolve(opt("out", "work/b1h/out")!);

const chunkFile = (id: number) => join(outDir, `chunk-${String(id).padStart(4, "0")}.jsonl`);
const doneFile = (id: number) => chunkFile(id).replace(/\.jsonl$/, ".done");

type ToWorker =
  { t: "chunk"; id: number; games: [number, number][] } | { t: "nomore" } | { t: "stop" };
type FromWorker =
  | { t: "need" }
  | { t: "prog"; games: number; pos: number; full: number; nodes: number; resyncs: number }
  | { t: "chunkDone"; id: number }
  | { t: "fail"; game: number; err: string }
  | { t: "fatal"; err: string };

if (has("worker")) await worker();
else await conductor();

// ─────────────────────────────────────────────── 지휘
async function conductor(): Promise<void> {
  const plan = JSON.parse(readFileSync(planPath, "utf8")) as B1hPlan;
  mkdirSync(outDir, { recursive: true });
  const sha = createHash("sha256");
  for await (const b of createReadStream(rifPath)) sha.update(b as Buffer);
  if (sha.digest("hex") !== plan.rif.sha256) throw new Error("rif 가 계획을 만든 파일과 달라요");

  const quota = await cgroupCpus();
  const W = Number(opt("engines", "0")) || quota || availableParallelism();
  const perWorker = Number(opt("per-worker", "16"));
  const [part, parts] = (opt("part", "0/1") ?? "0/1").split("/").map(Number) as [number, number];
  const budget = Number(opt("budget-usd", "0"));
  const dph = Number(opt("dph", "0"));
  const spent = Number(opt("spent-usd", "0"));
  const deadline = Number(opt("deadline", "0"));
  const statusPath = opt("status", join(outDir, "status.json"))!;

  const weights = opt("weights")?.split(",").map(Number);
  if (weights && (weights.length !== parts || weights.some((w) => !(w > 0))))
    throw new Error(`--weights 는 파트 수(${parts})만큼의 양수여야 해요`);
  // 도우미 서버: `--chunks-file` 의 청크를 그 순서대로 맡는다(파트 나누기 대신). 느린 파트의 남은 청크를
  // 뒤에서부터 받아, 원래 파트와 가운데서 만난다(gcp-b1h.ps1 boost).
  const chunksFile = opt("chunks-file");
  const mine = chunksFile
    ? readFileSync(resolve(chunksFile), "utf8")
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((s) => plan.chunks[Number(s)]!)
    : ((owner) => plan.chunks.filter((c) => owner[c.id] === part))(
        partOwners(plan.chunks.length, parts, weights),
      );
  if (mine.some((c) => !c)) throw new Error("--chunks-file 에 계획에 없는 청크가 있어요");
  // skip.txt: 다른 서버가 이미 맡은 청크(watch 가 적어 둔다). 주지 않고, 끝난 것으로 센다.
  const skipPath = join(outDir, "skip.txt");
  let skipAt = -1;
  let skipSet = new Set<number>();
  const skipped = (): Set<number> => {
    try {
      const t = statSync(skipPath).mtimeMs;
      if (t !== skipAt) {
        skipAt = t;
        skipSet = new Set(readFileSync(skipPath, "utf8").split(/\s+/).filter(Boolean).map(Number));
      }
    } catch {
      skipSet = new Set();
      skipAt = -1;
    }
    return skipSet;
  };
  const settled = (id: number) => existsSync(doneFile(id)) || skipped().has(id);
  const queue = mine.filter((c) => !settled(c.id));
  const totalPos = mine.reduce((s, c) => s + chunkPositions(plan, c.id), 0);
  const donePos0 = mine
    .filter((c) => existsSync(doneFile(c.id)))
    .reduce((s, c) => s + chunkPositions(plan, c.id), 0);
  const nWorkers = Math.max(1, Math.min(Math.ceil(W / perWorker), queue.length || 1));
  const t0 = Date.now();
  writeFileSync(
    join(outDir, "run-meta.json"),
    JSON.stringify(
      {
        started: new Date(t0).toISOString(),
        plan: { rif: plan.rif, params: plan.params, chunks: plan.chunks.length },
        engines: W,
        quota,
        workers: nWorkers,
        part: `${part}/${parts}`,
        weights: weights ?? null,
        engine: await fileSha(enginePath),
        oldEngine: oldEnginePath ? await fileSha(oldEnginePath) : null,
      },
      null,
      1,
    ),
  );
  console.log(
    `B1h 채점: 청크 ${queue.length}/${mine.length} 남음 · 엔진 ${W}(할당량 ${quota ?? "?"}) · 워커 ${nWorkers} · 노드 ${plan.params.nodes}`,
  );

  let stopping = false;
  let stopReason = "";
  const agg = { games: 0, pos: 0, full: 0, nodes: 0, resyncs: 0, fails: 0 };
  const perW = new Map<ChildProcess, typeof agg>();
  const workers: ChildProcess[] = [];
  const exited: Promise<number>[] = [];
  for (let k = 0; k < nWorkers; k++) {
    const slots = Math.floor(W / nWorkers) + (k < W % nWorkers ? 1 : 0);
    const child = fork(process.argv[1]!, [...args, "--worker", "--slots", String(slots)], {
      execArgv: process.execArgv,
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    perW.set(child, { games: 0, pos: 0, full: 0, nodes: 0, resyncs: 0, fails: 0 });
    workers.push(child);
    exited.push(new Promise((r) => child.on("exit", (code) => r(code ?? 1))));
    child.on("message", (m: FromWorker) => {
      const st = perW.get(child)!;
      if (m.t === "need") {
        let c = stopping ? undefined : queue.shift();
        while (c && settled(c.id)) c = queue.shift();
        child.send((c ? { t: "chunk", id: c.id, games: c.games } : { t: "nomore" }) as ToWorker);
      } else if (m.t === "prog") {
        Object.assign(st, { ...m, fails: st.fails });
      } else if (m.t === "fail") {
        st.fails++;
        appendFileSync(join(outDir, "failed.jsonl"), JSON.stringify(m) + "\n");
      } else if (m.t === "fatal") {
        console.error(`  X 워커 오류: ${m.err}`);
      }
    });
  }

  const status = (final = false) => {
    const s = { games: 0, pos: 0, full: 0, nodes: 0, resyncs: 0, fails: 0 };
    for (const v of perW.values())
      for (const k of Object.keys(s) as (keyof typeof s)[]) s[k] += v[k];
    Object.assign(agg, s);
    const el = (Date.now() - t0) / 1000;
    // 다른 서버가 끝내 준 청크(.done 을 받아 옴)와 맡은 청크(skip.txt)도 반영한다.
    let doneChunkPos = 0;
    let skipPos = 0;
    for (const c of mine) {
      if (existsSync(doneFile(c.id))) doneChunkPos += chunkPositions(plan, c.id);
      else if (skipped().has(c.id)) skipPos += chunkPositions(plan, c.id);
    }
    const livePos = totalPos - skipPos;
    const donePos = Math.min(livePos, Math.max(donePos0 + s.pos, doneChunkPos));
    const rate = s.pos / Math.max(1, el);
    const left = livePos - donePos;
    const cost = spent + (el / 3600) * dph;
    const st = {
      at: new Date().toISOString(),
      elapsedSec: Math.round(el),
      chunksLeft: queue.length,
      chunksDone: mine.filter((c) => existsSync(doneFile(c.id))).length,
      chunksTotal: mine.filter((c) => existsSync(doneFile(c.id)) || !skipped().has(c.id)).length,
      positionsDone: donePos,
      positionsTotal: livePos,
      games: s.games,
      fullSearches: s.full,
      nodes: s.nodes,
      nps: Math.round(s.nodes / Math.max(1, el)),
      npsPerEngine: Math.round(s.nodes / Math.max(1, el) / W),
      posPerSec: +rate.toFixed(2),
      etaSec: rate > 0 ? Math.round(left / rate) : null,
      costUsd: +cost.toFixed(3),
      projectedUsd: rate > 0 && dph ? +(cost + (left / rate / 3600) * dph).toFixed(2) : null,
      resyncs: s.resyncs,
      fails: s.fails,
      stopping: stopping ? stopReason : null,
      final,
    };
    writeFileSync(statusPath, JSON.stringify(st, null, 1));
    console.log(
      `  [${fmt(el)}] 국면 ${donePos}/${totalPos} · ${st.posPerSec}/초 · 엔진당 ${st.npsPerEngine} nps · ` +
        `남은 ${st.etaSec === null ? "?" : fmt(st.etaSec)} · $${st.costUsd}${st.projectedUsd ? ` (예상 $${st.projectedUsd})` : ""}` +
        `${s.fails ? ` · 실패 ${s.fails}` : ""}`,
    );
    if (!stopping && budget && dph && cost >= budget) stop(`예산 $${budget} 도달`);
    if (!stopping && deadline && Date.now() / 1000 >= deadline) stop("마감 시각 도달");
  };
  const stop = (why: string) => {
    stopping = true;
    stopReason = why;
    queue.length = 0;
    console.log(`  ! 멈춤: ${why} — 돌던 판을 마치고 끝내요`);
    for (const w of workers) w.send({ t: "stop" } as ToWorker);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
  const timer = setInterval(status, Number(opt("status-sec", "30")) * 1000);
  const codes = await Promise.all(exited);
  clearInterval(timer);
  status(true);
  const allDone = mine.every((c) => settled(c.id));
  writeFileSync(
    join(outDir, `summary-part${part}.json`),
    JSON.stringify({ ...agg, allDone, stopReason, workerCodes: codes }, null, 1),
  );
  console.log(allDone ? "B1h 채점 끝" : `B1h 채점 멈춤(${stopReason || "워커 종료"})`);
  process.exit(allDone ? 0 : 3);
}

/** 청크마다 맡을 파트. 가중치가 있으면 (맡은 수 + 1) ÷ 가중치가 가장 작은 파트에 차례로 준다 — 계획의 청크 순서가
 * 이미 판 id 해시로 섞여 있어 어느 파트든 고른 표본이 된다. */
export function partOwners(n: number, parts: number, weights?: number[]): number[] {
  if (!weights) return Array.from({ length: n }, (_, id) => id % parts);
  const cnt = new Array<number>(parts).fill(0);
  return Array.from({ length: n }, () => {
    let best = 0;
    for (let p = 1; p < parts; p++)
      if ((cnt[p]! + 1) / weights[p]! < (cnt[best]! + 1) / weights[best]!) best = p;
    cnt[best]!++;
    return best;
  });
}

function chunkPositions(plan: B1hPlan, id: number): number {
  // 계획에는 판 길이가 없다 — 국면 수는 계획 전체 비율로 나눈다(진행률 · 남은 시간 추정용).
  const c = plan.chunks[id]!;
  return Math.round((plan.positions * c.games.length) / plan.games);
}

async function fileSha(p: string): Promise<{ path: string; sha256: string }> {
  const h = createHash("sha256");
  for await (const b of createReadStream(p)) h.update(b as Buffer);
  return { path: p, sha256: h.digest("hex") };
}

function fmt(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h ? `${h}시간 ${m}분` : `${m}분 ${Math.round(sec % 60)}초`;
}

// ─────────────────────────────────────────────── 워커
async function worker(): Promise<void> {
  const send = (m: FromWorker) => process.send!(m);
  try {
    const plan = JSON.parse(readFileSync(planPath, "utf8")) as B1hPlan;
    const P = plan.params;
    const rif = await loadRif(rifPath);
    const idx = gameIndex(rif);
    const nSlots = Number(opt("slots", "1"));

    interface Slot {
      main: Engine | null;
      q: Querier | null;
      old: Engine | null;
      oq: Querier | null;
    }
    const mk = async (exe: string, tag: string) => {
      const e = new Engine({ name: tag, cmd: exe, cwd: dirname(exe), startTimeoutMs: 60_000 });
      await e.start({ boardSize: 15, rule: 4 });
      return e;
    };
    const slots: Slot[] = [];
    for (let k = 0; k < nSlots; k++) {
      const main = await mk(enginePath, `b1h-${k}`);
      slots.push({ main, q: querier(main), old: null, oq: null });
    }

    // 청크 상태
    const pending: { chunk: number; game: number; from: number }[] = [];
    const left = new Map<number, number>();
    let asked = false;
    let noMore = false;
    let stop = false;
    let wake: (() => void) | null = null;
    const nudge = () => {
      const w = wake;
      wake = null;
      w?.();
    };
    const stats = { games: 0, pos: 0, full: 0, nodes: 0 };
    const resyncs = () => slots.reduce((s, x) => s + (x.q?.resyncs ?? 0) + (x.oq?.resyncs ?? 0), 0);

    process.on("message", (m: ToWorker) => {
      if (m.t === "chunk") {
        asked = false;
        const file = chunkFile(m.id);
        const done = new Set<number>();
        if (existsSync(file)) {
          const text = readFileSync(file, "utf8");
          const lines = text.split("\n");
          const keep: string[] = [];
          for (const l of lines) {
            if (!l) continue;
            try {
              done.add((JSON.parse(l) as GameRec).g);
              keep.push(l);
            } catch {
              /* 끊긴 마지막 줄 — 버리고 다시 돈다 */
            }
          }
          const fixed = keep.map((l) => l + "\n").join("");
          if (fixed !== text) writeFileSync(file, fixed);
        }
        const todo = m.games.filter(([g]) => !done.has(g));
        left.set(m.id, todo.length);
        if (todo.length === 0) finishChunk(m.id);
        for (const [g, from] of todo) pending.push({ chunk: m.id, game: g, from });
      } else if (m.t === "nomore") {
        asked = false;
        noMore = true;
      } else if (m.t === "stop") {
        stop = true;
      }
      nudge();
    });

    const finishChunk = (id: number) => {
      writeFileSync(doneFile(id), "");
      left.delete(id);
      send({ t: "chunkDone", id });
    };
    const need = () => {
      if (!asked && !noMore && !stop && pending.length < nSlots) {
        asked = true;
        send({ t: "need" });
      }
    };
    const next = async (): Promise<(typeof pending)[number] | null> => {
      for (;;) {
        if (stop) return null;
        need();
        const job = pending.shift();
        if (job) return job;
        if (noMore) return null;
        await new Promise<void>((r) => {
          const prev = wake;
          wake = () => {
            prev?.();
            r();
          };
        });
      }
    };

    const restart = async (s: Slot, k: number) => {
      await s.main?.stop().catch(() => {});
      await s.old?.stop().catch(() => {});
      s.main = await mk(enginePath, `b1h-${k}`);
      s.q = querier(s.main);
      s.old = null;
      s.oq = null;
    };

    const runGame = async (s: Slot, gameId: number, from: number): Promise<GameRec> => {
      const cells = gameCells(rif, idx.get(gameId)!);
      const rec: GameRec = { g: gameId, v: 1, p: [] };
      for (let i = from; i < cells.length; i++) {
        const pre = cells.subarray(0, i);
        const pr: PosRec = { i, q: await s.q!.search(pre, P.quickNodes, 2) };
        stats.nodes += pr.q.n;
        if (!decidedByQuick(pr.q, P)) {
          stats.full++;
          pr.f = await s.q!.search(pre, P.nodes, P.nbest);
          stats.nodes += pr.f.n;
          const played = cells[i]!;
          const inCand = pr.f.c.some((c) => c[0] === played);
          if (!inCand || sampleU(gameId, i, SALT.cal) < P.calRate) {
            pr.ch = await s.q!.search(cells.subarray(0, i + 1), P.nodes, 1);
            stats.nodes += pr.ch.n;
          }
          if (sampleU(gameId, i, SALT.sigma) < P.sigmaRate) {
            pr.s = await s.q!.search(pre, P.nodes * 2, P.nbest);
            stats.nodes += pr.s.n;
          }
          if (sampleU(gameId, i, SALT.deep) < P.deepRate) {
            pr.dp = await s.q!.search(pre, P.nodes * 4, P.nbest);
            stats.nodes += pr.dp.n;
          }
          if (oldEnginePath && sampleU(gameId, i, SALT.old) < P.oldRate) {
            if (!s.old) {
              s.old = await mk(oldEnginePath, `b1h-old`);
              s.oq = querier(s.old);
            }
            pr.o = await s.oq!.search(pre, P.nodes, P.nbest);
          }
        }
        rec.p.push(pr);
        stats.pos++;
      }
      return rec;
    };

    const loop = async (s: Slot, k: number) => {
      for (;;) {
        const job = await next();
        if (!job) return;
        let rec: GameRec | null = null;
        let err = "";
        for (let attempt = 0; attempt < 3 && !rec; attempt++) {
          try {
            rec = await runGame(s, job.game, job.from);
          } catch (e) {
            err = String((e as Error)?.message ?? e);
            await restart(s, k).catch((e2) => (err += ` / 재시작 실패: ${String(e2)}`));
          }
        }
        if (rec) {
          appendFileSync(chunkFile(job.chunk), JSON.stringify(rec) + "\n");
          stats.games++;
        } else send({ t: "fail", game: job.game, err });
        const n = (left.get(job.chunk) ?? 1) - 1;
        left.set(job.chunk, n);
        if (n === 0) finishChunk(job.chunk);
      }
    };

    const prog = setInterval(() => send({ t: "prog", ...stats, resyncs: resyncs() }), 5000);
    need();
    await Promise.all(slots.map((s, k) => loop(s, k)));
    clearInterval(prog);
    send({ t: "prog", ...stats, resyncs: resyncs() });
    for (const s of slots) {
      await s.main?.stop().catch(() => {});
      await s.old?.stop().catch(() => {});
    }
    process.disconnect?.();
    process.exit(0);
  } catch (e) {
    send({ t: "fatal", err: String((e as Error)?.stack ?? e) });
    process.exit(1);
  }
}
