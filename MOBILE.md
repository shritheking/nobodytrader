# MR NOBODY TRADER mobile apps

The Android and iOS apps open the existing live website:

https://nobodytrader.vercel.app

They do not bundle a separate copy of the site UI. The WebView loads that
deployment, so pages, navigation, styling, and live backend requests are the
same as in a mobile browser. The home-screen icon is the existing
`public/logo.jpg` logo.

The React web app in this repository is unchanged: `npm run dev` and
`npm run build` still work as before. The live Vercel deployment is not
changed by these mobile projects.

## Requirements

- Node.js 22+
- For Android: JDK 21 and Android SDK (API 36)
- For iOS: a Mac with Xcode 26+
- Network access, because the apps load the live website

## Shared setup

```bash
npm install
npm run build:mobile
```

`build:mobile` syncs the native projects so they load
`https://nobodytrader.vercel.app`.

## Android

### Build a debug APK

```bash
npm run android:apk
```

The installable debug APK is written to:

`android/app/build/outputs/apk/debug/app-debug.apk`

### Install on a phone

1. Copy `app-debug.apk` to the Android phone.
2. Allow installs from the file manager or browser you use to open the APK.
3. Open the APK and install **MR NOBODY TRADER**.
4. Keep the phone online so the app can load the live website.

Or, with USB debugging enabled:

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

### Open in Android Studio

```bash
npm run build:mobile
npx cap open android
```

Then run the app on a device or emulator.

A Play Store release build needs your own signing keystore. This repo does not
include signing credentials.

## iOS

iOS apps must be built on a Mac with Xcode. This Linux environment can keep the
Xcode project in the repo, but it cannot produce a signed `.ipa`.

```bash
npm install
npm run ios:sync
npx cap open ios
```

In Xcode:

1. Open `ios/App/App.xcodeproj` (or the project opened by Capacitor).
2. Select your Apple development team under Signing & Capabilities.
3. Choose a simulator or a connected iPhone.
4. Press Run.

The iOS app also loads `https://nobodytrader.vercel.app`. To install on a
physical iPhone you need an Apple Developer account and a provisioning profile.
Those credentials are not in this repository.

## App identity

- Display name: MR NOBODY TRADER
- Application ID / bundle ID: `com.mrnobody.trader`
- Icon: existing MR NOBODY TRADER logo
- Content: live deployment at https://nobodytrader.vercel.app
