# Validation

First run on 2026-12-25 on Linux arm64 with Node 24.21.0, git 2.43.0 and Kubo 0.39.0. The two revisions below were checked on Linux x86_64 with Node 24.21.0 and git 2.43.0, without Kubo. The second one also ran WebKit. This is the builder's own report.

## Results

| Check | Command | Result |
| --- | --- | --- |
| Typecheck and production build | `npm run build` | Pass, second revision |
| Core, CLI and verification-flow tests | `npm test` | 27 of 27 pass, second revision |
| Round trip | `npm run test:roundtrip` | All assertions pass in the first run, [log](../test/results/roundtrip.log). Not rerun: Kubo could not be downloaded on the revision machine, and the converter did not change |
| Browser checks, Chromium and WebKit | `npm run test:browser` | 42 of 42 pass (21 in each engine), second revision, [log](../test/results/browser.log). `--live` passed in the first run and was not rerun |
| Design probe taste@1 on `dist/` | `taste.mjs` | 16 of 16 pass, second revision. The 390 screenshot shows the heading, field, Verify button and samples on the first screen |
| axe-core, five page states | part of the browser run | No violations, both engines, second revision |

### Round trip

`ein`, `eintile_planes` and the GitHub repository `identity-md-launches/launch-55-build-independently-review-linear` were each cloned and converted twice, with byte-identical bundles, manifests and records. One Kubo node pinned the result. A second, empty node whose only peer was the first ran the manifest's own `ipfs cat ... && git clone ...` command. `git rev-parse HEAD`, `HEAD^{tree}` and every branch and tag equal an ordinary clone from the source, and `git fsck --full --strict` is clean.

The local CID code also matches Kubo for a 46 MB file with a two-level DAG.

### Browser

The mocked cases replay gateway, PDS and directory answers built from the real sample files, served from a subpath: both record types, a changed clone command, wrong bytes, missing gateways, handles with and without records, a file from disk, input errors, deep links and the back button. No sideways scroll at 320, 390, 600, 768 or 1440 wide.

The live cases use real services:

- A well-known public CID returned matching bytes from `4everland.io` and `gateway.pinata.cloud`.
- `house.ein.place` resolved and its PDS answered. It has no `place.ein.repo` records.
- The `ein` sample gives "Partly checked", because no public gateway holds it.

## Revision: reviewer findings

Each high finding was first reproduced against the previous code by running the new tests with the old files restored (`git stash`); every one failed there and passes now. The tests are `test/verify.test.ts` (the browser flow in Node, with `fetch` replaced by replies built from the committed samples) and two new cases in `test/cli.test.ts`.

| Finding | Where | Fix |
| --- | --- | --- |
| One gateway counted twice | `src/site/verify.ts:144` | Each line is parsed as a URL and kept once per origin. Capitals, default ports and trailing slashes collapse |
| Record verified without a manifest | `src/site/verify.ts:596` | A record needs a resolved manifest and a passing "Record and manifest" check for "Verified". Otherwise "Partly checked", with the reason and the bundle results kept |
| Receipt for another bundle passed | `src/site/verify.ts:505`, `src/core/manifest.ts:170` | One receipt check for both entry points: valid fields, CID recomputed, exact record, same `bundleCid` and `headCommit` as the record, then as the manifest |
| Clone command could check out another commit | `src/site/verify.ts:378`, `src/site/App.tsx:124`, `cli/ein-anchor.ts:206` | The command passes, and is offered, only when `refs/heads/<defaultBranch>` in the bundle points at the published commit |
| Tab in a submodule path | `cli/pack.ts:100` | Split at the first tab only |
| Stopped receipts said "two gateways already matched" | `src/site/verify.ts:270`, `:344` | The caller passes the reason |
| 255-character branch cap | `src/core/manifest.ts:69`, `lexicons/place.ein.repo.json` | Cap removed. Git's ref syntax checks stay |
| Sample list unmounted, focus lost | `src/site/App.tsx:311`, `src/site/styles.css:96` | The list stays. A keyboard press moves focus to the result heading, which keeps it and shows the focus ring |
| Slogan heading, clipped placeholder | `src/site/App.tsx:338` | "Verify a Git repository", "Check the bundle hash and get a clone command.", placeholder `bafkrei… or at://…` |
| Publishing command not valid shell | `src/site/App.tsx:12`, `:423` | Uses `"$REPO_URL"` and `"$ATPROTO_HANDLE"`, with a line saying what to set. The browser test runs `bash -n` on the copied text |

## Second revision: reviewer findings

All three were reproduced first. The Node and browser tests for the first two fail on the previous code and pass now.

| Finding | Where | Fix |
| --- | --- | --- |
| Two gateways that redirect to one server counted twice | `src/site/verify.ts:161`, `src/site/App.tsx:72` | The final response URL is kept. Early stopping and the verdict count different answering servers, and the receipt, on the page and in the download, names the server that answered. A `<cid>.ipfs.host` subdomain counts as `host` |
| The right bundle file could not clear a failed clone check | `src/site/verify.ts:378` | The branch is read again from each file. Only a published command whose text differs stays failed. The size from a wrong file is no longer kept either |
| Wrong condition for byte identity in the publishing guide | `src/site/App.tsx:425` | Names the HEAD, branch and tag references, and Git objects. A CLI test renames a branch and checks that the CID changes |

The redirect case runs real listeners on 127.0.0.1 that answer 302, at 390 × 844. The file case selects `ein.bundle` and then the genuine 5,709,026-byte `eintile_planes.bundle`, converted again from Tangled with SHA-256 `0e46481c…c92e79`. The Better Interface recheck covered only the changed text and source rows, on the 390 WebKit screenshot: no sideways scroll and no new findings. The axe-core scan covers its five standard states, not the redirected rows.

Counting by origin cannot detect one operator behind two host names.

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
| High | `src/site/verify.ts:446` | A record without a receipt asked one gateway, then reported "1 of 2" | Asks for the bundle from two gateways |
| Medium | `src/site/verify.ts:403` | A CID that is not a repository said "Do not clone this" | Says what the CID is missing and what to paste |
| Medium | `src/site/App.tsx:291` | The header link cleared the address field | Section links no longer count as input |
| Medium | `src/site/App.tsx:160` | After a wrong file, no way to choose another | The file button stays until the hash matches |
| Medium | `src/core/atproto.ts:40` | A slow directory was reported as a misspelled handle | Retries, adds a third source, and names the cause |
| Medium | `src/site/styles.css:92` | Code ligatures changed how `://` and `--` look | Ligatures off in code |
| Low | `src/site/styles.css:93` | Tabular figures spread out punctuation | Removed |
| Low | `src/site/styles.css:149` | Focus ring appeared after a mouse click | Uses `:focus-visible` |

Completion: complete for the stated scope, with the limits above.
