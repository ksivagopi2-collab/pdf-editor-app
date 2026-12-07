# PDF Editor (Android)

A PDF reader and editor for Android. Edit text, annotate, sign, merge, split, change paper size,
convert Word to PDF and PDF to Word. Works offline and supports Tamil.

GitHub builds the APK for you. You do not need Android Studio.

## Get the APK (about 10 minutes, no coding)

1. Create a free account at github.com and sign in.
2. Tap **New repository**. Name it `pdf-editor-app`. Choose **Public** (free build minutes). Create it.
3. Upload every file from this folder, keeping the folders:
   `src/`, `scripts/`, `signing/`, `.github/workflows/`, `package.json`, `capacitor.config.json`, `.gitignore`, `README.md`.
   Use **Add file > Upload files**. On a phone, it is easier to upload the ZIP's contents from a computer,
   or use the GitHub web editor on desktop mode.
   Important: the `.github` folder must be uploaded too (it holds the build recipe).
4. Open the **Actions** tab. If asked, tap **I understand my workflows, go ahead and enable them**.
5. Open **Build Android APK** and tap **Run workflow** (or just commit a file; it runs on every push).
6. Wait until the run shows a green tick (5 to 10 minutes).
7. Open the finished run. Under **Artifacts**, download **pdf-editor-apk**. Unzip it to get `pdf-editor.apk`.
   Or open **Releases** on the repository page and download `pdf-editor.apk` directly.
8. Copy the APK to your phone and open it. Allow "Install unknown apps" when Android asks.

## Updating the app later

1. Change files in `src/` on GitHub (open the file, tap the pencil, edit, commit).
2. GitHub builds a new APK automatically and publishes it under **Releases** (right side of the repository page).
3. On the phone, the app checks for a newer release when it opens, with internet.
   It shows **Download**. Open the downloaded APK and tap **Update**. Your data stays.
   You can also download `pdf-editor.apk` from Releases yourself.

The repository must stay **Public** so the app can see new releases.
The file `signing/debug.keystore` is the key that signs every build. Keep it in the repository.
With the same key, each new APK installs over the old one. Do not delete it, or you must uninstall first.

## Notes

- This is a debug build. It installs and runs normally. To publish on Google Play you need a signed release build.
- The app name and package id are in `capacitor.config.json` (`appName`, `appId`).
- Saving a PDF opens the Android share sheet. Choose **Save to Files**, Drive, WhatsApp or any app.
- To change the app icon, add an `assets/icon.png` (1024x1024) and use `@capacitor/assets`.
- All libraries are copied into the app at build time, so it works without internet.

## Project layout

- `src/` the app (HTML, CSS, JavaScript, Tamil fonts)
- `scripts/prepare-web.js` copies the app and libraries into `www/`
- `.github/workflows/build-apk.yml` builds the APK on GitHub
