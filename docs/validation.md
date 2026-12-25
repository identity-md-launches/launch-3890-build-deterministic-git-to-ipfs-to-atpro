# Validation

Run on 2026-12-25 on Linux arm64 with Node 24.21.0, git 2.43.0 and Kubo 0.39.0. This is the builder's own report.

## Results

| Check | Command | Result |
| --- | --- | --- |
| Typecheck and production build | `npm run build` | Pass |
| Core and CLI tests | `npm test` | 13 of 13 pass |
| Round trip | `npm run test:roundtrip` | All assertions pass, [log](../test/results/roundtrip.log) |
| Browser checks, Chromium and WebKit | `npm run test:browser -- --live` | All pass, [log](../test/results/browser.log) |
| Design probe taste@1 on `dist/` | `taste.mjs` | 16 of 16 pass |
| axe-core, five page states, both engines | part of the browser run | No violations |

### Round trip

`ein`, `eintile_planes` and the GitHub repository `identity-md-launches/launch-55-build-independently-review-linear` were each cloned and converted twice, with byte-identical bundles, manifests and records. One Kubo node pinned the result. A second, empty node whose only peer was the first ran the manifest's own `ipfs cat ... && git clone ...` command. `git rev-parse HEAD`, `HEAD^{tree}` and every branch and tag equal an ordinary clone from the source, and `git fsck --full --strict` is clean.

The local CID code also matches Kubo for a 46 MB file with a two-level DAG.

### Browser

The mocked cases replay gateway, PDS and directory answers built from the real sample files, served from a subpath: both record types, a changed clone command, wrong bytes, missing gateways, handles with and without records, a file from disk, input errors, deep links and the back button. No sideways scroll at 320, 390, 600, 768 or 1440 wide.

The live cases use real services:

- A well-known public CID returned matching bytes from `4everland.io` and `gateway.pinata.cloud`.
- `house.ein.place` resolved and its PDS answered. It has no `place.ein.repo` records.
- The `ein` sample gives "Partly checked", because no public gateway holds it.

## Not proven

- **Public gateways have not served these bundles.** The temporary node could not be reached from outside, and `ipfs.io` and `dweb.link` rate-limited this machine (429). The "Verified" verdict was seen only with mocked gateways.
- **No real `place.ein.repo` record was read.** None was found on `pds.ein.place` or through the public relay, and signing one needs the account owner. Record CIDs were checked against a real `place.ein.release` record.
- Not done: screen reader session, native 200% zoom, physical devices, forced-colors view.
- The WebKit run used Playwright's Linux build, not Safari.
- Byte identity was tested on one machine, with the source packed in two different ways. It was not repeated on a second operating system.

## Better Interface review

Scope: the whole page, in its home, working, verified, partial, failed, unavailable, account list and input error states.

| Domain | Coverage |
| --- | --- |
| Accessibility | Checked: names, focus on error, keyboard submit, live status, axe-core. Gaps are listed above |
| Layout | Checked at five widths in both engines. Right-to-left not reviewed, the page is English only |
| Writing | Checked in source and on screen |
| Typography | Checked on screenshots |
| Colors | Checked: 18 token pairs measured in Chromium, lowest text pair 6.33, control border 3.62 |
| UI | Checked: states and reduced motion. Dark theme and dialogs do not apply |

Findings, all fixed and rechecked:

| Severity | Where | Problem | Fix |
| --- | --- | --- | --- |
| High | `src/site/verify.ts:378` | A record without a receipt asked one gateway, then reported "1 of 2" | Asks for the bundle from two gateways |
| Medium | `src/site/verify.ts:335` | A CID that is not a repository said "Do not clone this" | Says what the CID is missing and what to paste |
| Medium | `src/site/App.tsx:287` | The header link cleared the address field | Section links no longer count as input |
| Medium | `src/site/App.tsx:157` | After a wrong file, no way to choose another | The file button stays until the hash matches |
| Medium | `src/core/atproto.ts:40` | A slow directory was reported as a misspelled handle | Retries, adds a third source, and names the cause |
| Medium | `src/site/styles.css:92` | Code ligatures changed how `://` and `--` look | Ligatures off in code |
| Low | `src/site/styles.css:93` | Tabular figures spread out punctuation | Removed |
| Low | `src/site/styles.css:149` | Focus ring appeared after a mouse click | Uses `:focus-visible` |

Completion: complete for the stated scope, with the limits above.
