// 앱(라이브러리 워커)이 쓰는 ZDB 도구 — `src/core/database/zdb/zdb.wasm` 의 소스.
//   convert     옛 yixindb → ZDB. 만든 파일을 다시 열어 원본과 모든 기록을 대조한 뒤에만 성공한다.
//   openDb      ZDB(+ 저널)를 연다. exportStart · exportNext 로 엔진 키 순서의 yixindb 레코드를 조금씩 내보낸다.
#include "zdb.hpp"

#include <algorithm>
#include <map>
using namespace zdb;
#define X(n) extern "C" __attribute__((export_name(#n)))

static Store *S;
static Bytes O;

X(al) void *al(size_t n) { return malloc(n); }
X(fr) void fr(void *p) { free(p); }
X(out) u8 *out() { return O.data(); }
X(outLen) u32 outLen() { return u32(O.size()); }
X(size) u32 size() { return S ? u32(S->size()) : 0; }
/// 0 이면 됐다(`Status`).
X(openDb) int openDb(u8 *f, u32 n, u8 *j, u32 jn)
{
    delete S;
    S = new Store;
    return int(S->open(Bytes(f, f + n), j, jn));
}

struct Digest
{
    u64  a = 0, b = 0;
    u32  n = 0;
    void add(const void *k, size_t kl, const void *r, size_t rl)
    {
        static u8 t[1 << 17];
        memcpy(t, k, kl);
        memcpy(t + kl, r, rl);
        a += XXH64(t, kl + rl, 1), b += XXH64(t, kl + rl, 2), n++;
    }
    bool operator==(const Digest &o) const { return a == o.a && b == o.b && n == o.n; }
};

/// 0 = 됐다(결과는 out), 1 = 원본을 읽지 못함, 2 = UTF-8 표시가 없는 옛 글, 3 = 대조가 다르다.
X(convert) int convert(u8 *f, u32 n, int level)
{
    O.clear();
    Digest want, got;
    bool   utf8 = false, text = false;
    if (!readLegacy(f, n, [&](const u8 *k, size_t kl, const u8 *r, size_t rl) {
            if (kl >= 3 && !k[1] && !k[2]) {
                static const char tag[] = "charset=\"UTF-8\"";
                if (rl > 5)
                    utf8 |= std::search(r + 5, r + rl, tag, tag + sizeof tag - 1) != r + rl;
                return;
            }
            if (rl > 5)
                text = true;
            want.add(k, kl, r, rl);
        }))
        return 1;
    // 표시가 있으면 엔진처럼 글을 바이트 그대로 둔다(깨진 글자도 원본과 같게 남는다).
    if (text && !utf8)
        return 2;
    std::string error;
    Bytes       made = Store::importLegacy(f, n, level, error);
    if (made.empty())
        return 1;
    Store check;
    if (check.open(Bytes(made)) != Status::Ok)
        return 3;
    if (!check.each([&](const std::string &k, const std::string &r) { got.add(k.data(), k.size(), r.data(), r.size()); })
        || !(want == got))
        return 3;
    O.swap(made);
    return 0;
}

// ── 순서대로 내보내기 ──────────────────────────────────────────────

/// 엔진 키 순서(`compareEntry`): 규칙 · 너비 · 높이 · 돌 수 · 돌 바이트 · 둘 차례. 앞 넷이 묶음이다.
struct Class
{
    u8   rule, w, h;
    u16  stones;
    bool operator<(const Class &o) const
    {
        return std::tie(rule, w, h, stones) < std::tie(o.rule, o.w, o.h, o.stones);
    }
};
static bool isPass(const u8 *c) { return c[0] == 0xff && c[1] == 0xff; }
static Class classOf(const u8 *k, size_t kl)
{
    u16 n = 0;
    for (size_t i = 3; i + 1 < kl; i += 2)
        n += !isPass(k + i);
    return {k[0], k[1], k[2], n};
}
static std::map<Class, size_t>           classes;
static std::map<Class, size_t>::iterator nextClass;
static bool                              wroteHead;
static double                            totalBytes;

/// 레코드 수(메타데이터 포함). 읽지 못하면 0.
X(exportStart) u32 exportStart()
{
    classes.clear();
    u32        n  = 1;
    const bool ok = S->each([&](const std::string &k, const std::string &r) {
        classes[classOf(reinterpret_cast<const u8 *>(k.data()), k.size())] += k.size() + r.size() + 4;
        n++;
    });
    nextClass = classes.begin();
    totalBytes = 4 + 2 + 3 + 2 + 20;
    for (auto &c : classes)
        totalBytes += double(c.second);
    wroteHead = false;
    return ok ? n : 0;
}

/// 풀린 파일의 전체 바이트.
X(exportBytes) double exportBytes() { return totalBytes; }

/// 다음 조각(풀린 yixindb 바이트)을 out 에 놓고 길이를 준다. 끝이면 0, 읽지 못하면 -1.
X(exportNext) int exportNext(u32 budget)
{
    O.clear();
    if (!wroteHead) {
        static const char m[] = "\0\0\0\0\0charset=\"UTF-8\"";
        raw(O, u32(S->size() + 1)), raw(O, u16(3)), O.insert(O.end(), 3, 0);
        raw(O, u16(sizeof m - 1)), O.insert(O.end(), m, m + sizeof m - 1);
        wroteHead = true;
        return int(O.size());
    }
    if (nextClass == classes.end())
        return 0;
    const auto first = nextClass;
    size_t     bytes = 0;
    do
        bytes += nextClass->second, ++nextClass;
    while (nextClass != classes.end() && bytes + nextClass->second <= budget);
    const auto in = [&](const Class &c) {
        return !(c < first->first) && (nextClass == classes.end() || c < nextClass->first);
    };

    Bytes            rows;  // u16 키 길이 · 키 · u16 값 길이 · 값 (파일의 레코드 그대로)
    std::vector<u32> at;
    rows.reserve(bytes);
    const bool ok = S->each(
        [&](const std::string &k, const std::string &r) {
            if (!in(classOf(reinterpret_cast<const u8 *>(k.data()), k.size())))
                return;
            at.push_back(u32(rows.size()));
            raw(rows, u16(k.size())), rows.insert(rows.end(), k.begin(), k.end());
            raw(rows, u16(r.size())), rows.insert(rows.end(), r.begin(), r.end());
        },
        [&](int rule, int size, int stones) { return in({u8(rule), u8(size), u8(size), u16(stones)}); });
    if (!ok || rows.size() != bytes)
        return -1;
    std::sort(at.begin(), at.end(), [&](u32 x, u32 y) {
        const u8 *a = &rows[x], *b = &rows[y];
        const size_t al = a[0] | a[1] << 8, bl = b[0] | b[1] << 8;
        a += 2, b += 2;
        const Class ca = classOf(a, al), cb = classOf(b, bl);
        if (ca < cb || cb < ca)
            return ca < cb;
        for (size_t i = 3, j = 3;; i += 2, j += 2) {
            while (i < al && isPass(a + i))
                i += 2;
            while (j < bl && isPass(b + j))
                j += 2;
            if (i >= al || j >= bl)
                break;
            if (const int d = memcmp(a + i, b + j, 2))
                return d < 0;
        }
        return ((al - 3) / 2 & 1) < ((bl - 3) / 2 & 1);
    });
    O.reserve(bytes);
    for (u32 p : at) {
        const size_t kl = rows[p] | rows[p + 1] << 8, q = p + 2 + kl;
        const size_t end = q + 2 + (rows[q] | rows[q + 1] << 8);
        O.insert(O.end(), rows.begin() + p, rows.begin() + long(end));
    }
    return int(O.size());
}
