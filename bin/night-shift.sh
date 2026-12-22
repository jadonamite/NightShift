#!/usr/bin/env bash
set -euo pipefail
umask 077

# Project root computed from BASH_SOURCE.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/.."

# Cron has a minimal PATH; prepend user-local bin and nvm if node missing.
export PATH="$HOME/.local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  NEWEST_NVM="$(ls -d "$HOME/.nvm/versions/node/"*/bin 2>/dev/null | sort -V | tail -n 1)"
  if [ -n "$NEWEST_NVM" ]; then
    export PATH="$NEWEST_NVM:$PATH"
  fi
fi

# NIGHT_ID defaults to today's date in Africa/Lagos. Set only if unset, export it.
: "${NIGHT_ID:=$(TZ=Africa/Lagos date +%F)}"
export NIGHT_ID

# Lock so only one night runs at a time.
mkdir -p .state
exec 9>.state/night.lock
flock -n 9 || { echo "Lantern is already running" >&2; exit 0; }

# Read NVIDIA_API_KEY from the env file without echoing it; missing file/key must not abort.
if [ -z "${NVIDIA_API_KEY:-}" ]; then
  ENV_FILE="${NIGHTSHIFT_ENV_FILE:-}"
  if [ -f "$ENV_FILE" ]; then
    KEY="$(grep '^NVIDIA_API_KEY=' "$ENV_FILE" 2>/dev/null | head -n 1 | cut -d'=' -f2- | sed -e "s/^['\"]//" -e "s/['\"]$//" || true)"
    if [ -n "$KEY" ]; then
      export NVIDIA_API_KEY="$KEY"
    fi
  fi
fi
unset KEY

# Unset tracing / telemetry env vars that could export traces or leak keys.
unset OMEGA_TRACE_FILE OTEL_EXPORTER_OTLP_ENDPOINT OTEL_EXPORTER_OTLP_TRACES_ENDPOINT FI_API_KEY FI_SECRET_KEY

# Prevent sleep during the shift: if systemd-inhibit succeeds, prefix the node command.
cmd=(node --import tsx src/night.ts)
if systemd-inhibit --what=idle:sleep true >/dev/null 2>&1; then
  cmd=(systemd-inhibit --what=idle:sleep --who=Lantern --why="Night shift running" "${cmd[@]}")
fi

# When DRY_RUN=1 the log goes to .state/dry/runs/$NIGHT_ID.log and the lock stays the same.
if [ "${DRY_RUN:-}" = "1" ]; then
  mkdir -p .state/dry/runs
  log_file=".state/dry/runs/$NIGHT_ID.log"
else
  mkdir -p runs
  log_file="runs/$NIGHT_ID.log"
fi

# Run the night; tee stdout+stderr to log file while also showing them.
set +e
"${cmd[@]}" 2>&1 | tee -a "$log_file"
NIGHT_CODE="${PIPESTATUS[0]}"
set -e
exit "$NIGHT_CODE"
