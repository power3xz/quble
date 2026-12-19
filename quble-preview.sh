#!/usr/bin/env bash
# 컴포넌트를 브라우저에서 확인한다: quble 컴파일 -> build-preview.mjs로 dist 빌드 -> 고정 포트 정적 서버.
# 서버가 이미 그 포트에 떠 있으면 내리고 다시 올린다. data는 dist/data.json으로 서빙돼 런타임이 fetch한다.
#
# 컴포넌트 소스(.qubc)는 레포 루트의 /components 아래에 있다 - core/ 아래가 아니다.
# 초기 data가 필요한 컴포넌트는 짝 파일 <name>.data.json을 같은 폴더에 두는 게 관례다
# (예: components/forstress.qubc <-> components/forstress.data.json). --data로 그 짝을 넘긴다.
# 이벤트 핸들러도 짝 파일 <name>.qubc.handlers.ts를 같은 폴더에 두면 build-preview.mjs가 자동으로 찾아
# esbuild로 번들/주입한다(예: components/forlist.qubc <-> components/forlist.qubc.handlers.ts).
# 없으면 렌더만 되고 클릭은 이벤트 발화까지만 - set/removeAt 같은 상태 변경은 핸들러가 있어야 한다.
# 서빙되는 건 core/dist/preview(--port를 주면 preview-<port>) 하나뿐 - build-preview.mjs가 여기에 <name>.qubb, data.json, index.html을 낸다.
#
# --port를 주면 그 포트로 띄우고 산출물을 core/dist/preview-<port>에 낸다. 다른 포트의 프리뷰와 산출물을 나눠
# 둘 이상을 동시에 띄울 수 있다.
#
# 사용: ./quble-preview.sh <component.qubc> [--data <data.json>] [--port <n>]
#   예: ./quble-preview.sh components/forstress.qubc --data components/forstress.data.json
set -euo pipefail

PORT=8140
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CORE="$ROOT/core"
BUILD="$CORE/build"
DIST="$CORE/dist/preview"

if [ $# -lt 1 ]; then
  echo "usage: ./quble-preview.sh <component.qubc> [--data <data.json>] [--port <n>]" >&2
  exit 1
fi

# build-preview.mjs는 core/ cwd에서 돌아 산출물을 core/dist/preview에 낸다 - 인자 경로를 절대경로로 바꿔
# cwd와 무관하게 해소되게 한다(entry, --data 파일 모두). --port와 그 값은 이 스크립트가 읽고 넘기지 않는다.
BUILD_ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="$2"; DIST="$CORE/dist/preview-$2"; shift 2; continue ;;
    --*) BUILD_ARGS+=("$1") ;;
    *)   BUILD_ARGS+=("$(cd "$(dirname "$1")" && pwd)/$(basename "$1")") ;;
  esac
  shift
done
BUILD_ARGS+=("--out-dir" "$DIST")

echo "[preview] 1/4 quble 바이너리 빌드"
cargo build --manifest-path "$CORE/Cargo.toml" --bin quble -q

echo "[preview] 2/4 컴포넌트 빌드: ${BUILD_ARGS[*]}"
( cd "$CORE" && node "$BUILD/build-preview.mjs" "${BUILD_ARGS[@]}" )

echo "[preview] 3/4 포트 $PORT 정리"
# lsof는 매치가 없으면 exit 1 - pipefail/set -e에 걸리지 않게 실패를 삼킨다(빈 결과가 정상).
EXISTING="$(lsof -ti "tcp:$PORT" 2>/dev/null | tr '\n' ' ' || true)"
if [ -n "$EXISTING" ]; then
  echo "$EXISTING" | xargs kill
  echo "[preview]   기존 서버 내림(pid $EXISTING)"
  sleep 0.3
else
  echo "[preview]   떠 있는 서버 없음"
fi

echo "[preview] 4/4 서버 기동: http://localhost:$PORT"
cd "$DIST"
exec python3 -m http.server "$PORT"
