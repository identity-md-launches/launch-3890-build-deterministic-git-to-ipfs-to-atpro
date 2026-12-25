// Public, unauthenticated ATProto reads: handle to DID, DID to PDS, and record XRPC.
export const PUBLIC_PDS = "https://pds.ein.place";
const RESOLVERS = [PUBLIC_PDS, "https://public.api.bsky.app"];

export interface Identity {
  did: string;
  handle: string | null;
  pds: string;
}

export interface FoundRecord {
  uri: string;
  cid: string;
  value: Record<string, unknown>;
}

export const isDid = (s: string) => /^did:(?:plc:[a-z2-7]{24}|web:[A-Za-z0-9.-]+(?:%3A\d+)?)$/.test(s);
export const isHandle = (s: string) =>
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s);

export function parseAtUri(text: string): { authority: string; collection: string; rkey: string } | null {
  const m = /^at:\/\/([^/\s]+)\/([a-zA-Z0-9.-]+)\/([A-Za-z0-9._:~-]{1,512})$/.exec(text);
  if (!m || !(isDid(m[1]!) || isHandle(m[1]!))) return null;
  return { authority: m[1]!, collection: m[2]!, rkey: m[3]! };
}

export async function getJson(url: string): Promise<any> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(20_000),
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(typeof body?.message === "string" ? body.message : `answered with status ${res.status}`);
  }
  return body;
}

async function resolveHandle(handle: string): Promise<string> {
  const query = `/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`;
  const lookups = [
    ...RESOLVERS.map((r) => async () => (await getJson(r + query)).did as unknown),
    async () => {
      const res = await fetch(`https://${handle}/.well-known/atproto-did`, {
        signal: AbortSignal.timeout(20_000), credentials: "omit", referrerPolicy: "no-referrer",
      });
      return res.ok ? (await res.text()).trim() : "";
    },
  ];
  let silent = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    silent = false;
    try {
      return await Promise.any(
        lookups.map(async (lookup) => {
          const did = await lookup().catch((e: Error) => {
            // fetch reports a network failure as TypeError and a timeout as TimeoutError
            if (e instanceof TypeError || e.name === "TimeoutError") silent = true;
            throw e;
          });
          if (typeof did !== "string" || !isDid(did)) throw new Error("no DID");
          return did;
        }),
      );
    } catch {
      if (!silent) break;
    }
  }
  throw new Error(
    silent
      ? `Unable to look up ${handle}, because not every directory answered. Try again, or use the DID.`
      : `Unable to find the handle ${handle}. Check the spelling, or use the DID.`,
  );
}

export async function resolveIdentity(authority: string): Promise<Identity> {
  const did = isDid(authority) ? authority : await resolveHandle(authority);
  const docUrl = did.startsWith("did:plc:")
    ? `https://plc.directory/${did}`
    : `https://${did.slice(8).replace("%3A", ":")}/.well-known/did.json`;
  const doc = await getJson(docUrl).catch((e) => {
    throw new Error(`Unable to read the DID document for ${did}: ${e.message}`);
  });
  if (doc?.id !== did) throw new Error(`The DID document does not belong to ${did}`);
  const aka: string[] = Array.isArray(doc.alsoKnownAs) ? doc.alsoKnownAs : [];
  if (did !== authority && !aka.some((a) => a.toLowerCase() === `at://${authority.toLowerCase()}`)) {
    throw new Error(`${did} does not claim the handle ${authority}, so the handle is not proven.`);
  }
  const service = (Array.isArray(doc.service) ? doc.service : []).find(
    (s: any) => String(s?.id).endsWith("#atproto_pds") && s?.type === "AtprotoPersonalDataServer",
  );
  const pds = String(service?.serviceEndpoint ?? "");
  if (!/^https:\/\/[^/\s?#]+\/?$/.test(pds)) throw new Error(`${did} does not name an https PDS`);
  const handle = aka.find((a) => a.startsWith("at://"))?.slice(5) ?? null;
  return { did, handle, pds: pds.replace(/\/$/, "") };
}

export async function getRecord(id: Identity, collection: string, rkey: string): Promise<FoundRecord> {
  const q = new URLSearchParams({ repo: id.did, collection, rkey });
  const r = await getJson(`${id.pds}/xrpc/com.atproto.repo.getRecord?${q}`);
  if (typeof r?.uri !== "string" || typeof r?.cid !== "string" || typeof r?.value !== "object" || !r.value) {
    throw new Error("The PDS answer is not a record");
  }
  if (r.uri !== `at://${id.did}/${collection}/${rkey}`) throw new Error("The PDS returned a different record");
  return r;
}

/** Reads up to 500 records, newest first. */
export async function listRecords(id: Identity, collection: string): Promise<FoundRecord[]> {
  const out: FoundRecord[] = [];
  let cursor = "";
  for (let page = 0; page < 5; page++) {
    const q = new URLSearchParams({ repo: id.did, collection, limit: "100", ...(cursor ? { cursor } : {}) });
    const r = await getJson(`${id.pds}/xrpc/com.atproto.repo.listRecords?${q}`);
    const records = Array.isArray(r?.records) ? r.records : [];
    out.push(...records);
    cursor = typeof r?.cursor === "string" ? r.cursor : "";
    if (!cursor || records.length === 0) break;
  }
  return out;
}
