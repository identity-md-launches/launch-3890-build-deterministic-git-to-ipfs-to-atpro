// Pins through a Kubo node's RPC API and refuses a CID that differs from the local one.
import { openAsBlob } from "node:fs";
import { basename } from "node:path";
import { IMPORT } from "../src/core/cid.ts";

export async function kuboVersion(api: string): Promise<string> {
  const res = await fetch(`${api}/api/v0/version`, { method: "POST", signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return ((await res.json()) as { Version: string }).Version;
}

export async function pinFile(api: string, file: string, expected: string): Promise<void> {
  const q = new URLSearchParams({
    "cid-version": String(IMPORT.cidVersion),
    hash: IMPORT.hash,
    chunker: IMPORT.chunker,
    "raw-leaves": String(IMPORT.rawLeaves),
    "max-file-links": String(IMPORT.maxLinks),
    pin: "true",
    quieter: "true",
  });
  const form = new FormData();
  form.append("file", await openAsBlob(file), basename(file));
  const res = await fetch(`${api}/api/v0/add?${q}`, { method: "POST", body: form });
  const text = await res.text();
  if (!res.ok) throw new Error(`The IPFS node refused ${basename(file)}: ${text.trim()}`);
  const added = JSON.parse(text.trim().split("\n").pop()!) as { Hash: string };
  if (added.Hash !== expected) {
    throw new Error(`The IPFS node returned ${added.Hash} for ${basename(file)}, expected ${expected}`);
  }
}
