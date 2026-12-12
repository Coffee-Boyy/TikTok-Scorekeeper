import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadRoutingGiftCatalog } from "../src/routing-catalog.js";

test("combines regional catalogs, skips invalid entries, and reuses a fresh cache", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "routing-catalog-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cachePath = path.join(directory, "gifts.json");
  const regions = {
    US: ["Rose", "Finger Heart", " "],
    PH: ["Rose", "Friendship Necklace"],
    VN: ["Lucky Pig", null],
    CA: ["Canadian Rose"]
  };
  const requests = [];
  const fetcher = async url => {
    requests.push(url);
    if (url.hostname === "api.eulerstream.com") {
      const region = url.searchParams.get("region");
      return Response.json({ url: `https://eulerstream-tiktok.example.r2.cloudflarestorage.com/${region}` });
    }
    return Response.json({ data: { gifts: regions[url.pathname.slice(1)].map(name => ({ name })) } });
  };
  const expected = ["Rose", "Finger Heart", "Friendship Necklace", "Lucky Pig", "Canadian Rose"];

  assert.deepEqual(await loadRoutingGiftCatalog(cachePath, "ca", fetcher), expected);
  assert.equal(requests.length, 8);
  assert.deepEqual(await loadRoutingGiftCatalog(cachePath, "ca", fetcher), expected);
  assert.equal(requests.length, 8);
});

test("preserves stale regional names if refresh fails and accepts updates for other regions", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "routing-catalog-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cachePath = path.join(directory, "gifts.json");
  await writeFile(cachePath, JSON.stringify({
    US: { updatedAt: 0, names: ["Old U.S. Gift"] },
    PH: { updatedAt: Date.now(), names: ["Friendship Necklace"] },
    VN: { updatedAt: 0, names: ["Lucky Pig"] }
  }));
  const fetcher = async url => {
    if (url.hostname !== "api.eulerstream.com") {
      assert.equal(url.pathname, "/us");
      return Response.json({ data: { gifts: [{ name: "New U.S. Gift" }] } });
    }
    if (url.searchParams.get("region") === "US") {
      return Response.json({ url: "https://eulerstream-tiktok.example.r2.cloudflarestorage.com/us" });
    }
    return Response.json({ url: "http://localhost/unexpected" });
  };

  assert.deepEqual(await loadRoutingGiftCatalog(cachePath, "US", fetcher), ["New U.S. Gift", "Friendship Necklace", "Lucky Pig"]);
  const cache = JSON.parse(await readFile(cachePath, "utf8"));
  assert.ok(cache.US.updatedAt > 0);
  assert.equal(cache.VN.updatedAt, 0);
});
