// The whole verification flow. It has no framework in it, so the tests can run it directly.
import {
  getRecord, isDid, isHandle, listRecords, parseAtUri, resolveIdentity,
  type FoundRecord, type Identity,
} from "../core/atproto.ts";
import { readBundleHeader } from "../core/bundle.ts";
import { checkCid, concat, isCid, parseCid, type Bytes, type Cid } from "../core/cid.ts";
import { recordCid } from "../core/dagcbor.ts";
import {
  isBranchName, JOB_COLLECTION, MANIFEST_SCHEMA, manifestProblems, recordMismatches, recordProblems, REPO_COLLECTION,
  repoName, restoreCommand, type Manifest, type RepoRecord,
} from "../core/manifest.ts";

export const DEFAULT_GATEWAYS = [
  "https://ipfs.io",
  "https://dweb.link",
  "https://4everland.io",
  "https://gateway.pinata.cloud",
];
export const NEEDED = 2;
export const AUTO_LIMIT = 32 * 1024 * 1024;
const BUNDLE_TIMEOUT = 120_000;
const HARD_LIMIT = 256 * 1024 * 1024;

export interface Sample {
  name: string;
  host: string;
  headCommit: string;
  sha256: string;
  size: number;
  manifestCid: string;
  bundleCid: string;
  manifestPath: string;
  bundlePath: string | null;
}

export type SourceStatus = "pending" | "match" | "wrong" | "failed" | "skipped";
export interface SourceReceipt {
  subject: "Manifest" | "Bundle" | "Record";
  source: string;
  url: string;
  gateway: boolean;
  status: SourceStatus;
  detail: string;
  sha256?: string;
  bytes?: number;
  ms?: number;
}

export interface Check {
  id: string;
  label: string;
  status: "pass" | "fail" | "open";
  detail: string;
}

export type Verdict = "working" | "verified" | "partial" | "failed" | "unavailable";

export interface Facts {
  name: string;
  repoUrl: string | null;
  mirrorUrl: string | null;
  branch: string | null;
  head: string | null;
  tree: string | null;
  refs: { name: string; oid: string }[];
  submodules: Manifest["submodules"];
}

export interface Report {
  input: string;
  startedAt: string;
  verdict: Verdict;
  message: string;
  step: string;
  manifestCid: string | null;
  recordUri: string | null;
  bundle: { cid: string; sha256: string | null; size: number | null; computed: string | null; file: string } | null;
  facts: Facts | null;
  command: string | null;
  claimedCommand: string | null;
  checks: Check[];
  sources: SourceReceipt[];
  /** set when the bundle is over the automatic download limit */
  tooLarge: boolean;
}

export type Target =
  | { kind: "cid"; cid: Cid }
  | { kind: "record"; authority: string; collection: string; rkey: string }
  | { kind: "account"; authority: string };

export class InputError extends Error {}

export function readInput(raw: string): Target {
  const text = raw.trim();
  if (!text) throw new InputError("Paste a CID, a handle or an at:// record address.");
  const inPath = /^(?:ipfs:\/\/|https?:\/\/[^/]+\/ipfs\/)([A-Za-z0-9]+)\/?(?:\?.*)?$/.exec(text);
  const inHost = /^https?:\/\/(b[a-z2-7]+)\.ipfs\.[^/]+\/?$/.exec(text);
  const cidText = inPath?.[1] ?? inHost?.[1] ?? text;
  if (text.startsWith("at://")) {
    const uri = parseAtUri(text);
    if (uri) {
      if (uri.collection !== REPO_COLLECTION && uri.collection !== JOB_COLLECTION) {
        throw new InputError(`This is a ${uri.collection} record. Use a ${REPO_COLLECTION} or ${JOB_COLLECTION} record.`);
      }
      return { kind: "record", ...uri };
    }
    const authority = text.slice(5).replace(/\/$/, "");
    if (isDid(authority) || isHandle(authority)) return { kind: "account", authority };
    throw new InputError(`Use the full address: at://account/${REPO_COLLECTION}/key.`);
  }
  if (isDid(text)) return { kind: "account", authority: text };
  const handle = text.replace(/^@/, "");
  if (isHandle(handle)) return { kind: "account", authority: handle };
  try {
    return { kind: "cid", cid: parseCid(cidText) };
  } catch (e) {
    if (/^(b|Qm)[A-Za-z0-9]{10,}$/.test(cidText)) throw new InputError((e as Error).message);
    throw new InputError("This is not a CID, a handle or an at:// address. Check it and paste it again.");
  }
}

export function readGateways(text: string): string[] {
  const list = [...new Set(text.split(/[\s,]+/).filter(Boolean).map((g) => g.replace(/\/+$/, "")))];
  for (const g of list) {
    if (!/^(https:\/\/[^/\s?#@]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(g)) {
      throw new InputError(`${g} is not a gateway address. Use the form https://ipfs.io.`);
    }
  }
  if (list.length < NEEDED) throw new InputError("List at least two gateways, one per line.");
  return list;
}

async function download(url: string, limit: number, signal: AbortSignal, timeout: number): Promise<Bytes> {
  const res = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(
      res.status === 429 ? "Rate limited (429)" : res.status === 504 ? "Did not find it in time (504)" : `Answered with status ${res.status}`,
    );
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = res.body!.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error("Sent more data than expected");
    }
    parts.push(value);
  }
  return concat(parts);
}

const why = (e: unknown): string => {
  const err = e as Error;
  if (err.name === "TimeoutError") return "No answer in time";
  if (err instanceof TypeError) return "Could not connect";
  return err.message;
};

export interface Options {
  gateways: string[];
  samples: Sample[];
  baseUrl: string;
  signal: AbortSignal;
  onUpdate: (r: Report) => void;
  /** gateway wait for the manifest, in ms */
  timeout?: number;
  /** download the bundle even when it is over AUTO_LIMIT */
  large?: boolean;
}

class Run {
  report: Report;
  private o: Options;
  constructor(input: string, o: Options) {
    this.o = o;
    this.report = {
      input, startedAt: new Date().toISOString(), verdict: "working", message: "", step: "Reading the input",
      manifestCid: null, recordUri: null, bundle: null, facts: null, command: null, claimedCommand: null,
      checks: [], sources: [], tooLarge: false,
    };
  }

  update(patch: Partial<Report> = {}) {
    this.report = { ...this.report, ...patch };
    if (!this.o.signal.aborted) this.o.onUpdate(this.report);
  }

  check(id: string, label: string, status: Check["status"], detail: string) {
    this.update({ checks: [...this.report.checks.filter((c) => c.id !== id), { id, label, status, detail }] });
  }

  source(receipt: SourceReceipt) {
    const same = (s: SourceReceipt) => s.subject === receipt.subject && s.url === receipt.url;
    const { sources } = this.report;
    this.update({ sources: sources.some(same) ? sources.map((s) => (same(s) ? receipt : s)) : [...sources, receipt] });
  }

  pageCopy(cid: string): string | null {
    for (const s of this.o.samples) {
      const path = s.manifestCid === cid ? s.manifestPath : s.bundleCid === cid ? s.bundlePath : null;
      if (path) return new URL(path, this.o.baseUrl).href;
    }
    return null;
  }

  /** Asks one source, hashes what it sent, and records a receipt either way. */
  async ask(
    subject: "Manifest" | "Bundle", cid: Cid, url: string, gateway: boolean, limit: number, signal: AbortSignal, timeout: number,
  ): Promise<Bytes | null> {
    const base = { subject, url, gateway, source: gateway ? new URL(url).host : "this page’s copy" };
    this.source({ ...base, status: "pending", detail: "Waiting" });
    const start = performance.now();
    try {
      const bytes = await download(url, limit, signal, timeout);
      const r = await checkCid(cid, bytes);
      this.source({
        ...base,
        status: r.ok ? "match" : "wrong",
        detail: r.ok ? "Bytes match the CID" : "Sent different bytes",
        sha256: r.sha256, bytes: bytes.length, ms: Math.round(performance.now() - start),
      });
      return r.ok ? bytes : null;
    } catch (e) {
      const stopped = signal.aborted;
      this.source({
        ...base, status: stopped ? "skipped" : "failed",
        detail: stopped ? "Not needed, two gateways already matched" : why(e),
        ms: Math.round(performance.now() - start),
      });
      return null;
    }
  }

  /** Asks every gateway at once. Settles when two match, or when all have answered. */
  async fromGateways(subject: "Manifest" | "Bundle", cid: Cid, limit: number, timeout: number): Promise<Bytes | null> {
    const stop = new AbortController();
    const signal = AbortSignal.any([this.o.signal, stop.signal]);
    const local = this.pageCopy(cid.text);
    let good: Bytes | null = null;
    let matches = 0;
    const jobs = this.o.gateways.map(async (g) => {
      const bytes = await this.ask(subject, cid, `${g}/ipfs/${cid.text}`, true, limit, signal, timeout);
      if (bytes) {
        good ??= bytes;
        if (++matches >= NEEDED) stop.abort();
      }
    });
    if (local) {
      jobs.push(this.ask(subject, cid, local, false, limit, this.o.signal, timeout).then((b) => void (good ??= b)));
    }
    await Promise.all(jobs);
    return good;
  }

  /** One matching copy is enough here, because two gateways already agreed on the manifest that names it. */
  async bundleBytes(cid: Cid, limit: number): Promise<Bytes | null> {
    const ranked = this.o.gateways
      .map((g) => ({ g, s: this.report.sources.find((s) => s.subject === "Manifest" && s.url.startsWith(`${g}/`)) }))
      .sort((a, b) => Number(b.s?.status === "match") - Number(a.s?.status === "match") || (a.s?.ms ?? 0) - (b.s?.ms ?? 0));
    const answered = ranked.filter((r) => r.s?.status === "match");
    const rest = ranked.filter((r) => r.s?.status !== "match");
    const local = this.pageCopy(cid.text);
    const order = [
      ...answered.map((r) => ({ url: `${r.g}/ipfs/${cid.text}`, gateway: true })),
      ...(local ? [{ url: local, gateway: false }] : []),
    ];
    for (const s of order) {
      const bytes = await this.ask("Bundle", cid, s.url, s.gateway, limit, this.o.signal, BUNDLE_TIMEOUT);
      if (bytes) return bytes;
    }
    const stop = new AbortController();
    const signal = AbortSignal.any([this.o.signal, stop.signal]);
    let good: Bytes | null = null;
    await Promise.all(
      rest.map(async (r) => {
        const bytes = await this.ask("Bundle", cid, `${r.g}/ipfs/${cid.text}`, true, limit, signal, this.o.timeout ?? 45_000);
        if (bytes && !good) {
          good = bytes;
          stop.abort();
        }
      }),
    );
    return good;
  }

  async checkBundle(bytes: Bytes, head: string | null) {
    const b = this.report.bundle!;
    const r = await checkCid(parseCid(b.cid), bytes);
    this.update({ bundle: { ...b, computed: r.sha256, size: b.size ?? bytes.length } });
    this.check(
      "sha", "Bundle SHA-256", !b.sha256 ? (r.ok ? "pass" : "fail") : b.sha256 === r.sha256 ? "pass" : "fail",
      !b.sha256 ? "Computed here. No manifest or record was given to compare it with."
        : b.sha256 === r.sha256 ? "The hash computed here equals the published hash."
          : "The hash computed here differs from the published hash.",
    );
    this.check("bundle-cid", "Bundle CID", r.ok ? "pass" : "fail", r.ok
      ? "The bytes rebuild to the same CID."
      : `The bytes rebuild to ${r.computed.text}.`);
    const header = readBundleHeader(bytes);
    if (!header) this.check("head", "Bundle HEAD", "fail", "The file is not a readable git bundle.");
    else if (header.prerequisites) this.check("head", "Bundle HEAD", "fail", "The bundle is incomplete. It needs commits it does not contain.");
    else if (head) {
      this.check("head", "Bundle HEAD", header.head === head ? "pass" : "fail", header.head === head
        ? "The bundle lists the published commit as HEAD."
        : `The bundle lists ${header.head ?? "no HEAD"}.`);
    }
    return header;
  }

  async fromCid(cid: Cid, record: RepoRecord | null) {
    this.update({ step: "Asking the gateways" });
    const bytes = await this.fromGateways("Manifest", cid, AUTO_LIMIT, this.o.timeout ?? 45_000);
    if (!bytes) return this.finish();
    const header = readBundleHeader(bytes);
    if (header && !record) return this.fromBareBundle(cid, bytes);

    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      value = null;
    }
    if ((value as { schema?: unknown } | null)?.schema !== MANIFEST_SCHEMA) {
      throw new Error("This CID holds something else, not a manifest or a git bundle. Paste the manifest CID that the converter printed.");
    }
    this.update({ manifestCid: cid.text });
    this.check("manifest-cid", "Manifest CID", "pass", "The manifest bytes match the CID.");
    const problems = manifestProblems(value);
    if (problems.length) {
      this.check("manifest", "Manifest format", "fail", problems.join(" "));
      return this.finish();
    }
    const m = value as Manifest;
    const command = restoreCommand(m.name, m.defaultBranch, m.bundle.cid);
    this.check("manifest", "Manifest format", "pass", "Every required field is present and valid.");
    this.check("command", "Clone command", m.restore === command ? "pass" : "fail", m.restore === command
      ? "The published command equals the one rebuilt from the checked fields."
      : "The published command differs from the one rebuilt from the checked fields. Do not run it.");
    if (record) {
      const diff = recordMismatches(record, m);
      this.check("linked", "Record and manifest", diff.length ? "fail" : "pass", diff.length
        ? `These fields differ: ${diff.join(", ")}.`
        : "The record and the manifest say the same thing.");
    }
    this.update({
      command, claimedCommand: m.restore === command ? null : m.restore,
      bundle: { cid: m.bundle.cid, sha256: m.bundle.sha256, size: m.bundle.size, computed: null, file: m.bundle.file },
      facts: {
        name: m.name, repoUrl: m.repoUrl, mirrorUrl: m.mirrorUrl, branch: m.defaultBranch, head: m.headCommit,
        tree: m.headTree, refs: m.refs, submodules: m.submodules,
      },
    });
    await this.fetchBundle(m.headCommit);
  }

  async fetchBundle(head: string) {
    const b = this.report.bundle!;
    if ((b.size ?? 0) > AUTO_LIMIT && !this.o.large) {
      this.update({ tooLarge: true });
      return this.finish();
    }
    this.update({ step: "Downloading and hashing the bundle" });
    const cid = parseCid(b.cid);
    const limit = b.size ?? (this.o.large ? HARD_LIMIT : AUTO_LIMIT);
    const bytes = this.report.manifestCid
      ? await this.bundleBytes(cid, limit)
      : await this.fromGateways("Bundle", cid, limit, BUNDLE_TIMEOUT);
    if (bytes) await this.checkBundle(bytes, head);
    this.finish();
  }

  async fromBareBundle(cid: Cid, bytes: Bytes) {
    // The gateways were asked for a CID that turned out to be the bundle itself.
    this.update({
      sources: this.report.sources.map((s) => ({ ...s, subject: "Bundle" as const })),
      bundle: { cid: cid.text, sha256: null, size: bytes.length, computed: null, file: "repository.bundle" },
    });
    const header = await this.checkBundle(bytes, null);
    const branches = (header?.refs ?? []).filter((r) => r.name.startsWith("refs/heads/") && r.oid === header!.head);
    const names = branches.map((r) => r.name.slice(11)).filter(isBranchName);
    const branch = names.find((n) => n === "main" || n === "master") ?? names[0] ?? null;
    this.update({
      command: branch ? restoreCommand("repository", branch, cid.text) : null,
      facts: {
        name: "repository", repoUrl: null, mirrorUrl: null, branch, head: header?.head ?? null, tree: null,
        refs: (header?.refs ?? []).filter((r) => r.name !== "HEAD"), submodules: [],
      },
    });
    this.finish();
  }

  async readRecord(id: Identity, collection: string, rkey: string): Promise<FoundRecord> {
    const url = `${id.pds}/xrpc/com.atproto.repo.getRecord?${new URLSearchParams({ repo: id.did, collection, rkey })}`;
    const base = { subject: "Record" as const, source: new URL(id.pds).host, url, gateway: false };
    this.source({ ...base, status: "pending", detail: `Reading ${collection}` });
    const start = performance.now();
    let found: FoundRecord;
    try {
      found = await getRecord(id, collection, rkey);
    } catch (e) {
      this.source({ ...base, status: "failed", detail: why(e), ms: Math.round(performance.now() - start) });
      throw new Error(`Unable to read the record from ${base.source}: ${why(e)}.`);
    }
    const cid = await recordCid(found.value).then((c) => c.text, () => null);
    const ok = cid === found.cid;
    this.source({
      ...base, status: ok ? "match" : "wrong", ms: Math.round(performance.now() - start),
      detail: ok ? `${collection} matches its CID` : `${collection} does not match its CID`,
    });
    this.check(`cid-${collection}`, `${collection} CID`, ok ? "pass" : "fail", ok
      ? "The record content rebuilds to the CID the PDS reported."
      : "The record content does not rebuild to the CID the PDS reported.");
    return found;
  }

  async fromRecord(authority: string, collection: string, rkey: string) {
    this.update({ step: "Finding the account" });
    const id = await resolveIdentity(authority);
    this.update({ step: "Reading the record from its PDS" });
    let found = await this.readRecord(id, collection, rkey);
    let manifestCid: string | null = null;
    if (collection === JOB_COLLECTION) {
      const job = found.value as { repo?: { uri?: unknown; cid?: unknown }; manifestCid?: unknown };
      const target = parseAtUri(String(job.repo?.uri ?? ""));
      if (!target || target.collection !== REPO_COLLECTION) throw new Error(`This receipt does not link to a ${REPO_COLLECTION} record.`);
      if (typeof job.manifestCid === "string" && isCid(job.manifestCid)) manifestCid = job.manifestCid;
      const owner = target.authority === id.did ? id : await resolveIdentity(target.authority);
      found = await this.readRecord(owner, REPO_COLLECTION, target.rkey);
      this.check("strong-ref", "Receipt link", job.repo?.cid === found.cid ? "pass" : "fail", job.repo?.cid === found.cid
        ? "The receipt points at this exact version of the record."
        : "The record changed after the receipt was written.");
    } else {
      const jobs = await listRecords(id, JOB_COLLECTION).catch(() => []);
      const linked = jobs.find((j) => {
        const v = j.value as { repo?: { uri?: unknown; cid?: unknown }; manifestCid?: unknown };
        return v?.repo?.uri === found.uri && v.repo.cid === found.cid && isCid(String(v.manifestCid));
      });
      if (linked) manifestCid = String(linked.value.manifestCid);
    }
    const problems = recordProblems(found.value);
    this.update({ recordUri: found.uri });
    if (problems.length) {
      this.check("record", "Record format", "fail", problems.join(" "));
      return this.finish();
    }
    const r = found.value as unknown as RepoRecord;
    this.check("record", "Record format", "pass", "Every required field is present and valid.");
    if (manifestCid) return this.fromCid(parseCid(manifestCid), r);

    this.check("linked", "Record and manifest", "open", `No ${JOB_COLLECTION} receipt links this record to a manifest.`);
    const name = repoName(r.repoUrl);
    const command = restoreCommand(name, r.defaultBranch, r.bundleCid);
    this.check("command", "Clone command", r.cloneCmd === command ? "pass" : "fail", r.cloneCmd === command
      ? "The published command equals the one rebuilt from the checked fields."
      : "The published command differs from the one rebuilt from the checked fields. Do not run it.");
    this.update({
      command, claimedCommand: r.cloneCmd === command ? null : r.cloneCmd,
      bundle: { cid: r.bundleCid, sha256: r.bundleSha256, size: null, computed: null, file: `${name}.bundle` },
      facts: {
        name, repoUrl: r.repoUrl, mirrorUrl: r.mirrorUrl ?? null, branch: r.defaultBranch, head: r.headCommit,
        tree: null, refs: [], submodules: [],
      },
    });
    await this.fetchBundle(r.headCommit);
  }

  finish() {
    this.update({ ...judge(this.report), step: "" });
  }

  fail(e: unknown) {
    this.update({ verdict: "unavailable", message: (e as Error).message, step: "" });
  }
}

/** Turns receipts into one verdict. It never says verified unless every part was checked here. */
export function judge(r: Report): Pick<Report, "verdict" | "message"> {
  const failed = r.checks.filter((c) => c.status === "fail");
  if (failed.length) {
    return { verdict: "failed", message: `Failed: ${failed.map((c) => c.label).join(", ")}. Do not use this bundle.` };
  }
  const subject = r.manifestCid ? "Manifest" : "Bundle";
  const matches = r.sources.filter((s) => s.gateway && s.subject === subject && s.status === "match").length;
  const answered = matches === 0 ? "no gateway" : `only ${matches} of ${NEEDED} gateways`;
  if (r.bundle?.computed && matches >= NEEDED) {
    return { verdict: "verified", message: `Every hash was recomputed in this browser, and ${NEEDED} gateways sent the same bytes.` };
  }
  if (r.bundle?.computed) {
    return { verdict: "partial", message: `Every hash matches, but ${answered} returned the ${subject.toLowerCase()}. Pin it, then check again.` };
  }
  if (r.bundle && r.tooLarge) {
    return { verdict: "partial", message: "The bundle is large, so its bytes were not downloaded. Download it here, or choose a file you already have." };
  }
  if (r.bundle) {
    return { verdict: "partial", message: "No source returned the bundle, so its hash is not checked. If you have the file, choose it below." };
  }
  return {
    verdict: "unavailable",
    message: r.sources.some((s) => s.status === "wrong")
      ? "No source returned bytes that match this CID."
      : "No gateway returned this CID. It may not be pinned, or the gateways are busy. Try again, or add another gateway.",
  };
}

export async function verify(input: string, target: Target, o: Options): Promise<Report> {
  const run = new Run(input, o);
  run.update();
  try {
    if (target.kind === "cid") await run.fromCid(target.cid, null);
    else if (target.kind === "record") await run.fromRecord(target.authority, target.collection, target.rkey);
    else throw new Error("Choose a record first.");
  } catch (e) {
    run.fail(e);
  }
  return run.report;
}

/** Checks a bundle from disk against a report that has no bundle bytes yet. */
export async function checkFile(report: Report, bytes: Bytes, o: Options): Promise<Report> {
  const run = new Run(report.input, o);
  run.report = { ...report, tooLarge: false };
  await run.checkBundle(bytes, report.facts?.head ?? null);
  run.finish();
  return run.report;
}

export async function listAccount(authority: string): Promise<{ id: Identity; records: FoundRecord[] }> {
  const id = await resolveIdentity(authority);
  const records = await listRecords(id, REPO_COLLECTION);
  return { id, records: records.filter((r) => typeof r?.uri === "string" && recordProblems(r.value).length === 0) };
}
