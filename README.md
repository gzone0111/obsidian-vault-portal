# Vault Portal

A single-owner, self-hosted Google sign-in and device pairing pilot for Obsidian. Pair a **new, empty vault** with an existing encrypted [Self-hosted LiveSync](https://github.com/vrtmrz/obsidian-livesync) database. This is an independent community project, not an official Obsidian service. LiveSync handles replication. The portal authorizes the initial setup and lists enrolled devices.

## Connect a device (0.2.0)

Open the starter ZIP from your portal and extract the new folder to local storage. Open the extracted folder as a vault in Obsidian and review the trust prompt. The starter contains both plugins. It contains no account profile or notes. Never merge the starter into an existing vault. If your phone cannot import a preconfigured folder, install Self-hosted LiveSync **1.0.58** and Vault Portal 0.2.0 manually in a new empty vault. This version depends on specific private LiveSync interfaces.

Tap **Sign in with Google** in Obsidian. Use the system browser on that same device. With one authorized vault, the portal chooses it automatically. Accept the OS prompt to open Obsidian if required. **Return to Obsidian** is the fallback if the browser blocks a custom URI. If Obsidian opens a different vault, return to the original empty vault on the device and tap that link again. The link expires after 15 minutes. For first download keep Obsidian open. Continuous sync runs while the app is active. Mobile operating systems may suspend it in the background.

The plugin checks the destination before enrollment and again before the local fetch. It never selects a remote rebuild. If first fetch fails, check LiveSync before retrying. Use **Finish initial download** only after the local Markdown is downloaded. A lost or revoked device may retain previously downloaded content. Deleting the app does not revoke its registration.

Existing LiveSync clients can continue syncing. The legacy pairing code flow is available to older clients, which still need manual approval. Opening the website alone signs you into the device dashboard. It cannot install plugins, select a local vault or bypass OS trust prompts.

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


### Optional starter archive

Place the unmodified release files from the [1.0.58 upstream build](https://github.com/vrtmrz/obsidian-livesync/releases/tag/1.0.58) under the directory used by ops/starter.py. Include its MIT license. The packager checks the allowlist and SHA-256 pins in ops/upstream.json, then combines the two plugins and a fresh empty configuration. Do not zip a real vault. No account, token, data.json, document, or device profile belongs in a distribution archive. Build the plugin ZIP first, then run python3 ops/starter.py.

Self-hosted LiveSync is copyright its upstream contributors, distributed unmodified under its included license. Obsidian is installed separately. Test the app-to-browser callback and initial download on your target OS: this repository has desktop pilot coverage and no physical-phone certification.
