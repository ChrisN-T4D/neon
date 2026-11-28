#!/usr/bin/env bash
# Usage: ./release.sh  - signed release APK (key in ~/.config/phone-assistant-signing) at Neon's shared version
set -euo pipefail
cd "$(dirname "$0")"
# The version is Neon's one version (VERSION at the repo root; tools/version.mjs writes version.properties, which Gradle reads).
[ $# -eq 0 ] || { echo "release.sh takes no version: it builds Neon's version. To change it: node tools/version.mjs set X.Y.Z" >&2; exit 2; }
node ../../../tools/version.mjs check >&2 || { echo "The parts of Neon are not at one version; fix that first." >&2; exit 1; }
VN=$(sed -n 's/^versionName=//p' version.properties)
echo "Building Neon phone $VN" >&2
K=$HOME/.config/phone-assistant-signing
# Optional install defaults for phones paired before pairing sent them (see app/build.gradle.kts): NEON_DEFAULT_URL, NEON_DEFAULT_GATEWAY,
# NEON_GATEWAY_FALLBACKS, NEON_TRUSTED_SUFFIX, read ONLY from a file named in $NEON_APP_ENV. Without it nothing is built in, and that is the
# build to share: the app then asks for Neon's address and its sign-in server. Never share a build made with one install's addresses.
APP_ENV=${NEON_APP_ENV:-}; ENVARG=""
if [ -n "$APP_ENV" ]; then [ -f "$APP_ENV" ] || { echo "NEON_APP_ENV=$APP_ENV does not exist" >&2; exit 1; }; ENVARG="--env-file $APP_ENV"
  echo "Building in ONE install's addresses from $APP_ENV: do not share this APK." >&2
else echo "No install addresses built in (shareable build)." >&2; fi
docker run --rm $ENVARG -u "$(id -u):$(id -g)" -e GRADLE_USER_HOME=/gradle -e HOME=/gradle \
  --env-file "$K/signing.env" -e SIGNING_KEYSTORE_PATH=/ks/release.jks \
  -v "$K":/ks:ro -v "$PWD":/work -v phone-gradle-cache:/gradle phone-android-sdk ./gradlew assembleRelease --no-daemon -q
cp app/build/outputs/apk/release/app-release.apk "app/build/outputs/apk/release/neon-phone-$VN.apk"
ls -l "app/build/outputs/apk/release/neon-phone-$VN.apk"
