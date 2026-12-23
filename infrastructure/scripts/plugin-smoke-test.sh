#!/usr/bin/env bash
# Starts a real Velocity, Paper, Folia or Canvas server with the Nexora plugin
# and checks that the plugin loads – and, with a backend, registers and
# connects. On Paper, Folia and Canvas it also runs "/nexora selftest", which
# exercises the global, region, entity and async schedulers and a real
# container inventory edit, and checks the detected server software.
#
#   plugin-smoke-test.sh <velocity|paper|folia|canvas> <server-version> <plugin.jar> [backend-url] [registration-token]
#
# Velocity, Paper and Folia come from the official PaperMC download API
# (SHA-256 verified). Canvas comes from the CanvasMC build API, which publishes
# no checksum: the download host is pinned and the SHA-256 is logged. The
# Minecraft EULA is accepted for this throwaway test server only (eula.txt) –
# required to start it at all.
#
# Cloud mode (dynamic instances): set SMOKE_ENROLLMENT_KEY (and optionally
# SMOKE_CLOUD_GROUP, SMOKE_INSTANCE_NAME, SMOKE_INSTANCE_ID) instead of passing a
# registration token. The same config.properties is written for every instance;
# name and id are passed as NEXORA_* environment variables like a cloud system.
# SMOKE_PORT sets the server port (several servers at once), SMOKE_HOLD_FILE
# keeps the server running after it connected until that file exists (the
# script writes "$work/ready" once connected).
#
# Fails fast: the server process is watched continuously, so a crash or an
# early exit fails immediately with its exit code and log. Every phase has its
# own timeout (seconds, overridable): SMOKE_START_TIMEOUT (180),
# SMOKE_REGISTER_TIMEOUT (60), SMOKE_STOP_TIMEOUT (60).
set -euo pipefail

platform="${1:?platform}"; mc_version="${2:?server version}"; jar="$(realpath "${3:?plugin jar}")"; backend="${4:-}"; token="${5:-}"
work="${SMOKE_WORKDIR:-$(mktemp -d)}/$platform-$mc_version"
start_timeout="${SMOKE_START_TIMEOUT:-180}"
register_timeout="${SMOKE_REGISTER_TIMEOUT:-60}"
stop_timeout="${SMOKE_STOP_TIMEOUT:-60}"
log() { echo "[smoke $platform $mc_version${SMOKE_INSTANCE_NAME:+ $SMOKE_INSTANCE_NAME}] $*"; }

# Velocity rejects unknown options (e.g. Paper's --nogui) and exits immediately.
case "$platform" in
  velocity) data_dir="plugins/networkmanager"; stop_cmd="shutdown"; server_args=() ;;
  paper|folia|canvas) data_dir="plugins/Nexora"; stop_cmd="stop"; server_args=(--nogui) ;;
  *) echo "Unknown platform '$platform' (velocity|paper|folia|canvas)" >&2; exit 2 ;;
esac
paper_family=false; [ "$platform" != velocity ] && paper_family=true
enrollment_key="${SMOKE_ENROLLMENT_KEY:-}"
port="${SMOKE_PORT:-25566}"
work="$work${SMOKE_INSTANCE_NAME:+-$SMOKE_INSTANCE_NAME}"
rm -rf "$work"; mkdir -p "$work/plugins"; cd "$work"
[ -s "$jar" ] || { echo "Plugin jar '$jar' is missing or empty" >&2; exit 2; }

log "Downloading the server"
if [ "$platform" = canvas ]; then
  build=$(curl -fsSL --retry 3 --max-time 60 -H 'User-Agent: nexora-ci' "https://canvasmc.io/api/v2/builds/latest?project=canvas")
  url=$(node -e 'console.log(JSON.parse(process.argv[1]).downloadUrl)' "$build")
  channel=$(node -e 'console.log(JSON.parse(process.argv[1]).channelVersion)' "$build")
  build_id=$(node -e 'console.log(JSON.parse(process.argv[1]).buildNumber)' "$build")
  [ "$channel" = "$mc_version" ] || { echo "Canvas publishes builds for $channel, not $mc_version" >&2; exit 2; }
  case "$url" in https://jenkins.canvasmc.io/job/Canvas/*.jar) ;; *) echo "Unexpected Canvas download URL: $url" >&2; exit 2 ;; esac
  curl -fsSL --retry 3 --max-time 300 -H 'User-Agent: nexora-ci' -o server.jar "$url"
  log "Canvas build $build_id downloaded (no published checksum; sha256 $(sha256sum server.jar | cut -d' ' -f1))"
else
  build=$(curl -fsSL --retry 3 --max-time 60 -H 'User-Agent: nexora-ci' "https://fill.papermc.io/v3/projects/$platform/versions/$mc_version/builds/latest")
  url=$(node -e 'console.log(JSON.parse(process.argv[1]).downloads["server:default"].url)' "$build")
  sha=$(node -e 'console.log(JSON.parse(process.argv[1]).downloads["server:default"].checksums.sha256)' "$build")
  build_id=$(node -e 'console.log(JSON.parse(process.argv[1]).id)' "$build")
  curl -fsSL --retry 3 --max-time 300 -H 'User-Agent: nexora-ci' -o server.jar "$url"
  echo "$sha  server.jar" | sha256sum -c --quiet -
  log "Server build $build_id downloaded and verified"
fi

cp "$jar" plugins/
# WITH_LUCKPERMS=1 (Velocity): also install the current LuckPerms release, so the optional
# integration is exercised against the real LuckPerms API.
if [ "${WITH_LUCKPERMS:-0}" = 1 ] && [ "$platform" = velocity ]; then
  lp_url=$(curl -fsSL --retry 3 --max-time 60 -H 'User-Agent: nexora-ci' https://metadata.luckperms.net/data/all | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).downloads.velocity))')
  case "$lp_url" in https://download.luckperms.net/*) ;; *) echo "Unexpected LuckPerms download URL: $lp_url" >&2; exit 2 ;; esac
  curl -fsSL --retry 3 --max-time 300 -H 'User-Agent: nexora-ci' -o plugins/LuckPerms-Velocity.jar "$lp_url"
  log "LuckPerms downloaded: $(basename "$lp_url")"
fi
# Paper: start from the pre-1.3 folder name to exercise the automatic move to plugins/Nexora.
if [ "$platform" = paper ] && [ -n "$backend" ] && [ -z "$enrollment_key" ]; then data_dir="plugins/NetworkManager"; fi
if [ -n "$backend" ]; then
  mkdir -p "$data_dir"
  if [ -n "$enrollment_key" ]; then
    # Template configuration: identical for every instance, no name, no token, no key in the file.
    printf 'backend-url=%s\ncloud-mode=dynamic\ncloud-provider=generic\ncloud-group=%s\n' "$backend" "${SMOKE_CLOUD_GROUP:-Lobby}" > "$data_dir/config.properties"
    export NEXORA_ENROLLMENT_KEY="$enrollment_key"
    if [ -n "${SMOKE_INSTANCE_NAME:-}" ]; then export NEXORA_SERVER_NAME="$SMOKE_INSTANCE_NAME"; fi
    if [ -n "${SMOKE_INSTANCE_ID:-}" ]; then export NEXORA_INSTANCE_ID="$SMOKE_INSTANCE_ID"; fi
  else
    printf 'backend-url=%s\nregistration-token=%s\n' "$backend" "$token" > "$data_dir/config.properties"
  fi
fi
if $paper_family; then
  echo "eula=true" > eula.txt
  printf 'online-mode=false\nserver-port=%s\nlevel-type=minecraft\\:flat\ngenerate-structures=false\nview-distance=2\nsimulation-distance=2\nspawn-protection=0\n' "$port" > server.properties
elif [ -n "${SMOKE_PORT:-}" ]; then
  echo "SMOKE_PORT is only supported for Paper, Folia and Canvas" >&2; exit 2
fi

# Console: a FIFO held open read-write on fd 3, so writing a command never
# blocks – not even after the server has exited.
mkfifo console
exec 3<>console
java -Xms512M -Xmx1536M -jar server.jar "${server_args[@]}" < console > server.log 2>&1 &
server=$!
trap 'kill -9 "$server" 2>/dev/null || true; exec 3>&-' EXIT

plugin_lines() { grep -iE 'networkmanager|network manager|dev\.mnm' server.log | tail -n "${1:-40}" || true; }
fail() {
  log "FAILED: $*"
  if kill -0 "$server" 2>/dev/null; then
    printf '%s\n' "$stop_cmd" >&3 || true
    sleep 5
    kill -9 "$server" 2>/dev/null || true
  fi
  echo "----- plugin log lines -----"; plugin_lines 40
  echo "----- last 80 lines of server.log ($work/server.log) -----"; tail -n 80 server.log || true
  if [ -n "${GITHUB_ACTIONS:-}" ]; then
    # Annotations are visible on the run page (and via the API) without opening the log.
    local excerpt
    excerpt=$( { grep -E "$PLUGIN_ERRORS|ERROR|Exception|Caused by" server.log | head -n 12; plugin_lines 8; } | cut -c1-240 | sed -e 's/%/%25/g' | awk 'BEGIN{ORS="%0A"} {print}')
    echo "::error title=Smoke test $platform $mc_version failed::$*%0A$excerpt"
  fi
  exit 1
}

# Patterns that mean the plugin is broken – checked while waiting, not only at the end.
PLUGIN_ERRORS='Error occurred while enabling (Nexora|NetworkManager)|Could not load .*Nexora|(NoClassDefFoundError|ClassNotFoundException):? (dev[./]mnm|com[./]google[./]gson|org[./]yaml|net[./]kyori|org[./]slf4j)|at dev\.mnm\.|dev\.mnm\.[A-Za-z.]+(Exception|Error)'

# wait_for <description> <regex> <timeout-seconds>
wait_for() {
  local what="$1" pattern="$2" limit="$3" started=$SECONDS
  log "Waiting for $what (max ${limit}s)"
  while ! grep -Eq "$pattern" server.log; do
    if ! kill -0 "$server" 2>/dev/null; then
      local code=0
      wait "$server" || code=$?
      fail "the server exited unexpectedly (exit code $code) while waiting for $what"
    fi
    if grep -Eq "$PLUGIN_ERRORS" server.log; then fail "the plugin reported an error while waiting for $what"; fi
    local elapsed=$((SECONDS - started))
    if [ "$elapsed" -ge "$limit" ]; then fail "timeout after ${limit}s waiting for $what"; fi
    if [ $((elapsed % 15)) -eq 0 ] && [ "$elapsed" -gt 0 ]; then log "  … ${elapsed}s, last line: $(tail -n 1 server.log | cut -c1-160)"; fi
    sleep 1
  done
  log "OK: $what ($((SECONDS - started))s)"
}

if $paper_family; then
  wait_for "the plugin to be enabled" 'Enabling Nexora' "$start_timeout"
else
  wait_for "the plugin to be loaded" 'Loaded plugin networkmanager' "$start_timeout"
fi
wait_for "the server to finish starting" 'Done \(' "$start_timeout"
if [ -n "$backend" ]; then
  wait_for "registration with the backend" 'Registered with the backend as' "$register_timeout"
  wait_for "the first successful heartbeat" 'Connected to the backend' "$register_timeout"
fi
if $paper_family; then
  # The software is detected from the server's brand (never from available APIs).
  case "$platform" in
    paper) expected_software='Paper \(main thread\)' ;;
    folia) expected_software='Folia \(region threading\)' ;;
    canvas) expected_software='Canvas \(region threading\)' ;;
  esac
  log "Running /nexora selftest"
  printf 'nexora selftest\n' >&3
  wait_for "the self-test" 'Nexora self-test (passed|FAILED) on' 60
  if grep -q 'Nexora self-test FAILED on' server.log; then fail "the self-test failed: $(grep 'Nexora self-test FAILED on' server.log | tail -n 1 | cut -c1-400)"; fi
  grep -Eq "Nexora self-test passed on $expected_software" server.log || fail "the self-test did not detect $platform: $(grep 'Nexora self-test passed on' server.log | tail -n 1 | cut -c1-300)"
  log "OK: $(grep -o 'Nexora self-test passed on.*' server.log | tail -n 1)"
fi
if [ -n "$backend" ]; then
  # Checked afterwards in the command log (verify-deployment.mjs plugins-registered): the argument must arrive redacted.
  if $paper_family; then printf 'login smoke-secret-value\n' >&3; else printf 'velocity info\n' >&3; fi
  sleep 3
fi
if [ -n "$enrollment_key" ]; then
  [ ! -e "$data_dir/credentials.properties" ] || fail "a dynamic instance wrote credentials.properties (credentials must stay in memory)"
  log "OK: dynamic instance kept its credentials in memory"
fi
if [ -n "${SMOKE_HOLD_FILE:-}" ]; then
  touch "$work/ready"
  log "Connected; holding until $SMOKE_HOLD_FILE exists (max ${SMOKE_HOLD_TIMEOUT:-300}s)"
  held=0
  until [ -e "$SMOKE_HOLD_FILE" ]; do
    kill -0 "$server" 2>/dev/null || fail "the server exited while holding"
    held=$((held + 1)); [ "$held" -lt "${SMOKE_HOLD_TIMEOUT:-300}" ] || fail "nothing released the server within ${SMOKE_HOLD_TIMEOUT:-300}s"
    sleep 1
  done
fi
if [ "$platform" = paper ] && [ -n "$backend" ] && [ -z "$enrollment_key" ]; then
  grep -q 'Moved plugins/NetworkManager to plugins/Nexora' server.log || fail "the plugin did not move plugins/NetworkManager to plugins/Nexora"
  [ -f plugins/Nexora/credentials.properties ] || fail "credentials are missing in plugins/Nexora after the move"
  [ ! -e plugins/NetworkManager ] || fail "plugins/NetworkManager still exists after the move"
  log "OK: data folder migrated to plugins/Nexora"
fi
if [ "${WITH_LUCKPERMS:-0}" = 1 ] && [ "$platform" = velocity ]; then
  wait_for "the LuckPerms integration" 'LuckPerms .* detected: synchronising' "$start_timeout"
  if [ -n "$backend" ]; then wait_for "the first LuckPerms synchronisation" 'LuckPerms synchronisation active' "$register_timeout"; fi
fi

# Graceful stop also exercises the plugin's shutdown path (pending events, offline notice).
log "Stopping the server"
printf '%s\n' "$stop_cmd" >&3
stopped=false
for _ in $(seq 1 "$stop_timeout"); do
  if ! kill -0 "$server" 2>/dev/null; then stopped=true; break; fi
  sleep 1
done
$stopped || fail "the server did not stop within ${stop_timeout}s"
if grep -Eq "$PLUGIN_ERRORS" server.log; then fail "the plugin reported an error during shutdown"; fi

echo "----- plugin log lines -----"; plugin_lines 20
log "✅ plugin started$([ -n "$backend" ] && echo ', registered and connected')$($paper_family && echo ', self-test passed'), server stopped cleanly"
