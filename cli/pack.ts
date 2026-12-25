// Clones a repository and writes a git bundle whose bytes depend only on the repository's
// refs and objects. git's own packer reuses whatever deltas the server sent and compresses
// with the system zlib, so its output changes between machines. This one does not:
//   - objects are sorted by object id
//   - every object is stored whole, never as a delta
//   - compression is fflate, plain JavaScript, at a pinned version, level and memory setting
//   - refs are HEAD first, then sorted bytewise
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, openSync, writeSync } from "node:fs";
import { zlibSync } from "fflate";
import type { Submodule } from "../src/core/manifest.ts";

export const PACKER = "ein-pack/1 fflate@0.8.4 level=9 mem=9 delta=none order=oid";
const TYPES: Record<string, number> = { commit: 1, tree: 2, blob: 3, tag: 4 };

/** No user or system git config, no prompts, and only the protocols we name. */
export function gitEnv(allowLocal: boolean): NodeJS.ProcessEnv {
  const { PATH, TMPDIR, HTTPS_PROXY, https_proxy, SSL_CERT_FILE } = process.env;
  const env: NodeJS.ProcessEnv = {
    PATH,
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: allowLocal ? "https:file" : "https",
    GIT_NO_REPLACE_OBJECTS: "1",
  };
  for (const [k, v] of Object.entries({ TMPDIR, HTTPS_PROXY, https_proxy, SSL_CERT_FILE })) {
    if (v) env[k] = v;
  }
  return env;
}

export function git(args: string[], env: NodeJS.ProcessEnv, input?: string): string {
  const r = spawnSync("git", args, { env, input, encoding: "utf8", maxBuffer: 1 << 30 });
  if (r.error) throw new Error(`Unable to run git: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`git ${args.find((a) => !a.startsWith("-"))} failed: ${r.stderr.trim()}`);
  return r.stdout;
}

export interface Snapshot {
  defaultBranch: string;
  headCommit: string;
  headTree: string;
  objectFormat: "sha1" | "sha256";
  refs: { name: string; oid: string }[];
  submodules: Submodule[];
}

export function cloneBare(url: string, dir: string, env: NodeJS.ProcessEnv): void {
  git(["clone", "--quiet", "--bare", "--", url, dir], env);
}

export function readSnapshot(dir: string, env: NodeJS.ProcessEnv, defaultBranchOnly = false): Snapshot {
  const g = (...args: string[]) => git(["--git-dir", dir, ...args], env);
  const symbolic = g("symbolic-ref", "HEAD").trim();
  const defaultBranch = symbolic.replace(/^refs\/heads\//, "");
  let refs = g("for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", "refs/tags")
    .split("\n")
    .filter(Boolean)
    .map((line) => ({ oid: line.slice(0, line.indexOf(" ")), name: line.slice(line.indexOf(" ") + 1) }));
  const head = refs.find((r) => r.name === symbolic);
  if (!head) throw new Error("The repository has no commits on its default branch, so there is nothing to pack.");
  if (defaultBranchOnly) refs = [head];
  refs.sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
  return {
    defaultBranch,
    headCommit: head.oid,
    headTree: g("rev-parse", `${head.oid}^{tree}`).trim(),
    objectFormat: g("rev-parse", "--show-object-format").trim() === "sha256" ? "sha256" : "sha1",
    refs,
    submodules: readSubmodules(dir, head.oid, env),
  };
}

function readSubmodules(dir: string, commit: string, env: NodeJS.ProcessEnv): Submodule[] {
  const links = git(["--git-dir", dir, "ls-tree", "-r", "-z", commit], env)
    .split("\0")
    .filter((l) => l.startsWith("160000 "));
  if (links.length === 0) return [];
  const urls = new Map<string, string>();
  const config = spawnSync(
    "git",
    ["--git-dir", dir, "config", "--blob", `${commit}:.gitmodules`, "--null", "--list"],
    { env, encoding: "utf8" },
  );
  if (config.status === 0) {
    const sections = new Map<string, { path?: string; url?: string }>();
    for (const entry of config.stdout.split("\0").filter(Boolean)) {
      const m = /^submodule\.([^\n]*)\.(path|url)\n([^]*)$/.exec(entry);
      if (!m) continue;
      const section = sections.get(m[1]!) ?? {};
      section[m[2] as "path" | "url"] = m[3]!;
      sections.set(m[1]!, section);
    }
    for (const s of sections.values()) if (s.path && s.url) urls.set(s.path, s.url);
  }
  return links.map((l) => {
    // Only the first tab ends the metadata. A path may itself contain tabs, and -z leaves it unquoted.
    const tab = l.indexOf("\t");
    const path = l.slice(tab + 1);
    return { path, url: urls.get(path) ?? null, commit: l.slice(0, tab).split(" ")[2]! };
  });
}

function entryHeader(type: number, size: number): Uint8Array {
  const out = [(type << 4) | (size & 15)];
  size = Math.floor(size / 16);
  while (size > 0) {
    out[out.length - 1]! |= 0x80;
    out.push(size & 0x7f);
    size = Math.floor(size / 128);
  }
  return new Uint8Array(out);
}

/** Streams `git cat-file --batch`, one object at a time and in the order asked for. */
async function* readObjects(dir: string, oids: string[], env: NodeJS.ProcessEnv) {
  const child = spawn("git", ["--git-dir", dir, "cat-file", "--batch"], {
    env,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const failed = new Promise<never>((_, reject) => child.on("error", reject));
  failed.catch(() => {});
  child.stdin.on("error", () => {});
  child.stdin.end(oids.join("\n") + "\n");
  const stream = child.stdout[Symbol.asyncIterator]();
  let buffer: Buffer = Buffer.alloc(0);
  const fill = async (want: number) => {
    const parts = [buffer];
    let have = buffer.length;
    while (have < want) {
      const next = await Promise.race([stream.next(), failed]);
      if (next.done) throw new Error("git cat-file ended early");
      parts.push(next.value);
      have += next.value.length;
    }
    buffer = parts.length > 1 ? Buffer.concat(parts) : buffer;
  };
  try {
    for (const oid of oids) {
      while (buffer.indexOf(10) < 0) await fill(buffer.length + 1);
      const eol = buffer.indexOf(10);
      const [gotOid, type, sizeText] = buffer.toString("latin1", 0, eol).split(" ");
      const size = Number(sizeText);
      if (gotOid !== oid || !type || !(type in TYPES) || !Number.isSafeInteger(size)) {
        throw new Error(`git cat-file could not read ${oid}`);
      }
      buffer = buffer.subarray(eol + 1);
      await fill(size + 1);
      yield { type: TYPES[type]!, data: buffer.subarray(0, size) };
      buffer = buffer.subarray(size + 1);
    }
  } finally {
    child.kill();
  }
}

/** Writes the bundle and returns the number of objects in it. */
export async function writeBundle(
  dir: string,
  snapshot: Snapshot,
  file: string,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  const tips = snapshot.refs.map((r) => r.oid).join("\n") + "\n";
  const oids = git(["--git-dir", dir, "rev-list", "--objects", "--no-object-names", "--stdin"], env, tips)
    .split("\n")
    .filter(Boolean)
    .sort();
  const fd = openSync(file, "w");
  try {
    const refs = [{ oid: snapshot.headCommit, name: "HEAD" }, ...snapshot.refs];
    const magic =
      snapshot.objectFormat === "sha256"
        ? "# v3 git bundle\n@object-format=sha256\n"
        : "# v2 git bundle\n";
    writeSync(fd, magic + refs.map((r) => `${r.oid} ${r.name}\n`).join("") + "\n");
    const hash = createHash(snapshot.objectFormat);
    const put = (bytes: Uint8Array) => {
      hash.update(bytes);
      for (let at = 0; at < bytes.length; ) at += writeSync(fd, bytes, at);
    };
    const head = Buffer.alloc(12);
    head.write("PACK");
    head.writeUInt32BE(2, 4);
    head.writeUInt32BE(oids.length, 8);
    put(head);
    for await (const o of readObjects(dir, oids, env)) {
      put(entryHeader(o.type, o.data.length));
      put(zlibSync(o.data, { level: 9, mem: 9 }));
    }
    writeSync(fd, hash.digest());
  } finally {
    closeSync(fd);
  }
  return oids.length;
}
