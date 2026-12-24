#!/bin/bash
# WASI SDK 25 and CMake. Set WASI_SDK_PREFIX to the extracted SDK directory.
set -eu
: "${WASI_SDK_PREFIX:?Set WASI_SDK_PREFIX to the absolute path of WASI SDK 25}"
src=$(cd "$(dirname "$0")" && pwd)
vendor="$src/../../web/vendor"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
fetch() {
  curl -fsSL "https://codeload.github.com/$1/tar.gz/refs/tags/v$2" -o source.tgz
  echo "$3  source.tgz" | shasum -a 256 -c -
  tar -xzf source.tgz
}
fetch ebiggers/libdeflate 1.24 ad8d3723d0065c4723ab738be9723f2ff1cb0f1571e8bfcf0301ff9661f475e8
fetch mozilla/mozjpeg 4.1.5 9fcbb7171f6ac383f5b391175d6fb3acde5e64c4c4727274eade84ed0998fcc1
d=libdeflate-1.24
j=mozjpeg-4.1.5
cmake -S "$j" -B build -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
  -DCMAKE_TOOLCHAIN_FILE="$WASI_SDK_PREFIX/share/cmake/wasi-sdk.cmake" \
  -DCMAKE_BUILD_TYPE=Release -DBUILD=4.1.5 -DENABLE_SHARED=OFF -DWITH_SIMD=OFF \
  -DWITH_TURBOJPEG=OFF -DPNG_SUPPORTED=OFF -DWITH_ARITH_DEC=OFF -DWITH_ARITH_ENC=OFF \
  -DCMAKE_C_FLAGS="-ffunction-sections -fdata-sections -mbulk-memory"
cmake --build build --target jpeg-static -j 4
compile() {
  "$WASI_SDK_PREFIX/bin/clang" -O3 -mbulk-memory -mexec-model=reactor \
    -Wl,--strip-all,--export=malloc,--export=optimize,--export=result,--max-memory=268435456 "$@"
}
compile -Ibuild -I"$j" "$src/jpeg.c" build/libjpeg.a -o mozjpeg.wasm
compile -I"$d" "$src/png.c" "$d"/lib/{utils,adler32,deflate_compress,zlib_compress}.c -o libdeflate.wasm
install -m 644 mozjpeg.wasm libdeflate.wasm "$vendor"
cp "$d/COPYING" "$vendor/LICENSE-libdeflate.txt"
{
  echo 'This software is based in part on the work of the Independent JPEG Group.'
  echo
  cat "$j/LICENSE.md" "$j/README.ijg"
} > "$vendor/LICENSE-mozjpeg.txt"
