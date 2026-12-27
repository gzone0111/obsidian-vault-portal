# Vault Portal

A single-owner, self-hosted Google sign-in and device pairing pilot for Obsidian. Pair a **new, empty vault** with an existing encrypted [Self-hosted LiveSync](https://github.com/vrtmrz/obsidian-livesync) database. This is an independent community project, not an official Obsidian service. LiveSync handles replication. The portal authorizes the initial setup and lists enrolled devices.

## Connect a device

1. Create an empty local vault. Remove the starter Welcome note. Do not enable another sync engine, including iCloud, Obsidian Sync or automatic Git pulls on this copy.
2. Install and enable Self-hosted LiveSync **1.0.58**. Close its setup wizard. The integration uses private APIs and refuses other builds.
3. Install Vault Portal in this vault. Extract the portal's ZIP into `.obsidian/plugins/`, or install the release through [BRAT](https://github.com/TfTHacker/obsidian42-brat). Review the destination before trusting an operator or installing plugins.
4. Run **Vault Portal: Sign in and choose a vault**. Supply the HTTPS origin if the plugin is not preconfigured. Name the device, sign in with Google in the system browser, match the eight hexadecimal characters with Obsidian, and approve your own device within five minutes.
5. Return to the same Obsidian vault. Choose **Download into empty vault**, then choose the remote copy as the source of truth and keep local-only files. Never rebuild the remote. Keep the app open until the first download completes. If the automatic check times out, use **Vault Portal: Finish initial download** after fetching.
6. Confirm that continuous sync is enabled and test a disposable file from both sides. Mobile apps may suspend background work. Keep the app in the foreground during pairing. On a lost device, revoke the entry on your portal and rotate any exposed credentials.

The browser alone cannot install or enable an Obsidian plugin. The release is a beta. The application supports a configured set of vaults for one owner. Vault creation, multiple independent accounts and online editing are out of scope.

## How it works

* The plugin generates 32 random bytes, keeps the secret in memory and sends only its SHA-256 challenge to the portal. The browser receives the challenge in a URL fragment. It cannot collect a device's settings with that value.
* Google Identity Services issues a signed ID token. The server checks the Google key, issuer, client audience, expiration, verified allowlisted email and login nonce. The first successful login pins the Google subject in SQLite. Browser approvals require an exact origin and a valid session.
* A transaction reserves one unused device slot for the selected vault. The plugin presents its secret for a single claim. The connection profile goes directly to the plugin over HTTPS, never in a pairing URL. The user must still approve a local download. The plugin only schedules the fetch operation.
* The device talks directly to Cloudflare Access and CouchDB after setup. The pilot keeps the server-side file bridge independent of the web session. Website logout does not disconnect a paired client.

## Trust boundary

**The portal host is trusted with the vault decryption key.** It can supply encrypted-vault profiles to newly authorized devices. A compromised portal or owner account can therefore expose vault contents. Enable strong Google MFA. Use a separate pilot vault, a private state directory and a narrowly scoped origin. Do not log request bodies, headers or profiles. Keep encrypted backups outside this service.

Revocation removes a database member, which stops subsequent protected DB requests. It cannot erase earlier local copies, cached keys or already-running connections. Remove the associated Access service token in Cloudflare as well when retiring a device permanently. Re-key the vault after a key compromise. Tokens have a finite lifetime and this pilot does not rotate them automatically. Expired slots are never automatically recycled.

## Run your own instance

Use Python 3.11+, Node for syntax checks and a current LiveSync CouchDB server. The HTTP service binds to loopback. Put it behind a dedicated HTTPS reverse proxy or Cloudflare Tunnel. Disable caching, throttle public pairing requests and forward Origin, Cookie, Authorization and Host unchanged. Keep the actual sync host on a separate hostname with a deny-by-default Access service policy. Never publish a raw CouchDB listener.

1. Create a Google web client with the portal HTTPS origin as an authorized JavaScript origin. Use an external testing audience with the owner as a test user. Only Google Identity Services sign-in is used. No OAuth client secret, email inbox access or Drive access is required.
2. Set PORTAL_STATE to an absolute directory outside the web root (0700). Set PORTAL_ORIGIN to an HTTPS origin without a trailing slash, GOOGLE_CLIENT_ID to the public web client ID, OWNER_EMAIL to the single allowed identity and COUCH_PORT to the local CouchDB port. Set VAULT_ADMIN and VAULT_ADMIN_PASSWORD for a database-scoped membership administrator. Keep all private files mode 0600.
3. Provision the database, membership and device credentials as described in [Operations](ops/README.md). Run a separate trusted CouchDB client for each vault. Never commit real configuration.
4. Build and run:

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
python3 ops/build.py https://portal.example.org
chmod +x revoke
.venv/bin/python portal.py
```

Set PORT for a different loopback port. A sample user unit is in ops. Point the tunnel to that port and add a link on your dashboard. For an unconfigured, reusable plugin build, omit the origin in the build step.

## Verify

```sh
.venv/bin/python -m unittest discover -s tests -v
node --check plugin/main.js
node --check web/app.js
```

Test on a fresh vault after every LiveSync update. Check that the database name, download direction and Markdown filter match before enabling writes. Back up existing notes independently.

MIT licensed. Obsidian, LiveSync, CouchDB, Cloudflare and Google are separate projects with their own terms and licenses.
