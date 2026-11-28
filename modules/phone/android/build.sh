#!/usr/bin/env bash
# Usage: ./build.sh [gradle args]   (default: assembleDebug)
set -euo pipefail
cd "$(dirname "$0")"
docker image inspect phone-android-sdk >/dev/null 2>&1 || docker build -t phone-android-sdk .
# Optional install defaults for phones paired before pairing sent them (see app/build.gradle.kts): NEON_DEFAULT_URL, NEON_DEFAULT_GATEWAY,
# NEON_GATEWAY_FALLBACKS, NEON_TRUSTED_SUFFIX, read ONLY from a file named in $NEON_APP_ENV. Without it nothing is built in, and that is the
# build to share: the app then asks for Neon's address and its sign-in server. Never share a build made with one install's addresses.
APP_ENV=${NEON_APP_ENV:-}; ENVARG=""
if [ -n "$APP_ENV" ]; then [ -f "$APP_ENV" ] || { echo "NEON_APP_ENV=$APP_ENV does not exist" >&2; exit 1; }; ENVARG="--env-file $APP_ENV"
  echo "Building in ONE install's addresses from $APP_ENV: do not share this APK." >&2
else echo "No install addresses built in (shareable build)." >&2; fi
docker run --rm $ENVARG -u "$(id -u):$(id -g)" -e GRADLE_USER_HOME=/gradle \
  -v "$PWD":/work -v phone-gradle-cache:/gradle phone-android-sdk \
  ./gradlew "${@:-assembleDebug}"
