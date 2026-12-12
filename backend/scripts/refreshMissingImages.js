require("dotenv").config();
const mongoose = require("mongoose");
const connectDB = require("../config/db");
const Product = require("../models/Product");
const { getRealProductImage, resetUsedImages } = require("../utils/imageMatcher");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function checkPexelsQuota() {
  if (!process.env.PEXELS_API_KEY) {
    console.log("Pexels key: not set (skipping quota check)\n");
    return true;
  }
  try {
    const resp = await fetch("https://api.pexels.com/v1/search?query=shoes&per_page=1", {
      headers: { Authorization: process.env.PEXELS_API_KEY },
    });
    const remaining = resp.headers.get("x-ratelimit-remaining");
    const reset = resp.headers.get("x-ratelimit-reset");
    console.log("Pexels check -> HTTP " + resp.status + ", requests remaining this hour: " + (remaining ?? "unknown"));
    if (reset) console.log("Pexels limit resets at: " + new Date(Number(reset) * 1000).toLocaleString());
    if (resp.status === 401) {
      console.log("Pexels says the API key is invalid. Check PEXELS_API_KEY in .env.\n");
      return false;
    }
    if (resp.status === 429 || remaining === "0") {
      console.log("Pexels limit is used up. Wait until the reset time above, then run this again.\n");
      return false;
    }
    console.log("");
    return true;
  } catch (err) {
    console.log("Pexels check failed (" + err.message + "). Check your internet connection.\n");
    return false;
  }
}

async function run() {
  await connectDB();
  const ok = await checkPexelsQuota();
  if (!ok) {
    await mongoose.disconnect();
    return;
  }

  const all = await Product.find({}, "name category image");
  const usedByOthers = new Set(
    all.filter((p) => p.image && !p.image.startsWith("data:image/svg")).map((p) => p.image)
  );
  const missing = all.filter((p) => !p.image || p.image.startsWith("data:image/svg"));

  console.log("Total products: " + all.length + " | Need a photo: " + missing.length + "\n");
  if (!missing.length) {
    await mongoose.disconnect();
    return;
  }

  resetUsedImages();
  let fixed = 0;
  let stillMissing = 0;

  for (const p of missing) {
    try {
      const image = await getRealProductImage(p.name, p.category);
      const isPlaceholder = image.startsWith("data:image/svg");
      const isDuplicate = usedByOthers.has(image);
      if (isPlaceholder || isDuplicate) {
        stillMissing++;
        console.log("[--] Still no photo: " + p.name + (isDuplicate ? " (only a duplicate was found)" : ""));
      } else {
        await Product.updateOne({ _id: p._id }, { $set: { image } });
        usedByOthers.add(image);
        fixed++;
        console.log("[OK] Fixed: " + p.name);
      }
    } catch (err) {
      stillMissing++;
      console.log("[ERR] " + p.name + ": " + err.message);
    }
    await sleep(2000);
  }

  console.log("\n---- Done ----");
  console.log("Fixed:         " + fixed);
  console.log("Still missing: " + stillMissing);
  console.log("Hard-refresh the site (Ctrl+Shift+R). Run this script again later for the rest.");
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error("Script crashed:", err);
  process.exit(1);
});
