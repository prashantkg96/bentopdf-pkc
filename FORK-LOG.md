# PKC PDF Tools — fork log

Running record of what this fork changed relative to upstream and why, so the
reasoning survives after the details are forgotten.

**What this repo is:** a fork of BentoPDF (`alam00000/bentopdf`, AGPL-3.0)
rebranded as **PKC PDF Tools** and deployed as a static sub-path app at
`https://prashantkumarchandra.in/toolkits/pdf-tools`.

**Fork mechanics you need to know before touching upstream:**

- `upstream` remote: `https://github.com/alam00000/bentopdf.git`
- The two histories are **unrelated** — there is no merge base, so
  `git merge upstream/main` does not work and never will. Everything is
  cherry-picked or patch-applied per commit.
- The fork snapshot was taken at upstream **~2026-06-27** (upstream v2.8.5 plus
  the qpdf split fix `d2dc459`, minus the v2.8.6 release commit `53bcf09`).
- Working tree is CRLF (`core.autocrlf=true`, no `.gitattributes`). Compare
  against upstream with `git diff HEAD upstream/main -- <path>` (git objects are
  LF on both sides) — a raw `diff` of working files reports every line changed.

**How to survey upstream for new work:**

```sh
git fetch upstream --prune
git log --format='%h %ad %s' --date=short <last-synced-sha>..upstream/main \
  | grep -v 'signed the CLA'
```

---

## 2026-12-12 — Security & UI review: forensics tools and safety fixes (PKC only, nothing from upstream)

A review of the fork for safety, correctness and compliance. Three new
client-side forensic tools, two correctness fixes, and three pre-launch safety
fixes. Everything stays in the browser; no new network calls. Full write-up:
`docs/REVIEW-2026-12-bentopdf-audit.md`. Branch `claude/bentopdf-review-k31j2q`.

New tools (`feat(forensics)`):

- `src/pages/deep-metadata.html` + logic: a read-only forensic view of a PDF's
  structure — version, saved revisions, file identifiers, and active content
  (JavaScript, launch actions, embedded files).
- `src/pages/recover-revisions.html` + logic: lists a PDF's incremental-save
  revisions and lets each earlier state be saved out, which can surface content
  that a later "redaction" only drew over.
- `src/pages/image-exif.html` + logic: EXIF/GPS viewer for images, including the
  camera, timestamps and any embedded location.

Correctness fixes (`fix(pdf)`):

- Change Permissions was overriding the granular permission checkboxes with a
  blanket qpdf mapping; corrected so the chosen permissions are honoured.
- Decrypt leaked the raw engine error on a wrong password; it now shows a plain
  message and no longer asserts the password was wrong when it may be right.

Pre-launch safety fixes (the report's three P1 items):

- **Privacy page** rewritten to describe the telemetry the app actually collects
  (the `/api/track` events, the resettable `_sid`, Cloudflare Web Analytics).
  Prashant's decision: keep the analytics as built, disclose accurately.
- **CSP** dropped `script-src 'unsafe-inline'` and now hashes every inline script
  the pages own, so the deployed policy matches the repo's intent. A
  `.gitattributes` forces LF on `*.html` so the hashes survive CRLF checkout, and
  `scripts/pkc/list-inline-script-hashes.mjs` guards against drift.
- **Unlock fallback**: the PyMuPDF path now re-opens its own output and fails if
  it is still encrypted, so an "unlocked" file is genuinely decrypted. (cpdf
  stays the primary engine.) The `"`/`\` password limitation in the fallback is
  noted, not patched; cpdf is unaffected.

UI fix:

- The three forensics pages capped their card narrower than the page, so it
  pinned left and stopped short of the right edge. Dropped the cap so the card
  and its results fill the shell width like the other tools.

Boundary held: no no-password opener was built — only the existing
with-password decrypt was hardened.

**Deploy state:** the review commits through `294e029d` are live in prod
(version `517e31e2`, 12 Dec). The UI-width fix `8a6f69b` is newer and not yet
deployed; Prashant redeploys prod himself.

---

## 2026-12-29 — Timestamp PDF works, through a relay to FreeTSA (PKC only)

**Live since 2026-12-29** (version `146f30b8`, before it `654b5f32`), merged in pull request 4.

Timestamp PDF never worked in a browser: none of its five services sends CORS headers (upstream
issue 874), three of them are plain http, and the security policy allowed none. Tested live on
2026-12-29: every one failed, and nothing left the page.

- **The relay** (`worker/`): `wrangler.json` now has a `main` script. Cloudflare still serves every
  file in `dist/` first, so the script sees only addresses that are not a file. It answers
  `POST /api/timestamp` (on the site: `/toolkits/pdf-tools/api/timestamp`) and hands the rest to
  the files, which give the same 404 as before. The page stays on its own origin, so the security
  policy did not have to open.
- **It is not an open proxy.** One fixed address, `https://freetsa.org/tsr`. The request must be,
  byte for byte, the 59 bytes zgapdfsigner builds: only the 32 bytes of the hash may differ. Own
  pages only (`Origin`, `Sec-Fetch-Site`). 60 requests a minute per visitor. FreeTSA's rule is one
  a second per address; the relay spaces them so in each running copy, and allows 10 in 10 seconds
  per Cloudflare location (nothing counts across locations). 15 seconds to answer, 16 KB at most,
  "granted" only.
  Nothing is stored or logged, and nothing about the visitor goes on. Without its two rate limits
  it refuses to run. **If zgapdfsigner is upgraded, `src/tests/timestamp-pdf.test.ts` says whether
  its request changed shape.**
- **Why FreeTSA.** Its page allows use in other projects without a licence. Adobe doesn't trust it
  by default, and the tool's page says so. MeSign is trusted but meant for Adobe Reader's own
  users, 20 a day; DigiCert, Sectigo and SSL.com publish nothing that lets a public site use
  theirs. So the list of services is gone, from the page and from the workflow's Timestamp step;
  a saved workflow that names one still loads and uses FreeTSA.
- **The answer is checked.** zgapdfsigner puts whatever comes back into the PDF. `timestamp-pdf.ts`
  now checks that it holds this PDF's hash and that its signature is intact, and otherwise saves
  nothing. When the relay is busy it waits and tries again, so a long workflow run gets through.
- **A failed request no longer damages the next PDF.** zgapdfsigner renumbers pdf-lib's shared
  object references and puts them back only when it succeeds; a retry after a failure could lose
  pages without a word. `timestamp-pdf.ts` always puts them back.
- **Validate Signature reads elliptic-curve certificates.** node-forge refuses any certificate
  whose key is not RSA, so every such signature or timestamp, FreeTSA's among them, ended in
  "Cannot read public key. OID is not RSA." (`parseSignedData` in `validate-signature-pdf.ts`).
  Known, left: the tool names the certificate's own algorithm as the signature's, so FreeTSA's
  reads "RSA with SHA-512".
- `privacy.html`: 1.1, 2 and the new 3.2 say what is sent, to whom, and what is kept.
- `npm run dev` has no relay: use `wrangler dev` on a build to try it.
- **Tried on the laptop** the same day, with the real FreeTSA, in Chrome, Firefox and WebKit: it works, in about a
  second. Foxit PDF Reader says that the document has not been modified and that the signer's identity is unknown.
  Adobe Reader is not tried. Mended from what the try found: the blue notes were unreadable in light mode
  (`pkc-theme.css`), and Validate Signature ignored the time zone in a signature's date, so a signature made in
  India showed 5½ hours early.

## 2026-12-28 — "Save signature" starts unticked (PKC only)

pdf.js ticks "Save signature" every time its Add signature dialog opens, so whoever
only wanted to sign one PDF also saved the signature: to the account when signed in,
to the browser when not. `privacy.html` already said nothing is stored unless the box
is ticked. Now it starts unticked, every time, signed in or not.

- `public/pdfjs-viewer/viewer-pkc.mjs`, `SignatureManager.open()`: one line, marked PKC.
  **Put it back when the viewer's pdf.js is upgraded**; `src/tests/save-signature-box.test.ts`
  runs the viewer's own class and fails if it is lost.
- **The file was `viewer.mjs` until now.** `sw.js` serves `.mjs` files from its cache by
  exact address, so anybody who had opened Sign PDF would have kept the ticked box for
  good. `viewer.html` is fetched from the network first, so it asks for the new name at
  once. **Any later change to this file needs a new name too** (or a `CACHE_VERSION`
  bump, which only takes over once every PDF Tools tab is closed).
- `privacy.html`: section 2 names the one exception (a signature saved from a picture),
  3.1 says what is sent and its name, who can open it, that one saved in the form filler
  stays in the browser, and that the box used to start ticked; section 8 agrees.
- **Deployed 2026-12-29** at Prashant's word: pull request 2, merge `88f748dd`, version
  `654b5f32-9b70-498d-873f-33c887a222ac` (before it: `17156df9-2ff6-44a8-bee6-212ba649a7ef`).
  Seen live, signed out, at phone and laptop size: unticked, and nothing kept or sent.
  The main site's wording can follow with any push to prod there.
- Known, left: when the account refuses a ticked save (its limit of requests, a server
  error), the signature goes into the PDF but nothing says it was not kept. A fix belongs
  in `sign-pdf-page.ts` or `account-signatures.ts`, not the viewer's file.
- Checked on a laptop, 2026-12-29: all 1,189 tests, and the box in Chromium, Firefox and
  WebKit. Not in real Safari, nor with a real signed-in account.

---

## 2026-12-04 — My signatures (PKC only, nothing from upstream)

A page at `/toolkits/pdf-tools/my-signatures`, reached from the main site's profile
menu, to add, rename, replace and delete the signatures saved to the account, without
opening a PDF. Plan: `docs/PLAN-2026-12-my-signatures.md` in the PKC_In repo.

- `src/pages/my-signatures.html`, `src/js/logic/my-signatures-page.ts`: the page.
  Draw, type or upload a picture, as in Sign PDF's dialog. `noindex`: an account page.
- `src/js/utils/signature-drawing.ts`: makes signatures with pdf.js's own
  `SignatureExtractor`, loaded at run time from **`public/pdfjs-viewer/pdf.mjs`**
  (the viewer's 5.4.296), not npm `pdfjs-dist` (5.5.207). The two encode
  identically, but 5.5.207's base64 needs `Uint8Array.toBase64`, which older
  browsers lack. **When the viewer's pdf.js is upgraded, re-check
  `SignatureExtractor` there**: its compressed format is what the account stores.
- `account-signatures.ts`: `save`, `update` and `remove` say why a write failed;
  `update` uses the main site's `POST /api/pdf/signatures/<id>` (rename and/or
  replace, not counted against the limit). `fetchSiteState` reads `/api/me`'s
  `pdfSignaturesOff`: on the main site's dev Worker saved signatures are off, and
  Sign PDF keeps them in the browser with a line saying so.
- Sign PDF links "Manage saved signatures" for a signed-in visitor.
- Tests: `src/tests/my-signatures-page.test.ts` (the page against a stand-in API),
  `account-signatures.test.ts`. Checked in Chromium at 360 px and 1280 px with the
  real pdf.js: a drawing, a finger drawing, typed text and a picture all stored and
  decoded by the viewer's `decompressSignature`.
- **Deployed 2026-12-05** (`deploy.py pdf-tools`, version `ed23b76a`), with `e9a9b394`;
  the main site's menu link and update call went to production the same hour.

---

## 2026-12-03 — Upstream sync: 2026-09-03 → 2026-11-19 (upstream v2.8.12, `f1d685bc`)

Branch: `upstream-sync-2026-12`, commits "Upstream sync 3a" to "3f". **Next survey
starts from `f1d685bc`.** Baseline: 972 tests, all passing; after: 1055.

**Commit titles lie.** Two upstream commits with chore-sounding titles carried
security fixes, and the 2026-09 sync missed one of them. Survey by diff, not
by title. A useful check: for each upstream code commit,
`git show C -- src/js | git apply --check -R` passing means it is already in.

### Taken

| Upstream                         | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `6f02f2d2` "update dependencies" | **Missed by the 2026-09 sync.** A signature with bytes appended after signing reported as valid; bookmark colours went unvalidated into `style=""`; Extract Attachments wrote `../` names into the ZIP (zip-slip).                                                                                                                                                                                                                                                                              |
| `70dc47d2` "GitHub Actions"      | Text redaction also strips copies from metadata, bookmarks, comments, attachments. Flatten/remove-annotations/remove-metadata drop leftover objects. `sw.js` stops caching redirected responses and drops the file-name fallback; cache is now `bentopdf-pkc-v17`.                                                                                                                                                                                                                              |
| `edd959f3` (source half)         | Hidden-content sanitize, hidden form fields on flatten, content-stream redaction, signature coverage, workflow control validation, sanitized translation HTML, JSON-LD `</script>` escaping (`scripts/json-ld.mjs`, used by `generate-i18n-pages.mjs`). **WASM proxy hardening**: path guard, no `.html`, `nosniff`, no upstream URL in errors, IPv6 /64 rate-limit keys, KV failures fail open. The fork's path guard also allows `@`, which its npm-backed routes (tesseract, embedpdf) need. |
| `d86de593` `2daa7e2a` `c244fbe8` | Validate Signature: dictionaries without `/Type`; RFC 3161 document timestamps detected and verified; weak timestamp imprints flagged. Upstream's `trText`/`trHtml` calls are plain strings here (English-only fork).                                                                                                                                                                                                                                                                           |
| `90fe1066`                       | Five tool pages linked to `/` instead of `BASE_URL`.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `f0a18685`                       | Workflow nodes pass `wasmUrl` to pdf.js (JPEG2000 pages no longer blank); Remove Blank Pages node works.                                                                                                                                                                                                                                                                                                                                                                                        |
| `15c0435d` `4d3e8b96`            | Markdown: task lists with links no longer corrupt the DOM; wide tables fit when printing; panes don't collapse; "Upload" → "Select".                                                                                                                                                                                                                                                                                                                                                            |
| `4fd0b1d3` `6d8ef7d6` `f7a8a604` | Sign PDF flattened text stays where placed; Crop scrolls to top after use; scanner XPS packages are repaired before MuPDF.                                                                                                                                                                                                                                                                                                                                                                      |
| `ab8f4c20` `448035b7`            | Merge PDF alerts go through i18n and never show the raw worker error. `merge-pdf-i18n.test.ts` checks `en` only.                                                                                                                                                                                                                                                                                                                                                                                |
| `46bf0fbb`                       | The annotation pdf.js viewer checks the file's origin.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| dependabot bumps                 | Covered by `npm audit fix` (semver-compatible): 50 advisories → 17. node-forge 1.4.4, zgapdfsigner 2.8.0, dompurify 3.5.1, vite 8.4.1, among others.                                                                                                                                                                                                                                                                                                                                            |

### Not taken

| Upstream                                                                    | Why not                                                                      |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `edd959f3` / `58cd1a8` cors-proxy worker                                    | Not deployed here.                                                           |
| `3aefd7bb` timestamp CORS fallback                                          | Only applies on upstream's own domains.                                      |
| `0d430027` Hyper Compress, `1a55d8d4` license terms                         | Upstream's commercial compressor with its own bundle conditions.             |
| `d69566eb` footer fix                                                       | The fork fixed its footers itself (`08cff50f`, sticky footer on every page). |
| Languages (Polish, Catalan, Farsi, zh-TW...), `4edb1718`, `edd824e1`        | The fork ships English only.                                                 |
| Ads/Dodo checkout, sponsors, testimonials, Vercel, Docker, nginx, SEO, blog | Upstream's own site and hosting.                                             |
| `5bf54f1d` LibreOffice gzip sniffing (from the earlier window)              | The fork serves the Office payload through its own proxy route.              |

### Features taken afterwards (branch `feat/2026-12-features`)

| Upstream                                        | What, and what differs here                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `3ce02c9e`                                      | PDF Editor theme, in the site's orange on dark purple (upstream's is indigo); follows the site's light/dark mode. `src/js/config/viewer-theme.ts`.                                                                                                                                                            |
| `5a792757`                                      | Edit PDF Text loads Noto fallback fonts for non-Latin text.                                                                                                                                                                                                                                                   |
| `9c796a87` `2a8ce12b`                           | LaTeX in Markdown to PDF (KaTeX), `@mdit/*` plugins, markdown-it 15, mermaid 12. The same commit's signature fix (RSA exponents below 65537, exact signer match) is its own commit. mermaid 12 loads late: the page now starts without waiting for `DOMContentLoaded`.                                        |
| `49ab2ef1` `0be06e55` `57f90e6c` `2f1178dd`     | Drag-to-reorder and a sort menu on multi-file lists. `sortable-file-list.ts` imports Phosphor's CSS itself; these pages don't load it otherwise.                                                                                                                                                              |
| `7eec9a0d`                                      | Favourite tools. Search keeps the fork's ranking; groups get upstream's `is-cat-<slug>` class, which the favourites code needs. `landing.css` part not applicable.                                                                                                                                            |
| `d931a715`                                      | FAQ dialog on Multi Tool and Workflow. The fork never had these FAQs; content and `.faq-d` styles came along (site colours).                                                                                                                                                                                  |
| `6ac0599c` `8e04279c` `d4e270a0`                | Multi Tool uses the engine's page organizer; engine and viewer at `3f6b6114b166`. No Close button (the site nav is the exit).                                                                                                                                                                                 |
| `edd959f3` CSP generator, `csp-headers.test.ts` | `buildSecurityHeaders()` ported, keeping no default CORS proxy and the editor font origin. Docs CSP pins two inline-script hashes (`metaChunk: true` in the docs config). The test's deploy-config checks cover `security-headers-docs.conf` (from `build:deploy`'s env) and `public/_headers` (no jsDelivr). |

The vendored engine/viewer tarballs were untracked until `ff33f545`:
`.gitignore`'s helm-chart pattern `bentopdf-*.tgz` matched `vendor/` too. It is
now `/bentopdf-*.tgz` (root only, as upstream), and the `3f6b6114b166`
tarballs are committed, identical to upstream's.

Deployed 2026-12-03 (site with auth migration `0007_pdf_signatures.sql`, then
PDF tools). Testing before the deploy found pdf.js's late translation putting
"limit of 5" back into the full-storage warning; fixed in `45fee091`.

---

## 2026-09-04 — Upstream sync: 2026-06-27 → 2026-09-03 (upstream v2.8.8)

Branch: `upstream-sync-2026-09`.

Reviewed every non-CLA upstream commit in that window and sorted it into take /
adapt / skip. Baseline before the sync: 816 tests, 9 failing (all pre-existing
fork staleness — see "Known stale tests" below).

### Security and correctness fixes taken

| Upstream              | What                                                                                                                                                                   | Why it mattered here                                                                                                                                                                                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `8dcd936`             | Escape + protocol-check the unwrapped SafeLinks URL in `sanitizeEmailHtml`                                                                                             | Our copy ran DOMPurify and then re-injected the _decoded_ URL into `href="…"` raw. A `"` or a `javascript:` scheme in the decoded target escaped the attribute **after** sanitisation. Live XSS in the Email→PDF tool.                                                                    |
| `7070bae`             | Service-worker cache lookup: trusted-origin check + exact basename instead of `pathname.endsWith()`                                                                    | `findCachedFile()`/`removeDuplicateCache()` would serve any cached response whose path merely _ended with_ the wanted filename — e.g. a third-party `…/x-pdf.worker.min.mjs` returned as our pdf.js worker. Worse here than upstream because our offline mode caches the whole dist tree. |
| `115bc70` + `c449a85` | `Map.prototype.getOrInsert{,Computed}` polyfill, loaded ahead of the pdf.js worker                                                                                     | We ship the same `pdfjs-dist ^5.4.624`, which calls these TC39 Map-upsert methods. Browsers that have not shipped them yet hard-crash on render.                                                                                                                                          |
| `58cd1a8` (partial)   | Input validation: CBZ zip-bomb limits, bookmark JSON/CSV hardening, `email-to-pdf` MIME-type check, redact-node control-char strip, form-creator date-format allowlist | All applied. **Deliberately skipped** the `cloudflare/cors-proxy-worker.js` SSRF hardening in the same commit — we do not deploy that worker (`build:deploy` never sets `VITE_CORS_PROXY_URL`).                                                                                           |
| `706e74f`             | `safe-storage.ts`; i18n and `main.ts` route all `localStorage` through it; English bundled into the JS as an i18n resource                                             | Raw `localStorage` in `i18n.ts` throws in Safari private mode / storage-blocked contexts, which killed i18n init and took the page with it. The bundled-English half is also an **offline-mode** win: the UI keeps its strings when the locale JSON fetch fails.                          |
| `ee17fa8`             | `BASE_PATH` support in `scripts/seo-audit.mjs`                                                                                                                         | This is exactly why `build:deploy` had to drop `seo-audit.mjs`: canonical URLs never matched under `/toolkits/pdf-tools`. Audit is back in the deploy build.                                                                                                                              |
| `58cd1a8`             | `scripts/security-patterns-check.mjs` + `npm run security:patterns`, wired into `security:audit`                                                                       | Static check for code-injection sinks. Passes; two `sanitize-then-mutate` warnings remain, one of which is the `helpers.ts` site the SafeLinks fix above escapes at the sink.                                                                                                             |

Dependency bumps: `dompurify ^3.4.0 → ^3.4.14`, `mermaid ^11.15.0 → ^11.17.2`,
`markdown-it ^14.1.1 → ^14.3.1`, `vite ^8.0.10 → ^8.2.2`.

### Deliberately not taken

| Upstream                                                                                                | Why not                                                                                                           |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `10b63b5` sw-precache Vite plugin                                                                       | Our `scripts/generate-offline-manifest.mjs` already walks the whole dist tree and does strictly more.             |
| `866ecfe` build flag to disable the GitHub star counter                                                 | Already covered — `src/js/main.ts` gates it behind `__SIMPLE_MODE__`, and `build:deploy` sets `SIMPLE_MODE=true`. |
| `d2dc459` qpdf-based split                                                                              | Already in the tree, byte-identical. Predates the fork point.                                                     |
| `ca95925` nginx JSON cache, `0447cfc` Docker PORT validation, helm/Dockerfile/badge work                | We deploy static files, not the container.                                                                        |
| `f404ff0` Kura + Hyper Compress product pages and site redesign; `bfc3287` robots.txt; README/CLA churn | Upstream's own marketing. Conflicts with the PKC rebrand.                                                         |
| `58cd1a8` cors-proxy-worker SSRF hardening                                                              | We do not deploy that worker. Revisit if `VITE_CORS_PROXY_URL` is ever set.                                       |

### Features taken

Ported with `scripts/pkc/pkcify-page.py` (see below) so every new page picks up
the PKC head, theme bootstrap, `pkc-shell` wrapper, favicon and FAQ markup that
the rest of the fork already uses.

| Upstream  | What                                                                                                                                                                                                                                                                                                                                                |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `829b13f` | **Duplex Collate** — new tool. Reorders a front-block/back-block duplex scan into collated page order, optionally exporting one PDF per original document as a ZIP. Pure `pdf-lib` + `jszip`, no new dependencies. Registered in `tools.ts`, `main.ts`, `tools.html`, `pdf-merge-split.html`, `vite.config.ts`, the en locale and the docs sidebar. |
| `9635c39` | **Tiled watermark** layout with adjustable horizontal/vertical gaps, plus a tile preview canvas.                                                                                                                                                                                                                                                    |
| `af5b95e` | **Merge → "Remove duplicate fonts"** — meaningful size win when merging PDFs built from the same template.                                                                                                                                                                                                                                          |
| `e1a4a31` | PDF→TIFF now reports an out-of-memory failure with actionable advice (lower DPI / disable multi-page) instead of dying.                                                                                                                                                                                                                             |
| `b21f602` | TSA URL validation and an allowlist of preset hosts, applied to digital-sign and the timestamp workflow node.                                                                                                                                                                                                                                       |

For `add-watermark.html` and `merge-pdf.html` the upstream page had drifted far
enough that a hunk-level patch conflicted. Both were re-taken wholesale from
`upstream/main` and run through `pkcify-page.py`; the only thing the fork had
that upstream did not was branding, which the script reproduces.

### Porting a page from upstream

`scripts/pkc/pkcify-page.py <src/pages/*.html>` applies every transformation the
fork made by hand to its other tool pages: theme bootstrap script, brand and URL
rewrite, dropping BentoPDF artwork/handles, the PKC favicon, the
`<main class="pkc-shell">` wrapper, the lucide upload icon, and converting
upstream's redesigned `.faq-*` markup back to the fork's theme-aware inline
Tailwind. Run `npx prettier --write` afterwards. It is validated by round-tripping
`alternate-merge.html`: the output matches the hand-converted page except for
upstream's own later copy edits.

It does NOT fix where the page pins things. Upstream assumed a 64px navbar, so a
ported page with a sticky bar, a full-screen editor or an embedded viewer will sit
under the shared top pill. After building, run
`node scripts/pkc/audit-nav-overlap.mjs <page>` and apply the rule in the
2026-10-23 entry below.

### Office to PDF restored

The fork dropped the 22 Office to PDF tools in `70e0834` for one concrete
reason: the LibreOffice WASM payload is ~75 MB (`soffice.wasm.gz` +
`soffice.data.gz`) and Cloudflare caps a Worker site asset at 25 MiB, so the
deploy failed. That constraint no longer applies, because the fork has since
built a first-party WASM proxy Worker (`cloudflare/wasm-proxy-worker.js`,
`a6fa9f6`) for exactly this class of problem.

What changed to make it work:

- `cloudflare/wasm-proxy-worker.js` gains a `/libreoffice/*` route backed by a
  `LIBREOFFICE_SOURCE` binding, alongside the existing pymupdf/gs/cpdf routes.
  **This needs setting before the tools work in production:**
  `npx wrangler secret put LIBREOFFICE_SOURCE -c wasm-wrangler.toml`.
- `src/js/utils/libreoffice-loader.ts` reads `VITE_WASM_LIBREOFFICE_URL` and
  falls back to `public/libreoffice-wasm/` when it is unset, so a plain
  `npm run build` or a self-host still works the upstream way.
- A cross-origin URL cannot be handed to `new Worker()`, so when the payload is
  remote the three glue scripts are fetched and re-published as same-origin
  `blob:` URLs. `worker-src 'self' blob:` in the generated CSP already allows it.
- `public/sw.js` and `src/js/sw-register.ts` know about the proxied path, so the
  payload is cached for offline use after first use, and the proxy origin is
  trusted.
- The 75 MB blobs are **not** committed and never enter `dist/`.

Everything else was a reverse-apply of `70e0834` (`git apply -R`) for the
registration points: `tools.ts`, `pdf-tools.ts`, `main.ts`, `tools.html`,
`pdf-converter.html`, `vite.config.ts`, `generate-sitemap.mjs`,
`wasm-preloader.ts`, the workflow node registry, and the en locale. The 13 tool
pages were taken from `upstream/main` and run through `pkcify-page.py`. The
non-English locales stay deleted — that half of `70e0834` was a separate
decision and still stands.

Also fixed while here: `build:deploy` now exports `MSYS_NO_PATHCONV=1` and
`MSYS2_ARG_CONV_EXCL='*'`. Without them, Git Bash on Windows rewrites
`BASE_URL=/toolkits/pdf-tools` into `C:/Program Files/Git/toolkits/pdf-tools`
and every generated canonical URL and sitemap entry comes out mangled. The
newly re-enabled SEO audit is what surfaced this; it had been failing silently.

### Edit PDF Text, and the viewer engine swap underneath it

Upstream's headline feature for this window. Click a paragraph in a PDF and
rewrite it in place, with live reflow, font and style controls, and FreeText
annotations burned into the page content stream on export.

It does not work on `embedpdf-snippet`, so this also does the engine migration
upstream did across `e8f26c4`, `78cb827`, `8dc7509` and `6ac503e`:

- `vendor/embedpdf/embedpdf-snippet-2.9.1.tgz` is gone. In its place,
  `vendor/bentopdf-viewer/` and `vendor/bentopdf-pdfium/` (both at upstream's
  `8ff5002c6cd5` build) — one engine shared by the viewer and the text editor,
  instead of two WebAssembly instances.
- The viewer no longer ships its own `pdfium.wasm`, so `viteStaticCopy` and its
  target are gone from `vite.config.ts`. The engine is loaded through
  `EmbedPDF.init({ wasmUrl })`.
- `__ENGINE_VERSION__` (a hash of the vendored `editcore.js` + `editcore.wasm`)
  is defined at build time so bumping the tarball invalidates cached copies.
- New: `src/js/editcore/` (7 files), `edit-pdf-text-page.ts`,
  `edit-pdf-text-dock.ts`, `editor-fonts.ts`, the three `freetext-*` utils,
  `edit-pdf-text.css`, and the page. Registered in `tools.ts` (including popular
  tools), `main.ts`, `tools.html`, `pdf-editor.html`, `vite.config.ts`, and the
  en locale (114 strings, so the tool is fully internationalised).

Built assets stay well inside Cloudflare's 25 MiB per-asset cap — the largest is
`editcore.wasm` at 7.0 MB.

**One fix carried on top of upstream.** `src/js/editcore/engine-loader.js`
resolved the Node-side wasm path with `new URL(...).pathname`, which on Windows
yields `/D:/...`; Emscripten then resolved that against the current drive root
and looked for `D:\D:\...`. The leading slash is now stripped and the path
percent-decoded, so the editcore tests run on Windows. Worth re-checking after
any upstream bump of that file — it is an upstream bug, not a fork-local one.

### Branding sweep

Porting three tiers of upstream work reintroduced a lot of BentoPDF branding, so
this is now a repeatable script rather than a one-off:
`python scripts/pkc/debrand.py [--write]`. It reports by default and is
idempotent — a clean tree reports "0 files would change". **Run it after every
upstream port.**

What ships now, verified against a real `build:deploy` output:

- Zero `BentoPDF` / `Bento PDF` strings in any shipped HTML.
- Zero outbound links to `bentopdf.com`, `github.com/alam00000`, or upstream's
  Instagram/LinkedIn/X. The only `bentopdf` substring left in the built site is
  `github.com/prashantkg96/bentopdf-pkc` — this fork's own repo, linked from
  every page as the AGPL corresponding source.
- No BentoPDF artwork at all. Deleted `bentopdf-tools.png`, five `og-*.png`,
  `favicon.png/.svg/-no-bg.svg/-192x192.png/-512x512.png`, `apple-touch-icon.png`,
  `badge.svg`, `public/favicon.ico` and the two `docs/public/images` marks. The
  navbar/footer logo fallbacks and the docs logo now use `pkc-icon-192.png`.
  `public/images/` holds only the PKC icons plus the generic CCPA/GDPR/HIPAA badges.
- Removed the DigitalOcean referral badge from `index.html` — upstream's
  affiliate link, not ours.

Two things that were doing real damage, not just cosmetic:

- `scripts/generate-security-headers.mjs` had `DEFAULT_CORS_PROXY_ORIGIN`
  pointing at `bentopdf-cors-proxy.bentopdf.workers.dev`, which put a live
  `connect-src` grant for upstream's infrastructure into our shipped CSP and
  `public/_headers`. There is now **no** default; the directive omits it unless
  `VITE_CORS_PROXY_URL` is set.
- `src/js/main.ts` fetched the GitHub star count from
  `api.github.com/repos/alam00000/bentopdf` — upstream's repo. Retargeted.

Deliberately left alone:

- **`LICENSE`, `README.md`, `FORK-LOG.md`, `CLAUDE.md`.** AGPL-3.0 requires
  upstream's copyright and licence notices to survive, and these documents exist
  to say what this fork is a fork _of_. An early run rewrote README's credit into
  "a modified fork of PKC PDF Tools", which is both nonsense and a licence
  problem. None of them ship in the built site. They are in the script's
  `SKIP_PATHS` so this cannot happen again.
- **Load-bearing runtime keys**, protected in the script by name: the service
  worker purges old caches via `startsWith('bentopdf-')`, and `bentopdf-fonts`
  (IndexedDB) and `bentopdf:wasm-providers` (localStorage) hold user state.
  Renaming them is a silent data migration that orphans downloaded fonts and
  provider settings rather than moving them.
- **npm package names** — `@bentopdf/pymupdf-wasm`, `@bentopdf/gs-wasm`,
  `bentopdf-viewer`, `bentopdf-pdfium` — and the fork's own Worker/repo names.
  These are identifiers, not branding.

One near-miss worth remembering: the sweep renamed the noindex script path in
`entrypoint.sh` but the `Dockerfile.nonroot` `COPY` target was edited by hand to
a different name, which would have silently broken `ROBOTS_NOINDEX` in the
container. Both now say `pkc-pdf-tools-noindex.sh`. If you rename anything that
crosses a file boundary like this, grep both sides.

### PWA and offline mode

Checked rather than assumed, since this release adds ~30 pages and a new WASM
engine:

- **Offline manifest** — `generate-offline-manifest.mjs` walks the whole `dist`
  tree, so every new page is picked up with no per-tool registration. Verified in
  the built output: 734 URLs, including Edit PDF Text, Duplex Collate and all 13
  Office to PDF pages, plus `editcore.wasm`.
- **Existing offline-mode users** need no action. `src/js/offline-mode.ts`
  silently re-affirms the cache on page load from a cache-busted
  `offline-manifest.json?t=`, so a returning user picks up the new tools on their
  next visit.
- **`pwa-nav.ts` and `site.webmanifest`** are tool-agnostic (the nav trim collapses
  the pill to a single "PDF Tools" link regardless of tool count), so neither
  needed touching.
- **LibreOffice offline** — `public/sw.js` now caches the proxied
  `/libreoffice/` payload, and `sw-register.ts` sends the proxy origin in
  `SET_TRUSTED_CDN_HOSTS`, so Office to PDF works offline after first use.
- **`CACHE_VERSION` bumped v15 → v16.** This one is deliberate, not
  housekeeping: `findCachedFile()` previously matched on `pathname.endsWith()`,
  so a cache populated by v15 may hold an entry that matcher would have
  mis-served. Tightening the matcher stops _new_ bad matches but cannot un-cache
  old ones — only a version bump evicts them.

### Office to PDF is excluded from offline mode, by design

Office to PDF is the only tool family here that genuinely cannot work offline —
the LibreOffice payload is remote by necessity. Rather than let it look broken,
it is explicitly out of the offline story:

- `src/js/config/internet-required-tools.json` is the single source of truth,
  read by both `generate-offline-manifest.mjs` (build) and
  `src/js/utils/internet-required.ts` (runtime), so the precache and the notice
  cannot drift apart.
- The 13 per-tool JS chunks are dropped from the precache (~51 KB). The build
  **throws** if it does not exclude exactly 13, so a change in rollup's chunk
  naming fails loudly instead of silently re-caching them.
- The HTML shells stay cached on purpose: navigating there offline has to render
  a real page for the notice to appear on.
- The notice therefore lives in the shared bundle pulled in by `main.ts`, not in
  the per-tool chunk — that chunk is precisely the thing that is not cached.
- `libreoffice-loader-*.js` is **not** excluded. `pdf-workflow.html` statically
  imports and modulepreloads it, so dropping it would break the entire workflow
  page offline rather than just the Office nodes. It is 16 KB.
- `epub`/`mobi`/`fb2` to PDF look like the same family but run on PyMuPDF, which
  is precached and does work offline. A test asserts the list contains exactly
  the LibreOffice-backed tools and none of these.

### Browser verification (2026-09-04)

Ran against a real `build:deploy` output served at the deploy base path.

- **Edit PDF Text** — full round trip. The editcore WASM engine loaded, parsed a
  14-page PDF into 38 paragraph boxes with the embedded font detected, an inline
  edit reflowed live, Export produced a valid PDF, and re-importing that PDF
  showed the edited text still there with the font re-detected. Also confirms the
  Tier 1 pdf.js polyfill wrapper is live (`pdf.worker-*.js` is the wrapped one).
- **Word to PDF** — converted a .docx to a valid 1-page PDF 1.7. Tested against a
  cross-origin stand-in for the proxy route, which means the blob:-URL worker
  path in `libreoffice-loader.ts` is exercised, not just the same-origin path:
  all five payload files were fetched cross-origin and the conversion completed.
- **Duplex Collate** — 14-page input, auto-split at 7, correct preview summary,
  and the collated output re-parses as a valid 14-page PDF.
- **The offline notice** — appears on going offline, hides the drop zone and the
  (now misleading) "first load downloads our engine" hint, and reloads the page
  back to working state on reconnect.

**Correction to an earlier note in this log.** Getting Office to PDF working in
production needs **two** steps, not one. The deployed WASM proxy Worker is still
running the old code — its `/` health endpoint does not list a `libreoffice`
endpoint and `/libreoffice/*` 404s. So:

```sh
cd cloudflare
npx wrangler deploy -c wasm-wrangler.toml          # ship the /libreoffice/* route
npx wrangler secret put LIBREOFFICE_SOURCE -c wasm-wrangler.toml
```

Until both are done, the Office tools will fail at the payload fetch. Everything
on the client side is verified correct — it requests
`<proxy>/libreoffice/soffice.{wasm,data}.gz` and the three glue scripts.

### Office to PDF is deployed and live (2026-09-04)

**Done — no further action needed.** The Worker is deployed and Word to PDF was
verified converting against it end to end.

- **R2 bucket `pkc-pdf-tools-wasm`**, prefix `libreoffice/`, holding the 75 MB
  payload (`soffice.wasm.gz` 46.5 MB, `soffice.data.gz` 27.3 MB, plus the three
  glue scripts). The files were recovered from this repo's own history —
  `git cat-file -p 70e0834^:public/libreoffice-wasm/<file>` — so they are the
  exact build the loader expects, not a repack.
- **Bound to the Worker, not proxied through a public bucket URL.**
  `[[r2_buckets]] binding = "LIBREOFFICE_BUCKET"` in `wasm-wrangler.toml`. This
  keeps the bucket private (no `pub-*.r2.dev` endpoint to rate-limit or abuse),
  removes a network hop, and needs no DNS. `LIBREOFFICE_SOURCE` proxying is kept
  as a fallback for self-hosters, so no secret is required here at all.
- The `/` health endpoint now reports `libreofficeBackend: "r2-binding"`.

**Three bugs found and fixed by testing this properly rather than assuming:**

1. `bucket.get(key, { range })` was passed the whole `Request`; R2 wants
   `request.headers`. Range requests 500'd.
2. Every plain GET answered **206**. Passing an options object at all makes R2
   populate `object.range`, so the 206 branch fired without a Range request —
   a protocol violation. Now only ranged requests get 206.
3. **The important one.** CORS headers were baked into the cached response, and
   the cache key does not vary on `Origin`. Whichever origin warmed the cache
   had its `Access-Control-Allow-Origin` served to every other origin. Both
   `prashantkumarchandra.in` and its `www.` host are allowlisted, so this was a
   real production failure waiting to happen, not a theoretical one. Cached
   bodies are now stored CORS-free and `withCors()` applies the right header per
   request. Verified: apex, www and a third origin each get their own ACAO back
   from the same cached object.

Verification note: the allowlist briefly included `http://localhost:4173` so the
conversion could be driven from a local build. It was removed and redeployed
immediately; `localhost` is confirmed 403 again and both production origins 200.

### Offline marking on tool cards

Links to the 13 internet-required tools are dimmed and badged "Needs internet"
while the browser is offline, so the limitation shows before the click as well
as after it.

Implemented as a generated stylesheet keyed on `href` plus one `data-offline`
attribute on `<html>`, rather than by tagging elements. The homepage tool grid is
built dynamically by `main.ts` and other pages render their own cards, so
anything element-based would need a MutationObserver and would still miss late
renders; CSS applies to whatever exists whenever it appears. The links stay
clickable on purpose — reaching the page's full explanation beats a dead card.

Verified in-browser on `pdf-converter.html`: exactly 13 cards marked, the
image/text/data converters (jpg, png, webp, svg, heic, tiff, bmp, markdown, csv,
json) untouched, and everything clears on reconnect.

### Known stale tests (pre-existing, not caused by this sync)

- `src/tests/i18n.test.ts` — 8 failures. Asserts multi-language `getLanguageFromUrl`
  behaviour (`de`, `fr`, …) that the fork removed when it dropped non-English locales.
- `src/tests/pdf-tools.test.ts` — 1 failure. Expects 5 `simpleTools`; the fork has 4
  because Word→PDF was removed.

Both were verified pre-existing by running the suite on a clean `main` worktree.

**Both are now fixed.** Restoring Word to PDF brought `simpleTools` back to 5.
The `i18n.test.ts` cases were rewritten to assert what actually matters for an
English-only build: that the resolution order (URL path, stored preference,
navigator, build-time default) still holds and that anything outside the
supported set is rejected at each step. Suite is green: 866 passing, 0 failing,
up from 805 passing / 9 failing at the fork's previous state.

---

## 2026-10-23 — The sticky top pill no longer sits on any tool's controls

Since the shared top pill started sticking on 2026-09-11 (`bc6cefc`) it covers
the top of the viewport at every scroll depth: the pills down to 72px, then the
frosted band that fades out by 112px. Nothing checked what that landed on. An
audit of all 119 tool pages, each opened with a sample file and scrolled top to
bottom at desktop sizes, found three kinds of fault:

| Tool                                                 | What was under the header                                                                                                                                                                                                                                                     |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edit PDF Text                                        | Its whole toolbar: Export, Back, Open, Add a text box, Find, Add an image. The editor is `position: fixed; inset: 0`, so no scrolling could uncover it.                                                                                                                       |
| Bookmark                                             | The sticky Undo / Redo / Delete All / Reset / Back bar (`sticky top-0`), as soon as the page scrolled.                                                                                                                                                                        |
| Form Creator                                         | Upstream's offsets for its own 64px navbar (`top-4`, `top-16`, `top-[120px]`): the Properties heading and the page/grid toolbar. Its two toolbars also overlapped each other whenever the first wrapped onto two rows.                                                        |
| Edit PDF, Sign PDF, Add Stamps, Form Filler, Compare | The embedded viewer's own toolbar (Annotate, Shapes, Redact, zoom, the stamp and signature tools, page navigation) slid under the pill when the page was scrolled to the viewer. Scrolling back up does not rescue it: the wheel over a viewer scrolls the PDF, not the page. |

Markdown to PDF is the same case as the viewers: its editor and preview panes
scroll on their own, and their tops slid under the pill.

Also two overlays still under the pill (`z-[60]` page preview, `z-[100]`
password prompt), missed by `bc6cefc` because both are built in TypeScript.

**The rule, written beside `--pkc-nav-clear` in `src/css/styles.css`:**

1. Anything pinned starts at `--pkc-nav-clear` (the END of the band, 112px — the
   band blurs whatever sits between 72px and 112px). A pinned bar that content
   scrolls under takes `pkc-pinned-bar`, which frosts it in glass mode.
2. Full-screen overlays go above the header (z-index 4000).
3. An embedded viewer carries `data-pkc-workspace`, and `src/js/nav-yield.ts`
   moves the header out of its way: as the viewer's top rises into the band the
   pill rises with it, and it slides back once the viewer has scrolled away.
   This is sticky containment done by hand. It moves the pill's sticky `top` and
   translates the band, never transforms `.top-pills` (that would shrink the
   band to the pill's width).

Edit PDF Text keeps the site nav above it, like PDF Multi Tool, and hides the PKC
intro cards while open (they peeked out between the pill and the editor).
Form Creator's two toolbars now stick as one block.

**Checks.** `src/tests/nav-clearance.test.ts` is a static guard over every page
and script: no sticky offset that ignores `--pkc-nav-clear`, every full-screen
overlay on a z-index that is raised, and every viewer marked. It fails on the
old Bookmark page. `scripts/pkc/audit-nav-overlap.mjs` is the browser audit
itself; run it after porting any page from upstream (usage in its header). On
the live site before this change it reports all of the above; on this build it
reports nothing for any of the 119 tools at 1440x900, 1366x768, 1920x1080 or
390x844.

## 2026-10-23 — Light mode: Bookmark's panels, and white paper everywhere

`pkc-theme.css` remaps the dark-first Tailwind palette this app is written in
onto theme tokens, and `white` maps to the strong text colour so that
`text-white` headings turn dark in light mode. Upstream's light-palette classes
go through the same remap inside out:

- **Bookmark** was written in them (`bg-white` panels, `bg-gray-50/100`
  wells and buttons, `text-gray-700/800` text). In light mode its panels went
  dark brown with cream text, and a hard `body { color: #374151 }` in
  `bookmark.css` overrode the theme's text colour. The editor, its dialogs and
  its bookmark rows (built in `bookmark-pdf.ts`) now use the house classes:
  `bg-gray-800` panels, `bg-gray-700` inputs and buttons, `text-gray-200/300/400`.
  The dialog's style preview no longer falls back to black.
- **Paper.** Form Creator's blank page and PDF Multi Tool's thumbnail boxes are
  `bg-white` too, and went dark brown in light mode. They take `.pkc-paper`
  (styles.css), which is white in every theme. Form Creator's field labels drawn
  on that page use fixed greys for the same reason; in dark mode they had been
  pale grey on white.
- **Glass.** Surfaces are translucent in glass mode, so anything that sits over
  other content needs the frost: the Bookmark dialog (`.modal-content`) and its
  Import/Export menus (`.pkc-frost`, a new class for floating menus) let the
  page read straight through them.

`src/tests/theme-palette.test.ts` keeps it that way: no light-palette panel or
text classes in any tool page or script, and `bg-white` only on paper, toggle
knobs and resize handles. It fails on the old code.

## 2026-12-22: one description per page, for search results

Bing Webmaster Tools listed short descriptions here. The cause was two `<meta name="description">`
on 96 tool pages: a generated one ("★ Heic To Pdf online free - Heic to pdf PDFs easily ★") first,
then the real one. Each page keeps the real one, which says what the tool does and that files stay
on the device; the shared-link texts (og, twitter) say the same. The translated pages were affected
too: `generate-i18n-pages.mjs` translates only the first description it finds. Eight pages that had
only the generated kind got a real one. Wrong words fixed: the CBZ, FB2 and MOBI pages described
themselves as XPS converters, and Pages to PDF's title said WordPerfect.

The titles had the same fault: `main.ts` (simple mode) replaced every tool page's own `<title>` with
"PKC PDF Tools - PDF Tools" once the page loaded, and Google reads the loaded page. Each page now
keeps its own title. The home page's title and description now say what sets it apart: private, and
working offline (tested with the connection cut: after pressing Offline mode, the home page and the
tools open and merge a file). The 11 tool titles that say "online" keep it, because that is what people
search for. `src/tests/page-titles.test.ts` keeps it that way.

## 2026-12-29: no Google font, and pale colours readable in light mode

At Prashant's word ("Fix both"). Deployed 2026-12-29: merge `687f78e4`, version
`dd4970fc-3c6d-4832-bad1-cb92b0d2c96d` (before it `146f30b8`).

**The font.** The home page (`simple-index.html`) loaded Manrope and Space Grotesk from Google, so every visitor's
browser contacted Google, while the main site's privacy page says "Google Fonts is not used". It now links the main
site's own `/assets/shared/fonts.css`, from the same origin as the favicon and the nav. `vite-ignore` tells Vite the
file isn't in this repo. `sw.js` keeps it for offline use from the second visit, like the nav; the Offline mode button's
own list doesn't hold it, so a first visit cut off at once shows the system font. No other page here asked Google for a
font. The security header (`public/_headers`, and the generator that mirrors it) no longer allows Google's two font
hosts, which also covers the vendored viewer: its stylesheet has an `@import` of Open Sans from Google, which browsers
ignore because it sits after other rules. The tool pages never loaded Manrope; they keep the system font, as before.

**The colours.** Advanced Features Settings' green box had pale green text on grey-green in light mode, about 1:1, and
its status labels the same. The cause is that of the blue notes earlier today, in every other hue: text made for dark
panels, on cream. `pkc-theme.css` now darkens the pale greens, yellows, ambers, reds and purples in light mode only,
wherever they are: warnings, "valid" lines, red bins, the shortcuts note, the workflow's group names, link hovers.
Badges on a solid dark fill keep their pale text, and so do surfaces that stay dark.

- `.pkc-on-dark` is new, for a surface that is black in every theme: the page preview, the OCR log and the page numbers
  on thumbnails had dark brown text on black in light mode, because `white` is remapped there.
- Compare PDFs' list of changes is a dark panel at 60%, which over cream is mid grey under pale text. In light mode it
  is now solid. The FAQ list on PDF Multi Tool and PDF Workflow had the same fault and the same fix.

**After the laptop's look** (all 136 pages in light mode, none worse than live, 173 texts fixed), these too:

- Dialogs over a black backdrop came out grey in light glass mode, because their panel is see-through white. They are
  solid there now, in the plain light theme's colours.
- Buttons in a strong colour (Bookmark's Delete All and others) keep white text in light mode where dark brown was hard to
  read, at rest or under the mouse. The red bin turns a brighter red under the mouse, not near black.
- In both modes: buttons that turn grey under the mouse (Test in Advanced Features Settings and others) lost their label,
  since that grey is the muted text colour here; and the chosen option in Fix Page Size and Posterize had muted text on
  orange, near black now.

`src/tests/no-google-fonts.test.ts` and `src/tests/state-colour-contrast.test.ts` keep both; the second runs the theme's
rules against every class list in the app.

## 2026-12-29: the fonts for other scripts come from this site

At Prashant's word ("Serve fonts from my site"). Deployed 2026-12-29: merge `687f78e4`, version
`dd4970fc-3c6d-4832-bad1-cb92b0d2c96d` (before it `146f30b8`).

OCR on every run, Edit PDF Text each time it opened, and text boxes with letters outside Western European fetched a Noto
font from `rawcdn.githack.com` the first time that browser needed it, so an outside host that neither privacy page named
saw the visitor's address. The site now serves the same 27 files itself, from `fonts/noto/`.

- **Where they come from.** The build takes them once from the same two pinned commits of Google's `noto-fonts` and
  `noto-cjk` on GitHub (`scripts/fetch-script-fonts.mjs`), and stops unless each matches its SHA-256 in
  `scripts/script-fonts.sha256.json`. They are 67 MB, so they are not in git; a first build on a machine downloads them.
  The largest is 16 MB, under Cloudflare's 25 MB limit for a file.
- **Licence.** SIL Open Font License 1.1. The files are unchanged, and both licence texts ship beside them.
- **For visitors** nothing else changes: a browser fetches only the fonts a file or a language needs (Edit PDF Text always
  takes the Latin one), once, and keeps them as before. Offline mode now includes all but the four Chinese, Japanese and Korean fonts (4 MB more);
  those are 16 MB each and still need one use online first.
- **The service worker** (`sw.js`) used to drop a kept file when one of the same name came from elsewhere. PDF Editor's own
  fallback fonts share three names with these, so it now does that for LibreOffice files only, which it was written for.
- **The security header** no longer allows any outside host for fonts.

`VITE_OCR_FONT_BASE_URL` still points a self-hosted copy elsewhere. `src/tests/script-fonts.test.ts` keeps all this.

## 2026-12-29: Advanced Features Settings tells the truth

At Prashant's word ("Fix those too"). Deployed 2026-12-29: merge `687f78e4`, version
`dd4970fc-3c6d-4832-bad1-cb92b0d2c96d` (before it `146f30b8`).

- **An address of your own was "saved", then gone.** Upstream trusts a typed host until the page is left and drops it at the
  next load, on purpose: a stored address could have been planted, and code is loaded from it. Every tool is a page of its
  own, so such an address was never used at all. It can't be on this site: the security header loads engines only from here
  and from our own `bentopdf-wasm-proxy`. Remembering it would have broken the tools instead. So Save and Test now refuse
  anything else, say why, and save nothing. An address on those two servers is kept and used. The whole origin is compared
  now, not the host name alone: `http://`, another port, a password or a query passed before.
- **jsDelivr** was trusted too, and the page recommended its addresses for copying, though the header blocks it: one saved from
  there stayed and broke the tools that use it. It is refused now, a kept one is dropped, and the page offers the built-in
  address. The box at the top no longer says that any source will do. Without `VITE_WASM_*` set, jsDelivr still is the default.
- **"Not Configured" on modules that are ready.** The page's script set the right label, and the translation pass that runs
  after it wrote the first one back.

- Also: "Saved" is no longer said when the browser kept nothing, a failed Test no longer hides that a saved address is in use,
  a "not found" page no longer passes the Test, and Reset leaves the boxes empty, so that Save doesn't keep the defaults.

`src/tests/wasm-settings.test.ts` runs the page's own HTML and script; the translation pass after it is imitated.

**Checked on the laptop, 2026-12-29,** at `f6502666`, in Chrome, with the build served under the site's real name on that
machine only: OCR in English, Hindi and Japanese, Edit PDF Text, a Hindi text box in Edit PDF, all of it again offline
(OCR excepted), these settings, and the colours. Nothing went to GitHack or Google, and no text on the 136 pages reads
worse than live. One test looked for Unix line endings and failed on Windows; mended.

**On the live site after the deploy,** signed out: the same tools again, and a browser that held the old version moved to
this one at its first visit. With offline mode on, that browser needs about half a minute on the home page to fetch the new
fonts. With the connection cut, OCR reads English at once; Hindi OCR and Edit PDF Text need one use online first, as before.

## 2026-12-29: OCR says when a language can't be downloaded

At Prashant's word ("Fix the Hindi OCR fault"). Merged into `main` and **live since 2026-12-30, 08:20 IST**
(version `75fbc091-5f96-46ee-979f-0701fb5bdb4d`; the one before it was `dd4970fc-3c6d-4832-bad1-cb92b0d2c96d`).

- **What went wrong.** A language file that could not be downloaded left OCR waiting for ever, with "loading language
  traineddata" on the page and no message. Every language but a kept one did it, not Hindi alone. The fault is in
  tesseract.js 7: `createWorker()` only rejects when its core fails to load. For a failed language file, or one the engine
  refuses, its promise never settles; only `errorHandler` hears of it, and nobody passed one.
- **The fix** is in `createConfiguredTesseractWorker()` (`src/js/utils/tesseract-runtime.ts`), which all three users of OCR
  go through. It listens to `errorHandler`, stops the worker that failed, and throws an `OcrStartError` whose message can be
  shown as it is. tesseract.js never hands over a worker that failed to start, so the constructor is watched for that one call.
- **OCR PDF** shows "OCR Language Not Downloaded" and goes back to its options, with the file and the languages still chosen.
- **Compare** switches its OCR off, compares the pages without it and says so. It used to wait for ever as well.
- **Workflow** stops at the OCR step with the same message.

`src/tests/tesseract-start-failure.test.ts` uses the real library, so an update that stops calling `errorHandler` fails it.

**Checked on the laptop:** the live version still waited after 45 seconds. The new build gave the message in about 2 seconds
in Chrome, Firefox and WebKit, and left no worker behind. OCR read Hindi on the same page once the connection was back, and
offline after that one use.

**On the live site after the deploy,** signed out: Chrome, Firefox and WebKit give the message within about 2 seconds; in
Chrome, OCR reads Hindi on the same page once the connection is back. Compare and Workflow behave as above. OCR in English and
Hindi, Edit PDF Text, Merge and the settings page work. With the connection cut, a language used once still reads, one never
used gives the message, and with offline mode on Merge works and Compare, Workflow and Sign PDF open.

**Seen while checking, and older than this:** only `index.html` and `simple-index.html` load `sw-register.ts`, so a browser
that has only opened a tool's own page (from a search result, say) has no offline helper, and that page does not open without
a connection. Opening the home page once, and then the tool, is enough.

## 2026-12-30: offline copies from whichever page a visitor opens first

At Prashant's word ("sure"). Merged into `main` and **live since 2026-12-30, 14:56 IST**
(version `40965b95-67a2-4a91-9613-76986be12014`; the one before it was `75fbc091-5f96-46ee-979f-0701fb5bdb4d`).

- **What was wrong.** The gap noted in the entry above. The home page itself also needed a second visit before it opened offline.
- **Every page registers the service worker now:** `main.ts` imports `sw-register.ts`, and the two home pages lost their own
  script tags for it. `tools.html`, the one page without `main.ts`, has a tag of its own.
- **The first page is kept at once.** It loads before the worker is there, so the page hands over what it loaded (`KEEP_PAGE`
  in `sw.js`). The worker reads the browser's own copies (`force-cache`), so the server is asked for nothing twice, and it
  takes only this app's files and the site's shared menu.
- **No tool's page is ever reloaded.** `sw-register.ts` reloads the page when a new worker takes over. That is still so on the
  home page, but on a tool's page a file may be open.
- `CACHE_VERSION` stays at v17, so nobody's offline copy is thrown away.

**Unchanged:** a tool's page opens offline, but the tool works there only once it has been used online, or with offline mode on.
Merge says "Failed to load one or more PDF files" until then, on the live version too (`pdf.worker` comes with the first file).

**Checked on the laptop,** on this build under the real address: one visit and then no connection, on seven pages in Chrome and
on Merge in Firefox and WebKit. Files chosen before the worker arrived stayed, and merged. A browser with the live version took
the new worker at its next visit, with no reload. Also: arriving from the main site, two PDFs handed over from File tools, and
offline mode switched on after a tool was opened first. On the live site after the deploy, signed out: the same again but for
arriving from the main site, all 135 pages answer with this version, and OCR, Compare, Workflow, Edit PDF Text and Merge work.
