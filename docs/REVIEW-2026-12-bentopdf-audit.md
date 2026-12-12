# PKC PDF Tools — security / UI / PDF review + forensics features (2026-12-12)

Branch: `claude/bentopdf-review-k31j2q`. This is both the **recommendations report**
and the **handoff/plan note** so another model can resume if this session stops.
Nothing here is merged; it is staged for Prashant's review in a draft PR.

## How this was produced

A review "council" of three read-only sub-agents swept the repo in parallel
(security + dependencies + file-handling; UI/UX; PDF/crypto correctness). Their
findings were cross-checked against the actual source before anything was written
here or changed. The repo is a mature, well-tested fork (1174 tests, CodeQL,
eslint-security, npm-audit gates, a CSP generator), so most of the value is in a
small number of real issues, not a long list.

Scope was **bentopdf-pkc only**. The website OSINT section (Prashant's clarification,
2026-12-12) lives in the `pkc_in` repo and is a different thread's job.

---

## PART A — What was BUILT on this branch (for review, not merged)

### Safe fixes

1. **Change Permissions — qpdf flag mapping corrected.**
   - `--modify=none` (a coarse qpdf shorthand that turns OFF annotate/form/assemble/
     modify-other all at once) was emitted whenever "Allow Modifying" was unchecked,
     _before_ the granular flags. Result: unchecking "Allow Modifying" silently
     disabled Annotating / Filling Forms / Document Assembly even when those boxes
     were left checked. Fixed: "Allow Modifying" now maps to `--modify-other=n` only,
     so each checkbox controls its own permission bit.
   - "Allow Copying Text" and "Allow Page Extraction" both mapped to the same qpdf
     `--extract` bit (the PDF spec has no separate page-extraction permission). The
     two could contradict each other. Fixed: merged into one control,
     "Allow Copying & Extraction"; the dead duplicate checkbox was removed.
   - The permission-flag building is now a pure, unit-tested function:
     `src/js/utils/qpdf-permissions.ts` (`buildPermissionFlags`), tested in
     `src/tests/qpdf-permissions.test.ts`.

2. **Decrypt PDF — no raw engine error leaked to the user.** The generic failure
   alert interpolated the raw WASM engine error string; it now shows a friendly
   message and keeps the detail in the console. (`decrypt-pdf-page.ts`.)

### Forensics features (all strictly client-side, read-only — they only read what a

file already contains; no network, nothing that tracks or de-anonymises a person)

3. **Deep Metadata** (`deep-metadata`) — a forensic superset of View Metadata, read
   from the raw bytes (not pdf.js): PDF version, linearized flag, whether the file is
   encrypted, saved-revision and incremental-update counts, the trailer `/ID` pair
   with a "changed since creation" check, structure counts (indirect objects, streams,
   cross-reference streams, object streams), AcroForm/XFA and signature byte-ranges,
   and a presence check for active content (JavaScript, OpenAction/`/AA`, Launch and
   URI actions, embedded files). It surfaces a severity-ranked "Notable findings" list
   (e.g. "Modified after creation", "Contains JavaScript", "Launch action") above the
   detail. Pure analyzer: `src/js/utils/pdf-forensics.ts`. (A few counts are heuristic
   byte-marker scans — the point is to flag "look here", not to be a full parser; the
   code and the UI say so.)

4. **Recover Revisions** (`recover-revisions`) — PDFs saved with incremental updates
   retain every earlier revision's bytes before each `%%EOF`. This counts the
   revisions and lets the user download any earlier one (truncate-at-EOF). This is
   the classic reason a "redacted" PDF leaks: the original text is still in an earlier
   revision. (Deep Metadata's "Modified after creation" flag points here.) Pure
   analyzer: `src/js/utils/pdf-revisions.ts`.

5. **Image EXIF & GPS** (`image-exif`) — drop a JPEG/TIFF/PNG and see its EXIF,
   including camera, timestamps and GPS coordinates (with a plain, click-only map
   link — no automatic network call). Useful before publishing an image. Pure
   parser: `src/js/utils/image-exif.ts`.

Each tool: page in `src/pages/<slug>.html`, logic in `src/js/logic/<slug>-page.ts`,
a vite rollup input, a `config/tools.ts` entry under a new "Inspect & Forensics"
category, and a unit test for its pure analyzer.

### The three P1 items Prashant approved (implemented 2026-12-12, "Yes to all")

6. **CSP: `'unsafe-inline'` removed from `script-src`, inline scripts hashed.**
   `public/_headers` no longer ships `'unsafe-inline'`; `script-src` now carries a
   SHA-256 hash for every executable inline script that ships, so CSP's XSS backstop
   is back on a site that handles bank statements. The hashes live in one place,
   `APP_INLINE_SCRIPT_HASHES` in `scripts/generate-security-headers.mjs`, and the
   generator's app CSP injects them too (so the hand-kept `_headers` and the generator
   agree). What the hashing covers, established by reading the build output rather than
   guessing: CSP does **not** govern `<script type="application/ld+json">` data blocks,
   there are **no** inline `on*=` handlers (so no `'unsafe-hashes'` needed), and
   `<script type="module">` under `src/pages/` and the root HTML inputs is bundled by
   Vite into external `/assets/*.js` (covered by `'self'`) — only classic inline
   scripts and the `public/` viewers' inline modules need hashes. The deployed
   (SIMPLE_MODE) build ships **7** distinct executable inline scripts, all now listed:
   the shared theme-boot (`n2A13…`, 135 uses), the home page's own theme-boot and
   top-pills loader (`zOaD…`, `D+3l…` — these ship as `index.html`, built from
   `simple-index.html`, and were the two the first hash pass missed), the
   pdf-multi-tool pill guard (`oDVo…`), and the three bundled pdf.js viewers in
   `public/` (`Jim9…`, `+/Xb…`, `tt5A…`). Guards: a helper,
   `scripts/pkc/list-inline-script-hashes.mjs`, hashes every executable inline script
   in a fresh `dist/` and exits non-zero if one is missing from the list (run it after
   a build — it is the authoritative drift check, and it passes against the deploy
   build); and `src/tests/csp-headers.test.ts` asserts `_headers` and the generator
   both drop `'unsafe-inline'` and list every hash, that every committed inline script
   under `src/pages`, `public`, and the repo-root pages is covered, and that no listed
   hash is stale. **`'unsafe-eval'` was deliberately left in** — Pyodide/PyMuPDF needs
   it, and that can't be verified by removal from here (noted in Part B as a secondary
   item). Also, while normalizing hashes, the three new forensics pages' theme-boot
   `<script>` blocks were made byte-identical to the shared one (they had carried
   comment-only variants that hashed differently); logic was already identical.
   A `.gitattributes` pins `*.html` to `eol=lf` so the hashed bytes stay stable
   across platforms — without it, a Windows checkout (Git autocrlf) rewrites the
   verbatim-served pdf.js viewer pages to CRLF, their bytes no longer match the
   LF-computed hash, and the CSP blocks the viewer's required inline script. The
   `csp-headers` test now hashes the exact on-disk bytes (it no longer normalises
   line endings) so a future CRLF drift is caught in CI, and
   `list-inline-script-hashes.mjs` catches it against a real build.

7. **Privacy policy rewritten to match the actual telemetry.** `privacy.html` now
   describes what the app really does: §3 "Usage Data We Collect" names the
   first-party `/api/track` events (tool name; file count, extensions, size range —
   never a name or document content), the persistent `_sid` localStorage id (called
   pseudonymous under GDPR/DPDP, and resettable), the offline `_pkc_track_queue`, and
   Cloudflare Web Analytics via `static.cloudflareinsights.com` (no cookies); the old
   sole "Simple Analytics / cannot be tied back to an individual" claim is gone. §1.1
   and §2 no longer claim data is _never_ collected — they name the two exceptions
   (analytics; saved signatures). A new §3.1 discloses the signed-in
   `/api/pdf/signatures` upload (deletable, browser-only when signed out). A new §8
   "Your Choices" (reset `_sid`, block analytics, keep signatures local) was added and
   Contact renumbered to §9. The "Last Updated" date is 2026-12-12. **This makes the
   page accurate** (the coordinator's default); see Part B for the open choice —
   accurate-disclosure now vs. reducing what `_sid` stores / adding consent — which is
   Prashant's call and ties to the DPDP deferred item.

8. **PyMuPDF unlock fallback now proves the output is genuinely decrypted.**
   `src/js/utils/pdf-decrypt.ts` `decryptWithPyMuPDF` authenticates, saves, then
   **re-opens the saved bytes with no password** and throws if they still report
   `needsPass`/`isEncrypted`, rather than handing back a file that looks unlocked but
   is not (MuPDF's `save()` defaults to `PDF_ENCRYPT_KEEP`, and the wrapper's `save()`
   takes no options this repo can pass). The cpdf path (tried first) is unchanged and
   remains the authoritative decrypter; this only ever bites when cpdf is unavailable,
   and now it fails loudly instead of silently. Tests in `src/tests/pdf-decrypt.test.ts`
   assert the fallback re-opens its output (happy path) and rejects when the re-opened
   output is still encrypted. The no-password-cracker boundary is unchanged: nothing
   here opens a file whose password is not supplied. The user-facing message on
   the Decrypt page was also reworded: when a fallback engine accepts the password
   but cannot strip the encryption, it no longer says the password was wrong — it
   says the password was accepted but the file could not be fully decrypted in the
   browser. **Known upstream limitation (not patched here):** in the PyMuPDF
   fallback path a password containing a double-quote (`"`) or backslash (`\`) can
   be mishandled by the CDN wrapper; this is a bug in the library, not in this
   repo, so it is noted rather than worked around. cpdf (the default engine) is
   unaffected.

---

## PART B — Recommendations for Prashant to decide on (NOT changed)

Priorities: **P1 = do before/around the Play-store + compliance push; P2 = soon;
P3 = polish.**

### P1 — security / compliance

> **Status (2026-12-12): all three P1 security/compliance items below are now
> IMPLEMENTED on this branch — see Part A §6, §7, §8.** The original findings are
> kept here for context. Two things still want Prashant's direction: the privacy-page
> choice (accurate-now vs. reduce `_sid` / add consent) under the privacy item, and
> whether to try removing `'unsafe-eval'` (left in for Pyodide) under the CSP item.

- **CSP: the deployed policy is weaker than the one the repo thinks it ships.**
  ✅ **Done — Part A §6** (`'unsafe-inline'` removed, 7 inline scripts hashed, drift
  check + tests added; `'unsafe-eval'` left in for Pyodide as a secondary item).
  `public/_headers:11` ships `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'
'unsafe-eval' …`, but the generator `scripts/generate-security-headers.mjs:139`
  deliberately OMITS `'unsafe-inline'` (it relies on hashes). On a site that handles
  bank statements, `'unsafe-inline'` removes CSP's main XSS backstop. Fix path:
  generate `public/_headers` from `buildSecurityHeaders()` instead of hand-maintaining
  it, so the inline theme-boot scripts are covered by hashes rather than
  `'unsafe-inline'`. **Not auto-fixed here** because blindly deleting `'unsafe-inline'`
  would break the inline theme-boot `<script>` on every page unless the hashes are
  wired in first — needs a short, tested change + a visual check. Also confirm whether
  `'unsafe-eval'` is truly needed or whether `'wasm-unsafe-eval'` alone suffices.

- **Privacy policy vs. actual telemetry (DPDP/GDPR disclosure gap).**
  ✅ **Done — Part A §7** (page rewritten to be accurate). **Open choice for Prashant:**
  the page now accurately discloses the persistent `_sid` + `/api/track` + Cloudflare
  Insights; the alternative of making `_sid` non-identifying or adding a consent gate
  (which ties to the DPDP deferred item) is still a product decision, not yet made.
  `privacy.html:123-158` says analytics is only "Simple Analytics", "anonymous",
  "cannot be tied back to an individual user", and "we do not use tracking cookies."
  In reality `src/js/utils/pkc-tool-analytics.ts` writes a **persistent `_sid` UUID**
  to `localStorage` and POSTs `tool_open`/`tool_use` events (tool slug, file count,
  extensions, size bucket) to `/api/track`; and the CSP loads Cloudflare Insights.
  A persistent per-browser id that links every event is pseudonymous personal data.
  (This matches the project's own DPDP-consent deferred item, 13 May 2027.) Decide:
  make `_sid` non-persistent/non-identifying, or add consent — and rewrite
  `privacy.html` §3 to name `/api/track`, the `_sid`, and Cloudflare Insights.

- **Undisclosed server-side signature storage.**
  ✅ **Disclosed — Part A §7** (new `privacy.html` §3.1). Still worth confirming the
  server side in `pkc_in` enforces authZ + CSRF on `/api/pdf/signatures` (out of scope
  for this repo).
  Saved signatures (hand-drawn =
  personal data) upload to `/api/pdf/signatures` when signed in
  (`src/js/utils/account-signatures.ts`), but `privacy.html:100-118` says data
  "never leaves" and they are "technically incapable" of collecting personal data.
  Disclose it with a retention/deletion path; confirm the server (in `pkc_in`)
  enforces authZ + CSRF.

- **PyMuPDF unlock fallback may not actually strip encryption.**
  ✅ **Done — Part A §8** (fallback now re-opens its output with no password and throws
  if still encrypted, with tests).
  `src/js/utils/pdf-decrypt.ts:92-118` authenticates then calls `document.save()`
  with NO args. Stock MuPDF `save()` defaults to `PDF_ENCRYPT_KEEP` — it re-emits the
  file still encrypted. Unless the CDN wrapper overrides the default, the PyMuPDF
  fallback produces a file that still needs the password. The cpdf path (tried first)
  is correct, so this only bites when cpdf is unavailable, but it should be confirmed
  and a test added that asserts the output opens with no password. **Not auto-fixed**
  because the wrapper's `save()` signature can't be verified from this repo (loaded
  from CDN at runtime).

### P1 — PDF correctness (the bank-statement request)

- **"Decrypt a password-locked PDF WITHOUT the password" — out of scope, and why.**
  See the crypto explainer (Part C). A general password _cracker_ is not being built:
  for modern AES-128/256 PDFs it is cryptographically infeasible without the password,
  and as a shipped public tool it would simply be a password cracker. The two
  legitimate paths cover every honest case and **already exist**: unlock-with-password
  (Decrypt PDF — the bank-statement case, since Prashant knows the password) and
  permission/owner-lock removal (Change Permissions `--decrypt`). The right engineering
  action was to harden those, done above.

### P2 — UI/UX consistency

- **No in-app theme toggle.** Tool pages read the theme from a shared `localStorage`
  key but nothing in the app writes it (`src/js/config/viewer-theme.ts:90` reads only).
  A visitor landing on a tool page is stuck on whatever the main site last set and
  never sees the light theme. Add a theme toggle to the shared `navbar` partial.
- **Two icon libraries** (Lucide on ~129 pages, Phosphor on 7, `tools.html` loads
  both). Standardize on Lucide; drop Phosphor for a smaller bundle and one look.
- **Overlapping security-tool copy** — Decrypt vs Change Permissions vs Remove
  Restrictions all say "remove password/restrictions," which is exactly the
  bank-statement confusion. Give each a single non-overlapping one-liner and add a
  short "Which tool do I need?" helper on `pdf-security.html`.
- **Password fields** on the 6 password pages have no show/hide toggle and no
  `autocomplete` attribute.
- **Stuck-loader risk**: 5 logic files open the full-screen loader without a
  `finally` to hide it (`form-filler-page.ts`, `deskew-pdf-page.ts`, `bookmark-pdf.ts`,
  `font-to-outline-page.ts`, `flatten-pdf-page.ts`).
- **Loader vs alert backdrop mismatch**: loader uses `bg-black/75` (not theme-remapped,
  stays pure black in light mode), alert uses `bg-gray-900/90` (remapped). Pick one.

### P3 — tidy-ups

- Copy-pasted How-It-Works / Related-Tools / FAQ / modal blocks across 100+ pages →
  extract into partials (one fix propagates). This is the root of the
  "Merge **Pdf**" capitalization, duplicate `data-i18n`, and backdrop issues.
- Related-tools lists are non-contextual and keyword-stuffed.
- Icon-only buttons lack `aria-label` (broad screen-reader gap).
- Dead CSS: `.pkc-tool-intro/.pkc-tool-header/...` defined, used by 0 pages.

### Dependencies (npm audit)

0 critical. 1 high (vite, dev/build only, no fix yet), 7 moderate, 7 low — the
client-shipped ones (i18next deepExtend DoS, i18next-http-backend) are not
exploitable as configured. Patch on the next maintenance pass; nothing urgent.
`.trivyignore` suppresses only the justified Docker-root finding.

### Cloudflare cert CORS proxy (only if ever deployed)

`cloudflare/cors-proxy-worker.js` certificate fetches are path-matched but NOT
host-allowlisted → open-relay/SSRF if deployed; the HMAC gate is a client-visible
secret (no protection); rate-limiting is skipped with no KV. **Not wired into the
current deploy** (its origin isn't in `connect-src`), but harden before deploying:
add a host allowlist, make rate-limiting mandatory.

### Verified GOOD (do not "fix")

- User PDF **content never leaves the browser** (every fetch/XHR traced; only opt-in
  signature images and the usage telemetry above leave, by design).
- Encrypt is hardcoded AES-256 (no weak/RC4 option).
- cpdf unlock path genuinely strips encryption.
- Change Permissions `--decrypt` correctly removes owner/permission-only locks.
- Zip-slip fix in Extract Attachments holds; PDF metadata rendered via `textContent`
  (no XSS); markdown/email HTML go through DOMPurify.
- No committed secrets; AGPL source offer present (keep the repo public + in sync).

---

## PART C — Crypto explainer: "decrypt without the password"

- **Two different passwords.** A PDF **user/open** password gates _opening_: the
  content-encryption key is derived from it (plus the file's salts/`/O`/`/U`/`/P`).
  Without it the content stays ciphertext. An **owner/permission** password is
  different — the file opens freely and the owner password only restricts _actions_
  (print/copy/modify), which are advisory flags a viewer enforces, not cryptography.
- **Bypassing a user password is infeasible for modern PDFs.** For AES-128 (R4) and
  AES-256 (R6) the key is derived by hashing the password with salts; the key is not
  stored, only verification material. "Removing" the user password means deriving the
  key, which means having the password. The one historical exception is legacy 40-bit
  RC4, whose key space is directly brute-forceable — a dead format not to rely on.
- **Why some online services appear to "work":** (1) the file was only
  owner/permission-locked, so they strip that (legitimate, already supported here);
  (2) it is legacy 40-bit RC4 and they brute-force it; (3) the user actually supplied
  the password, or it is a weak/known pattern. Indian bank-statement PDFs do carry a
  real user/open password, but it is low-entropy by construction (often a documented
  formula like initials + DOB, or PAN + DOB), which is why pattern guessing sometimes
  finds it. That is still recovering the password, not breaking the crypto.
- **Conclusion.** Prashant knows his statement's password, so the honest tool is
  **Decrypt PDF** (unlock-with-password) — hardened above. No cracker ships.

---

## Handoff / resume notes

- **Validated this session (2026-12-12):** `tsc --noEmit` clean, full `npm run test`
  green (**1178 passed, 2 skipped** — includes the 3 new analyzer test files, the
  updated `qpdf-permissions` test, the 2 new `pdf-decrypt` cases for §8, and the
  extended `csp-headers` suite for §6), and a full `npm run build` **and** the deployed
  `npm run build:deploy` (SIMPLE_MODE) green (vite + i18n + sitemap + security-headers
  - offline-manifest + **SEO audit, 136 HTML files passed**). For §6, the authoritative
    CSP check is `node scripts/pkc/list-inline-script-hashes.mjs` run against a fresh
    `dist/`: it passes (exit 0) against the deploy build, confirming every executable
    inline script that ships is covered and removing `'unsafe-inline'` breaks nothing.
    The one install caveat: the pinned `xlsx` dep is served from `cdn.sheetjs.com`, which
    this environment blocks; `npm ci` must run where that host is reachable (it is
    unrelated to these changes).
- Run the suite with `npm run test` and typecheck via `tsc`. (There is no
  developer/Play build split in this repo — that distinction belongs to the
  GymYogi app, not here.) The three new pages copy the `view-metadata.html` template
  so they satisfy the page-scanning tests (theme-palette, nav-clearance,
  navigation-base-url) and the SEO audit (canonical tags). New tool slugs match
  their page filenames for `tool-suggest.test.ts`.
- Do NOT add the new tools to `singlePdfLoadTools` / `simpleTools` / `multiFileTools`
  in `config/pdf-tools.ts` — those arrays have snapshot-count tests and the new pages
  manage their own file loading.
- **Graphify:** could not be refreshed in this environment — the `graphify` CLI is
  not on PATH and is run via a "graphify skill" not available here. Run
  `graphify update .` wherever the graph is normally built; the graph under
  `graphify-out/` is otherwise stale for this branch's code.
- Nothing here is deployed. Deploy for this repo is gated ("push to prod"); the
  device-check conventions in the fork still apply to any permission/crypto change.
