/**
 * One-off maintenance script: earlier versions of this tool stored the first
 * mp4 Shopify returned, usually 480p. This points existing entries at HD:
 *   - custom.color_media  (main gallery):  `url`   → best mp4 up to 1080p
 *   - custom.color_videos (small previews): `hdUrl` → same; `url` stays as is
 *
 * Dry run (default, writes nothing):
 *   node --env-file=.env.local scripts/upgrade-video-quality.mjs
 * Write:
 *   node --env-file=.env.local scripts/upgrade-video-quality.mjs --apply
 *
 * Idempotent. With --apply, original values are first saved to a local
 * backup file, and each write uses compareDigest so an edit made in the
 * meantime is never overwritten.
 */
import { writeFileSync } from "node:fs";

const apply = process.argv.includes("--apply");
const domain = process.env.SHOPIFY_STORE_DOMAIN;
const token = process.env.SHOPIFY_ADMIN_TOKEN;
const version = process.env.SHOPIFY_API_VERSION || "2025-10";
if (!domain || !token) {
  console.error("SHOPIFY_STORE_DOMAIN and SHOPIFY_ADMIN_TOKEN must be set.");
  process.exit(1);
}

async function gql(query, variables) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://${domain}/admin/api/${version}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new Error(`Admin API ${res.status}: ${(await res.text()).slice(0, 400)}`);
    const json = await res.json();
    if (!json.errors) return json.data;
    const throttled = json.errors.some?.((e) => e.extensions?.code === "THROTTLED");
    if (!throttled || attempt >= 5) throw new Error(JSON.stringify(json.errors));
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// 1. Collect every configured product.
const fields = []; // { product, ownerId, key, digest, original, map }
let cursor = null;
do {
  const { products } = await gql(
    `query ($cursor: String) {
      products(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id title
          media: metafield(namespace: "custom", key: "color_media") { value compareDigest }
          videos: metafield(namespace: "custom", key: "color_videos") { value compareDigest }
        }
      }
    }`,
    { cursor },
  );
  for (const p of products.nodes) {
    for (const [key, mf] of [["color_media", p.media], ["color_videos", p.videos]]) {
      if (!mf) continue;
      const map = JSON.parse(mf.value);
      if (!map?.colors) continue;
      fields.push({ product: p.title, ownerId: p.id, key, digest: mf.compareDigest, original: mf.value, map });
    }
  }
  cursor = products.pageInfo.hasNextPage ? products.pageInfo.endCursor : null;
} while (cursor);

const entriesOf = ({ key, map }) =>
  Object.entries(map.colors).flatMap(([color, c]) =>
    (key === "color_media"
      ? (c.media ?? []).filter((m) => m.kind === "upload" && m.type === "video")
      : (c.videos ?? [])
    ).map((entry) => ({ color, entry })),
  );

// 2. Look up the best mp4 (up to 1080p) of every referenced video.
const ids = [...new Set(fields.flatMap((f) => entriesOf(f).map(({ entry }) => entry.fileId)))];
const best = new Map();
for (let i = 0; i < ids.length; i += 50) {
  const { nodes } = await gql(
    `query ($ids: [ID!]!) {
      nodes(ids: $ids) { ... on Video { id sources { url format width height } } }
    }`,
    { ids: ids.slice(i, i + 50) },
  );
  for (const n of nodes) {
    const hd = (n?.sources ?? [])
      .filter((s) => s.format === "mp4" && s.height <= 1080)
      .sort((a, b) => b.height - a.height)[0];
    if (hd) best.set(n.id, hd);
  }
}

// 3. Compute the changes.
const label = (url) => url?.match(/\.((?:SD|HD)-\d+p)/)?.[1] ?? (url ? "?" : "none");
const changed = [];
let count = 0;
let missing = 0;
for (const f of fields) {
  const target = f.key === "color_media" ? "url" : "hdUrl";
  const lines = [];
  for (const { color, entry } of entriesOf(f)) {
    const hd = best.get(entry.fileId);
    if (!hd) {
      missing++;
      console.log(`! no mp4 found: ${f.product} / ${color} / ${entry.filename}`);
      continue;
    }
    if (entry[target] === hd.url) continue;
    lines.push(`    ${color} / ${entry.filename}: ${label(entry[target])} -> ${label(hd.url)} (${hd.width}x${hd.height})`);
    entry[target] = hd.url;
  }
  if (lines.length) {
    count += lines.length;
    changed.push(f);
    console.log(`${f.product} [${f.key}]\n${lines.join("\n")}`);
  }
}
const products = new Set(changed.map((f) => f.ownerId)).size;
console.log(`\n${count} video entries in ${changed.length} metafields across ${products} products; ${missing} without mp4.`);

if (!apply) {
  console.log("Dry run: nothing written. Re-run with --apply to write.");
} else if (changed.length) {
  // 4. Back up, then write.
  const backup = `video-quality-backup-${Date.now()}.json`;
  writeFileSync(
    backup,
    JSON.stringify(changed.map(({ product, ownerId, key, original }) => ({ product, ownerId, key, value: original })), null, 2),
  );
  console.log(`Originals saved to ${backup}`);
  let failed = 0;
  const queue = [...changed];
  const worker = async () => {
    for (let f; (f = queue.shift()); ) {
      const { metafieldsSet } = await gql(
        `mutation ($metafields: [MetafieldsSetInput!]!) {
          metafieldsSet(metafields: $metafields) { userErrors { message } }
        }`,
        {
          metafields: [
            { ownerId: f.ownerId, namespace: "custom", key: f.key, type: "json", value: JSON.stringify(f.map), compareDigest: f.digest },
          ],
        },
      );
      if (metafieldsSet.userErrors.length) {
        failed++;
        console.error(`x ${f.product} [${f.key}]: ${metafieldsSet.userErrors.map((e) => e.message).join("; ")}`);
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  console.log(`Wrote ${changed.length - failed}, failed ${failed}.`);
  if (failed) process.exitCode = 1;
}
