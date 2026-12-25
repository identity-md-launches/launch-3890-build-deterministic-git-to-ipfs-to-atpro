// Reads the plain-text header of a git bundle.
export interface BundleHeader {
  version: 2 | 3;
  objectFormat: "sha1" | "sha256";
  refs: { name: string; oid: string }[];
  head: string | null;
  prerequisites: number;
}

export function readBundleHeader(bytes: Uint8Array): BundleHeader | null {
  const magic = new TextDecoder("latin1").decode(bytes.subarray(0, 16));
  const version = magic.startsWith("# v2 git bundle\n")
    ? 2
    : magic.startsWith("# v3 git bundle\n")
      ? 3
      : null;
  if (!version) return null;
  let end = 16;
  while (end < bytes.length && !(bytes[end] === 10 && bytes[end - 1] === 10)) end++;
  if (end >= bytes.length) return null;
  const header: BundleHeader = {
    version,
    objectFormat: "sha1",
    refs: [],
    head: null,
    prerequisites: 0,
  };
  for (const line of new TextDecoder().decode(bytes.subarray(16, end)).split("\n")) {
    if (!line) continue;
    if (line.startsWith("@")) {
      if (line === "@object-format=sha256") header.objectFormat = "sha256";
      else if (line !== "@object-format=sha1") return null;
    } else if (line.startsWith("-")) header.prerequisites++;
    else {
      const m = /^([0-9a-f]{40}(?:[0-9a-f]{24})?) (.+)$/.exec(line);
      if (!m) return null;
      header.refs.push({ oid: m[1]!, name: m[2]! });
      if (m[2] === "HEAD") header.head = m[1]!;
    }
  }
  return header;
}
