/**
 * Draws a SHA-256 as a quilt of 64 half-squares, one per hex digit. Two bits choose the
 * rotation and two choose the tone, so equal hashes draw equal tiles and nothing is lost.
 */
const TURNS = ["0 0H10V10Z", "10 0V10H0Z", "10 10H0V0Z", "0 10V0H10Z"];

export function Tile({ hex, label }: { hex: string | null; label?: string }) {
  const paths = ["", "", "", ""];
  if (hex) {
    [...hex].forEach((digit, i) => {
      const n = parseInt(digit, 16);
      const [first, ...rest] = TURNS[n & 3]!.split(/(?=[HV])/);
      const [x, y] = first!.split(" ").map(Number) as [number, number];
      const dx = (i % 8) * 10;
      const dy = Math.floor(i / 8) * 10;
      const moves = rest.join("").replace(/([HV])(\d+)/g, (_, axis: string, v: string) => axis + (Number(v) + (axis === "H" ? dx : dy)));
      paths[n >> 2] += `M${x + dx} ${y + dy}${moves}`;
    });
  }
  return (
    <svg className={hex ? "tile" : "tile tile-empty"} viewBox="0 0 80 80" {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      {paths.map((d, i) => d && <path key={i} className={`tone-${i}`} d={d} />)}
    </svg>
  );
}
