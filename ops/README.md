# Provisioning a pilot

Start with a separate, nonempty LiveSync database that already works on a trusted client. Back up both the vault and CouchDB before enrolling any devices.

Place vaults.json under PORTAL_STATE. Use the following *illustrative* structure, replacing placeholders through a private provisioning channel. Do not check it into Git.

```json
{
  "my-vault": {
    "settings": {
      "couchDB_URI": "https://sync.example.org",
      "couchDB_DBNAME": "my-vault",
      "encrypt": true,
      "passphrase": "YOUR_EXISTING_VAULT_KEY"
    },
    "slots": {
      "portal-1-0123456789ab": {
        "couchDB_USER": "portal-1-0123456789ab",
        "couchDB_PASSWORD": "UNIQUE_DEVICE_PASSWORD",
        "couchDB_CustomHeaders": "CF-Access-Client-Id: ID\nCF-Access-Client-Secret: SECRET"
      }
    }
  }
}
```

- Copy the vault's protocol settings from the trusted device's unlocked LiveSync settings. Match the field allowlist in plugin/main.js, particularly path obfuscation, key derivation, chunk settings and file filters. Do not copy admin credentials, the existing device's connection headers, or preference sync.
- Make one unused, unique username per slot, in the form portal-N- followed by twelve random lowercase hex characters. Generate a fresh random password for each CouchDB user, with no roles. Add the name to that vault's _security.members.names. Keep a nonempty member list with a separate existing principal. Restrict public access to required LiveSync operations, including blocking changes to _security and _users. Use a CouchDB **database** administrator for revocation, never a cluster administrator.
- Issue one expiring Cloudflare Access service token per slot. Include those exact tokens in the Service Auth policy for the sync host. Keep the portal hostname separate. Preserve CouchDB Basic authorization alongside the two Cloudflare headers. Test from outside the home network with and without credentials.
- Names are global across all vaults. Ensure each database has an independent user pool. Make additions atomically and retain assigned slots. Revoked slots stay occupied by design. Revoke their Cloudflare tokens separately. A new client needs a new slot after a failed claim, lost device or reinstall.
- Protect the SQLite state, including the pinned owner identity and device history, together with the vault configuration. Do not reinitialise this state on upgrades. Logout is separate from device revocation. A fresh installation cannot list devices that were provisioned outside the pairing service.
- Keep the template service, application directory and state paths consistent. The service needs loopback access to CouchDB and outbound HTTPS to Google. Review the example in vault-portal.service and create private/portal.env plus private/membership.env on the host. Do not enable access logging for API payloads.

For an initial test, use two disposable empty clients, compare the downloaded files against the source, test edits in both directions, then revoke the trial client and verify that its previous credentials cannot read the vault.
