#!/usr/bin/env bash
# app.cpp → src/core/database/zdb/zdb.wasm. zig(0.17.1)와 푼 zstd 1.6.0 소스가 있어야 한다.
#   ZIG=<zig 실행 파일> ZSTD=<zstd-1.6.0 폴더> bash bench/dbio/zdb/build-app.sh
set -euo pipefail
cd "$(dirname "$0")/../../.."
# OBJ 를 주면 zstd 목적 파일을 거기 두고 다시 쓴다.
[ -n "${OBJ:-}" ] || { OBJ=$(mktemp -d); trap 'rm -rf "$OBJ"' EXIT; }
F="-target wasm32-wasi -O3 -msimd128 -mbulk-memory -DXXH_NAMESPACE=ZSTD_ -DZSTD_DISABLE_ASM=1 -I$ZSTD/lib"
for c in "$ZSTD"/lib/common/*.c "$ZSTD"/lib/compress/*.c "$ZSTD"/lib/decompress/*.c; do
  [ -f "$OBJ/$(basename "$c" .c).o" ] || "$ZIG" cc $F -c "$c" -o "$OBJ/$(basename "$c" .c).o"
done
mkdir -p src/core/database/zdb
"$ZIG" c++ $F -std=c++17 -fno-exceptions -fno-rtti -mexec-model=reactor -s \
  bench/dbio/zdb/app.cpp "$OBJ"/*.o -o src/core/database/zdb/zdb.wasm
ls -la src/core/database/zdb/zdb.wasm | awk '{print $5 " bytes"}'
