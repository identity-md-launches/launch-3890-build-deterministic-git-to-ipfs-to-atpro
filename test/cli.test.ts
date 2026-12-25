import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

const temp = mkdtempSync(join(tmpdir(), "ein-cli-"));
after(() => rmSync(temp, { recursive: true, force: true }));
const env = {
  PATH: process.env.PATH, TMPDIR: tmpdir(), HOME: temp, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com", GIT_AUTHOR_DATE: "1700000000 +0000", GIT_COMMITTER_DATE: "1700000000 +0000",
};
const git = (dir: string, ...args: string[]) => {
  const r = spawnSync("git", args, { cwd: dir, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const cli = (...args: string[]) => spawnSync(process.execPath, ["cli/ein-anchor.ts", ...args], { env, encoding: "utf8" });
const convert = (repo: string, out: string, ...extra: string[]) =>
  cli("convert", pathToFileURL(repo).href, "--allow-local", "--no-pin", "--created-at", "2026-01-01T00:00:00Z", "--out", out, ...extra);

function makeRepo(name: string, format = "sha1"): string {
  const dir = join(temp, name);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "trunk", `--object-format=${format}`);
  for (let i = 0; i < 12; i++) {
    writeFileSync(join(dir, "file.txt"), "line\n".repeat(400) + i);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", `c${i}`);
  }
  git(dir, "tag", "-a", "v1", "-m", "v1");
  git(dir, "branch", "a;b$(id)", "HEAD~3");
  git(dir, "branch", "aaa-same-as-head");
  return dir;
}

test("bytes do not depend on how the source repository is packed", () => {
  const repo = makeRepo("packed");
  assert.equal(convert(repo, join(temp, "o1")).status, 0);
  git(repo, "repack", "-a", "-d", "-f", "--depth=50", "--window=50");
  git(repo, "update-ref", "refs/pull/1/head", "HEAD");
  assert.equal(convert(repo, join(temp, "o2")).status, 0);
  for (const f of ["packed.bundle", "manifest.json", "create-record.json"]) {
    assert.ok(readFileSync(join(temp, "o1", f)).equals(readFileSync(join(temp, "o2", f))), f);
  }
});

test("check accepts an untouched convert output and rejects one changed byte", () => {
  const dir = join(temp, "sample");
  cpSync("public/samples/ein", dir, { recursive: true });
  assert.equal(cli("check", dir).status, 0);
  const file = join(dir, "ein.bundle");
  const bytes = readFileSync(file);
  bytes[bytes.length - 30]! ^= 1;
  writeFileSync(file, bytes);
  assert.equal(cli("check", dir).status, 1);
});

for (const format of ["sha1", "sha256"]) {
  test(`restored clone lands on the default branch (${format})`, () => {
    const repo = makeRepo(`r-${format}`, format);
    const out = join(temp, `out-${format}`);
    const r = convert(repo, out);
    assert.equal(r.status, 0, r.stderr);
    const m = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
    // "aaa-same-as-head" sorts first and has the same commit, so only --branch picks the right one.
    git(out, "clone", "-q", "--branch", m.defaultBranch, m.bundle.file, "clone");
    assert.equal(git(join(out, "clone"), "branch", "--show-current"), "trunk");
    assert.equal(git(join(out, "clone"), "rev-parse", "HEAD"), git(repo, "rev-parse", "HEAD"));
    assert.equal(git(join(out, "clone"), "rev-parse", "HEAD^{tree}"), m.headTree);
    assert.equal(git(join(out, "clone"), "rev-parse", "v1^{commit}"), git(repo, "rev-parse", "v1^{commit}"));
    git(join(out, "clone"), "fsck", "--full", "--strict");
    const payload = JSON.parse(readFileSync(join(out, "create-record.json"), "utf8"));
    assert.equal("repo" in payload, false, "no account is made up when --repo is missing");
  });
}

test("submodules: path, URL and pinned commit, including a missing .gitmodules entry", () => {
  const repo = makeRepo("super");
  const commit = "1".repeat(40);
  writeFileSync(join(repo, ".gitmodules"), '[submodule "x.y"]\n\tpath = lib/x y\n\turl = https://github.com/a/b\n');
  git(repo, "add", ".");
  git(repo, "update-index", "--add", "--cacheinfo", `160000,${commit},lib/x y`, "--cacheinfo", `160000,${commit},lib/orphan`);
  git(repo, "commit", "-q", "-m", "submodules");
  const out = join(temp, "out-super");
  assert.equal(convert(repo, out, "--default-branch-only").status, 0);
  const m = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
  assert.deepEqual(m.submodules, [
    { path: "lib/orphan", url: null, commit },
    { path: "lib/x y", url: "https://github.com/a/b", commit },
  ]);
  assert.deepEqual(m.refs.map((r: { name: string }) => r.name), ["refs/heads/trunk"]);
});

test("submodules: a tab inside the path keeps the whole path and its URL (eeb7ee0e)", () => {
  const repo = makeRepo("tabbed");
  const commit = git(repo, "rev-parse", "HEAD");
  const path = "lib/x\ty";
  git(repo, "config", "-f", ".gitmodules", "submodule.dep.path", path);
  git(repo, "config", "-f", ".gitmodules", "submodule.dep.url", "https://github.com/example/dep");
  git(repo, "add", ".gitmodules");
  git(repo, "update-index", "--add", "--cacheinfo", `160000,${commit},${path}`);
  git(repo, "commit", "-q", "-m", "tabbed submodule");
  const out = join(temp, "out-tabbed");
  const r = convert(repo, out);
  assert.equal(r.status, 0, r.stderr);
  const m = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
  assert.deepEqual(m.submodules, [{ path, url: "https://github.com/example/dep", commit }]);
});

test("a long nested default branch is kept (f4a782a1)", () => {
  const dir = join(temp, "longbranch");
  mkdirSync(dir);
  const branch = `${"a".repeat(130)}/${"b".repeat(130)}`;
  git(dir, "init", "-q", "-b", branch);
  writeFileSync(join(dir, "f"), "x");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "one");
  assert.equal(git(dir, "branch", "--show-current").length, 261);
  const out = join(temp, "out-long");
  const r = convert(dir, out);
  assert.equal(r.status, 0, r.stderr);
  const m = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
  assert.equal(m.defaultBranch, branch);
  git(out, "clone", "-q", "--branch", m.defaultBranch, m.bundle.file, "clone");
  assert.equal(git(join(out, "clone"), "rev-parse", "HEAD"), git(dir, "rev-parse", "HEAD"));
});

test("refusals: unsafe URLs, empty repositories and a missing IPFS node", () => {
  for (const url of ["ext::sh -c id", "git@github.com:a/b", "http://github.com/a/b", "https://u:p@github.com/a/b", "file:///etc"]) {
    assert.equal(cli("convert", url, "--no-pin", "--out", join(temp, "never")).status, 1, url);
  }
  const empty = join(temp, "empty");
  mkdirSync(empty);
  git(empty, "init", "-q");
  assert.match(convert(empty, join(temp, "oe")).stderr, /nothing to pack/);
  const repo = makeRepo("nopin");
  const r = cli("convert", pathToFileURL(repo).href, "--allow-local", "--out", join(temp, "np"), "--api", "http://127.0.0.1:9");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Not pinned/);
  assert.equal(JSON.parse(readFileSync(join(temp, "np/pin.json"), "utf8")).pinned, false);
});

test("0cbbf53b: equal refs and objects give equal bytes, and a renamed branch changes them", () => {
  const repo = makeRepo("renamed");
  const manifest = (out: string) => JSON.parse(readFileSync(join(temp, out, "manifest.json"), "utf8"));
  assert.equal(convert(repo, join(temp, "n1")).status, 0);
  assert.equal(convert(repo, join(temp, "n2")).status, 0);
  assert.equal(manifest("n1").bundle.cid, manifest("n2").bundle.cid);
  git(repo, "branch", "-m", "trunk", "other");
  assert.equal(convert(repo, join(temp, "n3")).status, 0);
  assert.equal(manifest("n3").headCommit, manifest("n1").headCommit);
  assert.equal(manifest("n3").headTree, manifest("n1").headTree);
  assert.notEqual(manifest("n3").bundle.cid, manifest("n1").bundle.cid);
});
