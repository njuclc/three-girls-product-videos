# Product color video config

An internal tool (Next.js, deployable on Vercel) for configuring the demo video
that plays when a shopper clicks each fabric color on a Shopify product.

It does four things:

1. **Search products** in your Shopify store.
2. **Show a product's fabric colors** — parsed from the storefront product page
   `<script data-free-swatch-variants="json">`, with automatic fallback to the
   `custom.free_swatch` metafield (so it works even on password-protected dev
   stores).
3. **Upload a video per color** to Shopify Files and save the result into the
   product's `custom.color_videos` JSON metafield.
4. **Configure a per-color gallery media set** (images + videos, upload or
   reference existing product media) saved into the product's
   `custom.color_media` JSON metafield. The theme swaps the PDP main image
   area to this set when the color is selected; colors with no set fall back
   to the product's own media. See `docs/color-media-metafield.md`.

Unlike a Shopify embedded app, this needs **no Partner app, no OAuth and no
tunnel** — it talks to the Admin API with a custom-app access token.

## 1. Create a Shopify Admin API token

In your store admin: **Settings → Apps and sales channels → Develop apps →
Create an app**. Under **Configuration → Admin API integration**, grant:

- `read_products`, `write_products`
- `read_files`, `write_files`

**Install** the app, then reveal the **Admin API access token** (`shpat_...`).

## 2. Configure environment

Copy `.env.example` to `.env.local` and fill in:

| Variable | Description |
| --- | --- |
| `SHOPIFY_STORE_DOMAIN` | e.g. `three-girls-develop.myshopify.com` |
| `SHOPIFY_ADMIN_TOKEN` | the `shpat_...` token |
| `SHOPIFY_API_VERSION` | e.g. `2025-10` |
| `APP_PASSWORD` | password that gates this tool (leave empty only for local dev) |

## 3. Run locally

```bash
npm install
npm run dev
# open http://localhost:3000
```

## 4. Deploy to Vercel

```bash
npm i -g vercel   # if needed
vercel            # link/create the project
vercel --prod
```

Set the four environment variables in **Vercel → Project → Settings →
Environment Variables** (same names as above). Redeploy.

## How video upload works (and why)

Vercel serverless functions cap request bodies at ~4.5 MB, so the video bytes
**never pass through the server**:

1. Browser → `POST /api/upload/stage` → server calls `stagedUploadsCreate` and
   returns a Shopify staged upload target.
2. Browser uploads the file **directly** to that target.
3. Browser → `POST /api/upload/register` → server calls `fileCreate` and writes
   the entry into the `custom.color_videos` metafield.

Shopify transcodes videos asynchronously, so a freshly uploaded video shows as
`PROCESSING` until you click **Refresh status** (which fills in the playable
CDN URL).

### Reusing videos that are already uploaded

Shopify plans cap the number of videos (1000 on the current plan), so the tool
avoids creating a second copy of the same video:

- **Pick from the library** — "从已上传视频选择…" lists every video in Shopify
  Files (`GET /api/video-library`), searchable by filename.
- **Automatic reuse** — before uploading, the browser looks for a video with the
  same byte size and the same duration (±0.5 s; size alone when a duration is
  unknown). On a match it sends the existing `fileId` to the register route
  instead of uploading. If that file has been deleted (404), it uploads normally.

One file may therefore be referenced by many colors and products. Removing a
video in this tool only drops that color's reference and never deletes the file.
**Deleting a file in Shopify admin breaks every place that uses it.**

### Working in the tool

- Colors are tabs, each showing what is set; the first tab is the default video
  list (`__default__`). The open product is kept in the URL (`?product=<id>`).
- Drag a tile to reorder it: anywhere on the picture with a mouse, the ⠿ handle
  on touch screens, Esc to cancel. The arrow buttons do the same from the
  keyboard (`src/app/use-drag-order.ts`).
- Every change is saved immediately and is live on the storefront. Removing an
  item asks for confirmation first.
- Saves are sent one at a time: each one rewrites a whole metafield, so parallel
  saves could drop each other's changes. This only covers one browser tab — two
  people editing the same product at once can still overwrite each other.
- Interface code: `src/app/config-tool.tsx` (state and saving) and
  `src/app/config-parts.tsx` (lists, pickers, dialogs).

## The metafield it writes — `custom.color_videos` (type `json`)

```json
{
  "version": 1,
  "colors": {
    "Linen White": {
      "variantId": 123456789,
      "videos": [
        {
          "fileId": "gid://shopify/Video/123",
          "url": "https://cdn.shopify.com/videos/.../file.mp4",
          "filename": "white.mp4",
          "status": "READY"
        }
      ]
    }
  }
}
```

Your theme reads this keyed by color name (`public_title`) to swap the `<video>`
when a swatch is clicked.
