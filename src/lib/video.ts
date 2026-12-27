import { adminGraphql } from "./shopify";

export const VIDEO_METAFIELD_NAMESPACE = "custom";
export const VIDEO_METAFIELD_KEY = "color_videos";

export interface VideoEntry {
  fileId: string;
  /** Smallest mp4 — played by the small inline previews. */
  url: string;
  /** Best mp4 up to 1080p — played fullscreen. Missing on old entries. */
  hdUrl?: string;
  filename: string;
  status: string;
  /** Poster / cover image URL (Shopify Video preview), filled in once available. */
  poster: string;
}

export interface ColorVideos {
  variantId: number | null;
  videos: VideoEntry[];
}

export interface ColorVideoMap {
  version: number;
  colors: Record<string, ColorVideos>;
}

export function emptyMap(): ColorVideoMap {
  return { version: 1, colors: {} };
}

/* ------------------------------------------------------------------ */
/* Metafield read / write                                              */
/* ------------------------------------------------------------------ */

export async function readColorVideoMap(productGid: string): Promise<ColorVideoMap> {
  const data = await adminGraphql<{
    product: { metafield: { jsonValue: unknown } | null } | null;
  }>(
    `query ColorVideos($id: ID!, $ns: String!, $key: String!) {
      product(id: $id) {
        metafield(namespace: $ns, key: $key) { jsonValue }
      }
    }`,
    { id: productGid, ns: VIDEO_METAFIELD_NAMESPACE, key: VIDEO_METAFIELD_KEY },
  );
  const value = data.product?.metafield?.jsonValue;
  if (value && typeof value === "object" && (value as ColorVideoMap).colors) {
    return value as ColorVideoMap;
  }
  return emptyMap();
}

export async function writeColorVideoMap(
  productGid: string,
  map: ColorVideoMap,
): Promise<void> {
  const data = await adminGraphql<{
    metafieldsSet: { userErrors: { field: string[]; message: string }[] };
  }>(
    `mutation SetColorVideos($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        metafields { id }
        userErrors { field message }
      }
    }`,
    {
      metafields: [
        {
          ownerId: productGid,
          namespace: VIDEO_METAFIELD_NAMESPACE,
          key: VIDEO_METAFIELD_KEY,
          type: "json",
          value: JSON.stringify(map),
        },
      ],
    },
  );
  const errors = data.metafieldsSet?.userErrors ?? [];
  if (errors.length > 0) {
    throw new Error(
      `metafieldsSet failed: ${errors
        .map((e) => `${(e.field || []).join(".")}: ${e.message}`)
        .join("; ")}`,
    );
  }
}

/* ------------------------------------------------------------------ */
/* Staged upload (browser uploads bytes directly to the target)        */
/* ------------------------------------------------------------------ */

export interface StagedTarget {
  url: string;
  resourceUrl: string;
  parameters: { name: string; value: string }[];
}

export async function createStagedTarget(file: {
  filename: string;
  mimeType: string;
  fileSize: number;
}): Promise<StagedTarget> {
  const data = await adminGraphql<{
    stagedUploadsCreate: {
      stagedTargets: StagedTarget[];
      userErrors: { field: string[]; message: string }[];
    };
  }>(
    `mutation StageVideo($input: [StagedUploadInput!]!) {
      stagedUploadsCreate(input: $input) {
        stagedTargets { url resourceUrl parameters { name value } }
        userErrors { field message }
      }
    }`,
    {
      input: [
        {
          filename: file.filename,
          mimeType: file.mimeType,
          resource: "VIDEO",
          httpMethod: "POST",
          fileSize: String(file.fileSize),
        },
      ],
    },
  );
  const errors = data.stagedUploadsCreate?.userErrors ?? [];
  if (errors.length > 0) {
    throw new Error(
      `stagedUploadsCreate failed: ${errors.map((e) => e.message).join("; ")}`,
    );
  }
  const target = data.stagedUploadsCreate?.stagedTargets?.[0];
  if (!target?.url) throw new Error("No staged upload target returned.");
  return target;
}

/** Register a previously-uploaded staged resource as a Shopify Video file. */
export async function registerFile(resourceUrl: string, alt: string): Promise<string> {
  const data = await adminGraphql<{
    fileCreate: {
      files: { id: string; fileStatus: string }[];
      userErrors: { field: string[]; message: string }[];
    };
  }>(
    `mutation CreateVideoFile($files: [FileCreateInput!]!) {
      fileCreate(files: $files) {
        files { id fileStatus }
        userErrors { field message }
      }
    }`,
    { files: [{ originalSource: resourceUrl, contentType: "VIDEO", alt }] },
  );
  const errors = data.fileCreate?.userErrors ?? [];
  if (errors.length > 0) {
    throw new Error(`fileCreate failed: ${errors.map((e) => e.message).join("; ")}`);
  }
  const id = data.fileCreate?.files?.[0]?.id;
  if (!id) throw new Error("fileCreate returned no file id.");
  return id;
}

interface VideoSource {
  url: string;
  format: string;
  height: number;
}

/**
 * Pick the mp4 renditions to store. Shopify returns `sources` in no useful
 * order (480p often comes first), so they must be compared by height.
 * hd = tallest up to 1080p; sd = shortest.
 */
export function pickVideoUrls(sources: VideoSource[]): { hdUrl: string; sdUrl: string } {
  const mp4s = sources
    .filter((s) => s.format === "mp4")
    .sort((a, b) => a.height - b.height);
  if (mp4s.length === 0) {
    const url = sources[0]?.url ?? "";
    return { hdUrl: url, sdUrl: url };
  }
  const hd = mp4s.filter((s) => s.height <= 1080).pop() ?? mp4s[0];
  return { hdUrl: hd.url, sdUrl: mp4s[0].url };
}

/** A Video already in Shopify Files, offered for reuse instead of re-uploading. */
export interface LibraryVideo {
  id: string;
  filename: string;
  status: string;
  createdAt: string;
  poster: string;
  /** Smallest mp4, for previewing. */
  url: string;
  /** Milliseconds; null while transcoding. */
  duration: number | null;
  /** Bytes of the uploaded original; null while transcoding. */
  fileSize: number | null;
}

/** List every usable Video in Shopify Files, newest first. */
export async function listLibraryVideos(): Promise<LibraryVideo[]> {
  const videos: LibraryVideo[] = [];
  let cursor: string | null = null;
  do {
    const data: {
      files: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: {
          id?: string;
          filename: string;
          fileStatus: string;
          createdAt: string;
          duration: number | null;
          originalSource: { fileSize: number | null } | null;
          sources: VideoSource[];
          preview: { image: { url: string } | null } | null;
        }[];
      };
    } = await adminGraphql(
      `query LibraryVideos($cursor: String) {
        files(first: 100, after: $cursor, query: "media_type:VIDEO", sortKey: CREATED_AT, reverse: true) {
          pageInfo { hasNextPage endCursor }
          nodes {
            ... on Video {
              id filename fileStatus createdAt duration
              originalSource { fileSize }
              sources { url format height }
              preview { image { url } }
            }
          }
        }
      }`,
      { cursor },
    );
    for (const n of data.files.nodes) {
      if (!n.id || n.fileStatus === "FAILED") continue;
      videos.push({
        id: n.id,
        filename: n.filename,
        status: n.fileStatus,
        createdAt: n.createdAt,
        poster: n.preview?.image?.url ?? "",
        url: pickVideoUrls(n.sources ?? []).sdUrl,
        duration: n.duration,
        fileSize: n.originalSource?.fileSize ?? null,
      });
    }
    cursor = data.files.pageInfo.hasNextPage ? data.files.pageInfo.endCursor : null;
  } while (cursor);
  return videos;
}

/** Query a Video file node for its status + HD/SD mp4 urls + poster. */
export async function getVideoFileStatus(
  fileId: string,
): Promise<{ status: string; hdUrl: string; sdUrl: string; poster: string }> {
  const data = await adminGraphql<{
    node:
      | {
          fileStatus: string;
          sources: VideoSource[];
          preview: { image: { url: string } | null } | null;
        }
      | null;
  }>(
    `query VideoFile($id: ID!) {
      node(id: $id) {
        ... on Video {
          id
          fileStatus
          sources { url format height }
          preview { image { url } }
        }
      }
    }`,
    { id: fileId },
  );
  const node = data.node;
  if (!node) return { status: "UNKNOWN", hdUrl: "", sdUrl: "", poster: "" };
  return {
    status: node.fileStatus ?? "UNKNOWN",
    ...pickVideoUrls(node.sources ?? []),
    poster: node.preview?.image?.url ?? "",
  };
}
