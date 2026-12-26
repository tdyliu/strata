# Cloud sync: registering Strata with Microsoft and Google

Strata signs in to OneDrive and Google Drive in the system browser. Each service wants the app
registered once. A build without a registration simply doesn't offer that service.

Four values come out of this. Put them in `app/src-tauri/.env` (git ignores it), one per line:

```
STRATA_MICROSOFT_ID=
STRATA_GOOGLE_DESKTOP_ID=
STRATA_GOOGLE_DESKTOP_SECRET=
STRATA_GOOGLE_ANDROID_ID=
```

For released builds, add the same four names as repository secrets on GitHub (Settings → Secrets and
variables → Actions). The release workflow passes them on.

The IDs are public. Google's desktop "secret" ships inside the app and
[isn't treated as a secret](https://developers.google.com/identity/protocols/oauth2#installed), but it
stays out of the repository so that scanners don't flag it.

## OneDrive

Microsoft only registers apps inside a directory. A personal account gets one by signing up for a
free Azure account (it may ask for a card to verify who you are).

1. Open <https://entra.microsoft.com> → **App registrations** → **New registration**.
2. Name: `Strata`. This also names the folder in OneDrive, `Apps/Strata`.
3. Supported account types: **Personal Microsoft accounts only**.
4. Redirect URI: platform **Public client/native (mobile & desktop)**, value `http://localhost`. Register.
5. **Authentication** → under the mobile and desktop platform add a second URI, `strata://auth`. Save.
6. **API permissions** → **Add a permission** → **Microsoft Graph** → **Delegated permissions** →
   add `Files.ReadWrite.AppFolder` and `offline_access`.
7. From **Overview**, copy **Application (client) ID** into `STRATA_MICROSOFT_ID`.

No client secret is needed. Work and school accounts aren't supported: Microsoft's reference lists the
delegated app-folder permission for personal accounts only.

### The web app

The same registration works for the web app, with one more address:

1. In the registration: **Authentication** > **Add a platform** > **Single-page application**, value
   `https://tdyliu.github.io/strata/` (with the last slash). Save.
2. On GitHub: **Settings** > **Secrets and variables** > **Actions** > **Variables** > **New repository variable**,
   name `WEB_MICROSOFT_ID`, value the Application (client) ID. It isn't a secret: every web build shows it.
3. Run the **Pages** workflow, or publish a release. Settings > Sync appears in the web app.

Microsoft limits a browser sign-in to 24 hours, so the web app asks again about once a day.

## Google Drive

These steps use Google's **Personal mode**: only the Google account that makes the project can sign in, and
in return there is no review, no warning screen and
[no 7-day sign-out](https://support.google.com/cloud/answer/15549945). An existing project can't be switched
to it, and a Personal one can't be opened to others later.

1. Open <https://console.cloud.google.com> with the account whose Drive will hold the notes, and make a
   **new** project, `Strata Personal`.
2. **APIs & Services** → **Library** → **Google Drive API** → **Enable**.
3. With that project selected, open <https://console.cloud.google.com/auth/overview/personal> and finish the
   short setup with the app name `Strata`.
4. If there is a **Data access** page, add the scope `https://www.googleapis.com/auth/drive.file`.
5. Check that **Audience** says **Personal**.
6. **Clients** → **Create client** → **Desktop app**, name `Strata desktop`. Copy the ID and the secret
   into `STRATA_GOOGLE_DESKTOP_ID` and `STRATA_GOOGLE_DESKTOP_SECRET`.
7. **Clients** → **Create client** → **Android**, name `Strata Android`:
   - Package name: `app.strata.notes`
   - SHA-1: `95:A2:C7:DF:03:98:5C:50:AD:BE:48:6E:38:B9:17:6C:AB:79:44:27` (the release signing key)
   - **Advanced settings** → **Enable custom URI scheme**. Sign-in on Android doesn't work without it.

   Copy the ID into `STRATA_GOOGLE_ANDROID_ID`.

To offer Google Drive to everyone, make a separate **External** project instead and publish it. Google then
asks for a home page, a privacy policy and terms of service links. Left in "Testing", it ends every sign-in
after 7 days.

## How the two behave

| | OneDrive | Google Drive |
| --- | --- | --- |
| Folder | `Apps/Strata` | `Strata` in My Drive |
| Can Strata see other files? | No | No |
| Two devices upload at once | The second is refused and merges | Checked just before the upload; a collision merges on the next sync |
| Two files with one name | Not possible | The oldest counts; Strata removes its own duplicate |

Signing in again always compares both sides afresh, so a changed account or lost permission can't look
like deleted notes.
