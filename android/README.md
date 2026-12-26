# Textora for Android

Opens the Textora on your computer from your phone, in the same Wi-Fi. The computer does the work, so it has to be on. How to use it is in [the guide](../docs/guide.md#on-your-phone).

It is a small Kotlin app: a screen that connects (`ComputerLink.kt` decides which links are accepted), and the web app in a WebView (`MainActivity.kt`) with what a browser would do, such as choosing and saving files. It can share YouTube links into Textora.

- The key is kept in the app's private storage and left out of backups.
- Links without https are only accepted for addresses in a home network.
- Other websites open in the browser and never inside the app.

## Build it

Open this folder in Android Studio, or with JDK 17, the Android SDK and Gradle 9.9:

```bash
gradle testDebugUnitTest assembleDebug assembleDebugAndroidTest
```

`test/run.sh` then uses the app on a running emulator like a person would, with a real Textora. It needs Textora installed in the current Python environment and the web app built.
