// DAG-CBOR encoding for ATProto records, enough to recompute a record's CID.
import { CODEC_DAG_CBOR, concat, makeCid, parseCid, sha256, type Cid } from "./cid.ts";

const utf8 = new TextEncoder();

function head(major: number, n: number): Uint8Array {
  if (n < 24) return new Uint8Array([(major << 5) | n]);
  if (n < 0x100) return new Uint8Array([(major << 5) | 24, n]);
  const out = new Uint8Array(n < 0x10000 ? 3 : n < 0x100000000 ? 5 : 9);
  const view = new DataView(out.buffer);
  out[0] = (major << 5) | (out.length === 3 ? 25 : out.length === 5 ? 26 : 27);
  if (out.length === 3) view.setUint16(1, n);
  else if (out.length === 5) view.setUint32(1, n);
  else view.setBigUint64(1, BigInt(n));
  return out;
}

function encode(value: unknown): Uint8Array {
  if (value === null) return new Uint8Array([0xf6]);
  if (value === false) return new Uint8Array([0xf4]);
  if (value === true) return new Uint8Array([0xf5]);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error("ATProto records hold only whole numbers");
    return value >= 0 ? head(0, value) : head(1, -1 - value);
  }
  if (typeof value === "string") {
    const bytes = utf8.encode(value);
    return concat([head(3, bytes.length), bytes]);
  }
  if (Array.isArray(value)) return concat([head(4, value.length), ...value.map(encode)]);
  if (typeof value === "object") {
    const map = value as Record<string, unknown>;
    const keys = Object.keys(map).filter((k) => map[k] !== undefined);
    if (keys.length === 1 && keys[0] === "$link" && typeof map.$link === "string") {
      const cid = parseCid(map.$link);
      const bytes = concat([new Uint8Array([0, 1, cid.codec, 0x12, 0x20]), cid.digest]);
      return concat([new Uint8Array([0xd8, 42]), head(2, bytes.length), bytes]);
    }
    if (keys.length === 1 && keys[0] === "$bytes" && typeof map.$bytes === "string") {
      const bytes = Uint8Array.from(atob(map.$bytes), (c) => c.charCodeAt(0));
      return concat([head(2, bytes.length), bytes]);
    }
    const entries = keys.map((k) => ({ k: utf8.encode(k), v: map[k] }));
    // DAG-CBOR key order: shorter keys first, then bytewise
    entries.sort((a, b) => a.k.length - b.k.length || compareBytes(a.k, b.k));
    return concat([
      head(5, entries.length),
      ...entries.flatMap((e) => [head(3, e.k.length), e.k, encode(e.v)]),
    ]);
  }
  throw new Error(`Cannot encode ${typeof value} in a record`);
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

export async function recordCid(record: unknown): Promise<Cid> {
  return makeCid(CODEC_DAG_CBOR, await sha256(concat([encode(record)])));
}
