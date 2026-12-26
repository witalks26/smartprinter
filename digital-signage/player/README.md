# Signage Player

The Android app for the TV box at each screen. It pairs with a code from the panel, downloads that screen's videos, and plays them full screen, with or without internet. Kotlin, Media3 ExoPlayer, Android 7 or newer. It does not run on Samsung (Tizen) or LG (webOS) TVs: put an Android box on those.

## Build the APK

```bash
sudo apt-get install -y openjdk-17-jdk-headless unzip curl
./build-apk.sh https://signage.rokosolutions.in     # your panel's address
```

The first run downloads Google's Android tools (and accepts their licence) and makes a signing key in `~/signage-player`. **Back up `signing.jks` and `signing.properties` from there.** Android only updates an app that was signed with the same key. They must never go into Git.

The panel address is built into the APK, so a new address needs a new APK.

## Put it on a TV box

1. Copy the APK to a USB stick, open it with the box's file manager, and allow "install unknown apps" when asked.
2. Open **Signage Player**. In the panel open the screen, and type its pairing code with the remote.
3. On Android 10 and newer the app asks to be allowed to "show over other apps". Android needs this for starting by itself after a power cut. If the box has no page for it, use a computer: `adb shell appops set com.rokosolutions.signage SYSTEM_ALERT_WINDOW allow`
4. In the box's settings turn on automatic date and time, and turn off sleep and battery saving for this app.
5. Pull the power once and check that the videos come back by themselves.

**Back** or **OK** on the remote opens a menu: check for new videos, turn the picture, close the player. If the app is left with the Home button, it comes back within about 15 minutes; after "Close the player" it stays closed until it is opened or the box restarts.

**Send out an update:** raise `versionCode` and `versionName` in `app/build.gradle.kts`, build, and install it over the old one. Pairing and videos stay.

## How it works

- `core/` has no Android in it: sync, resumable downloads with a sha256 check, the loop, the clock and the play log. `Engine.kt` runs them, `Playback.kt` plays, `PlayerActivity.kt` is the only screen.
- **New playlist:** it takes over at the end of the current video, and only when every new video is here and checked. Until then the old one plays.
- **Wrong clock:** cheap boxes lose their date in a power cut. The app uses the server's time as soon as it has it, and corrects the plays it recorded before that.
- **Something goes wrong:** a video that will not play is left out for a while and reported in the panel; a file that went bad on the disk is downloaded again; after a crash the app starts again in seconds, and if Android kills it, in one or two minutes.
- **Old boxes** do not know today's certificate companies, so the root certificates of Let's Encrypt and Google (used by Cloudflare R2) are in `res/raw`.

## Tests

`./gradlew :app:testDebugUnitTest` tests `core/` (needs `ANDROID_HOME`).

`../e2e/player.mjs` tests the real app on an emulator or a box connected with adb, against the local server on port 3000 and storage on port 9000. It removes the app's data on that box, cuts the internet, crashes the app and restarts the box:

```bash
./gradlew :app:assembleDebug -PsignageServer=http://localhost:3000 -PsignageAllowHttp=true
adb install -r app/build/outputs/apk/debug/app-debug.apk
cd .. && npm run test:player     # all of it; add -- --short for the quick one
```
