# Google Drive for Lunar

Open the plugin entry page and connect your Google account. In **Settings → Cloud Sync** choose **Google Drive** and enable sync. Lunar's cloud sync engine still controls sync settings, scheduling, conflict handling, and book downloads. The provider stores Lunar files in its Google Drive application data folder. To switch accounts, disconnect the current account on the plugin page first.

Requires an Android Lunar build with Google Play services and support for the SDK's `sync.googleDrive` capability. For a build distributed under a new application ID or signing key, enable the Drive API and create an Android OAuth client for that package name and SHA-1 certificate in the release project's Google Cloud console. Register the release and development package/signing combinations separately as applicable. For a consent screen in testing mode, add the accounts that will run device tests.

Use the same Google Cloud project and account on devices expected to share the same app data. Register authorization before testing uploads, downloads, revoked access, and concurrent sync on Android. Disconnect revokes the app's Drive scope and keeps the remote sync files.
