#!/bin/bash
# The app for the emulator, as app.apk: the release build, which is what people get, with two
# differences. The checks may drive its page, and it is signed with a key made here. Run in mobile/.
set -euo pipefail
export JAVA_HOME="$JAVA_HOME_21_X64"
key="$RUNNER_TEMP/try.jks"
[ -f "$key" ] || "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$key" -storepass try-it-out -alias try -dname CN=try -keyalg RSA -validity 2
jq '.android.webContentsDebuggingEnabled = true' capacitor.config.json > config.json && mv config.json capacitor.config.json
npx cap sync android
(cd android && ./gradlew --console=plain assembleRelease)
signer=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/apksigner
"$signer" sign --ks "$key" --ks-pass pass:try-it-out --out app.apk android/app/build/outputs/apk/release/app-release-unsigned.apk
