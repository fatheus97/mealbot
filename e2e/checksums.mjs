// Do the files that the live app's page names match the checksums in it?
// public/sw.js keeps only files that do. If something in front of nginx ever
// rewrote them, everybody who has a kept version would stay on it for good, and
// nothing would show it. Run after every deploy (deploy.yml).
import { createHash } from "node:crypto";

const base = process.env.BASE_URL ?? "https://trymealbot.com";

async function get(path) {
  // Caddy holds a request for up to 30 s while the containers are swapped.
  const response = await fetch(base + path, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

const page = (await get("/app")).toString();
const files = [...page.matchAll(/(?:src|href)="(\/assets\/[^"]+)"(?: data-integrity="([^"]+)")?/g)];
if (files.length === 0) throw new Error("/app names no files");
for (const [, path, expected] of files) {
  const actual = `sha384-${createHash("sha384").update(await get(path)).digest("base64")}`;
  if (actual !== expected) throw new Error(`${path}: ${actual}, but the page says ${expected}`);
  console.log(`ok ${path}`);
}
