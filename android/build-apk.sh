#!/usr/bin/env bash
# Manual APK build (no Gradle daemon needed): aapt2 + javac + d8 + zipalign + apksigner.
# Requires JDK 17 and Android SDK platform 34 + build-tools 34.
set -euo pipefail
cd "$(dirname "$0")"
: "${JAVA_HOME:?set JAVA_HOME to JDK 17}"
: "${ANDROID_HOME:=$HOME/workspace/tools/android/sdk}"
BT="$ANDROID_HOME/build-tools/34.0.0"
export PATH="$JAVA_HOME/bin:$PATH"
rm -rf build-manual && mkdir -p build-manual/gen build-manual/classes
"$BT/aapt2" compile --dir app/src/main/res -o build-manual/res.zip
"$BT/aapt2" link -I "$ANDROID_HOME/platforms/android-34/android.jar" \
  --manifest app/src/main/AndroidManifest.xml --java build-manual/gen \
  -o build-manual/unsigned.apk build-manual/res.zip
javac -encoding UTF-8 -source 17 -target 17 \
  -cp "$ANDROID_HOME/platforms/android-34/android.jar" -d build-manual/classes \
  $(find build-manual/gen app/src/main/java -name '*.java')
"$BT/d8" --lib "$ANDROID_HOME/platforms/android-34/android.jar" --min-api 26 \
  --output build-manual $(find build-manual/classes -name '*.class')
(cd build-manual && zip -q unsigned.apk classes.dex)
"$BT/zipalign" -f 4 build-manual/unsigned.apk build-manual/aligned.apk
if [ ! -f debug.keystore ]; then
  keytool -genkeypair -keystore debug.keystore -storepass android -keypass android \
    -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=SEV Radar Debug,O=XanForge,C=NG" >/dev/null 2>&1
fi
"$BT/apksigner" sign --ks debug.keystore --ks-pass pass:android --key-pass pass:android \
  --out build-manual/sev-radar-1.0.0.apk build-manual/aligned.apk
"$BT/apksigner" verify build-manual/sev-radar-1.0.0.apk
echo "APK: android/build-manual/sev-radar-1.0.0.apk"
