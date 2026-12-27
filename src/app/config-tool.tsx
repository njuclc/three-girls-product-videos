"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Icon,
  LibraryPicker,
  MediaStrip,
  PreviewModal,
  ProductMediaPicker,
  mediaEntryId,
  mediaToItem,
  thumbSrc,
  videoToItem,
  type LibraryVideo,
  type MediaEntry,
  type Preview,
  type Product,
  type ProductMediaItem,
  type SwatchColor,
  type UploadStatus,
  type VideoEntry,
} from "./config-parts";

interface ProductData {
  product: Product;
  colors: SwatchColor[];
  swatchNote: string | null;
  videoMap: {
    version: number;
    colors: Record<string, { variantId: number | null; videos: VideoEntry[] }>;
  };
  mediaMap: {
    version: number;
    colors: Record<string, { media: MediaEntry[] }>;
  };
}

/** The two lists a color has: main gallery media, and showcase videos. */
type ListKind = "media" | "video";

/**
 * Reserved color key for the product-level default / fallback video list.
 * It is stored in the same `custom.color_videos` metafield as a pseudo-color,
 * so all upload / remove / refresh plumbing works unchanged and the storefront
 * can fall back to it when a real color has no video of its own.
 */
const DEFAULT_VIDEO_KEY = "__default__";
const DEFAULT_TAB: SwatchColor = {
  variantId: null,
  publicTitle: DEFAULT_VIDEO_KEY,
  imageSrc: null,
};

/** Above this many colors, the color list can be searched and filtered. */
const MANY_COLORS = 12;

/* ---------- Requests ---------- */

/** Thrown by request helpers so callers can branch on the HTTP status. */
class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function errorText(e: unknown, fallback: string): string {
  const text = e instanceof Error ? e.message : "";
  if (/does not permit more than/i.test(text))
    return "Shopify 的视频数量已到套餐上限，请改用已上传的视频，或联系管理员清理。";
  if (/failed to fetch|networkerror|load failed/i.test(text))
    return "网络连接失败，请检查网络后重试。";
  return text || fallback;
}

async function readJson(res: Response, fallback: string) {
  const json = await res.json().catch(() => ({}));
  if (res.status === 401)
    throw new ApiError("登录已过期，请刷新页面重新登录。", 401);
  if (!res.ok) throw new ApiError(json.error || fallback, res.status);
  return json;
}

async function postJson(url: string, body: unknown, fallback: string) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return readJson(res, fallback);
}

/** Send a file to Shopify's staged target. XHR, because fetch has no progress. */
function sendFile(
  target: { url: string; parameters: { name: string; value: string }[] },
  file: File,
  onProgress: (percent: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    for (const p of target.parameters) form.append(p.name, p.value);
    form.append("file", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", target.url);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error(`文件上传失败（${xhr.status}），请重试。`));
    xhr.onerror = () => reject(new Error("上传中断，请检查网络后重试。"));
    xhr.send(form);
  });
}

/** Duration (ms) of a local video, or null if the browser can't decode it. */
function readDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);
    const finish = (ms: number | null) => {
      clearTimeout(timer);
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
      resolve(ms);
    };
    const timer = setTimeout(() => finish(null), 5000);
    video.preload = "metadata";
    video.onloadedmetadata = () =>
      finish(Number.isFinite(video.duration) ? video.duration * 1000 : null);
    video.onerror = () => finish(null);
    video.src = url;
  });
}

/* ---------- Data helpers ---------- */

function idsOf(data: ProductData, kind: ListKind, color: string): string[] {
  return kind === "video"
    ? (data.videoMap.colors[color]?.videos ?? []).map((v) => v.fileId)
    : (data.mediaMap.colors[color]?.media ?? []).map(mediaEntryId);
}

function isPending(data: ProductData): boolean {
  // FAILED is terminal, so it must not keep the auto-poll alive. Product-media
  // references carry no status.
  return (
    Object.values(data.videoMap.colors).some((c) =>
      c.videos.some(
        (v) =>
          v.status !== "FAILED" && (v.status !== "READY" || !v.url || !v.poster),
      ),
    ) ||
    Object.values(data.mediaMap.colors).some((c) =>
      c.media.some(
        (m) =>
          m.kind === "upload" &&
          m.status !== "FAILED" &&
          (m.status !== "READY" || !m.url || (m.type === "image" && !m.width)),
      ),
    )
  );
}

/* ---------- Component ---------- */

export default function ConfigTool() {
  const [query, setQuery] = useState("");
  const [products, setProducts] = useState<Product[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [searching, setSearching] = useState(true);

  const [selected, setSelected] = useState<Product | null>(null);
  const [data, setData] = useState<ProductData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [tab, setTab] = useState(DEFAULT_VIDEO_KEY);
  const [colorQuery, setColorQuery] = useState("");
  const [unsetOnly, setUnsetOnly] = useState(false);
  const [productMedia, setProductMedia] = useState<ProductMediaItem[] | null>(null);

  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(0);
  // Id of the product whose change was saved last.
  const [savedId, setSavedId] = useState("");
  const [uploads, setUploads] = useState<Record<string, UploadStatus>>({});
  const [picker, setPicker] = useState<"product" | "media" | "video" | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const detailRef = useRef<HTMLElement>(null);

  /* ----- Saving ----- */

  // Every save rewrites a whole metafield on the server (read, change, write),
  // so two at once could drop one of the changes. Run them one at a time.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const pendingSaves = useRef(0);

  function save(
    url: string,
    body: { productId: string } & Record<string, unknown>,
    fallback: string,
  ) {
    pendingSaves.current += 1;
    setSaving(pendingSaves.current);
    const job = queue.current.then(() => postJson(url, body, fallback));
    queue.current = job.catch(() => {});
    return job
      .then((json) => {
        setSavedId(body.productId);
        return json;
      })
      .finally(() => {
        pendingSaves.current -= 1;
        setSaving(pendingSaves.current);
      });
  }

  /** Edit local data, unless another product has been opened meanwhile. */
  function patch(productId: string, edit: (draft: ProductData) => void) {
    setData((prev) => {
      if (!prev || prev.product.id !== productId) return prev;
      const draft = structuredClone(prev);
      edit(draft);
      return draft;
    });
  }

  function appendEntry(
    productId: string,
    kind: ListKind,
    color: SwatchColor,
    entry: VideoEntry | MediaEntry,
  ) {
    const key = color.publicTitle;
    patch(productId, (d) => {
      if (kind === "video") {
        const list = (d.videoMap.colors[key] ??= {
          variantId: color.variantId,
          videos: [],
        });
        const video = entry as VideoEntry;
        if (!list.videos.some((v) => v.fileId === video.fileId))
          list.videos.push(video);
      } else {
        const list = (d.mediaMap.colors[key] ??= { media: [] });
        const media = entry as MediaEntry;
        if (!list.media.some((m) => mediaEntryId(m) === mediaEntryId(media)))
          list.media.push(media);
      }
    });
  }

  /* ----- Products ----- */

  const searchId = useRef(0);
  const searchProducts = useCallback(
    async (q: string, after: string | null = null) => {
      const id = ++searchId.current;
      setSearching(true);
      try {
        const params = new URLSearchParams({ q });
        if (after) params.set("after", after);
        const json = await readJson(
          await fetch(`/api/products?${params}`),
          "搜索失败",
        );
        if (id !== searchId.current) return;
        setProducts((prev) =>
          after ? [...prev, ...json.products] : json.products,
        );
        setCursor(json.nextCursor);
      } catch (e) {
        if (id === searchId.current) setError(errorText(e, "搜索失败"));
      } finally {
        if (id === searchId.current) setSearching(false);
      }
    },
    [],
  );

  // Search as you type.
  const firstSearch = useRef(true);
  useEffect(() => {
    const delay = firstSearch.current ? 0 : 300;
    firstSearch.current = false;
    const timer = setTimeout(() => searchProducts(query.trim()), delay);
    return () => clearTimeout(timer);
  }, [query, searchProducts]);

  const selectId = useRef(0);
  const selectProduct = useCallback(async (p: Product) => {
    const id = ++selectId.current;
    setSelected(p);
    setData(null);
    setLoadError("");
    setProductMedia(null);
    setPicker(null);
    setColorQuery("");
    setUnsetOnly(false);
    setSavedId("");
    // Keep the product across a page reload.
    window.history.replaceState(null, "", `?product=${p.id.split("/").pop()}`);
    const param = encodeURIComponent(p.id);
    // Loaded alongside, for the picker and the thumbnails of its references.
    fetch(`/api/product-media?productId=${param}`)
      .then((r) => (r.ok ? r.json() : { media: [] }))
      .catch(() => ({ media: [] }))
      .then((j) => id === selectId.current && setProductMedia(j.media ?? []));
    try {
      // Let earlier saves land first, or the page would show stale lists.
      await queue.current;
      const json = (await readJson(
        await fetch(`/api/colors?productId=${param}`),
        "加载商品失败",
      )) as ProductData;
      if (id !== selectId.current) return;
      setData(json);
      setSelected(json.product);
      setTab(json.colors[0]?.publicTitle ?? DEFAULT_VIDEO_KEY);
    } catch (e) {
      if (id === selectId.current) setLoadError(errorText(e, "加载商品失败"));
    }
  }, []);

  function openProduct(p: Product) {
    selectProduct(p);
    // On narrow screens the detail sits below the list.
    if (window.matchMedia("(max-width: 880px)").matches)
      detailRef.current?.scrollIntoView({ behavior: "smooth" });
  }

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("product");
    if (id && /^\d+$/.test(id))
      selectProduct({
        id: `gid://shopify/Product/${id}`,
        title: "",
        handle: "",
        image: null,
      });
  }, [selectProduct]);

  /* ----- Library of already-uploaded videos ----- */

  // Loaded on first need and shared by the pickers and the duplicate check;
  // `libraryRef` mirrors the state so uploads running back-to-back see videos
  // added a moment ago.
  const [library, setLibrary] = useState<LibraryVideo[] | null>(null);
  const libraryRef = useRef<LibraryVideo[] | null>(null);
  const libraryLoad = useRef<Promise<LibraryVideo[]> | null>(null);

  function updateLibrary(next: LibraryVideo[]) {
    libraryRef.current = next;
    setLibrary(next);
  }

  function loadLibrary(): Promise<LibraryVideo[]> {
    if (libraryRef.current) return Promise.resolve(libraryRef.current);
    libraryLoad.current ??= fetch("/api/video-library")
      .then((res) => readJson(res, "加载已上传视频失败"))
      .then((json) => {
        updateLibrary(json.videos);
        return json.videos as LibraryVideo[];
      })
      .finally(() => {
        libraryLoad.current = null;
      });
    return libraryLoad.current;
  }

  /**
   * Find the same video in Shopify Files: identical byte size, and the same
   * duration when both sides know it. Never blocks an upload on failure.
   */
  async function findExisting(file: File): Promise<LibraryVideo | null> {
    let videos: LibraryVideo[];
    try {
      videos = await loadLibrary();
    } catch {
      return null;
    }
    const sameSize = videos.filter((v) => v.fileSize === file.size);
    if (sameSize.length === 0) return null;
    const duration = await readDuration(file);
    return (
      sameSize.find(
        (v) =>
          duration == null ||
          v.duration == null ||
          Math.abs(v.duration - duration) < 500,
      ) ?? null
    );
  }

  /** Remember a fresh upload so the same file is reused for the next color. */
  function rememberUpload(entry: VideoEntry, file: File) {
    if (!libraryRef.current) return;
    updateLibrary([
      {
        id: entry.fileId,
        filename: file.name,
        status: entry.status,
        createdAt: new Date().toISOString(),
        poster: entry.poster ?? "",
        url: entry.url,
        duration: null,
        fileSize: file.size,
      },
      ...libraryRef.current,
    ]);
  }

  /* ----- Adding ----- */

  const uploadKey = (productId: string, kind: ListKind, color: string) =>
    `${productId}|${kind}|${color}`;

  function setStatus(key: string, status: UploadStatus) {
    setUploads((s) => ({ ...s, [key]: status }));
  }

  /** Add a file (new `resourceUrl` or existing `fileId`) to a color's list. */
  async function register(
    productId: string,
    kind: ListKind,
    color: SwatchColor,
    source: { resourceUrl: string } | { fileId: string },
    filename: string,
    type: "image" | "video" = "video",
  ): Promise<VideoEntry> {
    const base = { productId, color: color.publicTitle, filename, ...source };
    const json =
      kind === "video"
        ? await save(
            "/api/upload/register",
            { ...base, variantId: color.variantId },
            "保存失败",
          )
        : await save(
            "/api/media/register",
            { ...base, mode: "upload", type },
            "保存失败",
          );
    appendEntry(productId, kind, color, json.entry);
    return json.entry;
  }

  /** Returns true when an already-uploaded copy was reused. */
  async function addFile(
    productId: string,
    kind: ListKind,
    color: SwatchColor,
    file: File,
    prefix: string,
  ): Promise<boolean> {
    const key = uploadKey(productId, kind, color.publicTitle);
    const isImage = kind === "media" && file.type.startsWith("image/");
    const step = (message: string, percent?: number) =>
      setStatus(key, { busy: true, message: prefix + message, percent });

    if (!isImage) {
      step("正在检查是否已上传过…");
      const existing = await findExisting(file);
      if (existing) {
        try {
          await register(productId, kind, color, { fileId: existing.id }, file.name);
          return true;
        } catch (e) {
          // 404: deleted from Shopify since the library was loaded — upload it.
          if (!(e instanceof ApiError && e.status === 404)) throw e;
          updateLibrary(
            (libraryRef.current ?? []).filter((v) => v.id !== existing.id),
          );
        }
      }
    }

    step("正在准备上传…");
    const { target } = await postJson(
      "/api/upload/stage",
      {
        filename: file.name,
        mimeType: file.type || "video/mp4",
        fileSize: file.size,
        kind: isImage ? "image" : "video",
      },
      "申请上传失败",
    );
    step(`正在上传 ${file.name}`, 0);
    await sendFile(target, file, (p) => step(`正在上传 ${file.name}`, p));
    step("正在保存…");
    const entry = await register(
      productId,
      kind,
      color,
      { resourceUrl: target.resourceUrl },
      file.name,
      isImage ? "image" : "video",
    );
    if (!isImage) rememberUpload(entry, file);
    return false;
  }

  /** Upload files one after another, keeping the picked order. */
  async function uploadFiles(kind: ListKind, color: SwatchColor, files: File[]) {
    if (!data || files.length === 0) return;
    const productId = data.product.id;
    const key = uploadKey(productId, kind, color.publicTitle);
    const failures: string[] = [];
    let reused = 0;
    for (const [i, file] of files.entries()) {
      const allowed =
        !file.type ||
        file.type.startsWith("video/") ||
        (kind === "media" && file.type.startsWith("image/"));
      if (!allowed) {
        failures.push(
          `${file.name}：${kind === "media" ? "只支持图片和视频" : "这里只能放视频"}`,
        );
        continue;
      }
      const prefix = files.length > 1 ? `第 ${i + 1}/${files.length} 个：` : "";
      try {
        if (await addFile(productId, kind, color, file, prefix)) reused += 1;
      } catch (e) {
        failures.push(`${file.name}：${errorText(e, "上传失败")}`);
      }
    }
    const reusedNote =
      reused > 0 ? `${reused} 个视频之前上传过，已直接使用，没有占用新名额。` : "";
    setStatus(
      key,
      failures.length > 0
        ? {
            busy: false,
            message: `${failures.length} 个文件没有添加成功。${failures.join("；")}`,
          }
        : { busy: false, message: reusedNote, info: true },
    );
  }

  /** Run a picker's "add" action with its status shown in the dialog. */
  async function pick(kind: ListKind, color: SwatchColor, add: () => Promise<unknown>) {
    const key = uploadKey(data!.product.id, kind, color.publicTitle);
    setStatus(key, { busy: true, message: "正在添加…" });
    try {
      await add();
      setStatus(key, { busy: false, message: "" });
    } catch (e) {
      setStatus(key, { busy: false, message: errorText(e, "添加失败") });
    }
  }

  function pickLibrary(kind: ListKind, color: SwatchColor, v: LibraryVideo) {
    const productId = data!.product.id;
    return pick(kind, color, () =>
      register(productId, kind, color, { fileId: v.id }, v.filename),
    );
  }

  function pickProductMedia(color: SwatchColor, item: ProductMediaItem) {
    const productId = data!.product.id;
    return pick("media", color, async () => {
      const json = await save(
        "/api/media/register",
        {
          productId,
          color: color.publicTitle,
          mode: "product_media",
          mediaId: item.id,
          mediaType: item.type,
        },
        "添加失败",
      );
      appendEntry(productId, "media", color, json.entry);
    });
  }

  /* ----- Removing and ordering ----- */

  /** Apply the order (or subset) `ids` to a local list. */
  function applyIds(productId: string, kind: ListKind, color: string, ids: string[]) {
    const rank = new Map(ids.map((id, i) => [id, i]));
    const arrange = <T,>(list: T[], idOf: (item: T) => string) =>
      list
        .filter((item) => rank.has(idOf(item)))
        .sort((a, b) => rank.get(idOf(a))! - rank.get(idOf(b))!);
    patch(productId, (d) => {
      const videos = d.videoMap.colors[color];
      const media = d.mediaMap.colors[color];
      if (kind === "video" && videos)
        videos.videos = arrange(videos.videos, (v) => v.fileId);
      if (kind === "media" && media)
        media.media = arrange(media.media, mediaEntryId);
    });
  }

  async function removeEntry(kind: ListKind, color: string, id: string) {
    const productId = data!.product.id;
    try {
      await save(
        kind === "video" ? "/api/videos/remove" : "/api/media/remove",
        { productId, color, [kind === "video" ? "fileId" : "entryId"]: id },
        "移除失败",
      );
      patch(productId, (d) => {
        const videos = d.videoMap.colors[color];
        const media = d.mediaMap.colors[color];
        if (kind === "video" && videos)
          videos.videos = videos.videos.filter((v) => v.fileId !== id);
        if (kind === "media" && media)
          media.media = media.media.filter((m) => mediaEntryId(m) !== id);
      });
    } catch (e) {
      setError(errorText(e, "移除失败"));
    }
  }

  async function reorder(kind: ListKind, color: string, order: string[]) {
    const productId = data!.product.id;
    const before = idsOf(data!, kind, color);
    applyIds(productId, kind, color, order);
    try {
      await save(
        kind === "video" ? "/api/videos/reorder" : "/api/media/reorder",
        { productId, color, order },
        "保存排序失败",
      );
    } catch (e) {
      applyIds(productId, kind, color, before);
      setError(errorText(e, "保存排序失败"));
    }
  }

  /* ----- Processing status ----- */

  async function refreshStatus() {
    if (!data || refreshing) return;
    const productId = data.product.id;
    setRefreshing(true);
    // Refreshing also writes the metafields, so it takes its turn in the queue.
    const job = queue.current.then(() =>
      Promise.all([
        postJson("/api/videos/refresh", { productId }, "刷新失败"),
        postJson("/api/media/refresh", { productId }, "刷新失败"),
      ]),
    );
    queue.current = job.catch(() => {});
    try {
      const [videos, media] = await job;
      // A change made meanwhile is newer than this answer; the next poll catches up.
      if (pendingSaves.current === 0)
        patch(productId, (d) => {
          d.videoMap = videos.videoMap;
          d.mediaMap = media.mediaMap;
        });
    } catch (e) {
      setError(errorText(e, "刷新失败"));
    } finally {
      setRefreshing(false);
    }
  }

  const hasPending = data != null && isPending(data);
  const refreshRef = useRef(refreshStatus);
  useEffect(() => {
    refreshRef.current = refreshStatus;
  });
  useEffect(() => {
    if (!hasPending) return;
    let polls = 0;
    const id = setInterval(() => {
      polls += 1;
      if (polls > 60) clearInterval(id);
      else refreshRef.current();
    }, 5000);
    return () => clearInterval(id);
  }, [hasPending]);

  // Leaving mid-upload loses the file, so let the browser ask first.
  const working = saving > 0 || Object.values(uploads).some((u) => u.busy);
  useEffect(() => {
    if (!working) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [working]);

  async function logout() {
    await fetch("/api/logout", { method: "POST" });
    window.location.reload();
  }

  /* ----- Render ----- */

  const color =
    data?.colors.find((c) => c.publicTitle === tab) ?? DEFAULT_TAB;
  const isDefault = color === DEFAULT_TAB;
  const colorName = isDefault ? "默认视频" : color.publicTitle;
  const videos = data?.videoMap.colors[color.publicTitle]?.videos ?? [];
  const media = data?.mediaMap.colors[color.publicTitle]?.media ?? [];
  const defaultVideos = data?.videoMap.colors[DEFAULT_VIDEO_KEY]?.videos ?? [];
  const defaultCount = defaultVideos.length;
  const defaultPoster = defaultVideos[0]?.poster || null;
  const statusOf = (kind: ListKind, key = color.publicTitle) =>
    data ? uploads[uploadKey(data.product.id, kind, key)] : undefined;
  const pickerKind: ListKind = picker === "video" ? "video" : "media";
  const isSet = (key: string) =>
    data != null &&
    idsOf(data, "media", key).length + idsOf(data, "video", key).length > 0;
  const doneCount = data?.colors.filter((c) => isSet(c.publicTitle)).length ?? 0;
  const manyColors = (data?.colors.length ?? 0) > MANY_COLORS;
  // The open color stays listed, so it doesn't vanish once something is added.
  const shownColors = (data?.colors ?? []).filter(
    (c) =>
      c === color ||
      (c.publicTitle.toLowerCase().includes(colorQuery.trim().toLowerCase()) &&
        !(unsetOnly && isSet(c.publicTitle))),
  );
  const swatchFailed = data?.swatchNote?.startsWith("Could not") ?? false;

  return (
    <>
      <header className="topbar">
        <strong className="brand">色卡工作台</strong>
        <button className="link" onClick={logout}>
          退出登录
        </button>
      </header>

      <main className="layout">
        <div className="grid">
          <section className="rail" aria-label="商品列表">
            <div className="search">
              <span className="search-icon">
                <Icon name="search" />
              </span>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索商品名称"
                aria-label="搜索商品名称"
              />
            </div>
            <ul className="product-list" aria-busy={searching}>
              {products.map((p) => (
                <li key={p.id}>
                  <button
                    className={
                      "product-item" + (selected?.id === p.id ? " active" : "")
                    }
                    aria-current={selected?.id === p.id}
                    onClick={() => openProduct(p)}
                  >
                    {p.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.image} alt="" className="thumb" loading="lazy" />
                    ) : (
                      <span className="thumb placeholder" />
                    )}
                    <span className="product-title">
                      {p.title}
                      {p.configured && <small>已配置</small>}
                    </span>
                  </button>
                </li>
              ))}
              {products.length === 0 && (
                <li className="list-note">
                  {searching ? "正在加载商品…" : "没有找到商品，换个名称试试。"}
                </li>
              )}
              {cursor && (
                <li>
                  <button
                    className="btn sm more"
                    disabled={searching}
                    onClick={() => searchProducts(query.trim(), cursor)}
                  >
                    {searching ? "正在加载…" : "加载更多商品"}
                  </button>
                </li>
              )}
            </ul>
          </section>

          <section className="detail" ref={detailRef} aria-label="商品设置">
            {!selected && (
              <div className="empty-state">
                <h2>先选一个商品</h2>
                <p>在商品列表里搜索并点选，然后为每个颜色设置图片和视频。</p>
              </div>
            )}

            {selected && (
              <div className="product-header">
                {selected.image && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={selected.image} alt="" className="thumb xl" />
                )}
                <div className="titles">
                  <h2>{selected.title || "正在加载商品…"}</h2>
                  {data && (
                    <p className={"save-state" + (saving > 0 ? " saving" : "")} role="status">
                      {saving > 0
                        ? "正在保存…"
                        : savedId === data.product.id
                          ? "已保存，线上已更新"
                          : "修改会自动保存，并直接更新线上商品页"}
                    </p>
                  )}
                </div>
                {hasPending && (
                  <button className="btn sm" onClick={refreshStatus} disabled={refreshing}>
                    <Icon name="refresh" />
                    {refreshing ? "正在刷新…" : "刷新处理状态"}
                  </button>
                )}
                {data?.product.onlineStoreUrl && (
                  <a
                    className="btn sm"
                    href={data.product.onlineStoreUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    查看商品页
                    <Icon name="external" size={13} />
                  </a>
                )}
              </div>
            )}

            {selected && !data && !loadError && (
              <div className="skeleton" role="status" aria-label="正在读取颜色">
                <i />
                <i />
                <i />
              </div>
            )}
            {selected && loadError && (
              <div className="banner error">
                <span>{loadError}</span>
                <button className="btn sm" onClick={() => selectProduct(selected)}>
                  重试
                </button>
              </div>
            )}

            {data && (
              <>
                {data.colors.length === 0 && (
                  <div className="banner warning" title={data.swatchNote ?? ""}>
                    <span>
                      {!data.product.onlineStoreUrl
                        ? "这个商品还没有在网店上架，读不到它的颜色。上架后才能按颜色设置，现在只能设置默认视频。"
                        : swatchFailed
                          ? "暂时读不到这个商品的颜色，请稍后重试。现在只能设置默认视频。"
                          : "这个商品页上没有面料颜色可选，只能设置默认视频。"}
                    </span>
                    {swatchFailed && (
                      <button
                        className="btn sm"
                        onClick={() => selectProduct(data.product)}
                      >
                        重试
                      </button>
                    )}
                  </div>
                )}

                <div className={"work" + (data.colors.length > 0 ? "" : " single")}>
                  {data.colors.length > 0 && (
                    <div className="book">
                      <div className="color-tools">
                        <p className="help">
                          共 {data.colors.length} 个颜色，已设置 {doneCount} 个
                        </p>
                        {manyColors && (
                          <>
                            <label>
                              <input
                                type="checkbox"
                                checked={unsetOnly}
                                onChange={(e) => setUnsetOnly(e.target.checked)}
                              />
                              只看未设置
                            </label>
                            <input
                              type="search"
                              value={colorQuery}
                              onChange={(e) => setColorQuery(e.target.value)}
                              placeholder="搜索颜色"
                              aria-label="搜索颜色"
                            />
                          </>
                        )}
                      </div>
                      <nav
                        className="tabs"
                        aria-label="颜色"
                      >
                        {[DEFAULT_TAB, ...shownColors].map((c) => {
                          const key = c.publicTitle;
                          const m = idsOf(data, "media", key).length;
                          const v = idsOf(data, "video", key).length;
                          const chip = c === DEFAULT_TAB ? defaultPoster : c.imageSrc;
                          const busy =
                            statusOf("media", key)?.busy || statusOf("video", key)?.busy;
                          const summary = busy
                            ? "正在处理…"
                            : m + v === 0
                              ? "未设置"
                              : [m && `主图 ${m}`, v && `视频 ${v}`]
                                  .filter(Boolean)
                                  .join(" · ");
                          return (
                            <button
                              key={key}
                              className={
                                "tab" +
                                (key === color.publicTitle ? " active" : "") +
                                (m + v === 0 ? " unset" : "")
                              }
                              aria-current={key === color.publicTitle}
                              onClick={() => setTab(key)}
                            >
                              <span
                                className={
                                  "swatch-chip" + (c === DEFAULT_TAB ? "" : " fabric")
                                }
                                aria-hidden
                              >
                                {chip && (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img src={thumbSrc(chip)} alt="" />
                                )}
                              </span>
                              <span>
                                <strong>{c === DEFAULT_TAB ? "默认视频" : key}</strong>
                                <small>{summary}</small>
                              </span>
                            </button>
                          );
                        })}
                      </nav>
                    </div>
                  )}

                  <div className="editor">
                    {data.colors.length > 0 && (
                      <h3 className="current-color">{colorName}</h3>
                    )}
                    {/* Keyed so drag / confirm state never leaks between colors. */}
                    <div key={`${data.product.id}|${color.publicTitle}`}>
                      {!isDefault && (
                        <MediaStrip
                          title="主图区"
                          help="顾客选中这个颜色后，商品页主图区按这里的顺序展示，拖动可以调整顺序。如果只放视频，后面会自动补上 alt 与颜色名相同的商品图。"
                          emptyText="还没设置，现在展示商品自己的图片和视频。"
                          items={media.map((m) => mediaToItem(m, productMedia ?? []))}
                          state={statusOf("media")}
                          acceptImages
                          onUpload={(files) => uploadFiles("media", color, files)}
                          onRemove={(id) => removeEntry("media", color.publicTitle, id)}
                          onReorder={(ids) => reorder("media", color.publicTitle, ids)}
                          onPreview={setPreview}
                          actions={
                            <>
                              <button className="btn sm" onClick={() => setPicker("product")}>
                                选商品图片和视频
                              </button>
                              <button className="btn sm" onClick={() => setPicker("media")}>
                                选已上传的视频
                              </button>
                            </>
                          }
                        />
                      )}
                      <MediaStrip
                        title="实拍小视频"
                        help={
                          isDefault
                            ? "没有单独设置实拍小视频的颜色，都会展示这里的视频，拖动可以调整顺序。"
                            : "顾客选中这个颜色后，商品页右侧展示的小视频，拖动可以调整顺序。"
                        }
                        emptyText={
                          isDefault
                            ? "还没设置。"
                            : defaultCount > 0
                              ? `还没设置，现在展示默认视频（${defaultCount} 个）。`
                              : "还没设置，也没有默认视频，现在不展示。"
                        }
                        items={videos.map(videoToItem)}
                        state={statusOf("video")}
                        onUpload={(files) => uploadFiles("video", color, files)}
                        onRemove={(id) => removeEntry("video", color.publicTitle, id)}
                        onReorder={(ids) => reorder("video", color.publicTitle, ids)}
                        onPreview={setPreview}
                        actions={
                          <button className="btn sm" onClick={() => setPicker("video")}>
                            选已上传的视频
                          </button>
                        }
                      />
                    </div>
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      </main>

      {data && picker === "product" && (
        <ProductMediaPicker
          media={productMedia}
          target={`${colorName} · 主图区`}
          usedIds={new Set(media.map(mediaEntryId))}
          state={statusOf("media")}
          onPick={(item) => pickProductMedia(color, item)}
          onClose={() => setPicker(null)}
        />
      )}
      {data && (picker === "media" || picker === "video") && (
        <LibraryPicker
          videos={library}
          load={loadLibrary}
          suggestion={data.product.title.split(/\s+/)[0] ?? ""}
          target={
            isDefault
              ? "默认视频"
              : `${colorName} · ${pickerKind === "media" ? "主图区" : "实拍小视频"}`
          }
          usedIds={new Set(idsOf(data, pickerKind, color.publicTitle))}
          state={statusOf(pickerKind)}
          onPick={(v) => pickLibrary(pickerKind, color, v)}
          onClose={() => setPicker(null)}
        />
      )}
      {preview && (
        <PreviewModal preview={preview} onClose={() => setPreview(null)} />
      )}
      {error && (
        <div className="toast" role="alert">
          <span>{error}</span>
          <button className="icon-btn" aria-label="关闭提示" onClick={() => setError("")}>
            <Icon name="close" />
          </button>
        </div>
      )}
    </>
  );
}
