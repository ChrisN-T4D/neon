#!/usr/bin/env bash
# Usage: ./build.sh [gradle args]   (default: assembleDebug)
set -euo pipefail
cd "$(dirname "$0")"
docker image inspect phone-android-sdk >/dev/null 2>&1 || docker build -t phone-android-sdk .
# Optional install defaults for phones paired before pairing sent them (see app/build.gradle.kts): NEON_DEFAULT_URL, NEON_DEFAULT_GATEWAY,
# NEON_GATEWAY_FALLBACKS, NEON_TRUSTED_SUFFIX, from $NEON_APP_ENV (default ~/.config/phone-assistant/build.env) when it exists. Empty = none built in.
APP_ENV=${NEON_APP_ENV:-$HOME/.config/phone-assistant/build.env}; ENVARG=""; [ -f "$APP_ENV" ] && ENVARG="--env-file $APP_ENV"
docker run --rm $ENVARG -u "$(id -u):$(id -g)" -e GRADLE_USER_HOME=/gradle \
  -v "$PWD":/work -v phone-gradle-cache:/gradle phone-android-sdk \
  ./gradlew "${@:-assembleDebug}"
