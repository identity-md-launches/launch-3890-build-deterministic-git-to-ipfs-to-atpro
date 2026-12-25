import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { FoundRecord } from "../core/atproto.ts";
import type { RepoRecord } from "../core/manifest.ts";
import samplesJson from "./samples.json";
import { Tile } from "./Tile.tsx";
import {
  checkFile, DEFAULT_GATEWAYS, InputError, listAccount, NEEDED, readGateways, readInput, verify,
  type Check, type Options, type Report, type Sample, type SourceReceipt, type Verdict,
} from "./verify.ts";

const samples: Sample[] = samplesJson;
const CLONE_CLI = 'node cli/ein-anchor.ts convert "$REPO_URL" --repo "$ATPROTO_HANDLE"';

const size = (n: number) =>
  n < 1024 ? `${n} bytes` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

const TITLES: Record<Exclude<Verdict, "working">, string> = {
  verified: "Verified",
  partial: "Partly checked",
  failed: "Do not clone this",
  unavailable: "Unable to check",
};

function Icon({ name }: { name: "pass" | "fail" | "open" | "wait" }) {
  const d = { pass: "M3.5 8.5l3 3 6-7", fail: "M4 4l8 8M12 4l-8 8", open: "M8 3.5v5M8 12v.01", wait: "M4 8h.01M8 8h.01M12 8h.01" }[name];
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function CopyButton({ text, what }: { text: string; what: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const t = setTimeout(() => setState("idle"), 2500);
    return () => clearTimeout(t);
  }, [state]);
  const copy = () => navigator.clipboard.writeText(text).then(() => setState("done"), () => setState("failed"));
  return (
    <button type="button" className="button" onClick={() => void copy().catch(() => setState("failed"))}>
      <span aria-live="polite">
        {state === "done" ? "Copied" : state === "failed" ? "Select the text to copy it" : `Copy ${what}`}
      </span>
    </button>
  );
}

function Command({ text, label }: { text: string; label: string }) {
  return (
    <div className="command">
      <pre tabIndex={0} aria-label={label}><code>{text}</code></pre>
      <CopyButton text={text} what="command" />
    </div>
  );
}

const STATUS_WORD: Record<SourceReceipt["status"], string> = {
  pending: "Waiting", match: "Match", wrong: "Wrong bytes", failed: "No answer", skipped: "Stopped",
};
const STATUS_ICON = { pending: "wait", match: "pass", wrong: "fail", failed: "open", skipped: "wait" } as const;

function Sources({ sources }: { sources: SourceReceipt[] }) {
  return (
    <ul className="rows">
      {sources.map((s) => (
        <li key={s.subject + s.url} className="row">
          <span className={`status is-${s.status}`}><Icon name={STATUS_ICON[s.status]} />{STATUS_WORD[s.status]}</span>
          <span className="row-main">
            <span>{s.subject} {s.answeredBy ? "through" : "from"} <a href={s.url} rel="noreferrer noopener" target="_blank">{s.source}</a></span>
            {s.answeredBy && <span className="quiet">Redirected to {s.answeredBy}, which answered</span>}
            <span className="quiet">
              {[s.detail, s.bytes !== undefined && size(s.bytes), s.ms !== undefined && s.status !== "skipped" && (s.ms < 1000 ? `${s.ms} ms` : `${(s.ms / 1000).toFixed(1)} s`)].filter(Boolean).join(", ")}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

const CHECK_WORD: Record<Check["status"], string> = { pass: "Pass", fail: "Fail", open: "Not checked" };

function Checks({ checks }: { checks: Check[] }) {
  return (
    <ul className="rows">
      {checks.map((c) => (
        <li key={c.id} className="row">
          <span className={`status is-${c.status}`}><Icon name={c.status} />{CHECK_WORD[c.status]}</span>
          <span className="row-main"><span>{c.label}</span><span className="quiet">{c.detail}</span></span>
        </li>
      ))}
    </ul>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return <div className="fact"><dt>{term}</dt><dd>{children}</dd></div>;
}

function Digests({ report }: { report: Report }) {
  const { sha256, computed } = report.bundle!;
  return (
    <div className="digests">
      <figure>
        <Tile hex={sha256} />
        <figcaption><span>Published hash</span><code>{sha256 ?? "None given"}</code></figcaption>
      </figure>
      <figure>
        <Tile hex={computed} />
        <figcaption><span>Hash computed here</span><code>{computed ?? (report.verdict === "working" ? "Waiting for the bundle" : "Not computed")}</code></figcaption>
      </figure>
    </div>
  );
}

function Result({ report, onFile, onLarge, onRetry }: {
  report: Report; onFile: (f: File) => void; onLarge: () => void; onRetry: () => void;
}) {
  const { facts, bundle, verdict } = report;
  const working = verdict === "working";
  // Offered only once the bundle shows the command's branch points at the published commit.
  const commandChecked = report.checks.some((c) => c.id === "command" && c.status === "pass");
  const receipt = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ ...report, finishedAt: new Date().toISOString() }, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "verification-receipt.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="result">
      <div className={`verdict is-${verdict}`}>
        <Icon name={working ? "wait" : verdict === "verified" ? "pass" : verdict === "failed" ? "fail" : "open"} />
        <div>
          <h2 tabIndex={-1} id="verdict">{working ? "Checking" : TITLES[verdict]}</h2>
          <p>{working ? `${report.step}.` : report.message}</p>
        </div>
      </div>

      {report.command && commandChecked && verdict !== "failed" && !working && (
        <section aria-labelledby="clone">
          <h3 id="clone">Clone {facts?.name === "repository" ? "it" : facts?.name}</h3>
          <Command text={report.command} label="Clone command" />
        </section>
      )}
      {report.claimedCommand && (
        <section aria-labelledby="claimed">
          <h3 id="claimed">Published command, not safe to run</h3>
          <pre tabIndex={0} aria-label="Published command"><code>{report.claimedCommand}</code></pre>
        </section>
      )}

      {bundle && (
        <section aria-labelledby="hashes">
          <h3 id="hashes">Bundle SHA-256</h3>
          <Digests report={report} />
          {!working && (report.tooLarge || !bundle.computed || (bundle.sha256 && bundle.computed !== bundle.sha256)) && (
            <div className="actions">
              {report.tooLarge && <button type="button" className="button" onClick={onLarge}>Download and check {size(bundle.size!)}</button>}
              <label className="button">
                Choose a bundle file
                <input type="file" className="hidden-file" onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }} />
              </label>
            </div>
          )}
        </section>
      )}

      {report.checks.length > 0 && <section aria-labelledby="checks"><h3 id="checks">Checks</h3><Checks checks={report.checks} /></section>}
      {report.sources.length > 0 && <section aria-labelledby="sources"><h3 id="sources">Sources</h3><Sources sources={report.sources} /></section>}

      {facts && (
        <section aria-labelledby="facts">
          <h3 id="facts">Repository</h3>
          <dl className="facts">
            {facts.repoUrl && <Fact term="Source"><a href={facts.repoUrl} rel="noreferrer noopener" target="_blank">{facts.repoUrl}</a></Fact>}
            {facts.mirrorUrl && <Fact term="Mirror"><a href={facts.mirrorUrl} rel="noreferrer noopener" target="_blank">{facts.mirrorUrl}</a></Fact>}
            {facts.branch && <Fact term="Branch"><code>{facts.branch}</code></Fact>}
            {facts.head && <Fact term="Commit"><code>{facts.head}</code></Fact>}
            {facts.tree && <Fact term="Tree"><code>{facts.tree}</code></Fact>}
            {bundle && <Fact term="Bundle CID"><code>{bundle.cid}</code></Fact>}
            {report.manifestCid && <Fact term="Manifest CID"><code>{report.manifestCid}</code></Fact>}
            {report.recordUri && <Fact term="Record"><code>{report.recordUri}</code></Fact>}
            {report.manifestCid && (
              <Fact term="Submodules">
                {facts.submodules.length === 0 ? "None" : (
                  <ul className="plain">{facts.submodules.map((s) => <li key={s.path}><code>{s.path}</code> at <code>{s.commit}</code>{s.url ? <> from <code>{s.url}</code></> : ", with no URL listed"}</li>)}</ul>
                )}
              </Fact>
            )}
          </dl>
          {facts.refs.length > 0 && (
            <details>
              <summary>Show {facts.refs.length === 1 ? "1 ref" : `${facts.refs.length} refs`}</summary>
              <ul className="plain refs">{facts.refs.map((r) => <li key={r.name}><code>{r.name}</code><code className="quiet">{r.oid}</code></li>)}</ul>
            </details>
          )}
        </section>
      )}

      {!working && (
        <div className="actions">
          <button type="button" className="button" onClick={receipt}>Download receipt</button>
          {verdict !== "verified" && <button type="button" className="button" onClick={onRetry}>Check again</button>}
        </div>
      )}
    </div>
  );
}

type View =
  | { kind: "home" }
  | { kind: "report"; report: Report }
  | { kind: "listing"; authority: string }
  | { kind: "list"; authority: string; records: FoundRecord[] }
  | { kind: "error"; title: string; message: string };

const fromHash = () => {
  if (!location.hash.startsWith("#/")) return "";
  try {
    return decodeURIComponent(location.hash.slice(2));
  } catch {
    return "";
  }
};

export function App() {
  const [text, setText] = useState(fromHash);
  const [gatewayText, setGatewayText] = useState(DEFAULT_GATEWAYS.join("\n"));
  const [error, setError] = useState<{ field: "input" | "gateways"; message: string } | null>(null);
  const [view, setView] = useState<View>({ kind: "home" });
  const running = useRef<AbortController | null>(null);
  const lastRun = useRef("");
  const input = useRef<HTMLInputElement>(null);
  const gatewayField = useRef<HTMLTextAreaElement>(null);
  const settings = useRef<HTMLDetailsElement>(null);
  const output = useRef<HTMLElement>(null);

  const options = useCallback((gateways: string[], signal: AbortSignal, large = false): Options => ({
    gateways, samples, signal, large, baseUrl: document.baseURI.split("#")[0]!,
    onUpdate: (report) => setView({ kind: "report", report }),
  }), []);

  const start = useCallback(async (value: string, large = false) => {
    let target;
    let gateways;
    try {
      target = readInput(value);
    } catch (e) {
      setError({ field: "input", message: (e as InputError).message });
      input.current?.focus();
      return;
    }
    try {
      gateways = readGateways(gatewayText);
    } catch (e) {
      setError({ field: "gateways", message: (e as InputError).message });
      if (settings.current) settings.current.open = true;
      gatewayField.current?.focus();
      return;
    }
    setError(null);
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    const clean = value.trim();
    lastRun.current = clean;
    if (fromHash() !== clean) history.pushState(null, "", `#/${encodeURIComponent(clean).replaceAll("%3A", ":").replaceAll("%2F", "/")}`);
    requestAnimationFrame(() => output.current?.scrollIntoView({ block: "start" }));
    if (target.kind !== "account") {
      await verify(clean, target, options(gateways, controller.signal, large));
      return;
    }
    setView({ kind: "listing", authority: target.authority });
    try {
      const { records } = await listAccount(target.authority);
      if (!controller.signal.aborted) setView({ kind: "list", authority: target.authority, records });
    } catch (e) {
      if (!controller.signal.aborted) setView({ kind: "error", title: "Unable to read this account", message: (e as Error).message });
    }
  }, [gatewayText, options]);

  const latest = useRef(start);
  latest.current = start;
  useEffect(() => {
    const go = () => {
      // "#publish" and "#main" are places on this page, not something to verify.
      if (location.hash && !location.hash.startsWith("#/")) return;
      const value = fromHash();
      if (value === lastRun.current) return;
      setText(value);
      if (value) void latest.current(value);
      else {
        running.current?.abort();
        lastRun.current = "";
        setView({ kind: "home" });
      }
    };
    go();
    addEventListener("popstate", go);
    return () => removeEventListener("popstate", go);
  }, []);

  /** A keyboard press (detail 0) moves focus to the result heading, which stays mounted while the text changes. */
  const pick = (value: string, e: { detail: number }) => {
    setText(value);
    void start(value);
    if (e.detail === 0) requestAnimationFrame(() => document.getElementById("verdict")?.focus({ preventScroll: true }));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void start(text);
  };
  const file = async (report: Report, f: File) => {
    const bytes = new Uint8Array(await f.arrayBuffer());
    const o = options(DEFAULT_GATEWAYS, new AbortController().signal);
    setView({ kind: "report", report: await checkFile(report, bytes, o) });
  };

  const busy = view.kind === "listing" || (view.kind === "report" && view.report.verdict === "working");
  const announcement =
    view.kind === "report" && view.report.verdict !== "working" ? `${TITLES[view.report.verdict]}. ${view.report.message}`
      : view.kind === "error" ? `${view.title}. ${view.message}`
        : view.kind === "list" ? `${view.records.length} records found` : busy ? "Checking" : "";

  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="bar">
        <a className="brand" href="#/"><img src="./favicon.svg" alt="" width="28" height="28" />Ein Anchor</a>
        <a className="bar-link" href="#publish">Publish a repository</a>
      </header>
      <main id="main" tabIndex={-1}>
        <div className="intro">
          <h1>Verify a Git repository</h1>
          <p>Check the bundle hash and get a clone command.</p>
        </div>

        <form onSubmit={submit} noValidate>
          <label htmlFor="target">CID, handle or record address</label>
          <div className="field">
            <input
              ref={input} id="target" name="target" type="text" inputMode="url" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
              placeholder="bafkrei… or at://…" value={text} onChange={(e) => setText(e.target.value)}
              aria-invalid={error?.field === "input"} aria-describedby={error?.field === "input" ? "target-error" : undefined}
            />
            <button type="submit" className="button button-primary">Verify</button>
          </div>
          {error?.field === "input" && <p className="error" id="target-error">{error.message}</p>}
          <details ref={settings} className="settings">
            <summary>Change gateways</summary>
            <label htmlFor="gateways">Gateways, one per line</label>
            <textarea
              ref={gatewayField} id="gateways" rows={4} spellCheck={false} autoCapitalize="none" value={gatewayText} onChange={(e) => setGatewayText(e.target.value)}
              aria-invalid={error?.field === "gateways"} aria-describedby={error?.field === "gateways" ? "gateways-error" : "gateways-hint"}
            />
            {error?.field === "gateways"
              ? <p className="error" id="gateways-error">{error.message}</p>
              : <p className="quiet" id="gateways-hint">{NEEDED} different servers must send matching bytes. Each one sees your IP address and the CID.</p>}
          </details>
        </form>

        <p className="visually-hidden" role="status">{announcement}</p>

        <section ref={output} className="output" aria-label="Result" aria-busy={busy}>
          {view.kind === "report" && (
            <Result
              report={view.report} onFile={(f) => void file(view.report, f)}
              onLarge={() => void start(view.report.input, true)} onRetry={() => void start(view.report.input)}
            />
          )}
          {view.kind === "listing" && (
            <div className="verdict is-working"><Icon name="wait" /><div><h2>Looking up {view.authority}</h2><p>Reading place.ein.repo records from its PDS.</p></div></div>
          )}
          {view.kind === "error" && (
            <div className="verdict is-unavailable"><Icon name="open" /><div><h2>{view.title}</h2><p>{view.message}</p></div></div>
          )}
          {view.kind === "list" && (view.records.length === 0 ? (
            <div className="verdict is-unavailable">
              <Icon name="open" />
              <div><h2>No repositories published yet</h2><p>{view.authority} has no valid place.ein.repo records. <a href="#publish">Publish a repository</a>, or check a sample below.</p></div>
            </div>
          ) : (
            <>
              <h2>Repositories from {view.authority}</h2>
              <ul className="repos">
                {view.records.map((r) => {
                  const v = r.value as unknown as RepoRecord;
                  return (
                    <li key={r.uri}>
                      <Tile hex={v.bundleSha256} />
                      <div><strong>{v.repoUrl}</strong><span className="quiet">Commit <code>{v.headCommit.slice(0, 12)}</code></span></div>
                      <button type="button" className="button" onClick={(e) => pick(r.uri, e)}>Verify<span className="visually-hidden"> {v.repoUrl}</span></button>
                    </li>
                  );
                })}
              </ul>
            </>
          ))}
        </section>

        <section aria-labelledby="samples">
          <h2 id="samples">Try a sample</h2>
          <ul className="repos">
            {samples.map((s) => (
              <li key={s.manifestCid}>
                <Tile hex={s.sha256} />
                <div><strong>{s.name}</strong><span className="quiet">{s.host}, commit <code>{s.headCommit.slice(0, 12)}</code></span></div>
                <button type="button" className="button" onClick={(e) => pick(s.manifestCid, e)}>Verify<span className="visually-hidden"> {s.name}</span></button>
              </li>
            ))}
          </ul>
          <p className="quiet note">Each tile draws a bundle’s SHA-256, so equal hashes draw equal tiles.</p>
        </section>

        <section id="publish" aria-labelledby="publish-title">
          <h2 id="publish-title">Publish a repository</h2>
          <p>Run the converter from this site’s source folder with Node, git and an IPFS node. It works with any public Tangled or GitHub repository.</p>
          <p>Set <code>REPO_URL</code> to your public Tangled or GitHub repository URL and <code>ATPROTO_HANDLE</code> to your own handle before running this command.</p>
          <Command text={CLONE_CLI} label="Converter command" />
          <ol className="steps">
            <li>The converter packs every branch and tag into one bundle. The same HEAD, branch and tag references, and Git objects produce the same bundle bytes.</li>
            <li>It pins the bundle and a manifest to your IPFS node, and prints both CIDs.</li>
            <li>It writes two unsigned ATProto records. Sign and post them with your own account.</li>
          </ol>
        </section>

        <section aria-labelledby="limits">
          <h2 id="limits">What a pass means</h2>
          <p>The bytes are the ones the CID names, and the bundle lists the published commit as HEAD. It does not mean the code is safe to run, and it does not check the record’s signature.</p>
          <p>This page has no server and no trackers. It contacts only the gateways above, the account’s PDS, and the public directories that find an account.</p>
        </section>
      </main>
    </>
  );
}
