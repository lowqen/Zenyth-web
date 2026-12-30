// 시험 · 측정용 WASM 껍데기. 바이트 배열은 al() 로 받은 자리에 넣고, 결과는 out · outLen 에서 읽는다.
#include "zdb.hpp"
using namespace zdb;
#define X(n) extern "C" __attribute__((export_name(#n)))
static Store *S; static Bytes O; static std::string Err;
X(al) void *al(size_t n) { return malloc(n); }
X(fr) void fr(void *p) { free(p); }
X(out) u8 *out() { return O.data(); }
X(outLen) u32 outLen() { return O.size(); }
X(err) u32 err() { O.assign(Err.begin(), Err.end()); return O.size(); }
X(importDb) u32 importDb(u8 *f, u32 n, int level) { u32 c = 0; Err.clear(); O = Store::importLegacy(f, n, level, Err, &c); return c; }
X(openDb) int openDb(u8 *f, u32 n, u8 *j, u32 jn) { delete S; S = new Store; Bytes b(f, f + n); return int(S->open(std::move(b), j, jn)); }
X(emptyDb) void emptyDb() { delete S; S = new Store; S->openEmpty(); }
X(size) u32 size() { return S->size(); }
X(indexBytes) u32 indexBytes() { return S->indexBytes(); }
X(validJournal) u32 validJournal() { return S->validJournal; }
X(setKey) int setKey(u8 *k, u32 n, u8 *r, u32 m) { return S->setKey(k, n, r, m); }
X(delKey) int delKey(u8 *k, u32 n) { return S->delKey(k, n); }
X(getKey) int getKey(u8 *k, u32 n) { std::string r; if (!S->getKey(k, n, r)) return -1; O.assign(r.begin(), r.end()); return r.size(); }
X(batch) u32 batch() { O = S->journalBatch(); return O.size(); }
X(committed) void committed() { S->committed(); }
X(compact) u32 compact(int level) { O = S->compact(level); return O.size(); }
X(adopt) void adopt() { Bytes b = O; S->adopt(std::move(b)); }
X(file) u32 file() { O = S->file(); return O.size(); }
/// 옛 형식(압축하지 않은 yixindb)으로 내보낸다.
X(exportDb) u32 exportDb() {
    O.clear(); raw(O, u32(S->size() + 1)); const char m[] = "\0\0\0\0\0charset=\"UTF-8\""; raw(O, u16(3)); O.insert(O.end(), 3, 0); raw(O, u16(sizeof m - 1)); O.insert(O.end(), m, m + sizeof m - 1);
    if (!S->each([](const std::string &k, const std::string &r) { raw(O, u16(k.size())); O.insert(O.end(), k.begin(), k.end()); raw(O, u16(r.size())); O.insert(O.end(), r.begin(), r.end()); })) O.clear();
    return O.size();
}
static u64 D[2]; static void dig(const void *k, size_t kl, const void *r, size_t rl) { static u8 b[1 << 17]; memcpy(b, k, kl); memcpy(b + kl, r, rl); D[0] += XXH64(b, kl + rl, 1); D[1] += XXH64(b, kl + rl, 2); }
X(digest) u64 digest(int i) { return D[i]; }
X(legacyDigest) u32 legacyDigest(u8 *f, u32 n) { D[0] = D[1] = 0; u32 c = 0; return readLegacy(f, n, [&](const u8 *k, size_t kl, const u8 *r, size_t rl) { if (!k[1] && !k[2]) return; dig(k, kl, r, rl); c++; }) ? c : 0; }
X(storeDigest) u32 storeDigest() { D[0] = D[1] = 0; u32 c = 0; return S->each([&](const std::string &k, const std::string &r) { dig(k.data(), k.size(), r.data(), r.size()); c++; }) ? c : 0; }
X(lookupAll) u32 lookupAll(u8 *f, u32 n) { u32 bad = 0; std::string g; readLegacy(f, n, [&](const u8 *k, size_t kl, const u8 *r, size_t rl) { if (!k[1] && !k[2]) return; bad += !S->getKey(k, kl, g) || g.size() != rl || memcmp(g.data(), r, rl); }); return bad; }
/// 표본에서 every 번째 국면마다 값을 고친다(측정용).
X(touch) u32 touch(u8 *f, u32 n, u32 every) { u32 i = 0, c = 0; readLegacy(f, n, [&](const u8 *k, size_t kl, const u8 *r, size_t rl) { if (i++ % every || rl != 5) return; u8 q[5]; memcpy(q, r, 5); q[1] ^= 1; Pos p; if (!parseKey(k, kl, p) || p.n > 200) return;
        if (c & 1) { S->setKey(k, kl, q, 5); c++; return; } for (int x = 0; x < 256; x++) { const u8 m = u8(x * 37 + i); if ((m >> 4) > p.s || (m & 15) > p.s || memchr(p.st, m, p.n)) continue; Pos z = p; if (p.n & 1) z.st[z.n++] = m; else { memmove(z.st + p.black() + 1, z.st + p.black(), p.n - p.black()); z.st[p.black()] = m; z.n++; } Rec o; if (S->get(z, o)) continue; S->set(z, parseRec(q, 5), nullptr, 0); c++; return; } }); return c; }
