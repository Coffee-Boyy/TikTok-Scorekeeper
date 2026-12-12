import { readFile, rename, writeFile } from "node:fs/promises";

const CATALOG_URL = "https://api.eulerstream.com/webcast/gifts";
const REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

async function fetchRegion(region, fetcher) {
  const requestUrl = new URL(CATALOG_URL);
  requestUrl.search = new URLSearchParams({ region, webcast_language: "en", redirect: "false" });
  const options = { redirect: "error", signal: AbortSignal.timeout(8_000) };
  const response = await fetcher(requestUrl, options);
  if (!response.ok) throw new Error(`Gift catalog request failed (${response.status})`);

  const { url } = await response.json();
  const downloadUrl = new URL(url);
  const host = downloadUrl.hostname;
  const isEulerHost = host === "eulerstream.com" || host.endsWith(".eulerstream.com");
  const isEulerStorage = host.startsWith("eulerstream-tiktok.") && host.endsWith(".r2.cloudflarestorage.com");
  if (downloadUrl.protocol !== "https:" || downloadUrl.username || downloadUrl.password || downloadUrl.port || (!isEulerHost && !isEulerStorage)) {
    throw new Error("Unexpected gift catalog download URL");
  }

  const download = await fetcher(downloadUrl, options);
  if (!download.ok) throw new Error(`Gift catalog download failed (${download.status})`);
  const payload = await download.json();
  const gifts = payload?.data?.gifts;
  if (!Array.isArray(gifts)) throw new Error("Gift catalog has no gift list");
  const names = [...new Set(gifts.map(gift => typeof gift?.name === "string" ? gift.name.trim() : "").filter(Boolean))];
  if (!names.length) throw new Error("Gift catalog contains no named gifts");
  return names;
}

export async function loadRoutingGiftCatalog(cachePath, localeCountry, fetcher = fetch) {
  const locale = localeCountry?.toUpperCase();
  const regions = [...new Set(["US", "PH", "VN", locale])].filter(region => /^[A-Z]{2}$/.test(region));
  const cached = await readFile(cachePath, "utf8").then(JSON.parse).catch(() => ({}));
  const entries = Object.fromEntries(regions.map(region => [region, cached?.[region]]).filter(([, entry]) =>
    Array.isArray(entry?.names) && entry.names.length && entry.names.every(name => typeof name === "string")));
  const now = Date.now();
  const stale = regions.filter(region => {
    const age = now - entries[region]?.updatedAt;
    return !(age >= 0 && age < REFRESH_INTERVAL_MS);
  });
  const refreshed = await Promise.allSettled(stale.map(async region => ({
    region, names: await fetchRegion(region, fetcher), updatedAt: Date.now()
  })));

  const successful = refreshed.filter(result => result.status === "fulfilled").map(result => result.value);
  if (successful.length) {
    for (const { region, ...entry } of successful) entries[region] = entry;
    const temporaryPath = `${cachePath}.tmp`;
    try {
      await writeFile(temporaryPath, JSON.stringify(entries), "utf8");
      await rename(temporaryPath, cachePath);
    } catch (error) {
      console.error("Could not cache gift catalog", error.message);
    }
  }
  return [...new Set(Object.values(entries).flatMap(entry => entry.names))];
}
