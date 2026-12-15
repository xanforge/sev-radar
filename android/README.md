# SEV Radar — Android app

Native Android shell for https://sev-radar.vercel.app (chart opens first).

Native features:
- Persistent login (cookies), hardened WebView (no cleartext, no mixed content, safe browsing)
- Downloads to Downloads folder (snapshots/CSV), file upload (proof screenshots)
- JS bridge `window.SevRadarNative`: share sheet, local notifications (price alerts),
  haptics, keep-screen-on, toast, `isNativeApp()`, `version()`
- Deep links `sevradar://chart|dashboard|login|proof`, launcher shortcuts (Chart/Dashboard/Proof)
- Offline page with retry, back-button history, external links (Telegram) open in their apps
- Dark TradingView-style theme, radar launcher icon

Build (JDK 17 + Android SDK 34):
```
cd android
gradle assembleDebug      # app/build/outputs/apk/debug/app-debug.apk
gradle assembleRelease    # unsigned release APK; sign before Play Store
```
Package `com.xanforge.sevradar`, minSdk 26, targetSdk 34, v1.0.0.
Education only — not financial advice.
