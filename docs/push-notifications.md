# Push notifications to your phone (Firebase, free)

Friday sends push notifications through Firebase Cloud Messaging (FCM). It is free on Android. On iPhone it also needs an Apple Developer account (US$99/year) for the push certificate; without it the app still works, and notifications collect in its inbox.

## 1. Create the Firebase project

1. Open <https://console.firebase.google.com> → **Add project** (e.g. `friday-app`). Google Analytics is not needed.
2. **Add app → Android**. Package name: `com.kelvinharianto.friday_app` (what `setup.sh` creates). Skip the other steps.

## 2. Connect the Flutter app

On your laptop, in `friday-app/mobile`, after `bash setup.sh`:

```bash
dart pub global activate flutterfire_cli
firebase login                      # npm i -g firebase-tools, if you don't have it
flutterfire configure --project=friday-app --platforms=android
```

This adds `android/app/google-services.json` and the Gradle plugin. Rebuild the app (`flutter run`). After you sign in, the app asks for notification permission and registers the phone with Friday.

## 3. Let Friday send

1. Firebase console → ⚙ **Project settings → Service accounts → Generate new private key**. A JSON file downloads. Treat it like a password.
2. Put it in Friday's `.env` as one line (base64 is easiest):

   ```bash
   echo "FIREBASE_SERVICE_ACCOUNT=$(base64 < ~/Downloads/friday-app-*.json | tr -d '\n')" >> .env
   ```

3. Restart Friday. The log no longer says "FIREBASE_SERVICE_ACCOUNT is not set".
4. Delete the downloaded JSON file once it is in `.env`.

## What gets pushed

| When | Notification |
|---|---|
| 06:00 every day | Morning briefing |
| The time you set | Reminders made in the app (reminders made on Telegram go to Telegram) |
| Every 30 minutes, if something new | A company replied: rejection, interview invite, assessment, offer… Tap it to update the application |
| Sunday 19:00 | Weekly job-hunt report |

Phones that uninstall the app are removed from the list automatically.
