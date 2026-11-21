#!/usr/bin/env bash
# Usage: ./release.sh <versionName> <versionCode>  - signed release APK (key in ~/.config/phone-assistant-signing)
set -euo pipefail
cd "$(dirname "$0")"
VN=${1:?versionName e.g. 0.1.0-a0}; VC=${2:?versionCode integer, must increase every release}
K=$HOME/.config/phone-assistant-signing
# Optional install defaults for phones paired before pairing sent them (see app/build.gradle.kts): NEON_DEFAULT_URL, NEON_DEFAULT_GATEWAY,
# NEON_GATEWAY_FALLBACKS, NEON_TRUSTED_SUFFIX, from $NEON_APP_ENV (default ~/.config/phone-assistant/build.env) when it exists. Empty = none built in.
APP_ENV=${NEON_APP_ENV:-$HOME/.config/phone-assistant/build.env}; ENVARG=""; [ -f "$APP_ENV" ] && ENVARG="--env-file $APP_ENV"
docker run --rm $ENVARG -u "$(id -u):$(id -g)" -e GRADLE_USER_HOME=/gradle -e HOME=/gradle \
  --env-file "$K/signing.env" -e SIGNING_KEYSTORE_PATH=/ks/release.jks -e APP_VERSION_NAME="$VN" -e APP_VERSION_CODE="$VC" \
  -v "$K":/ks:ro -v "$PWD":/work -v phone-gradle-cache:/gradle phone-android-sdk ./gradlew assembleRelease --no-daemon -q
ls -l app/build/outputs/apk/release/*.apk
