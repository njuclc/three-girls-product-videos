import { NextResponse } from "next/server";
import { adminGraphql } from "@/lib/shopify";
import { guard } from "@/lib/api-auth";

export const runtime = "nodejs";

type ColorMap = {
  colors?: Record<string, { videos?: unknown[]; media?: unknown[] }>;
};

/** Whether a color_videos / color_media value holds at least one entry. */
function hasEntries(map: ColorMap | null | undefined): boolean {
  return Object.values(map?.colors ?? {}).some(
    (c) => (c.videos ?? c.media ?? []).length > 0,
  );
}

interface ProductsResponse {
  products: {
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    edges: {
      node: {
        id: string;
        title: string;
        handle: string;
        featuredMedia: { preview: { image: { url: string } | null } | null } | null;
        videos: { jsonValue: ColorMap | null } | null;
        media: { jsonValue: ColorMap | null } | null;
      };
    }[];
  };
}

export async function GET(req: Request) {
  const denied = await guard();
  if (denied) return denied;

  const params = new URL(req.url).searchParams;
  const q = params.get("q")?.trim() ?? "";
  const after = params.get("after") || null;

  try {
    const data = await adminGraphql<ProductsResponse>(
      `query SearchProducts($q: String, $after: String) {
        products(first: 25, after: $after, query: $q, sortKey: TITLE) {
          pageInfo { hasNextPage endCursor }
          edges {
            node {
              id
              title
              handle
              featuredMedia { preview { image { url(transform: { maxWidth: 160 }) } } }
              videos: metafield(namespace: "custom", key: "color_videos") { jsonValue }
              media: metafield(namespace: "custom", key: "color_media") { jsonValue }
            }
          }
        }
      }`,
      { q, after },
    );
    const products = data.products.edges.map((e) => ({
      id: e.node.id,
      title: e.node.title,
      handle: e.node.handle,
      image: e.node.featuredMedia?.preview?.image?.url ?? null,
      configured:
        hasEntries(e.node.videos?.jsonValue) || hasEntries(e.node.media?.jsonValue),
    }));
    return NextResponse.json({
      products,
      nextCursor: data.products.pageInfo.hasNextPage
        ? data.products.pageInfo.endCursor
        : null,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load products" },
      { status: 500 },
    );
  }
}
