// ZDB: 국면 트리 + 부모 예측 + zstd 블록으로 된 엔진 DB 저장소. 설계는 docs/db-새형식-설계.md.
// 의존은 zstd(단일 스레드)와 그 안의 xxhash 뿐이다. 예외를 던지지 않고 결과 코드로 알린다. 동시 접근은 부르는 쪽이 잠근다.
#pragma once
#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <map>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>
#include <zstd.h>
#include "common/xxhash.h"
#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif

namespace zdb {
using u8 = uint8_t; using u16 = uint16_t; using u32 = uint32_t; using u64 = uint64_t; using i16 = int16_t;
using Bytes = std::vector<u8>;

constexpr u32 FileMagic = 0x3142445a, JournalMagic = 0x314a445a, BatchMagic = 0x4b4c424a;
constexpr int BlockNodes = 65536, MaxDepth = 260, Streams = 11, HeaderSize = 56;
constexpr u8 Win = 119, Loss = 108, Ghost = 7;  // Ghost: 지웠지만 자식이 남아 자리만 지키는 국면

struct Rec {
    u8 label = 0, len = 0;  // len: 기록 바이트 수(0 빈 기록, 5 보통). Ghost 는 색인에 없다
    i16 value = 0, depth = 0;
    bool blank() const { return !value && !depth; }
};

// ── 대칭과 해시 ─────────────────────────────────────────────────
struct Vec { alignas(16) u64 h[8]; };
struct Tables {
    Vec stone[16][2][256];
    u8 cell[16][8][256];
    u8 comp[8][8], inv[8];
    static void tx(int t, int x, int y, int s, int &a, int &b) {
        switch (t) {
        case 1: a = y, b = s - x; break;
        case 2: a = s - x, b = s - y; break;
        case 3: a = s - y, b = x; break;
        case 4: a = x, b = s - y; break;
        case 5: a = s - x, b = y; break;
        case 6: a = y, b = x; break;
        case 7: a = s - y, b = s - x; break;
        default: a = x, b = y;
        }
    }
    Tables() {
        u64 z[2][256], s = 0x243f6a8885a308d3ull;
        for (auto &r : z)
            for (auto &v : r) s += 0x9e3779b97f4a7c15ull, v = XXH64(&s, 8, 0x13198a2e03707344ull);
        for (int w = 0; w < 16; w++)
            for (int t = 0; t < 8; t++)
                for (int p = 0; p < 256; p++) {
                    int a = 0, b = 0;
                    if ((p >> 4) <= w && (p & 15) <= w) tx(t, p >> 4, p & 15, w, a, b);
                    cell[w][t][p] = u8(a << 4 | b);
                    for (int c = 0; c < 2; c++) stone[w][c][p].h[t] = z[c][a << 4 | b];
                }
        for (int a = 0; a < 8; a++)
            for (int b = 0; b < 8; b++)
                for (int k = 0; k < 8; k++)
                    if (cell[14][k][18] == cell[14][a][cell[14][b][18]]) {
                        comp[a][b] = u8(k);
                        if (k == 0) inv[a] = u8(b);
                    }
    }
};
inline const Tables &tables() { static const Tables t; return t; }

inline void flip(Vec &v, int color, int cell, int s) {
    const u64 *z = tables().stone[s][color][cell].h;
#ifdef __wasm_simd128__
    for (int i = 0; i < 8; i += 2) wasm_v128_store(v.h + i, wasm_v128_xor(wasm_v128_load(v.h + i), wasm_v128_load(z + i)));
#else
    for (int i = 0; i < 8; i++) v.h[i] ^= z[i];
#endif
}
inline int argMin(const Vec &v) { int m = 0; for (int i = 1; i < 8; i++) if (v.h[i] < v.h[m]) m = i; return m; }
inline u64 minOf(const Vec &v) { u64 m = v.h[0]; for (int i = 1; i < 8; i++) m = v.h[i] < m ? v.h[i] : m; return m; }
/// 8대칭의 최솟값은 작은 쪽에 몰리므로 반드시 한 번 더 섞는다.
inline u64 mix(u64 h, int rule, int s) {
    h ^= 0x9e3779b97f4a7c15ull * u64(rule * 32 + s + 1);
    h *= 0xbf58476d1ce4e5b9ull; h ^= h >> 32; h *= 0x94d049bb133111ebull;
    return h ^ h >> 29;
}

/// 보통 국면(정사각 16줄 이하 · 흑백이 번갈아 둔 돌 수). 돌은 (x<<4)|y, 흑 먼저.
struct Pos {
    u8 rule = 0, s = 0;  // s = 줄 수 - 1
    u16 n = 0;
    u8 st[256];
    int black() const { return (n + 1) / 2; }
    int colorOf(int i) const { return i >= black(); }
    Vec vec() const { Vec v; memset(&v, 0, 64); for (int i = 0; i < n; i++) flip(v, colorOf(i), st[i], s); return v; }
};
/// yixindb 키 바이트 → Pos. 보통 국면이 아니면 false(그대로 «따로 두는 표»에 넣는다).
inline bool parseKey(const u8 *k, size_t len, Pos &p) {
    if (len < 3 || ((len - 3) & 1) || k[0] > 0x1f || k[1] != k[2] || !k[1] || k[1] > 16) return false;
    size_t n = (len - 3) / 2;
    if (n > size_t(k[1]) * k[1] || n > 255) return false;
    p.rule = k[0] & 15, p.s = k[1] - 1, p.n = u16(n);
    for (size_t i = 0; i < n; i++) {
        if (k[3 + 2 * i] > p.s || k[4 + 2 * i] > p.s) return false;
        p.st[i] = u8(k[3 + 2 * i] << 4 | k[4 + 2 * i]);
    }
    return true;
}
inline Rec parseRec(const u8 *r, size_t len) {
    Rec x; x.len = u8(len > 5 ? 5 : len);
    if (len) x.label = r[0];
    if (len >= 3) memcpy(&x.value, r + 1, 2);
    if (len >= 5) memcpy(&x.depth, r + 3, 2);
    return x;
}
inline void putRec(std::string &o, const Rec &r) {
    char b[5]; b[0] = char(r.label); memcpy(b + 1, &r.value, 2); memcpy(b + 3, &r.depth, 2); o.append(b, r.len);
}

// ── 색인: 국면마다 12바이트 ──────────────────────────────────────
struct Slot { u32 a, b, c; };
struct Table {
    Slot *t = nullptr; u32 cap = 0, n = 0;
    Table() = default; Table(const Table &) = delete; Table &operator=(const Table &) = delete;
    ~Table() { free(t); }
    bool init(u64 want) {
        free(t); u64 c = want + 1024; cap = 0, n = 0; t = nullptr;
        if (c > 0xfffffff0ull / 12) return false;
        t = (Slot *)calloc(size_t(c), 12); if (t) cap = u32(c);
        return t != nullptr;
    }
    bool full() const { return n >= cap - cap / 12; }
    u32 home(u64 h) const { return u32((u64(u32(h >> 32)) * cap) >> 32); }
    Slot *find(u64 h, bool &hit) const {
        u32 i = home(h), a = u32(h), b = u32(h >> 32) << 16;
        for (;; i = i + 1 == cap ? 0 : i + 1) {
            Slot &s = t[i];
            if (!(s.b & 1)) { hit = false; return &s; }
            if (s.a == a && !((s.b ^ b) & 0xffff0000u) && (s.b & 0xffff) != (1u | 7u << 2)) { hit = true; return &s; }
        }
    }
    static void put(Slot *s, u64 h, const Rec &r, bool text) {
        s->a = u32(h); s->b = u32(h >> 32) << 16 | u32(r.label) << 8 | u32(r.len) << 2 | (text ? 2u : 0u) | 1u;
        s->c = u16(r.value) | u32(u16(r.depth)) << 16;
    }
    static Rec rec(const Slot *s) { Rec r; r.label = u8(s->b >> 8); r.len = s->b >> 2 & 7; r.value = i16(s->c); r.depth = i16(s->c >> 16); return r; }
    static bool text(const Slot *s) { return s->b & 2; }
};

// ── 노드 부호 ───────────────────────────────────────────────────
inline void putVar(Bytes &o, u32 x) { while (x > 127) o.push_back(u8(x | 128)), x >>= 7; o.push_back(u8(x)); }
inline u32 getVar(const u8 *&q) {
    u32 x = *q++; if (x < 128) return x; x &= 127;
    for (int s = 7; s < 35; s += 7) { u32 b = *q++; x |= (b & 127) << s; if (b < 128) break; }
    return x;
}
inline u32 zig(int x) { return u32(x) << 1 ^ u32(x >> 31); }
inline int zag(u32 x) { return int(x >> 1) ^ -int(x & 1); }
template <class T> void raw(Bytes &o, const T &x) { o.insert(o.end(), (const u8 *)&x, (const u8 *)&x + sizeof x); }
template <class T> T rd(const u8 *p) { T x; memcpy(&x, p, sizeof x); return x; }

/// 예측에 쓰는 부모 쪽 상태. 값이 빈 국면(기록만 있는 승패)은 건너뛰고 가장 가까운 조상 값을 쓴다.
struct Ctx { int label = 0, value = 0, sign = 1, depth = 0; bool only = true, root = true; };
inline Ctx below(const Ctx &p, const Rec &r, u32 kids) {
    Ctx c; c.root = false; c.only = kids == 1; c.label = r.label;
    if (r.blank()) c.value = p.value, c.sign = -p.sign, c.depth = 0;
    else c.value = r.value, c.sign = -1, c.depth = r.depth >> 2;
    return c;
}
// 열: 0 머리 · 1~4 수(외동 여부 × 이긴 쪽) · 5,6 값 차이(이긴 쪽 · 진 쪽) · 7,8 깊이 부호 · 9 깊이 · 10 드문 것
class Writer {
public:
    Bytes out; u32 nodes = 0;
    explicit Writer(int level) : cctx(ZSTD_createCCtx()), level(level) {}
    ~Writer() { ZSTD_freeCCtx(cctx); }
    Writer(const Writer &) = delete; Writer &operator=(const Writer &) = delete;
    void node(const Rec &r, u8 mv, u32 kids, const Ctx &p) {
        const int g = r.label == Win ? 0 : 1, want = p.label == Loss ? Win : Loss;
        const bool blank = r.blank(), plain = r.len == 5 && (r.label == Win || r.label == Loss);
        const int code = !plain ? 3 : r.label == want ? 0 : r.label == Win ? 1 : 2;
        const int e = int(r.value) - p.sign * p.value, vf = blank ? 3 : e == -1 ? 0 : e == 0 ? 1 : 2;
        s[0].push_back(u8(code | vf << 2 | (kids < 15 ? kids : 15) << 4));
        if (code == 3) s[10].push_back(r.label), s[10].push_back(r.len);
        if (kids >= 15) putVar(s[10], kids - 15);
        if (!p.root) s[1 + (p.only ? 0 : 2) + g].push_back(mv);
        if (vf == 2) putVar(s[5 + g], zig(e));
        if (!blank) {
            const int d = r.depth >> 2, c = d == p.depth - 1 ? 0 : d == p.depth ? 1 : d == p.depth + 1 ? 2 : 3;
            s[7 + g].push_back(u8(c << 2 | (r.depth & 3)));
            if (c == 3) putVar(s[9], u32(d) & 0x3fff);
        }
        nodes++;
        if (++cnt == BlockNodes) flush();
    }
    void flush() {
        if (!cnt) return;
        const size_t at = out.size();
        out.resize(at + 8 + 8 * Streams + 8);
        for (int i = 0; i < Streams; i++) {
            const size_t b = ZSTD_compressBound(s[i].size()), o = out.size();
            out.resize(o + b);
            const size_t k = ZSTD_compressCCtx(cctx, &out[o], b, s[i].data(), s[i].size(), level);
            if (ZSTD_isError(k)) bad = true;
            out.resize(o + (bad ? 0 : k));
            const u32 sz[2] = {u32(s[i].size()), u32(bad ? 0 : k)};
            memcpy(&out[at + 8 + 8 * i], sz, 8);
            s[i].clear();
        }
        const u32 h[2] = {u32(cnt), u32(out.size() - at)};
        memcpy(&out[at], h, 8);
        const u64 x = XXH64(&out[at + 16 + 8 * Streams], out.size() - at - 16 - 8 * Streams, XXH64(&out[at], 8 + 8 * Streams, 0));
        memcpy(&out[at + 8 + 8 * Streams], &x, 8);
        cnt = 0;
    }
    bool bad = false;
private:
    ZSTD_CCtx *cctx; int level, cnt = 0; Bytes s[Streams];
};

struct Reader {
    const u8 *p, *end; ZSTD_DCtx *dctx = ZSTD_createDCtx(); Bytes s[Streams]; const u8 *q[Streams]; u32 cnt = 0;
    Reader(const u8 *b, const u8 *e) : p(b), end(e) {}
    ~Reader() { ZSTD_freeDCtx(dctx); }
    Reader(const Reader &) = delete; Reader &operator=(const Reader &) = delete;
    /// 체크섬이 맞는 블록만 푼다.
    bool block() {
        const size_t head = 16 + 8 * Streams;
        if (size_t(end - p) < head) return false;
        const u32 n = rd<u32>(p), size = rd<u32>(p + 4);
        if (!n || n > BlockNodes || size < head || size > size_t(end - p)) return false;
        if (XXH64(p + head, size - head, XXH64(p, 8 + 8 * Streams, 0)) != rd<u64>(p + 8 + 8 * Streams)) return false;
        const u8 *z = p + head, *e = p + size;
        for (int i = 0; i < Streams; i++) {
            const u32 rawLen = rd<u32>(p + 8 + 8 * i), k = rd<u32>(p + 12 + 8 * i);
            if (k > size_t(e - z) || rawLen > 8u * BlockNodes) return false;
            s[i].assign(size_t(rawLen) + 16, 0);
            if (ZSTD_decompressDCtx(dctx, s[i].data(), rawLen, z, k) != rawLen) return false;
            z += k; q[i] = s[i].data();
        }
        p = e; cnt = n;
        return z == e;
    }
    bool drained() const { for (int i = 0; i < Streams; i++) if (q[i] != s[i].data() + s[i].size() - 16) return false; return true; }
    /// 한 국면을 읽는다. 블록이 깨졌으면 false.
    bool node(Rec &r, u8 &mv, u32 &kids, const Ctx &p) {
        if (!cnt && !block()) return false;
        const u8 h = *q[0]++; const int code = h & 3, vf = h >> 2 & 3;
        r.label = code == 0 ? (p.label == Loss ? Win : Loss) : code == 1 ? Win : Loss; r.len = 5;
        if (code == 3) r.label = *q[10]++, r.len = *q[10]++;
        kids = h >> 4; if (kids == 15) kids += getVar(q[10]);
        const int g = r.label == Win ? 0 : 1;
        mv = p.root ? 0 : *q[1 + (p.only ? 0 : 2) + g]++;
        if (vf == 3) r.value = r.depth = 0;
        else {
            r.value = i16((vf == 0 ? -1 : vf == 1 ? 0 : zag(getVar(q[5 + g]))) + p.sign * p.value);
            const u8 c = *q[7 + g]++; const int k = c >> 2;
            const u32 d = k == 0 ? p.depth - 1 : k == 1 ? p.depth : k == 2 ? p.depth + 1 : getVar(q[9]);
            r.depth = i16(u16(d << 2 | (c & 3)));
        }
        return --cnt || drained();
    }
};

struct Level { Vec v; Rec r; Ctx ctx; u32 left; u16 n; u8 s, rule, mv; };
struct Node {
    int depth; const Level *st; const u8 *root; u32 kids; const u8 *text; u32 textLen;
    const Level &cur() const { return st[depth]; }
    u64 hash() const { return mix(minOf(cur().v), cur().rule, cur().s); }
    /// 이 국면의 돌(트리 좌표계, 흑 먼저).
    void pos(Pos &p) const {
        const int rn = st[0].n, rb = (rn + 1) / 2, n = cur().n;
        p.rule = cur().rule, p.s = cur().s, p.n = u16(n);
        int b = 0, w = (n + 1) / 2;
        for (int i = 0; i < rn; i++) p.st[i < rb ? b++ : w++] = root[i];
        for (int i = 1; i <= depth; i++) p.st[(rn + i) & 1 ? b++ : w++] = st[i].mv;
    }
};
/// 파일 머리: 매직 · 판 · 노드 수 · 루트/글/따로 표 길이 · 전체 길이 · 체크섬.
struct Header { u32 magic, version, nodes, roots, texts, textsZ, extra, extraZ; u64 size, id, sum; };
static_assert(sizeof(Header) == HeaderSize);
inline bool readHeader(const u8 *f, size_t len, Header &h) {
    if (len < HeaderSize) return false;
    memcpy(&h, f, HeaderSize);
    if (h.magic != FileMagic || h.version != 1 || h.size != len) return false;
    if (h.sum != XXH64(f, HeaderSize - 8, 1)) return false;
    return u64(h.roots) + h.textsZ + h.extraZ + 8 <= len - HeaderSize;
}
/// 본 파일을 깊이 우선으로 훑는다. 깨졌으면 false(그 전까지의 노드는 이미 넘겼다).
template <class F> bool walk(const u8 *f, size_t len, F &&visit) {
    Header h;
    if (!readHeader(f, len, h)) return false;
    const u8 *rt = f + HeaderSize, *re = rt + h.roots, *body = re + h.textsZ + h.extraZ + 8;
    if (XXH64(rt, size_t(body - rt) - 8, 2) != rd<u64>(body - 8)) return false;
    Bytes tx(h.texts);
    if (h.texts && ZSTD_decompress(tx.data(), h.texts, re, h.textsZ) != h.texts) return false;
    const u8 *tp = tx.data(), *te = tp + h.texts;
    Reader in(body, f + len);
    std::vector<Level> st(MaxDepth + 1);
    int d = -1; const Ctx top; Node nd{0, st.data(), nullptr, 0, nullptr, 0};
    for (u32 i = 0; i < h.nodes; i++) {
        u32 kids;
        if (d < 0) {
            Level &L = st[0];
            if (re - rt < 3 || re - rt < 3 + rt[2] || rt[1] > 15 || !in.node(L.r, L.mv, kids, top)) return false;
            L.rule = rt[0], L.s = rt[1], L.n = rt[2]; nd.root = rt + 3; rt += 3 + L.n;
            memset(&L.v, 0, 64);
            for (int j = 0; j < L.n; j++) flip(L.v, j >= (L.n + 1) / 2, nd.root[j], L.s);
            L.ctx = below(top, L.r, kids); d = 0;
        } else {
            if (d + 1 >= MaxDepth) return false;
            Level &P = st[d], &L = st[d + 1];
            P.left--;
            if (!in.node(L.r, L.mv, kids, P.ctx)) return false;
            L.v = P.v, L.s = P.s, L.rule = P.rule, L.n = u16(P.n + 1);
            flip(L.v, P.n & 1, L.mv, L.s); L.ctx = below(P.ctx, L.r, kids); d++;
        }
        st[d].left = kids; nd.depth = d, nd.kids = kids, nd.text = nullptr, nd.textLen = 0;
        if (te - tp >= 6 && rd<u32>(tp) == i) { nd.textLen = rd<u16>(tp + 4), nd.text = tp + 6; tp += 6 + nd.textLen; }
        visit(i, nd);
        while (d >= 0 && !st[d].left) d--;
    }
    return d < 0 && !in.cnt && in.p == in.end && rt == re && tp == te;
}

struct BB { u64 b[2][4]; };
inline void place(BB *bb, int s, int color, u8 cell) { for (int t = 0; t < 8; t++) { const u8 c = tables().cell[s][t][cell]; bb[t].b[color][c >> 6] |= 1ull << (c & 63); } }
/// 8대칭 비트판 가운데 엔진과 같은 규칙(흑 → 백 바이트 순)으로 가장 작은 키를 만든다.
inline void boardKey(const BB *bb, int rule, int s, std::string &out) {
    int m = 0;
    for (int t = 1; t < 8; t++)
        for (int k = 0; k < 8; k++) {
            const u64 x = bb[t].b[k >> 2][k & 3], y = bb[m].b[k >> 2][k & 3], e = x ^ y;
            if (e) { if (x & (e & -e)) m = t; break; }
        }
    char o[3 + 512]; size_t z = 3; o[0] = char(rule), o[1] = o[2] = char(s + 1);
    for (int k = 0; k < 8; k++) for (u64 b = bb[m].b[k >> 2][k & 3]; b; b &= b - 1) { const int c = (k & 3) * 64 + __builtin_ctzll(b); o[z++] = char(c >> 4), o[z++] = char(c & 15); }
    out.assign(o, z);
}
inline void canonicalKey(const Pos &p, std::string &out) { BB bb[8]; memset(bb, 0, sizeof bb); for (int i = 0; i < p.n; i++) place(bb, p.s, p.colorOf(i), p.st[i]); boardKey(bb, p.rule, p.s, out); }

// ── 저장소 ──────────────────────────────────────────────────────
enum class Status { Ok, BadFile, NoMemory, JournalMismatch };
class Store {
public:
    // -- 조회 · 고치기. 키는 yixindb 바이트, 기록은 yixindb 값 바이트(라벨 · 값 · 깊이 · 글)다.
    bool get(const Pos &p, Rec &r, std::string *text = nullptr) const {
        const u64 h = hashOf(p); const Slot *s = lookup(h);
        if (!s) return false;
        r = Table::rec(s);
        if (text) { text->clear(); if (Table::text(s)) { auto it = texts.find(h); if (it != texts.end()) *text = it->second; } }
        return true;
    }
    bool set(const Pos &p, const Rec &r, const char *text, size_t len) {
        const u64 h = hashOf(p); bool hit;
        Slot *s = lookup(h); hit = s != nullptr;
        if (!hit && !(s = room(h))) return false;
        put(s, h, r, text, len);
        Change &c = changes[h]; if (!hit) { c.inBase |= ghosts.count(h) > 0; c.isNew = !c.inBase; count++; }
        c.gone = false; c.queued = true;
        if (c.key.empty() && c.isNew) c.key.assign((const char *)p.st, p.n), c.rule = p.rule, c.s = p.s;
        return true;
    }
    bool del(const Pos &p) {
        const u64 h = hashOf(p);
        for (auto &t : tabs) { bool hit; if (!t.cap) continue; Slot *s = t.find(h, hit); if (hit) { erase(t, s); count--; texts.erase(h);
            auto it = changes.find(h); const bool born = it != changes.end() && it->second.isNew;
            Change &c = changes[h]; if (!born) c.inBase = true; c.gone = true; c.queued = true; return true; } }
        return false;
    }
    bool getKey(const u8 *k, size_t n, std::string &rec) const {
        Pos p; rec.clear();
        if (!parseKey(k, n, p)) { auto it = extra.find(std::string((const char *)k, n)); if (it == extra.end()) return false; rec = it->second; return true; }
        Rec r; std::string t; if (!get(p, r, &t)) return false; putRec(rec, r); rec += t; return true;
    }
    bool setKey(const u8 *k, size_t n, const u8 *r, size_t len) {
        Pos p;
        if (parseKey(k, n, p)) return set(p, parseRec(r, len), (const char *)r + 5, len > 5 ? len - 5 : 0);
        const std::string key((const char *)k, n); count += !extra.count(key); extra[key].assign((const char *)r, len); extraDirty[key] = true; return true;
    }
    bool delKey(const u8 *k, size_t n) {
        Pos p; if (parseKey(k, n, p)) return del(p);
        const std::string key((const char *)k, n); if (!extra.erase(key)) return false; count--; extraDirty[key] = false; return true;
    }
    size_t size() const { return count; }
    size_t pending() const { return changes.size() + extraDirty.size(); }
    size_t indexBytes() const { return 12ull * (u64(tabs[0].cap) + tabs[1].cap); }
    size_t journalBytes() const { return journalSize; }
    bool shouldCompact() const { return journalSize > std::max<size_t>(1 << 20, base.size() / 4) || tabs[1].cap; }

    // -- 열기. 본 파일은 옮겨 받는다. 저널의 찢긴 꼬리는 버리고 쓸 수 있는 길이를 validJournal 에 남긴다.
    Status open(Bytes file, const u8 *journal = nullptr, size_t jlen = 0) {
        clear(); base = std::move(file);
        Header h; if (!readHeader(base.data(), base.size(), h)) return Status::BadFile;
        id = h.id;
        if (!tabs[0].init(u64(h.nodes) * 100 / 84 + h.nodes / 16)) return Status::NoMemory;
        Filler fill(tabs[0]);
        if (!walk(base.data(), base.size(), [&](u32, const Node &n) {
                const Rec &r = n.cur().r; const u64 x = n.hash(); if (r.len == Ghost) { ghosts.insert(x); return; }
                fill.add(x, r, n.text != nullptr); if (n.text) texts[x].assign((const char *)n.text, n.textLen);
            })) { clear(); return Status::BadFile; }
        fill.finish(); count = tabs[0].n;
        const u8 *z = base.data() + HeaderSize + h.roots + h.textsZ; Bytes e(h.extra);
        if (h.extra && ZSTD_decompress(e.data(), h.extra, z, h.extraZ) != h.extra) { clear(); return Status::BadFile; }
        for (const u8 *p = e.data(), *q = p + e.size(); p < q;) { const u16 a = rd<u16>(p), b = rd<u16>(p + 2); extra[std::string((const char *)p + 4, a)].assign((const char *)p + 4 + a, b); p += 4 + a + b; count++; }
        return journal && jlen ? replay(journal, jlen) : Status::Ok;
    }
    void openEmpty() { Writer w(1); base = assemble(w, {}, {}, {}); Bytes b = std::move(base); open(std::move(b)); }

    // -- 저장. 마지막 저장 뒤 바뀐 것만 담은 묶음을 돌려준다(처음이면 저널 머리도). 없으면 빈 배열.
    //    부른 쪽이 덧붙이기에 성공하면 committed(), 실패하면 아무것도 하지 않고 다음에 다시 부르면 된다.
    Bytes journalBatch() {
        Bytes o; u32 n = 0; Bytes b;
        for (auto &[h, c] : changes) if (c.queued) {
            n++;
            if (c.gone) { b.push_back(3); raw(b, h); continue; }
            const Slot *s = lookup(h); std::string r; putRec(r, Table::rec(s)); if (Table::text(s)) r += texts[h];
            if (c.isNew) { b.push_back(2); b.push_back(c.rule); b.push_back(c.s); b.push_back(u8(c.key.size())); b.insert(b.end(), c.key.begin(), c.key.end()); }
            else { b.push_back(1); raw(b, h); }
            raw(b, u16(r.size())); b.insert(b.end(), r.begin(), r.end());
        }
        for (auto &[k, live] : extraDirty) { n++; b.push_back(live ? 4 : 5); raw(b, u16(k.size())); b.insert(b.end(), k.begin(), k.end()); if (live) { const auto &r = extra[k]; raw(b, u16(r.size())); b.insert(b.end(), r.begin(), r.end()); } }
        if (!n) return o;
        if (!journalSize) { raw(o, JournalMagic); raw(o, u32(1)); raw(o, id); }
        const u32 head[3] = {BatchMagic, u32(b.size()), n};
        raw(o, head); raw(o, XXH64(b.data(), b.size(), id ^ n)); o.insert(o.end(), b.begin(), b.end());
        lastBatch = o.size();
        return o;
    }
    void committed() { journalSize += lastBatch; lastBatch = 0; for (auto &[h, c] : changes) c.queued = false; extraDirty.clear(); }

    // -- 접기. 새 본 파일을 돌려준다(실패하면 빈 배열, 지금 상태는 그대로). 저장이 끝나면 부른 쪽이 adopt().
    Bytes compact(int level = 9);
    void adopt(Bytes file) {
        Header h; readHeader(file.data(), file.size(), h); base = std::move(file); id = h.id; changes.clear(); extraDirty.clear(); journalSize = lastBatch = 0; ghosts.swap(newGhosts); newGhosts.clear();
        if (tabs[1].cap) { Bytes b = std::move(base); open(std::move(b)); }
    }
    /// 모든 국면을 yixindb 키 · 기록 바이트로 넘긴다(저장하지 않은 것도 포함). 순서는 정해져 있지 않다.
    template <class F> bool each(F &&f) const { return each(f, [](int, int, int) { return true; }); }
    /// want(규칙, 줄 수, 돌 수)가 거짓이면 키를 만들지 않고 건너뛴다. 따로 둔 국면(extra)은 늘 넘긴다.
    template <class F, class W> bool each(F &&f, W &&want) const {
        std::string k, r; Pos p; u32 seen = 0; bool all = true; std::vector<BB> bs(size_t(MaxDepth + 1) * 8);
        const auto emit = [&](u64 h, const Slot *s) { r.clear(); putRec(r, Table::rec(s)); if (Table::text(s)) { auto it = texts.find(h); if (it != texts.end()) r += it->second; } f(k, r); };
        const bool ok = walk(base.data(), base.size(), [&](u32, const Node &n) {
            const Level &L = n.cur(); BB *b = &bs[size_t(n.depth) * 8];
            if (n.depth) memcpy(b, b - 8, 8 * sizeof(BB)), place(b, L.s, !(L.n & 1), L.mv);
            else { memset(b, 0, 8 * sizeof(BB)); for (int i = 0; i < L.n; i++) place(b, L.s, i >= (L.n + 1) / 2, n.root[i]); }
            if (!want(L.rule, L.s + 1, L.n)) { all = false; return; }
            const u64 h = n.hash(); const Slot *s = lookup(h); if (!s) return;
            seen++;
            boardKey(b, L.rule, L.s, k); emit(h, s);
        });
        for (auto &[h, c] : changes) if (c.isNew && !c.gone) { p.rule = c.rule, p.s = c.s, p.n = u16(c.key.size()); memcpy(p.st, c.key.data(), p.n); if (!want(p.rule, p.s + 1, p.n)) { all = false; continue; } seen++; canonicalKey(p, k); emit(h, lookup(h)); }
        for (auto &[a, b] : extra) f(a, b), seen++;
        return ok && (!all || seen == count);  // 건너뛴 것이 있으면 수를 견줄 수 없다
    }
    const Bytes &file() const { return base; }
    /// 옛 yixindb(LZ4 를 푼 흐름이나 압축 파일)를 옮긴다. 같은 키가 겹치면 처음 것을 쓴다.
    static Bytes importLegacy(const u8 *f, size_t len, int level, std::string &error, u32 *countOut = nullptr);

private:
    struct Change { std::string key; u8 rule = 0, s = 0; bool isNew = false, gone = false, queued = false, inBase = false; };
    /// 색인 채우기: 자리를 256구역으로 나눠 모아 넣어 캐시와 TLB 를 아낀다.
    struct Filler {
        static constexpr u32 Parts = 256, Cap = 2048;
        struct E { u64 h; u32 b, c; };
        Table &t; volatile u32 sink = 0; std::vector<E> buf; std::vector<u32> n;
        explicit Filler(Table &t) : t(t), buf(size_t(Parts) * Cap), n(Parts) {}
        void drain(u32 p) { E *e = &buf[size_t(p) * Cap]; const u32 m = n[p]; for (u32 i = 0; i < m; i++) { if (!(i & 15)) { u32 x = 0; for (u32 j = i; j < i + 16 && j < m; j++) x |= t.t[t.home(e[j].h)].b; sink = x; } bool hit; Slot *s = t.find(e[i].h, hit); s->a = u32(e[i].h); s->b = u32(e[i].h >> 32) << 16 | e[i].b; s->c = e[i].c; t.n += !hit; } n[p] = 0; }
        void add(u64 h, const Rec &r, bool text) { const u32 p = u32(h >> 56); Slot x; Table::put(&x, 0, r, text); buf[size_t(p) * Cap + n[p]] = {h, x.b, x.c}; if (++n[p] == Cap) drain(p); }
        void finish() { for (u32 p = 0; p < Parts; p++) drain(p); }
    };
    static u64 hashOf(const Pos &p) { return mix(minOf(p.vec()), p.rule, p.s); }
    Slot *lookup(u64 h) const { bool hit; for (auto &t : tabs) if (t.cap) { Slot *s = t.find(h, hit); if (hit) return s; } return nullptr; }
    /// 새 국면이 들어갈 칸. 첫 표가 차면 둘째 표를 쓴다(접으면 하나로 합친다).
    Slot *room(u64 h) {
        bool hit;
        if (!tabs[0].full()) { tabs[0].n++; return tabs[0].find(h, hit); }
        if (!tabs[1].cap && !tabs[1].init(std::max<u64>(tabs[0].cap / 4, 1 << 16))) return nullptr;
        if (tabs[1].n >= tabs[1].cap - tabs[1].cap / 12 && !grow()) return nullptr;
        tabs[1].n++; return tabs[1].find(h, hit);
    }
    /// 둘째 표도 차면 두 배로 늘린다. 칸에는 해시 일부만 있어 바뀐 목록(둘째 표의 국면은 모두 새 국면)에서 다시 만든다.
    bool grow() {
        Table n; if (!n.init(u64(tabs[1].cap) * 2)) return false;
        for (auto &[h, c] : changes) { bool hit; if (c.gone) continue; Slot *s = tabs[1].find(h, hit); if (!hit) continue; bool no; Slot *d = n.find(h, no); const Slot v = *s; *d = v; n.n++; }
        std::swap(n.t, tabs[1].t); std::swap(n.cap, tabs[1].cap); std::swap(n.n, tabs[1].n); return true;
    }
    void put(Slot *s, u64 h, const Rec &r, const char *text, size_t len) { Table::put(s, h, r, len > 0); if (len) texts[h].assign(text, len); else texts.erase(h); }
    /// 지운 칸을 뒤 칸으로 메운다. 칸에 해시가 다 없어 제자리를 모르므로, 이어진 칸들은 지문만으로 옮길 수 없다 → 묘비를 둔다.
    void erase(Table &, Slot *s) { s->a = 0; s->b = Tomb; s->c = 0; }
    static constexpr u32 Tomb = 1u | 7u << 2;  // 지문 0 · 길이 7: 어떤 조회와도 맞지 않게 lookup 이 거른다
    void clear() { base.clear(); texts.clear(); extra.clear(); ghosts.clear(); changes.clear(); extraDirty.clear(); for (auto &t : tabs) { free(t.t); t.t = nullptr; t.cap = t.n = 0; } count = 0; journalSize = lastBatch = 0; validJournal = 0; }
    Status replay(const u8 *j, size_t len);
    static Bytes assemble(Writer &w, const Bytes &roots, const Bytes &texts, const Bytes &extra);
    Bytes base; Table tabs[2]; std::unordered_map<u64, std::string> texts; std::map<std::string, std::string> extra; std::unordered_map<u64, Change> changes; std::unordered_set<u64> ghosts, newGhosts; std::map<std::string, bool> extraDirty;
    size_t count = 0, journalSize = 0, lastBatch = 0; u64 id = 0;
public:
    size_t validJournal = 0;
};

inline Bytes Store::assemble(Writer &w, const Bytes &roots, const Bytes &texts, const Bytes &extra) {
    w.flush();
    const auto pack = [&](const Bytes &x) { Bytes z(ZSTD_compressBound(x.size())); const size_t k = x.empty() ? 0 : ZSTD_compress(z.data(), z.size(), x.data(), x.size(), 9); if (ZSTD_isError(k)) w.bad = true; z.resize(w.bad ? 0 : k); return z; };
    const Bytes t = pack(texts), e = pack(extra);
    if (w.bad) return {};
    Header h{FileMagic, 1, w.nodes, u32(roots.size()), u32(texts.size()), u32(t.size()), u32(extra.size()), u32(e.size()), 0, 0, 0};
    h.size = HeaderSize + roots.size() + t.size() + e.size() + 8 + w.out.size();
    Bytes o; o.reserve(size_t(h.size)); o.resize(HeaderSize);
    o.insert(o.end(), roots.begin(), roots.end()); o.insert(o.end(), t.begin(), t.end()); o.insert(o.end(), e.begin(), e.end());
    raw(o, u64(XXH64(o.data() + HeaderSize, o.size() - HeaderSize, 2)));
    o.insert(o.end(), w.out.begin(), w.out.end());
    h.id = XXH64(o.data() + HeaderSize, o.size() - HeaderSize, 3) | 1;
    memcpy(o.data(), &h, HeaderSize); h.sum = XXH64(o.data(), HeaderSize - 8, 1); memcpy(o.data(), &h, HeaderSize);
    return o;
}

inline Status Store::replay(const u8 *j, size_t len) {
    if (len < 16 || rd<u32>(j) != JournalMagic || rd<u32>(j + 4) != 1 || rd<u64>(j + 8) != id) return Status::JournalMismatch;
    size_t at = 16;
    while (len - at >= 20) {
        const u8 *p = j + at; const u32 size = rd<u32>(p + 4), n = rd<u32>(p + 8);
        if (rd<u32>(p) != BatchMagic || size > len - at - 20 || XXH64(p + 20, size, id ^ n) != rd<u64>(p + 12)) break;
        const u8 *q = p + 20;
        for (u32 i = 0; i < n; i++) {
            const u8 op = *q++; u64 h = 0; Pos k;
            if (op >= 4) { const u16 a = rd<u16>(q); const std::string key((const char *)q + 2, a); q += 2 + a; if (op == 5) { count -= extra.erase(key); continue; } const u16 b = rd<u16>(q); count += !extra.count(key); extra[key].assign((const char *)q + 2, b); q += 2 + b; continue; }
            if (op == 2) { k.rule = q[0], k.s = q[1], k.n = q[2]; memcpy(k.st, q + 3, k.n); q += 3 + k.n; h = hashOf(k); } else { h = rd<u64>(q); q += 8; }
            Slot *s = lookup(h);
            if (op == 3 && !s) continue;  // 저장하기 전에 넣었다 지운 국면
            Change &c = changes[h];
            if (op == 3) { if (s) erase(tabs[0], s), count--; texts.erase(h); if (!c.isNew) c.inBase = true; c.gone = true; continue; }
            const u16 rl = rd<u16>(q); const u8 *r = q + 2; q += 2 + rl;
            if (!s) { if (!(s = room(h))) return Status::NoMemory; count++; if (op == 2) { c.isNew = true; c.rule = k.rule, c.s = k.s; c.key.assign((const char *)k.st, k.n); } else c.inBase = true; }
            c.gone = false; put(s, h, parseRec(r, rl), (const char *)r + 5, rl > 5 ? rl - 5 : 0);
        }
        at += 20 + size;
    }
    validJournal = journalSize = at;
    return Status::Ok;
}

inline Bytes Store::compact(int level) {
    struct Kid { u64 h; u8 cell; };
    std::unordered_map<u64, std::vector<Kid>> kids; std::vector<u64> roots;
    std::vector<u64> bloom(1 << 18); const auto mark = [&](u64 h) { bloom[h >> 46] |= 1ull << (h >> 40 & 63); }; const auto maybe = [&](u64 h) { return bloom[h >> 46] >> (h >> 40 & 63) & 1; };
    bool removed = !ghosts.empty();
    for (auto &[h, c] : changes) {
        mark(h); if (c.gone) { removed |= c.inBase; continue; } if (!c.isNew) continue;
        // 부모 찾기: 이번에 새로 든 국면보다 본 파일에 있던 국면을 먼저 쓴다
        Pos p; p.rule = c.rule, p.s = c.s, p.n = u16(c.key.size()); memcpy(p.st, c.key.data(), p.n);
        const Vec v = p.vec(); const int col = !(p.n & 1); u64 best = 0; u8 cell = 0; bool found = false;
        for (int i = 0; i < p.n; i++) { if (p.colorOf(i) != col) continue; Vec w = v; flip(w, col, p.st[i], p.s); const u64 x = mix(minOf(w), p.rule, p.s); if (!lookup(x)) continue; auto it = changes.find(x); const bool fresh = it != changes.end() && it->second.isNew; if (!found || !fresh) best = x, cell = p.st[i], found = true; if (!fresh) break; }
        if (found) kids[best].push_back({h, cell}), mark(best); else roots.push_back(h);
    }
    // 지운 국면이 있으면 먼저 훑어, 자식이 하나도 남지 않는 것은 버리고 남는 자식 수를 다시 센다
    std::vector<u64> drop; std::unordered_map<u32, u32> fewer;
    if (removed) {
        struct F { u32 i, all, left; bool live; }; std::vector<F> st; Header hd; readHeader(base.data(), base.size(), hd); drop.resize(hd.nodes / 64 + 1);
        const auto pop = [&] { const F f = st.back(); st.pop_back(); const bool keep = f.live || f.left; if (!keep) drop[f.i >> 6] |= 1ull << (f.i & 63); else if (f.left != f.all) fewer[f.i] = f.left; if (keep && !st.empty()) st.back().left++; };
        if (!walk(base.data(), base.size(), [&](u32 i, const Node &n) { while (int(st.size()) > n.depth) pop(); const u64 h = n.hash(); st.push_back({i, n.kids, 0, lookup(h) != nullptr || (maybe(h) && kids.count(h))}); })) return {};
        while (!st.empty()) pop();
    }
    Writer w(level); Bytes rt, tx, ex; Vec vs[MaxDepth + 2]; std::vector<Ctx> cs(MaxDepth + 2); newGhosts.clear();
    const auto text = [&](u64 h) { auto it = texts.find(h); if (it == texts.end()) return; raw(tx, w.nodes); raw(tx, u16(it->second.size())); tx.insert(tx.end(), it->second.begin(), it->second.end()); };
    // d 단계의 국면 h 를 적고, 새로 붙은 자식들을 이어 적는다(본 파일의 자식은 부르는 쪽이 뒤이어 적는다)
    const auto emit = [&](auto &self, u64 h, u8 mv, int d, int n, int rule, int s, u32 baseKids, bool probe, const Rec &old) -> void {
        auto it = probe ? kids.find(h) : kids.end(); const u32 k = baseKids + (it == kids.end() ? 0 : u32(it->second.size()));
        Rec r = old; if (probe) { const Slot *x = lookup(h); if (x) r = Table::rec(x); else r = Rec{0, Ghost, 0, 0}; }
        if (r.len == Ghost) newGhosts.insert(h); else text(h);
        const Ctx top; const Ctx &p = d ? cs[d - 1] : top; w.node(r, mv, k, p); cs[d] = below(p, r, k);
        if (it != kids.end()) for (const Kid &c : it->second) {
            const Change &ch = changes.find(c.h)->second; Pos q; q.rule = ch.rule, q.s = ch.s, q.n = u16(ch.key.size()); memcpy(q.st, ch.key.data(), q.n);
            Vec v = q.vec(); flip(v, n & 1, c.cell, s); int t = 0; while (t < 7 && v.h[t] != vs[d].h[0]) t++;
            const u8 cell = tables().cell[s][t][c.cell]; vs[d + 1] = vs[d]; flip(vs[d + 1], n & 1, cell, s);
            self(self, c.h, cell, d + 1, n + 1, rule, s, 0, true, Rec{});
        }
    };
    const bool hasText = !texts.empty();
    bool ok = walk(base.data(), base.size(), [&](u32 i, const Node &n) {
        if (removed && drop[i >> 6] >> (i & 63) & 1) return;
        const Level &L = n.cur(); const u64 h = n.hash(); const bool probe = maybe(h) || L.r.len == Ghost;
        if (!n.depth) { rt.push_back(L.rule), rt.push_back(L.s), rt.push_back(u8(L.n)); rt.insert(rt.end(), n.root, n.root + L.n); }
        u32 k = n.kids; if (removed) { auto f = fewer.find(i); if (f != fewer.end()) k = f->second; else if (k) { /* 그대로 */ } }
        if (!probe) { if (hasText && n.text) text(h); const Ctx top; const Ctx &p = n.depth ? cs[n.depth - 1] : top; w.node(L.r, L.mv, k, p); cs[n.depth] = below(p, L.r, k); return; }
        vs[n.depth] = L.v; emit(emit, h, L.mv, n.depth, L.n, L.rule, L.s, k, true, L.r);
    });
    for (u64 h : roots) { const Change &c = changes.find(h)->second; Pos p; p.rule = c.rule, p.s = c.s, p.n = u16(c.key.size()); memcpy(p.st, c.key.data(), p.n); rt.push_back(p.rule), rt.push_back(p.s), rt.push_back(u8(p.n)); rt.insert(rt.end(), p.st, p.st + p.n); vs[0] = p.vec(); emit(emit, h, 0, 0, p.n, p.rule, p.s, 0, true, Rec{}); }
    if (!ok || w.nodes != count - extra.size() + newGhosts.size()) return {};
    for (auto &[a, b] : extra) { raw(ex, u16(a.size())), raw(ex, u16(b.size())); ex.insert(ex.end(), a.begin(), a.end()); ex.insert(ex.end(), b.begin(), b.end()); }
    return assemble(w, rt, tx, ex);
}

// ── yixindb 읽기 ─────────────────────────────────────────────────
/// LZ4 프레임(또는 압축하지 않은 파일)을 흘려 읽는다. 모든 길이를 검사한다.
class LegacyReader {
public:
    LegacyReader(const u8 *f, size_t n) : p(f), e(f + n) {
        if (n >= 7 && rd<u32>(p) == 0x184d2204) { lz4 = true; const u8 g = p[4]; sums = g & 16; const size_t h = 7 + (g & 8 ? 8 : 0) + (g & 1 ? 4 : 0); if (n < h) bad = true; else p += h; win.resize(Win64 + (4 << 20) + 64); }
    }
    bool bad = false;
    /// 앞으로 n 바이트를 이어서 볼 수 있게 한다.
    const u8 *need(size_t n) {
        if (!lz4) { if (size_t(e - p) < n) return nullptr; const u8 *r = p; p += n; return r; }
        while (buf.size() - bp < n) { if (!more()) return nullptr; }
        const u8 *r = buf.data() + bp; bp += n; return r;
    }
private:
    static constexpr size_t Win64 = 65536;
    bool more() {
        if (bad || done) return false;
        if (len) memmove(win.data(), win.data() + len, Win64);
        if (e - p < 4) return !(bad = true);
        const u32 bs = rd<u32>(p), n = bs & 0x7fffffff; p += 4;
        if (!bs) { done = true; return false; }
        if (n > size_t(e - p) || n > (4u << 20)) return !(bad = true);
        const u8 *q = p + n; u8 *o = win.data() + Win64, *b = o, *oe = win.data() + win.size() - 64;
        if (bs >> 31) memcpy(o, p, n), o += n;
        else while (p < q) {
            const u8 t = *p++; size_t l = t >> 4; u8 x;
            if (l == 15) do { if (p >= q) return !(bad = true); l += x = *p++; } while (x == 255);
            if (l > size_t(q - p) || l > size_t(oe - o)) return !(bad = true);
            memcpy(o, p, l), o += l, p += l;
            if (p >= q) break;
            if (q - p < 2) return !(bad = true);
            const size_t of = p[0] | p[1] << 8; p += 2; size_t m = t & 15;
            if (m == 15) do { if (p >= q) return !(bad = true); m += x = *p++; } while (x == 255);
            m += 4;
            if (!of || of > size_t(o - win.data()) || m > size_t(oe - o)) return !(bad = true);
            const u8 *s = o - of;
            if (of >= m) memcpy(o, s, m), o += m; else while (m--) *o++ = *s++;
        }
        p = q; if (sums) { if (e - p < 4) return !(bad = true); p += 4; }
        len = size_t(o - b);
        buf.erase(buf.begin(), buf.begin() + long(bp)); bp = 0; buf.insert(buf.end(), b, o);
        return true;
    }
    const u8 *p, *e; bool lz4 = false, sums = false, done = false; Bytes win, buf; size_t bp = 0, len = 0;
};
/// f(키, 키 길이, 기록, 기록 길이). 메타 기록(크기 0)도 넘긴다.
template <class F> bool readLegacy(const u8 *f, size_t n, F &&fn) {
    LegacyReader r(f, n); const u8 *c = r.need(4); if (!c) return false;
    const u32 N = rd<u32>(c); u8 key[65536];
    for (u32 i = 0; i < N; i++) {
        const u8 *a = r.need(2); if (!a) return false; const u16 kl = rd<u16>(a);
        const u8 *k = r.need(kl); if (!k) return false; memcpy(key, k, kl);
        const u8 *b = r.need(2); if (!b) return false; const u16 rl = rd<u16>(b); const u8 *v = r.need(rl); if (!v) return false;
        if (kl) fn(key, kl, v, rl);
    }
    return true;
}
inline Bytes Store::importLegacy(const u8 *f, size_t len, int level, std::string &error, u32 *countOut) {
    u32 N; { LegacyReader r(f, len); const u8 *c = r.need(4); if (!c) { error = "yixindb 파일이 아니에요"; return {}; } N = rd<u32>(c); }
    if (N > len * 255ull) { error = "국면 수가 파일 크기와 맞지 않아요"; return {}; }
    int ib = 1; while ((u64(1) << ib) <= N) ib++;
    const u32 cap = u32(std::min<u64>(u64(N) * 5 / 4 + 1024, 0xfffffff0u)); const u64 fm = ~0ull << ib;
    std::vector<u64> tab(cap); std::vector<Rec> rec; rec.reserve(N); Bytes tp; tp.reserve(N); Bytes ex; std::map<std::string, std::string> extra; std::unordered_map<u32, std::string> texts;
    const auto find = [&](u64 h, bool &hit) -> u64 & { for (u32 i = u32((h >> 32) * cap >> 32);; i = i + 1 == cap ? 0 : i + 1) { u64 &x = tab[i]; if (!x) { hit = false; return x; } if (!((x ^ (h << ib)) & fm)) { hit = true; return x; } } };
    constexpr u8 Dup = 6; u32 dups = 0; Pos p;
    if (!readLegacy(f, len, [&](const u8 *k, size_t kl, const u8 *r, size_t rl) {
            if (kl >= 3 && !k[1] && !k[2]) return;
            if (!parseKey(k, kl, p)) { if (!extra.emplace(std::string((const char *)k, kl), std::string((const char *)r, rl)).second) dups++; return; }
            const Vec v = p.vec(); const int m = argMin(v); bool hit; const u32 i = u32(rec.size()); u64 &x = find(mix(v.h[m], p.rule, p.s), hit); Rec c = parseRec(r, rl);
            if (hit) c.len = Dup, dups++; else { x = (mix(v.h[m], p.rule, p.s) << ib) | (i + 1); if (rl > 5) texts[i].assign((const char *)r + 5, rl - 5); }
            rec.push_back(c), tp.push_back(u8(m));
        })) { error = "파일이 중간에 잘렸거나 깨졌어요"; return {}; }
    const u32 n = u32(rec.size()); std::vector<u32> par(n), kd; Bytes ms(n), ct(n); std::unordered_map<u32, std::string> rootKeys; u32 i = 0;
    // 없는 부모를 캐시 안에서 먼저 거르는 4MB 비트표
    std::vector<u32> seen(1 << 20); for (u32 j = 0; j < cap; j++) if (const u64 x = tab[j]) { const u32 q = u32((x >> ib) & 0x1ffffff); seen[q >> 5] |= 1u << (q & 31); }
    readLegacy(f, len, [&](const u8 *k, size_t kl, const u8 *, size_t) {
        if (!parseKey(k, kl, p)) return;
        const u32 me = i++; par[me] = ~0u; if (rec[me].len == Dup) return;
        const Vec v = p.vec(); const int col = !(p.n & 1); int bd = 1 << 30;
        const int j0 = col ? p.black() : 0, je = col ? p.n : p.black(); u64 hs[256], first[256]; u8 mm[256];
        for (int j = j0; j < je; j++) { Vec w = v; flip(w, col, p.st[j], p.s); const int m = argMin(w); mm[j] = u8(m), hs[j] = mix(w.h[m], p.rule, p.s); }
        for (int j = j0; j < je; j++) { const u32 q = u32(hs[j]) & 0x1ffffff; first[j] = seen[q >> 5] >> (q & 31) & 1; }
        for (int j = j0; j < je; j++) if (first[j]) first[j] = tab[u32((hs[j] >> 32) * cap >> 32)];  // 대기를 겹치려고 먼저 모두 읽는다
        for (int j = j0; j < je; j++) {
            if (!first[j]) continue;
            const int m = mm[j]; bool hit; const u64 x = find(hs[j], hit); if (!hit) continue;
            const u32 q = u32(x & ~fm) - 1; const Rec &a = rec[me], &b = rec[q]; const int d = b.len < 5 ? 1 << 20 : b.blank() != a.blank() ? 1 << 18 : std::abs(a.value + b.value);
            if (d < bd) bd = d, par[me] = q, ms[me] = p.st[j], ct[me] = tables().comp[tables().inv[tp[q]]][m];
            if (d <= 1) break;
        }
        if (par[me] == ~0u) { std::string r; r += char(p.rule), r += char(p.s), r += char(p.n); r.append((const char *)p.st, p.n); rootKeys[me] = std::move(r); }
        else ct[me] |= u8(p.s << 4);
    });
    std::vector<u64>().swap(tab); Bytes().swap(tp);
    std::vector<u32> cn(size_t(n) + 2); for (u32 j = 0; j < n; j++) if (par[j] != ~0u) cn[size_t(par[j]) + 2]++;
    for (u32 j = 0; j < n; j++) cn[j + 2] += cn[j + 1];
    kd.resize(cn[size_t(n) + 1]); for (u32 j = 0; j < n; j++) if (par[j] != ~0u) kd[cn[size_t(par[j]) + 1]++] = j;
    std::vector<u32>().swap(par);
    Writer w(level); Bytes rt, tx; struct F { u32 id, at; }; std::vector<F> st; std::vector<Ctx> cs(MaxDepth + 2); const Ctx top;
    // ct = 줄 수(위 4비트) + 자식 키 좌표계에서 부모 키 좌표계로 가는 변환. 내려가며 트리 좌표계로 가는 변환으로 바꾸고 ms 도 옮긴다
    const auto enter = [&](u32 id, u8 mine) {
        const u32 a = cn[id], b = cn[id + 1];
        for (u32 c = a; c < b; c++) { const u32 k = kd[c]; const u8 t = tables().comp[mine][ct[k] & 7]; ms[k] = tables().cell[ct[k] >> 4][t][ms[k]]; ct[k] = u8((ct[k] & 0xf0) | t); }
        if (b - a > 1) std::sort(kd.begin() + a, kd.begin() + b, [&](u32 x, u32 y) { return ms[x] < ms[y]; });
        if (!texts.empty()) { auto t = texts.find(id); if (t != texts.end()) { raw(tx, w.nodes); raw(tx, u16(t->second.size())); tx.insert(tx.end(), t->second.begin(), t->second.end()); } }
        const size_t d = st.size(); const Ctx &pc = d ? cs[d - 1] : top; w.node(rec[id], d ? ms[id] : 0, b - a, pc); cs[d] = below(pc, rec[id], b - a); st.push_back({id, a});
    };
    for (u32 r = 0; r < n; r++) {
        auto it = rootKeys.find(r); if (it == rootKeys.end()) continue;
        rt.insert(rt.end(), it->second.begin(), it->second.end()); enter(r, 0);
        while (!st.empty()) { F &t = st.back(); if (t.at == cn[t.id + 1]) { st.pop_back(); continue; } const u32 k = kd[t.at++]; enter(k, ct[k] & 7); }
    }
    for (auto &[a, b] : extra) { raw(ex, u16(a.size())), raw(ex, u16(b.size())); ex.insert(ex.end(), a.begin(), a.end()); ex.insert(ex.end(), b.begin(), b.end()); }
    if (w.nodes + dups != n + 0u + (dups - std::min(dups, u32(std::count_if(rec.begin(), rec.end(), [](const Rec &x) { return x.len == Dup; }))))) { error = "옮긴 국면 수가 맞지 않아요"; return {}; }
    if (countOut) *countOut = w.nodes + u32(extra.size());
    return assemble(w, rt, tx, ex);
}
}  // namespace zdb
