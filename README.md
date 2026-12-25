# Ein Anchor

Publishes any public Tangled or GitHub repository as a git bundle on IPFS, anchors it with an ATProto record, and lets anyone check it in a browser. There is no server and no private key anywhere in this repository.

- `cli/` converts a repository: clone, pack, pin, write the manifest and the unsigned records.
- `dist/` is the finished verifier page. Any static host or IPFS gateway can serve it.
- `src/core/` holds the CID, record and manifest code that both of them use.

Status: staging. The samples are not pinned to a public IPFS node, and no `place.ein.repo` record has been signed. See [Limits](#limits).

## Install, preview and rebuild the site

Needs Node 22.18 or newer.

```sh
npm ci
npm run dev        # work on the source
npm run build      # typecheck, then write dist/
npm run preview    # serve the finished dist/
```

Asset URLs are relative, so `dist/` also works under a gateway path or an ENS name. The page needs https or localhost, because browsers only offer SHA-256 there.

## Convert a repository

Needs git and a running [Kubo](https://docs.ipfs.tech/install/) node (`ipfs daemon`). The only runtime dependency is `fflate`. `npm ci --omit=dev` installs just that.

```sh
node cli/ein-anchor.ts convert https://tangled.org/ff-faefirehousein.tngl.sh/ein --repo <your-did-or-handle>
```

It writes to `out/<name>/`:

| File | Contents |
| --- | --- |
| `<name>.bundle` | Every branch and tag, as one git bundle |
| `manifest.json` | URL, branch, HEAD, tree, refs, CIDv1, SHA-256, submodules, exact restore command |
| `create-record.json` | Body for `com.atproto.repo.createRecord`, collection `place.ein.repo` |
| `create-job.json` | The same for `place.ein.job`, the receipt that links the record to the manifest |
| `pin.json` | Both CIDs, and whether they were pinned |

Options: `--mirror <url>`, `--created-at <iso>`, `--default-branch-only`, `--no-pin`, `--api <url>`, `--out <dir>`. The exit code is 2 when the files are complete but pinning failed.

Check an output folder offline with `node cli/ein-anchor.ts check out/ein`.

Without `--repo`, `create-record.json` has no `repo` field and no receipt is written, because the signing account is unknown.

### Sign and post

Post `create-record.json` first, then `create-job.json`, to the PDS that hosts your account. The converter prints that address. You supply the session token yourself:

```sh
curl -X POST "https://<your-pds>/xrpc/com.atproto.repo.createRecord" \
  -H "Authorization: Bearer $ACCESS_JWT" -H "Content-Type: application/json" \
  --data @out/ein/create-record.json
```

The PDS must answer with the CID in `create-job.json` under `record.repo.cid`. If it differs, do not post the receipt.

### Keep it available

A gateway can only serve content that a reachable node holds. Keep your node online, or pin both CIDs from `pin.json` at a second provider, for example with `ipfs pin remote add`.

## Why the bytes are the same every time

`git bundle create` reuses the server's deltas and the system zlib, so its output varies. `cli/pack.ts` writes the pack itself: objects sorted by id, no deltas, a pinned pure JavaScript compressor, HEAD first and the other refs sorted. The output does not depend on the git version, system zlib or processor, so the same refs and objects should give the same CID anywhere. This was tested on one machine. The cost is size: `eintile_planes` packs to 5.7 MB.

`createdAt` is only in the records, never in the manifest. Pass `--created-at` to reproduce a record exactly.

The CID uses Kubo's `ipfs add --cid-version=1` layout. The converter computes it locally and stops if the node returns a different one.

## Records

`lexicons/place.ein.repo.json` has the eight fields from the brief. `mirrorUrl` is optional and left out when there is no mirror. No published lexicon was found for either name, so `lexicons/place.ein.job.json` is this project's proposal: `repo` (a strong reference), `manifestCid`, `bundleCid`, `headCommit`, `createdAt`. The bundle CID is the record key for the first, and the manifest CID for the second.

## What the page checks

Paste a manifest CID, bundle CID, handle, DID, or the `at://` address of either record. The page:

1. reads the record from the account's PDS with `getRecord` and recomputes its CID;
2. checks the `place.ein.job` receipt the same way whether it was pasted or found beside the record: every field well formed, its content rebuilds to its CID, it points at this exact record, and its `bundleCid` and `headCommit` equal the record's and the manifest's;
3. asks every listed gateway for the manifest, and needs matching bytes from two different gateways. Gateways are compared by origin, so `https://IPFS.io:443` and `https://ipfs.io` are one gateway. The origin that answers after redirects is the one that counts, so two gateways that redirect to one server are one match, and the receipt names that server. A gateway that moves each CID to its own `<cid>.ipfs.` subdomain is still one gateway;
4. downloads the bundle, then recomputes its SHA-256 and CID and reads its HEAD;
5. rebuilds the clone command from the checked fields, and offers it only when the bundle's `refs/heads/<defaultBranch>` points at the published commit, because that branch is what `git clone --branch` checks out. A published command that differs is never offered for copying.

"Verified" needs all of that. "Partly checked" means nothing failed, but a gateway, the bundle or a link is missing. A record with no valid receipt is at most "Partly checked", because its manifest was never read. The three samples ship a copy of their manifest with the page, and two ship the bundle. A copy is hashed like any other source, but does not count as a gateway.

## Tests

```sh
npm test                                          # core, CLI and the verification flow, offline
KUBO=/path/to/ipfs npm run test:roundtrip         # real repositories, two real IPFS nodes
PLAYWRIGHT=/path/to/playwright/index.mjs npm run test:browser
```

`npm run test:roundtrip -- --samples` also refreshes the samples. The last results are in `test/results/`, and [docs/validation.md](docs/validation.md) explains them.

## Limits

- The samples were pinned only to a temporary node during the test. Until someone pins them, the page reports "Partly checked".
- A record's signature is not verified. The page trusts the account's PDS over https for who wrote it.
- Reading HEAD from a bundle does not inspect its objects. `git clone` does that.
- Submodules are listed with their pinned commits, but their contents are not in the bundle. Convert each one separately. Git LFS files stay as pointers.
- The CLI holds the finished bundle in memory. The page downloads up to 32 MB by itself and asks before larger ones.
- `ipfs.io` and `dweb.link` have the same operator. For independent answers, change the gateway list.

The fonts, Schibsted Grotesk and JetBrains Mono, are under the SIL Open Font License. The texts are in `public/licenses/`.
