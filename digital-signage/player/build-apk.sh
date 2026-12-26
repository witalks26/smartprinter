#!/bin/bash
# Builds the player APK for one panel address:  build-apk.sh https://signage.example.com
# Needs Java 17 or newer (Ubuntu: apt-get install -y openjdk-17-jdk-headless), about 4 GB of disk and 2 GB of free memory.
# The Android tools and the signing key are kept in ~/signage-player, outside the code.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
SERVER=${1:-}
[[ $SERVER =~ ^https://[A-Za-z0-9.-]+/?$ ]] || { echo "Give the address of your panel, for example: $0 https://signage.example.com"; exit 1; }
command -v javac >/dev/null || { echo "Java is missing. On Ubuntu: apt-get install -y openjdk-17-jdk-headless"; exit 1; }
for tool in curl unzip keytool; do command -v $tool >/dev/null || { echo "$tool is missing"; exit 1; }; done
HOME_DIR=${SIGNAGE_PLAYER_HOME:-$HOME/signage-player}
mkdir -p "$HOME_DIR"; chmod 700 "$HOME_DIR"

export ANDROID_HOME=${ANDROID_HOME:-$HOME_DIR/android-sdk}
SDKMANAGER=$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager
if [ ! -x "$SDKMANAGER" ]; then
  echo "Downloading Google's Android tools"
  TEMP=$(mktemp -d); trap 'rm -rf "$TEMP"' EXIT
  curl -fsS -o "$TEMP/tools.zip" https://dl.google.com/android/repository/commandlinetools-linux-13114758_latest.zip
  unzip -q "$TEMP/tools.zip" -d "$TEMP"
  mkdir -p "$ANDROID_HOME/cmdline-tools"; mv "$TEMP/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
fi
if [ ! -d "$ANDROID_HOME/platforms/android-36" ] || [ ! -d "$ANDROID_HOME/build-tools/35.0.0" ]; then
  (set +o pipefail; yes | "$SDKMANAGER" --licenses >/dev/null) # accepts Google's Android SDK licence
  "$SDKMANAGER" "platforms;android-36" "build-tools;35.0.0" >/dev/null
fi

KEY=$HOME_DIR/signing.jks
if [ ! -f "$KEY" ]; then
  [ ! -f "$HOME_DIR/signing.properties" ] || { echo "$KEY is missing but its password file is there. Put the key back from your backup."; exit 1; }
  PASSWORD=$(head -c 24 /dev/urandom | base64 | tr -d '/+=')
  (umask 077
    KEYPASS=$PASSWORD keytool -genkeypair -keystore "$KEY" -storetype PKCS12 -alias signage -keyalg RSA -keysize 3072 -validity 18250 \
      -dname "CN=Signage Player" -storepass:env KEYPASS -keypass:env KEYPASS 2>/dev/null
    printf 'storeFile=%s\nstorePassword=%s\nkeyAlias=signage\n' "$KEY" "$PASSWORD" >"$HOME_DIR/signing.properties")
  echo "Made a new signing key. BACK UP $HOME_DIR/signing.jks and signing.properties: without them you cannot update the app on boxes that have it."
fi

./gradlew --console=plain -q :app:testDebugUnitTest :app:assembleRelease -PsignageServer="${SERVER%/}" -PsignageSigning="$HOME_DIR/signing.properties"
VERSION=$(sed -nE 's/.*versionName = "([^"]+)".*/\1/p' app/build.gradle.kts)
APK=$PWD/signage-player-$VERSION.apk
cp app/build/outputs/apk/release/app-release.apk "$APK"
echo "OK: $APK (for ${SERVER%/})"
