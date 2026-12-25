// Round-trip proof. Needs network, git and Kubo.
//   KUBO=/path/to/ipfs node test/roundtrip.ts [--samples] [--skip-gateways]
// Two throwaway Kubo nodes run. The publisher pins. The reader starts empty and its only peer is the
// publisher, so a clone can only come from content fetched by CID. --samples refreshes public/samples.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Manifest } from "../src/core/manifest.ts";
import { DEFAULT_GATEWAYS } from "../src/site/verify.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const kubo = process.env.KUBO ?? "ipfs";
const REPOS = [
  "https://tangled.org/ff-faefirehousein.tngl.sh/ein",
  "https://tangled.org/ff-faefirehousein.tngl.sh/eintile_planes",
  "https://github.com/identity-md-launches/launch-55-build-independently-review-linear",
];
const SIGNER = "ff-faefirehousein.tngl.sh";
const CREATED_AT = "2026-12-25T00:00:00Z";
const temp = mkdtempSync(join(tmpdir(), "ein-roundtrip-"));
const lines: string[] = [];
const say = (s = "") => {
  lines.push(s);
  console.log(s);
};
let failures = 0;
const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const gitEnv = { PATH: process.env.PATH, HOME: temp, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };

function run(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): string {
  const r = spawnSync(cmd, args, { cwd: opts.cwd, env: opts.env ?? gitEnv, encoding: "utf8", maxBuffer: 1 << 28, timeout: 120_000 });
  if (r.status !== 0) throw new Error(`${cmd.split("/").pop()} ${args[0]} exited ${r.status}: ${(r.stderr || String(r.error ?? "")).trim()}`);
  return r.stdout.trim();
}
function runAsync(cmd: string, args: string[]): Promise<string> {
  return new Promise((ok, no) => {
    const c = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env: process.env });
    let out = "";
    let err = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    c.on("error", no);
    c.on("close", (code) => (code === 0 ? ok(out) : no(new Error(err || `exit ${code}`))));
  });
}
const freePort = () =>
  new Promise<number>((ok) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => ok(port));
    });
  });

interface Node { env: NodeJS.ProcessEnv; api: string; swarm: number; child: ChildProcess; ipfs: (...a: string[]) => string }
async function startNode(name: string, isolated: boolean): Promise<Node> {
  const env = { ...gitEnv, PATH: `${join(temp, "bin")}:${process.env.PATH}`, IPFS_PATH: join(temp, name) };
  const ipfs = (...a: string[]) => run("ipfs", a, { env });
  ipfs("init", "--empty-repo");
  const [api, gw, swarm] = [await freePort(), await freePort(), await freePort()];
  ipfs("config", "Addresses.API", `/ip4/127.0.0.1/tcp/${api}`);
  ipfs("config", "Addresses.Gateway", `/ip4/127.0.0.1/tcp/${gw}`);
  ipfs("config", "--json", "Addresses.Swarm", JSON.stringify(isolated ? [`/ip4/127.0.0.1/tcp/${swarm}`] : [`/ip4/0.0.0.0/tcp/${swarm}`, `/ip4/0.0.0.0/udp/${swarm}/quic-v1`]));
  if (isolated) {
    ipfs("bootstrap", "rm", "--all");
    ipfs("config", "Routing.Type", "none");
    ipfs("config", "--json", "Discovery.MDNS.Enabled", "false");
  }
  const child = spawn("ipfs", ["daemon"], { env, stdio: "ignore" });
  for (let i = 0; i < 80; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const up = await fetch(`http://127.0.0.1:${api}/api/v0/id`, { method: "POST" }).then((r) => r.ok, () => false);
    if (up) return { env, api: `http://127.0.0.1:${api}`, swarm, child, ipfs };
  }
  throw new Error(`${name} did not start`);
}

const results: unknown[] = [];
const nodes: Node[] = [];
try {
  mkdirSync(join(temp, "bin"));
  symlinkSync(kubo.includes("/") ? resolve(kubo) : run("which", [kubo]), join(temp, "bin", "ipfs"));
  const [publisher, reader] = await Promise.all([startNode("publisher", false), startNode("reader", true)]);
  nodes.push(publisher, reader);
  const peer = JSON.parse(publisher.ipfs("id")).ID;
  reader.ipfs("swarm", "connect", `/ip4/127.0.0.1/tcp/${publisher.swarm}/p2p/${peer}`);

  say("Round trip: public repository -> bundle -> IPFS -> git clone");
  say(`date  ${new Date().toISOString()}`);
  say(`node  ${process.version}   ${run("git", ["--version"])}   ${publisher.ipfs("version")}`);
  say(`reader peers: ${reader.ipfs("swarm", "peers").split("\n").length} (the publisher only)`);

  // Independent work per repository runs in parallel.
  const prepared = await Promise.all(
    REPOS.map(async (url, i) => {
      const [a, b] = [join(temp, `a${i}`), join(temp, `b${i}`)];
      const cli = (out: string, extra: string[]) =>
        runAsync(process.execPath, [join(root, "cli/ein-anchor.ts"), "convert", url, "--out", out, "--repo", SIGNER, "--created-at", CREATED_AT, ...extra]);
      const upstream = join(temp, `upstream${i}`);
      const [log] = await Promise.all([
        cli(a, ["--api", publisher.api]),
        cli(b, ["--no-pin"]),
        runAsync("git", ["clone", "--quiet", url, upstream]),
      ]);
      const remote = await runAsync("git", ["ls-remote", "--quiet", url]);
      return { url, a, b, upstream, log, remote };
    }),
  );

  const samples: unknown[] = [];
  for (const [i, p] of prepared.entries()) {
    const m = JSON.parse(readFileSync(join(p.a, "manifest.json"), "utf8")) as Manifest;
    const pin = JSON.parse(readFileSync(join(p.a, "pin.json"), "utf8"));
    say();
    say(`== ${p.url}`);
    for (const l of p.log.trim().split("\n")) if (!l.startsWith("Files")) say(`   ${l}`);
    const checks: { name: string; ok: boolean }[] = [];
    const expect = (name: string, ok: boolean) => {
      checks.push({ name, ok });
      if (!ok) failures++;
      say(`   ${ok ? "PASS" : "FAIL"}  ${name}`);
    };
    for (const f of [m.bundle.file, "manifest.json", "create-record.json", "create-job.json"]) {
      expect(`a second clone and convert gives identical ${f}`, sha(join(p.a, f)) === sha(join(p.b, f)));
    }
    const local = reader.ipfs("refs", "local").split("\n");
    expect("the reader node does not hold the CIDs beforehand", !local.includes(m.bundle.cid) && !local.includes(pin.manifestCid));
    const work = join(temp, `restore${i}`);
    mkdirSync(work);
    run("sh", ["-c", `ipfs cat ${pin.manifestCid} > manifest.json`], { cwd: work, env: reader.env });
    expect("ipfs cat <manifest CID> returns the manifest", sha(join(work, "manifest.json")) === sha(join(p.a, "manifest.json")));
    const { restore } = JSON.parse(readFileSync(join(work, "manifest.json"), "utf8")) as Manifest;
    say(`   $ ${restore}`);
    run("sh", ["-c", restore], { cwd: work, env: reader.env });
    expect("restored bundle SHA-256 equals the manifest", sha(join(work, m.bundle.file)) === m.bundle.sha256);
    const clone = join(work, m.name);
    const rev = (dir: string, what: string) => run("git", ["-C", dir, "rev-parse", what]);
    const [head, tree] = [rev(clone, "HEAD"), rev(clone, "HEAD^{tree}")];
    const [upHead, upTree] = [rev(p.upstream, "HEAD"), rev(p.upstream, "HEAD^{tree}")];
    say(`   restored  git rev-parse HEAD ${head}   HEAD^{tree} ${tree}`);
    say(`   upstream  git rev-parse HEAD ${upHead}   HEAD^{tree} ${upTree}`);
    expect("HEAD is identical to an ordinary upstream clone", head === upHead && head === m.headCommit);
    expect("tree is identical to an ordinary upstream clone", tree === upTree && tree === m.headTree);
    expect("the clone is on the default branch", run("git", ["-C", clone, "branch", "--show-current"]) === m.defaultBranch);
    run("git", ["clone", "--quiet", "--mirror", m.bundle.file, "mirror.git"], { cwd: work });
    const refs = (s: string) => s.split("\n").filter((l) => /\trefs\/(heads|tags)\//.test(l) && !l.endsWith("^{}")).sort().join("\n");
    const restoredRefs = run("git", ["-C", join(work, "mirror.git"), "for-each-ref", "--format=%(objectname)%09%(refname)", "refs/heads", "refs/tags"]);
    expect(`all ${m.refs.length} branches and tags match git ls-remote`, refs(restoredRefs) === refs(p.remote));
    run("git", ["-C", join(work, "mirror.git"), "fsck", "--full", "--strict"]);
    expect("git fsck --full --strict is clean", true);
    results.push({ url: p.url, head, tree, manifestCid: pin.manifestCid, bundleCid: m.bundle.cid, bundleSha256: m.bundle.sha256, checks });

    if (process.argv.includes("--samples")) {
      const dir = join(root, "public/samples", m.name);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const shipBundle = m.bundle.size < 2 * 1024 * 1024;
      for (const f of ["manifest.json", "create-record.json", "create-job.json", ...(shipBundle ? [m.bundle.file] : [])]) copyFileSync(join(p.a, f), join(dir, f));
      const path = `./samples/${m.name}/`;
      samples.push({
        name: m.name, host: new URL(p.url).host, headCommit: m.headCommit, sha256: m.bundle.sha256, size: m.bundle.size,
        manifestCid: pin.manifestCid, bundleCid: m.bundle.cid, manifestPath: `${path}manifest.json`,
        bundlePath: shipBundle ? path + m.bundle.file : null,
      });
    }
  }
  if (samples.length) writeFileSync(join(root, "src/site/samples.json"), JSON.stringify(samples, null, 2) + "\n");

  // Large file: more than 174 chunks makes a two-level DAG, the case small repositories never reach.
  const { fileCid } = await import("../src/core/cid.ts");
  const big = new Uint8Array(46 * 1024 * 1024 + 7);
  for (let i = 0; i < big.length; i += 4096) big[i] = (i / 4096) & 255;
  writeFileSync(join(temp, "big"), big);
  const kuboCid = publisher.ipfs("add", "--cid-version=1", "--quieter", "--only-hash", join(temp, "big"));
  const ours = (await fileCid(big)).text;
  say();
  say(`${ours === kuboCid ? "PASS" : "FAIL"}  46 MB two-level DAG: local ${ours} equals Kubo default ${kuboCid}`);
  if (ours !== kuboCid) failures++;

  // Observation, not an assertion: can public gateways reach the throwaway publisher right now?
  if (process.argv.includes("--skip-gateways")) throw null;
  say();
  say("== Public gateways, while the publisher node is online (observed, not asserted)");
  const small = results as { manifestCid: string; url: string }[];
  await Promise.all(small.map((r) =>
    fetch(`${publisher.api}/api/v0/routing/provide?arg=${r.manifestCid}`, { method: "POST", signal: AbortSignal.timeout(20_000) })
      .then((res) => res.text()).catch(() => "")));
  const seen = await Promise.all(
    small.flatMap((r) =>
      [...DEFAULT_GATEWAYS, "https://ipfs.orbitor.dev"].map(async (g) => {
        const res = await fetch(`${g}/ipfs/${r.manifestCid}`, { signal: AbortSignal.timeout(25_000) }).catch((e: Error) => e.name);
        if (typeof res === "string") return `   ${g}  ${r.manifestCid}  ${res}`;
        const bytes = new Uint8Array(await res.arrayBuffer().catch(() => new ArrayBuffer(0)));
        const same = (await fileCid(bytes)).text === r.manifestCid;
        return `   ${g}  ${r.manifestCid}  HTTP ${res.status}  ${same ? "bytes match the CID" : "no matching bytes"}`;
      }),
    ),
  );
  seen.forEach((s) => say(s));
} catch (e) {
  if (e !== null) failures++;
  if (e !== null)
  say(`FAIL  ${(e as Error).message.replaceAll(temp, "<temp>")}`);
} finally {
  for (const n of nodes) n.child.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 1000));
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
say();
say(failures ? `RESULT  ${failures} failed` : "RESULT  all assertions passed");
const dir = join(root, "test/results");
if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "roundtrip.log"), lines.join("\n") + "\n");
writeFileSync(join(dir, "roundtrip.json"), JSON.stringify(results, null, 2) + "\n");
process.exitCode = failures ? 1 : 0;
