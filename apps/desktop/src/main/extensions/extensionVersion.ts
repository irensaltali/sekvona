/**
 * Compare two dotted numeric version strings (e.g. "1.50.0" vs "1.9.0").
 * Returns >0 if a is newer, <0 if older, 0 if equal. Non-numeric / missing
 * segments (incl. the "" legacy version) sort as 0, so a real version always
 * wins over a legacy blank. Numeric-per-segment, so "1.50" > "1.9" correctly.
 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".");
  const pb = b.split(".");
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = Number.parseInt(pa[i] ?? "0", 10) || 0;
    const nb = Number.parseInt(pb[i] ?? "0", 10) || 0;
    if (na !== nb) return na - nb;
  }
  return 0;
}
