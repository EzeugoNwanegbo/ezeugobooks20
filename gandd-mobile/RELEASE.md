# Releasing G&D to Google Play

Google rejected G&D three times (25 Nov, 10 Dec, 20 Dec 2026). Every step below
exists because of one of those. Do them in order, every release.

## 1. Build from the right code
- Release ONLY from `mobile/ios-swift-and-android-fixes` (until it is merged). `main` still has
  Expo's placeholder icon: version 24 was built from there and rejected, then the app was suspended.
- Everything committed and pushed. EAS builds what is committed, from the folder you run it in.

## The icon rule (the cause of 2 of the 3 rejections)
- The app icon must be the SAME design as the Play listing icon: serif "G&D" with "STUDY AI"
  underneath, beige on white. Google's copy: `store/google-listing-icon-2026-12-20.png`.
- The icon files are locked (`store/approved-icon-md5.txt`). To change the logo, change the
  Play listing icon FIRST, wait for it to go live, then change the app, never the other way round.
- After every build: `npm run verify-build -- <.aab link>` checks the icon INSIDE the built file.
  It must say PASS before the file goes anywhere near Play.

## 2. Test like a Google reviewer
1. Start the test phone: `$ANDROID_HOME/emulator/emulator -avd gandd_review`
2. Build a test APK: `npx eas-cli build -p android --profile preview`, install it
   (`adb install <file>.apk`), open G&D and sign in once.
3. `npm run smoke` — taps every tab and button. Any "changed nothing on screen"
   is a rejection waiting to happen (10 Dec). Fix it, rebuild, rerun.

## 3. Run the pre-release check
`npm run preflight` — must end with "All checks passed". It checks:
- the installed icon and the Play listing icon are the same artwork (25 Nov, 20 Dec);
- none of the icons is Expo's default blue "A";
- the key EAS signs with is the upload key Play expects (14 Dec builds were refused);
- versionCode is higher than the last upload; TypeScript is clean; the smoke test passed for this commit.

## 4. Store listing (Play Console > Grow > Store presence > Main store listing)
- App icon: leave it as the serif G&D / STUDY AI logo (it already matches the app).
- App name: exactly `G&D` (same as `app.json` > `expo.name`).
- Screenshots and feature graphic: taken from the CURRENT app, showing the current logo.
  Old screenshots with the old logo count as "misleading".
- App access: a working reviewer login (email + password) that skips any phone/OTP step.

## 5. Submit
- Production build: `npx eas-cli build -p android --profile production`.
- Upload to the **internal testing** track first, install from Play on a phone, tap around.
- Promote to production. After upload, write the versionCode to `store/last-play-versioncode.txt`.
- If rejected: read the email's screenshots first (they show exactly what the reviewer saw),
  fix, and never resubmit the same build.
