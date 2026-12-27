import { NextResponse } from "next/server";
import {
  getVideoFileStatus,
  readColorVideoMap,
  registerFile,
  writeColorVideoMap,
} from "@/lib/video";
import { guard } from "@/lib/api-auth";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Step 3 of upload: register the staged resource as a Shopify Video file — or,
 * when `fileId` is given, reuse a Video that already exists — and append it to the product's color_videos metafield. We do one quick status
 * check; the playable URL usually arrives later (resolve via /api/videos/refresh).
 */
export async function POST(req: Request) {
  const denied = await guard();
  if (denied) return denied;

  let body: {
    productId?: string;
    color?: string;
    variantId?: number | null;
    resourceUrl?: string;
    /** Existing Shopify Video GID to reuse instead of `resourceUrl`. */
    fileId?: string;
    filename?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const { productId, color, resourceUrl, filename } = body;
  const variantId = body.variantId ?? null;
  if (!productId || !color || (!resourceUrl && !body.fileId)) {
    return NextResponse.json(
      { error: "productId, color and resourceUrl or fileId are required" },
      { status: 400 },
    );
  }

  try {
    if (body.fileId) {
      const current = await readColorVideoMap(productId);
      if (current.colors[color]?.videos.some((v) => v.fileId === body.fileId)) {
        return NextResponse.json({ error: "该颜色已有这个视频" }, { status: 409 });
      }
    }
    const fileId = body.fileId ?? (await registerFile(resourceUrl!, `Video for ${color}`));

    // Opportunistic single status check (don't block on transcoding).
    let status = "PROCESSING";
    let url = "";
    let hdUrl = "";
    let poster = "";
    try {
      const result = await getVideoFileStatus(fileId);
      status = result.status;
      url = result.sdUrl;
      hdUrl = result.hdUrl;
      poster = result.poster;
    } catch (error) {
      if (body.fileId) throw error;
      // ignore; refresh later
    }
    if (body.fileId && (status === "UNKNOWN" || status === "FAILED")) {
      return NextResponse.json({ error: "这个视频已不可用" }, { status: 404 });
    }

    const entry = { fileId, url, hdUrl, poster, filename: filename || "video.mp4", status };

    const map = await readColorVideoMap(productId);
    const existing = map.colors[color] ?? { variantId, videos: [] };
    existing.videos.push(entry);
    if (variantId != null) existing.variantId = variantId;
    map.colors[color] = existing;
    await writeColorVideoMap(productId, map);

    return NextResponse.json({ ok: true, entry });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Register failed" },
      { status: 500 },
    );
  }
}
