// CIDv1 and UnixFS in plain TypeScript. The CLI and the verifier page share this file,
// so the page recomputes a CID with exactly the code that produced it.

export type Bytes = Uint8Array<ArrayBuffer>;

export const CODEC_RAW = 0x55;
export const CODEC_DAG_PB = 0x70;
export const CODEC_DAG_CBOR = 0x71;

/** The one import layout this toolkit uses. It equals `ipfs add --cid-version=1` in Kubo. */
export const IMPORT = {
  cidVersion: 1,
  hash: "sha2-256",
  chunker: "size-262144",
  rawLeaves: true,
  maxLinks: 174,
} as const;
const CHUNK = 262144;

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

export async function sha256(bytes: Bytes): Promise<Bytes> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("SHA-256 needs a secure page. Open this page over https or on localhost.");
  }
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

export function concat(parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(value >>> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Bytes {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const c of text) {
    const v = ALPHABET.indexOf(c);
    if (v < 0) throw new Error(`"${c}" is not a base32 character`);
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 255);
    }
    value &= (1 << bits) - 1;
  }
  return new Uint8Array(out);
}

export interface Cid {
  codec: number;
  digest: Bytes;
  text: string;
}

export function makeCid(codec: number, digest: Uint8Array): Cid {
  const bytes = concat([new Uint8Array([1, codec, 0x12, 0x20]), digest]);
  return { codec, digest: new Uint8Array(digest), text: "b" + base32Encode(bytes) };
}

/** Reads a base32 CIDv1 with a sha2-256 digest. Everything else is refused with the reason. */
export function parseCid(text: string): Cid {
  if (/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(text)) {
    throw new Error("This is a CIDv0. Paste the CIDv1 form, which starts with baf.");
  }
  if (!/^b[a-z2-7]{20,}$/.test(text)) {
    throw new Error("This is not a base32 CIDv1. It should start with baf.");
  }
  const bytes = base32Decode(text.slice(1));
  if (bytes.length !== 36 || bytes[0] !== 1 || bytes[2] !== 0x12 || bytes[3] !== 0x20) {
    throw new Error("This CID is incomplete, or does not use CIDv1 with SHA-256.");
  }
  const cid = makeCid(bytes[1]!, bytes.slice(4));
  if (cid.text !== text) throw new Error("This CID has stray bits at the end. Copy it again.");
  return cid;
}

export function isCid(text: string): boolean {
  try {
    parseCid(text);
    return true;
  } catch {
    return false;
  }
}

function varint(n: number): number[] {
  const out: number[] = [];
  while (n > 127) {
    out.push((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}

interface Node {
  cid: Bytes;
  codec: number;
  digest: Bytes;
  /** bytes of file content below this node */
  fileSize: number;
  /** bytes of every block below and including this node, the dag-pb Tsize */
  dagSize: number;
}

const cidBytes = (codec: number, digest: Uint8Array) =>
  concat([new Uint8Array([1, codec, 0x12, 0x20]), digest]);

async function parent(children: Node[]): Promise<Node> {
  const parts: Uint8Array[] = [];
  for (const c of children) {
    const tsize = varint(c.dagSize);
    // PBLink: Hash (1), Name (2, present and empty as go-merkledag writes it), Tsize (3)
    const link = [0x0a, c.cid.length, ...c.cid, 0x12, 0x00, 0x18, ...tsize];
    parts.push(new Uint8Array([0x12, ...varint(link.length), ...link]));
  }
  const fileSize = children.reduce((n, c) => n + c.fileSize, 0);
  const data = [0x08, 0x02, 0x18, ...varint(fileSize)];
  for (const c of children) data.push(0x20, ...varint(c.fileSize));
  parts.push(new Uint8Array([0x0a, ...varint(data.length), ...data]));
  const block = concat(parts);
  const digest = await sha256(block);
  return {
    cid: cidBytes(CODEC_DAG_PB, digest),
    codec: CODEC_DAG_PB,
    digest,
    fileSize,
    dagSize: block.length + children.reduce((n, c) => n + c.dagSize, 0),
  };
}

/** The CIDv1 a file gets from `ipfs add --cid-version=1` (balanced DAG, raw leaves). */
export async function fileCid(bytes: Bytes): Promise<Cid> {
  let level: Node[] = [];
  for (let at = 0; at === 0 || at < bytes.length; at += CHUNK) {
    const chunk = bytes.subarray(at, at + CHUNK);
    const digest = await sha256(chunk);
    level.push({
      cid: cidBytes(CODEC_RAW, digest),
      codec: CODEC_RAW,
      digest,
      fileSize: chunk.length,
      dagSize: chunk.length,
    });
  }
  while (level.length > 1) {
    const next: Node[] = [];
    for (let i = 0; i < level.length; i += IMPORT.maxLinks) {
      next.push(await parent(level.slice(i, i + IMPORT.maxLinks)));
    }
    level = next;
  }
  return makeCid(level[0]!.codec, level[0]!.digest);
}

export interface CidCheck {
  ok: boolean;
  computed: Cid;
  sha256: string;
}

/** Recomputes the CID of `bytes` and compares it with the CID that was asked for. */
export async function checkCid(expected: Cid, bytes: Bytes): Promise<CidCheck> {
  const digest = await sha256(bytes);
  const computed =
    expected.codec === CODEC_RAW ? makeCid(CODEC_RAW, digest) : await fileCid(bytes);
  return { ok: computed.text === expected.text, computed, sha256: toHex(digest) };
}
