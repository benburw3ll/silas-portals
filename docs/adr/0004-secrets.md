# 0004. Master key in Credential Manager, secrets encrypted in SQLite

- Status: Accepted; service name superseded by [0018](0018-the-product-is-silas-portals.md)
- Date: 2026-11-01
- Deciders: Benny

> **Since M8 (2026-11-05):** nothing is copied from v0.1 any more. Keys and tokens are stored with `cli secrets set <name>`, which reads the value from stdin and prints only the name; rotating tokens come from their plugin's own sign-in. The rest stands.

> **Since 2026-12-11:** "Rotation" below is not one database transaction, and can't be: `refresh` is an outside token call. `SecretStore.rotate` serialises the rotations of one secret inside core (a per-name queue) and writes the new value the moment `refresh` returns; a crash between the two still loses the new token. A plain `set` of the same name, and a `cli secrets set` from another process, are not queued with it. The Consequences' "atomic rotation" means this. The rest stands.

## Context

v0.1 keeps every secret as plain JSON in `secrets\`: the hub tokens, the Telegram token, the Claude key, the Hue key, the WHOOP client secret and tokens, and the Ring refresh token. Ring and WHOOP tokens rotate on every refresh. Windows Credential Manager limits each entry to 2560 bytes, and keyring libraries store text as UTF-16, so the real limit is about 1280 characters. That is too small for some rotating token pairs.

## Decision

- **Master key:** one random 256-bit key, stored in Windows Credential Manager through `@napi-rs/keyring` (service `WidgetButler`). The package uses prebuilt binaries, so no node-gyp.
- **Storage:** every secret is AES-256-GCM-encrypted in the SQLite `secrets` table. Each row holds `name`, `nonce`, `ciphertext` and `updated_at`, and the name is used as additional authenticated data.
- **Rotation:** `rotate(name, fn)` reads, refreshes and writes inside one transaction, so a rotated token is never lost halfway.
- **Dev and tests:** a file key provider (`<data home>\dev-master.key`) is used. Production never uses it.
- **Who sees secrets:**
  - Only core decrypts them.
  - The API can set a secret and report whether it exists, but never returns its value.
  - Logs redact known secret values and secret-shaped strings.
- **Backups:** they contain ciphertext only. Restoring on another machine needs the master key, which the owner can export as a recovery key.
- **Moving legacy secrets in:**
  - Static secrets (Claude, Hue, Telegram) are copied in at their plugin's cutover.
  - Rotating tokens (Ring, WHOOP) are moved at cutover: imported, then the legacy file is renamed `*.migrated` so v0.1 can't race it.

## Consequences

- No size limit, atomic rotation, and secrets never touch disk unencrypted.
- The master key is bound to the Windows user account. Losing the profile without an exported recovery key means re-entering secrets.
- One native addon (the keyring `.node` file) is shipped next to the core bundle.

## Alternatives considered

- **Each secret directly in Credential Manager:** hits the size limit.
- **DPAPI only:** Node has no built-in DPAPI, so this would need another native addon or a PowerShell bridge.
- **A plain file with ACLs (status quo):** readable by any process running as the user.
