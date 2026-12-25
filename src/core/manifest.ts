import { IMPORT, isCid } from "./cid.ts";

export const MANIFEST_SCHEMA = "place.ein.repo.manifest/1";
export const REPO_COLLECTION = "place.ein.repo";
export const JOB_COLLECTION = "place.ein.job";

export interface Submodule {
  path: string;
  /** null when .gitmodules has no entry for the pinned path */
  url: string | null;
  commit: string;
}

export interface Manifest {
  schema: typeof MANIFEST_SCHEMA;
  name: string;
  repoUrl: string;
  mirrorUrl: string | null;
  defaultBranch: string;
  headCommit: string;
  headTree: string;
  objectFormat: "sha1" | "sha256";
  objectCount: number;
  refs: { name: string; oid: string }[];
  submodules: Submodule[];
  bundle: {
    file: string;
    cid: string;
    sha256: string;
    size: number;
    packer: string;
    import: typeof IMPORT;
  };
  restore: string;
}

export interface RepoRecord {
  $type: typeof REPO_COLLECTION;
  repoUrl: string;
  mirrorUrl?: string;
  defaultBranch: string;
  headCommit: string;
  bundleCid: string;
  bundleSha256: string;
  cloneCmd: string;
  createdAt: string;
}

export interface JobRecord {
  $type: typeof JOB_COLLECTION;
  repo: { uri: string; cid: string };
  manifestCid: string;
  bundleCid: string;
  headCommit: string;
  createdAt: string;
}

const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** Quotes one POSIX shell word, and leaves plain words alone. */
export function shellQuote(word: string): string {
  return /^[A-Za-z0-9_.\/:@%+=-]+$/.test(word) && !word.startsWith("-")
    ? word
    : `'${word.replaceAll("'", `'\\''`)}'`;
}

export function isBranchName(name: string): boolean {
  return (
    name.length > 0 &&
    !/^[-./]|[./]$|\.\.|\/\/|\/\.|@\{|\.lock(?:\/|$)|[\x00-\x20\x7f~^:?*[\\]/.test(name)
  );
}

export function isHttpsUrl(text: unknown): text is string {
  if (typeof text !== "string" || /\s/.test(text)) return false;
  try {
    const url = new URL(text);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** The exact command that turns a bundle CID back into a working clone. */
export function restoreCommand(name: string, branch: string, cid: string): string {
  if (!NAME.test(name)) throw new Error("The repository name has characters a file cannot use");
  if (!isBranchName(branch)) throw new Error("The branch name is not a valid git branch");
  if (!isCid(cid)) throw new Error("The bundle CID is not a CIDv1");
  return `ipfs cat ${cid} > ${name}.bundle && git clone --branch ${shellQuote(branch)} ${name}.bundle ${name}`;
}

export function repoName(repoUrl: string): string {
  const last = decodeURIComponent(new URL(repoUrl).pathname).split("/").filter(Boolean).pop() ?? "";
  const name = last.replace(/\.git$/, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "");
  return NAME.test(name) ? name : "repository";
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Validates untrusted JSON. Returns the list of problems; an empty list means it is a manifest. */
export function manifestProblems(value: unknown): string[] {
  if (!isObject(value)) return ["The file is not a JSON object."];
  if (value.schema !== MANIFEST_SCHEMA) return [`schema is not ${MANIFEST_SCHEMA}.`];
  const out: string[] = [];
  const need = (ok: boolean, text: string) => void (ok || out.push(text));
  const { bundle, refs, submodules } = value;
  need(typeof value.name === "string" && NAME.test(value.name), "name is not a safe file name.");
  need(isHttpsUrl(value.repoUrl), "repoUrl is not an https URL.");
  need(value.mirrorUrl === null || isHttpsUrl(value.mirrorUrl), "mirrorUrl is not an https URL.");
  need(
    typeof value.defaultBranch === "string" && isBranchName(value.defaultBranch),
    "defaultBranch is not a valid branch name.",
  );
  need(typeof value.headCommit === "string" && OID.test(value.headCommit), "headCommit is not a commit hash.");
  need(typeof value.headTree === "string" && OID.test(value.headTree), "headTree is not a tree hash.");
  need(value.objectFormat === "sha1" || value.objectFormat === "sha256", "objectFormat is unknown.");
  need(Number.isSafeInteger(value.objectCount), "objectCount is not a whole number.");
  need(
    Array.isArray(refs) &&
      refs.every((r) => isObject(r) && typeof r.name === "string" && OID.test(String(r.oid))),
    "refs is not a list of names and hashes.",
  );
  need(
    Array.isArray(submodules) &&
      submodules.every(
        (s) =>
          isObject(s) &&
          typeof s.path === "string" &&
          (s.url === null || typeof s.url === "string") &&
          OID.test(String(s.commit)),
      ),
    "submodules is not a list of paths and commits.",
  );
  if (!isObject(bundle)) out.push("bundle is missing.");
  else {
    need(bundle.file === `${value.name}.bundle`, "bundle.file does not match name.");
    need(typeof bundle.cid === "string" && isCid(bundle.cid), "bundle.cid is not a CIDv1.");
    need(typeof bundle.sha256 === "string" && SHA256.test(bundle.sha256), "bundle.sha256 is not a SHA-256.");
    need(Number.isSafeInteger(bundle.size) && Number(bundle.size) > 0, "bundle.size is not a size.");
  }
  need(typeof value.restore === "string", "restore is missing.");
  return out;
}

export function recordProblems(value: unknown): string[] {
  if (!isObject(value) || value.$type !== REPO_COLLECTION) return [`$type is not ${REPO_COLLECTION}.`];
  const out: string[] = [];
  const need = (ok: boolean, text: string) => void (ok || out.push(text));
  need(isHttpsUrl(value.repoUrl), "repoUrl is not an https URL.");
  need(value.mirrorUrl === undefined || isHttpsUrl(value.mirrorUrl), "mirrorUrl is not an https URL.");
  need(
    typeof value.defaultBranch === "string" && isBranchName(value.defaultBranch),
    "defaultBranch is not a valid branch name.",
  );
  need(typeof value.headCommit === "string" && OID.test(value.headCommit), "headCommit is not a commit hash.");
  need(typeof value.bundleCid === "string" && isCid(value.bundleCid), "bundleCid is not a CIDv1.");
  need(
    typeof value.bundleSha256 === "string" && SHA256.test(value.bundleSha256),
    "bundleSha256 is not a SHA-256.",
  );
  need(typeof value.cloneCmd === "string", "cloneCmd is missing.");
  need(typeof value.createdAt === "string" && !Number.isNaN(Date.parse(value.createdAt)), "createdAt is not a date.");
  return out;
}

/** Validates an untrusted place.ein.job receipt. An empty list means every required field is well formed. */
export function jobProblems(value: unknown): string[] {
  if (!isObject(value) || value.$type !== JOB_COLLECTION) return [`$type is not ${JOB_COLLECTION}.`];
  const out: string[] = [];
  const need = (ok: boolean, text: string) => void (ok || out.push(text));
  const repo = value.repo;
  need(
    isObject(repo) && typeof repo.uri === "string" && repo.uri.startsWith("at://") && typeof repo.cid === "string" && isCid(repo.cid),
    "repo is not a strong reference.",
  );
  need(typeof value.manifestCid === "string" && isCid(value.manifestCid), "manifestCid is not a CIDv1.");
  need(typeof value.bundleCid === "string" && isCid(value.bundleCid), "bundleCid is not a CIDv1.");
  need(typeof value.headCommit === "string" && OID.test(value.headCommit), "headCommit is not a commit hash.");
  need(typeof value.createdAt === "string" && !Number.isNaN(Date.parse(value.createdAt)), "createdAt is not a date.");
  return out;
}

export function toRepoRecord(m: Manifest, createdAt: string): RepoRecord {
  return {
    $type: REPO_COLLECTION,
    repoUrl: m.repoUrl,
    ...(m.mirrorUrl ? { mirrorUrl: m.mirrorUrl } : {}),
    defaultBranch: m.defaultBranch,
    headCommit: m.headCommit,
    bundleCid: m.bundle.cid,
    bundleSha256: m.bundle.sha256,
    cloneCmd: m.restore,
    createdAt,
  };
}

/** Compares a signed record with the manifest it is linked to, field by field. */
export function recordMismatches(r: RepoRecord, m: Manifest): string[] {
  const expected = toRepoRecord(m, r.createdAt) as unknown as Record<string, unknown>;
  const actual = r as unknown as Record<string, unknown>;
  return ["repoUrl", "mirrorUrl", "defaultBranch", "headCommit", "bundleCid", "bundleSha256", "cloneCmd"].filter(
    (k) => expected[k] !== actual[k],
  );
}
