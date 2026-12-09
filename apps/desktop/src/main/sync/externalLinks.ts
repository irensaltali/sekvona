const ALLOWED_HOST = "irensaltali.com";

/** Allow the attribution page and public skill catalog detail pages. */
export function isAllowedExternalUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.port !== "") return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  if (parsed.search !== "" || parsed.hash !== "") return false;
  if (parsed.hostname === "skills.sh")
    return /^\/site\/[a-z0-9.-]+\/[a-z0-9_-]+$/i.test(parsed.pathname);
  if (parsed.hostname !== ALLOWED_HOST) return false;
  if (parsed.pathname !== "" && parsed.pathname !== "/") return false;
  return true;
}
