#!/usr/bin/env node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isHandle, isDid, resolveIdentity } from "../src/core/atproto.ts";
import { readBundleHeader } from "../src/core/bundle.ts";
import { checkCid, fileCid, IMPORT, parseCid, sha256, toHex } from "../src/core/cid.ts";
import { recordCid } from "../src/core/dagcbor.ts";
import {
  isHttpsUrl,
  JOB_COLLECTION,
  MANIFEST_SCHEMA,
  manifestProblems,
  REPO_COLLECTION,
  repoName,
  restoreCommand,
  toRepoRecord,
  type JobRecord,
  type Manifest,
} from "../src/core/manifest.ts";
import { kuboVersion, pinFile } from "./ipfs.ts";
import { cloneBare, gitEnv, PACKER, readSnapshot, writeBundle } from "./pack.ts";

const HELP = `ein-anchor: git repository to IPFS bundle to ATProto record

  ein-anchor convert <https-url> [options]   clone, pack, pin and write the record payloads
  ein-anchor check <directory>               recompute every hash in a convert output, offline

Convert options
  --out <dir>             output directory (default out/<name>)
  --mirror <https-url>    public mirror, written to mirrorUrl
  --repo <did-or-handle>  the ATProto account that will sign the records
  --created-at <iso>      createdAt for the records (default now)
  --default-branch-only   pack only the default branch, not every branch and tag
  --api <url>             Kubo RPC API (default http://127.0.0.1:5001)
  --no-pin                write the files without pinning them
  --allow-local           also accept file:// URLs, for tests

Nothing is signed or published to a PDS. No password or key is ever read.`;

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const say = (line: string) => process.stdout.write(line + "\n");

export function cleanUrl(text: string, allowLocal: boolean): string {
  if (allowLocal && text.startsWith("file:///")) return text;
  if (!isHttpsUrl(text)) throw new Error("Give a public https:// repository URL without a username or password.");
  const url = new URL(text);
  if (url.search || url.hash) throw new Error("Remove the ? or # part from the repository URL.");
  return url.href.replace(/\/+$/, "");
}

async function convert(args: string[]): Promise<number> {
  const { values: o, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      out: { type: "string" },
      mirror: { type: "string" },
      repo: { type: "string" },
      "created-at": { type: "string" },
      "default-branch-only": { type: "boolean", default: false },
      api: { type: "string", default: "http://127.0.0.1:5001" },
      "no-pin": { type: "boolean", default: false },
      "allow-local": { type: "boolean", default: false },
    },
  });
  if (positionals.length !== 1) throw new Error("Give one repository URL. Run ein-anchor --help for the options.");
  const allowLocal = o["allow-local"];
  const url = cleanUrl(positionals[0]!, allowLocal);
  const mirrorUrl = o.mirror ? cleanUrl(o.mirror, false) : null;
  const createdAt = o["created-at"] ?? new Date().toISOString();
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(createdAt) || Number.isNaN(Date.parse(createdAt))) {
    throw new Error("--created-at must look like 2026-01-31T12:00:00Z.");
  }
  if (o.repo && !isDid(o.repo) && !isHandle(o.repo)) throw new Error("--repo must be a DID or a handle.");

  // Look up the signer first, so a typo costs nothing.
  const id = o.repo ? await resolveIdentity(o.repo) : null;

  const name = repoName(url);
  const out = resolve(o.out ?? join("out", name));
  const env = gitEnv(allowLocal);
  const temp = mkdtempSync(join(tmpdir(), "ein-anchor-"));
  let manifest: Manifest;
  let manifestCid: string;
  try {
    const bare = join(temp, "repo.git");
    say(`Cloning    ${url}`);
    cloneBare(url, bare, env);
    const snap = readSnapshot(bare, env, o["default-branch-only"]);
    mkdirSync(out, { recursive: true });
    const bundleFile = join(out, `${name}.bundle`);
    const objectCount = await writeBundle(bare, snap, bundleFile, env);
    const bytes = new Uint8Array(readFileSync(bundleFile));
    const cid = (await fileCid(bytes)).text;
    manifest = {
      schema: MANIFEST_SCHEMA,
      name,
      repoUrl: url,
      mirrorUrl,
      defaultBranch: snap.defaultBranch,
      headCommit: snap.headCommit,
      headTree: snap.headTree,
      objectFormat: snap.objectFormat,
      objectCount,
      refs: snap.refs,
      submodules: snap.submodules,
      bundle: {
        file: `${name}.bundle`,
        cid,
        sha256: toHex(await sha256(bytes)),
        size: bytes.length,
        packer: PACKER,
        import: IMPORT,
      },
      restore: restoreCommand(name, snap.defaultBranch, cid),
    };
    const manifestText = json(manifest);
    writeFileSync(join(out, "manifest.json"), manifestText);
    manifestCid = (await fileCid(new TextEncoder().encode(manifestText))).text;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }

  say(`HEAD       ${manifest.headCommit} on ${manifest.defaultBranch}`);
  say(`Tree       ${manifest.headTree}`);
  say(`Bundle     ${manifest.bundle.size} bytes, ${manifest.objectCount} objects, ${manifest.refs.length} refs`);
  say(`SHA-256    ${manifest.bundle.sha256}`);
  say(`Bundle CID ${manifest.bundle.cid}`);
  say(`Manifest   ${manifestCid}`);
  if (manifest.submodules.length) {
    say(`Submodules ${manifest.submodules.length} listed in the manifest. Their contents are not in the bundle.`);
  }

  // Records. The bundle CID is the record key, so the same bundle always gets the same address.
  const record = toRepoRecord(manifest, createdAt);
  const rkey = manifest.bundle.cid;
  let pdsNote = "Not addressed: add --repo <did-or-handle> to fill in the account that signs.";
  rmSync(join(out, "create-job.json"), { force: true });
  if (id) {
    writeFileSync(join(out, "create-record.json"), json({ repo: id.did, collection: REPO_COLLECTION, rkey, record }));
    const job: JobRecord = {
      $type: JOB_COLLECTION,
      repo: { uri: `at://${id.did}/${REPO_COLLECTION}/${rkey}`, cid: (await recordCid(record)).text },
      manifestCid,
      bundleCid: manifest.bundle.cid,
      headCommit: manifest.headCommit,
      createdAt,
    };
    writeFileSync(
      join(out, "create-job.json"),
      json({ repo: id.did, collection: JOB_COLLECTION, rkey: manifestCid, record: job }),
    );
    pdsNote = `Unsigned payloads for ${id.did}. Post them to ${id.pds}/xrpc/com.atproto.repo.createRecord`;
  } else {
    writeFileSync(join(out, "create-record.json"), json({ collection: REPO_COLLECTION, rkey, record }));
  }
  say(`Record     ${pdsNote}`);

  let kubo: string | null = null;
  let pinError = "";
  if (!o["no-pin"]) {
    const api = o.api.replace(/\/+$/, "");
    try {
      kubo = await kuboVersion(api);
      await pinFile(api, join(out, manifest.bundle.file), manifest.bundle.cid);
      await pinFile(api, join(out, "manifest.json"), manifestCid);
    } catch (e) {
      pinError = kubo
        ? (e as Error).message
        : `No IPFS node answered at ${api}. Start one with "ipfs daemon", or pass --no-pin.`;
    }
  }
  const pinned = kubo !== null && !pinError;
  writeFileSync(
    join(out, "pin.json"),
    json({ manifestCid, bundleCid: manifest.bundle.cid, pinned, kubo: pinned ? kubo : null }),
  );
  say(`Pinned     ${pinned ? `yes, by Kubo ${kubo}` : "no"}`);
  say(`Files      ${out}`);
  say(`Restore    ${manifest.restore}`);
  if (pinError) {
    process.stderr.write(`\nNot pinned. ${pinError}\nThe files are complete and can be pinned later.\n`);
    return 2;
  }
  return 0;
}

async function check(dir: string | undefined): Promise<number> {
  if (!dir) throw new Error("Give the directory that convert wrote.");
  const manifestBytes = new Uint8Array(readFileSync(join(dir, "manifest.json")));
  const m = JSON.parse(new TextDecoder().decode(manifestBytes)) as Manifest;
  const problems = manifestProblems(m);
  if (problems.length) throw new Error(`manifest.json is not valid:\n  ${problems.join("\n  ")}`);
  const bundle = new Uint8Array(readFileSync(join(dir, m.bundle.file)));
  const result = await checkCid(parseCid(m.bundle.cid), bundle);
  const header = readBundleHeader(bundle);
  const rows: [string, boolean][] = [
    [`Bundle SHA-256 ${m.bundle.sha256}`, result.sha256 === m.bundle.sha256],
    [`Bundle CID ${m.bundle.cid}`, result.ok],
    [`Bundle size ${m.bundle.size}`, bundle.length === m.bundle.size],
    [`Bundle HEAD ${m.headCommit}`, header?.head === m.headCommit],
    ["Restore command matches the fields", m.restore === restoreCommand(m.name, m.defaultBranch, m.bundle.cid)],
    [
      `Branch ${m.defaultBranch} in the bundle points at HEAD`,
      !!header?.refs.some((r) => r.name === `refs/heads/${m.defaultBranch}` && r.oid === m.headCommit),
    ],
  ];
  for (const [label, ok] of rows) say(`${ok ? "pass" : "FAIL"}  ${label}`);
  say(`Manifest CID ${(await fileCid(manifestBytes)).text}`);
  return rows.every((r) => r[1]) ? 0 : 1;
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === "convert") process.exitCode = await convert(rest);
  else if (command === "check") process.exitCode = await check(rest[0]);
  else {
    say(HELP);
    process.exitCode = command && command !== "--help" && command !== "help" ? 1 : 0;
  }
} catch (e) {
  process.stderr.write(`ein-anchor: ${(e as Error).message}\n`);
  process.exitCode = 1;
}
