#!/bin/bash
# The app for the emulator, as app.apk: the release build, which is what people get, with two
# differences. The checks may drive its page, and it is signed with a key made here. Run in mobile/.
set -euo pipefail
export JAVA_HOME="$JAVA_HOME_21_X64"
key="$RUNNER_TEMP/try.jks"
[ -f "$key" ] || {
  openssl rand -hex 16 > "$key.pass"
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$key" -storepass:file "$key.pass" -alias try -dname CN=try -keyalg RSA -validity 2
}
jq '.android.webContentsDebuggingEnabled = true' capacitor.config.json > config.json && mv config.json capacitor.config.json
npx cap sync android
(cd android && ./gradlew --console=plain assembleRelease)
signer=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/apksigner
"$signer" sign --ks "$key" --ks-pass "file:$key.pass" --out app.apk android/app/build/outputs/apk/release/app-release-unsigned.apk
