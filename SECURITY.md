# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `0.3.x` | Yes |
| `0.2.x` | Security fixes only (upgrade to `0.3.x` recommended) |
| `< 0.2.0` | No |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for suspected security vulnerabilities (such as credential leaks, XSS in the plugin panel, Logseq macro/embed injection, SSRF/redirect bypasses, or supply-chain issues).

Instead, report privately using **GitHub Security Advisories**:
1. Go to the repository's **Security** tab → **Advisories** → **Report a vulnerability**.
2. Include:
   - Affected Reading Sync version and Logseq version (DB or Markdown graph).
   - A concise description of the issue and potential impact.
   - Minimal reproduction steps or a **redacted** proof-of-concept payload (never include real tokens, passwords, or private highlights).
3. We aim to acknowledge reports within **5 business days** and coordinate a fix and disclosure timeline once verified.

## Threat Model Summary

Reading Sync runs inside Logseq's Desktop Electron plugin iframe. Understanding the boundary helps keep your setup safe:

### What Reading Sync Protects Against
- **Accidental data loss / destructive writes:** Zero destructive Logseq deletion API names exist anywhere in plugin source (`index.js`, `src/**`). Local user edits and checked `Processed?` items are preserved.
- **Credential leakage into synced graphs or `settings.json`:** `getSettingsSchema()` is CI-checked to contain zero secret/password/token/API-key/client-secret fields. All auth data stays out of the graph folder.
- **Cross-origin token forwarding:** Remote requests enforce `redirect: "error"`, `https://` by default (loopback exempt; plain `http://` requires opt-in), and reject embedded credentials in URLs.
- **WebDAV/XML & oversized response abuse:** `PROPFIND` responses reject cross-origin `href` entries and strip `<!DOCTYPE ...>` without `DOMParser`. Remote responses enforce streaming byte caps; local imports enforce 25 MB / file and 50 MB / batch caps.
- **Untrusted highlight content:** Imported text is escaped when rendered in the plugin UI and sanitized against Logseq macro/embed syntax (`{{...}}`, `((uuid))`) and non-`http(s)` link schemes when written as blocks.
- **Log leakage:** Error logging passes through redaction helpers to avoid exposing tokens or credentials in DevTools output.
- **Supply-chain exposure:** Runtime `dependencies` contains strictly `@logseq/libs`. Shipped bundles keep `minify: false` for inspection. CI/release workflows use `--ignore-scripts`, SHA-pinned actions, `npm audit --omit=dev`, and split least-privilege release jobs.

### Known Platform Limitations (Out of Plugin Control)
- **Plaintext `window.localStorage`:** Electron does not currently expose OS keychain (`safeStorage`) APIs to Logseq iframe plugins. Any session you opt to persist ("Keep me signed in on this computer") is stored as unencrypted JSON in Logseq's local Electron profile, readable by any other installed plugin sharing that origin. Mitigations:
  - Uncheck **Keep me signed in on this computer** for memory-only sessions (default for WebDAV).
  - Prefer revocable, read-only API tokens or App Passwords over primary account passwords.
- **No granular Logseq plugin permissions:** Logseq grants iframe plugins broad graph and storage access. Only install plugins you trust and inspect unobfuscated release bundles if desired.
- **No telemetry / external relays:** Reading Sync never contacts author-controlled servers; all network traffic goes strictly to user-configured hosts (or `https://readwise.io` when Readwise is enabled).

For detailed data-handling and credential-wipe instructions, see [docs/privacy.md](./docs/privacy.md).
