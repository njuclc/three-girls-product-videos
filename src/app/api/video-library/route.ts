import { NextResponse } from "next/server";
import { listLibraryVideos } from "@/lib/video";
import { guard } from "@/lib/api-auth";

export const runtime = "nodejs";
export const maxDuration = 60;

/** List the videos already in Shopify Files, so they can be reused. */
export async function GET() {
  const denied = await guard();
  if (denied) return denied;

  try {
    return NextResponse.json({ videos: await listLibraryVideos() });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load videos" },
      { status: 500 },
    );
  }
}
