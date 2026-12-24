require("dotenv").config();
const mongoose = require("mongoose");
const connectDB = require("../config/db");
const Product = require("../models/Product");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GENERIC = new Set(["the", "a", "an", "for", "with", "and", "of", "in", "on", "set", "pack", "piece", "pcs", "size", "new"]);
const BAD_ALT = ["portrait", "selfie", "headshot", "smiling", "posing", "model"];

function cleanWords(name) {
  return name.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/)
    .filter((w) => w && !/\d/.test(w) && !GENERIC.has(w));
}

function makeVariants(words) {
  const list = [words.join(" ")];
  if (words.length > 2) list.push(words.slice(-2).join(" "));
  if (words.length > 1) list.push(words[words.length - 1]);
  return [...new Set(list.filter(Boolean))];
}

const pexelsCache = new Map();
async function pexels(query) {
  if (!process.env.PEXELS_API_KEY) return [];
  if (pexelsCache.has(query)) return pexelsCache.get(query);
  try {
    const resp = await fetch("https://api.pexels.com/v1/search?query=" + encodeURIComponent(query) + "&per_page=40",
      { headers: { Authorization: process.env.PEXELS_API_KEY } });
    if (resp.status === 429) {
      console.log("   (Pexels rate limit, waiting 60s...)");
      await sleep(60000);
      return [];
    }
    if (!resp.ok) return [];
    const d = await resp.json();
    const photos = (d.photos || [])
      .map((p) => ({ url: p.src && (p.src.large || p.src.medium), alt: (p.alt || "").toLowerCase() }))
      .filter((p) => p.url);
    pexelsCache.set(query, photos);
    return photos;
  } catch (e) {
    return [];
  }
}

const pixabayCache = new Map();
async function pixabay(query) {
  if (!process.env.PIXABAY_API_KEY) return [];
  if (pixabayCache.has(query)) return pixabayCache.get(query);
  try {
    const resp = await fetch("https://pixabay.com/api/?key=" + process.env.PIXABAY_API_KEY +
      "&q=" + encodeURIComponent(query) + "&image_type=photo&per_page=30&safesearch=true");
    if (!resp.ok) return [];
    const d = await resp.json();
    const photos = (d.hits || [])
      .map((h) => ({ url: h.largeImageURL || h.webformatURL, alt: (h.tags || "").toLowerCase() }))
      .filter((p) => p.url);
    pixabayCache.set(query, photos);
    return photos;
  } catch (e) {
    return [];
  }
}

async function findImage(name, used) {
  const words = cleanWords(name);
  const keywords = words.map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));
  const variants = makeVariants(words);
  const pick = (list, needKeyword) => {
    for (const p of list) {
      if (used.has(p.url)) continue;
      if (BAD_ALT.some((b) => p.alt.includes(b))) continue;
      if (needKeyword && !keywords.some((k) => p.alt.includes(k))) continue;
      return p.url;
    }
    return null;
  };

  for (const v of variants) {
    const u = pick(await pexels(v), true);
    if (u) return { url: u, how: "A" };
  }
  for (const v of variants) {
    const u = pick(await pixabay(v), true);
    if (u) return { url: u, how: "A" };
  }
  for (const v of variants.slice(0, 2)) {
    const u = pick((await pexels(v)).slice(0, 10), false);
    if (u) return { url: u, how: "B" };
  }
  const u = pick((await pixabay(variants[0])).slice(0, 10), false);
  if (u) return { url: u, how: "B" };
  return null;
}

async function run() {
  await connectDB();
  const all = await Product.find({}, "name category image");
  const used = new Set(all.filter((p) => p.image && !p.image.startsWith("data:image/svg")).map((p) => p.image));
  const missing = all.filter((p) => !p.image || p.image.startsWith("data:image/svg"));
  console.log("Total: " + all.length + " | Need a photo: " + missing.length + "\n");

  const toCheck = [];
  const stillMissing = [];
  let fixed = 0;

  for (const p of missing) {
    try {
      const r = await findImage(p.name, used);
      if (!r) {
        stillMissing.push(p.name);
        console.log("[--] No photo found: " + p.name);
      } else {
        await Product.updateOne({ _id: p._id }, { $set: { image: r.url } });
        used.add(r.url);
        fixed++;
        if (r.how === "B") toCheck.push(p.name);
        console.log((r.how === "A" ? "[OK] " : "[OK-check] ") + p.name);
      }
    } catch (err) {
      stillMissing.push(p.name);
      console.log("[ERR] " + p.name + ": " + err.message);
    }
    await sleep(1500);
  }

  console.log("\n---- Done ----");
  console.log("Fixed: " + fixed + " | Still missing: " + stillMissing.length);
  if (toCheck.length) console.log("\nPlease look at these on the site (looser match):\n - " + toCheck.join("\n - "));
  if (stillMissing.length) console.log("\nStill placeholder:\n - " + stillMissing.join("\n - "));
  console.log("\nHard-refresh the site (Ctrl+Shift+R).");
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error("Script crashed:", err);
  process.exit(1);
});
