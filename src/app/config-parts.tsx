"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDragOrder } from "./use-drag-order";

/* ---------- Types (mirror the API JSON) ---------- */

export interface Product {
  id: string;
  title: string;
  handle: string;
  image: string | null;
  /** Only on search results: has any color media / video configured. */
  configured?: boolean;
  onlineStoreUrl?: string | null;
}
export interface SwatchColor {
  variantId: number | null;
  publicTitle: string;
  imageSrc: string | null;
}
export interface VideoEntry {
  fileId: string;
  url: string;
  hdUrl?: string;
  filename: string;
  status: string;
  // Optional: older entries predate poster support and get backfilled on the
  // next status refresh.
  poster?: string;
}
export type MediaEntry =
  | {
      kind: "upload";
      type: "image" | "video";
      fileId: string;
      url: string;
      poster?: string;
      width?: number;
      height?: number;
      filename: string;
      status: string;
    }
  | {
      kind: "product_media";
      mediaId: string;
      type: "image" | "video" | "external_video" | "model";
    };
export interface ProductMediaItem {
  id: string;
  type: "image" | "video" | "external_video" | "model";
  alt: string;
  previewUrl: string;
  videoUrl: string | null;
  status: string | null;
}
/** A video already in Shopify Files (see /api/video-library). */
export interface LibraryVideo {
  id: string;
  filename: string;
  status: string;
  createdAt: string;
  poster: string;
  url: string;
  duration: number | null;
  fileSize: number | null;
}

/** `info` marks a finished, non-error message (e.g. "reused"). */
export interface UploadStatus {
  busy: boolean;
  message: string;
  info?: boolean;
  /** 0–100 while bytes are being sent. */
  percent?: number;
}

export interface Preview {
  type: "image" | "video";
  url: string;
  name: string;
}

/** One tile in a color's ordered list, whatever it is stored as. */
export interface StripItem {
  id: string;
  name: string;
  thumb: string | null;
  typeLabel: string;
  /** null for product media, which carries no processing status. */
  status: string | null;
  preview: Preview | null;
}

/* ---------- Helpers ---------- */

/** Unique id of a media entry within its color (fileId or mediaId). */
export function mediaEntryId(m: MediaEntry): string {
  return m.kind === "upload" ? m.fileId : m.mediaId;
}

export function mediaTypeText(type: string): string {
  switch (type) {
    case "image":
      return "图片";
    case "video":
      return "视频";
    case "external_video":
      return "外部视频";
    case "model":
      return "3D 模型";
    default:
      return type;
  }
}

export function videoToItem(v: VideoEntry): StripItem {
  const url = v.hdUrl || v.url;
  return {
    id: v.fileId,
    name: v.filename,
    thumb: v.poster || null,
    typeLabel: "视频",
    status: v.status,
    preview: url ? { type: "video", url, name: v.filename } : null,
  };
}

export function mediaToItem(
  m: MediaEntry,
  productMedia: ProductMediaItem[],
): StripItem {
  if (m.kind === "upload") {
    return {
      id: m.fileId,
      name: m.filename,
      thumb: (m.type === "image" ? m.url : m.poster) || null,
      typeLabel: mediaTypeText(m.type),
      status: m.status,
      preview: m.url ? { type: m.type, url: m.url, name: m.filename } : null,
    };
  }
  const item = productMedia.find((p) => p.id === m.mediaId);
  const name = item?.alt || `商品${mediaTypeText(m.type)}`;
  const url = m.type === "video" ? item?.videoUrl : item?.previewUrl;
  return {
    id: m.mediaId,
    name,
    thumb: item?.previewUrl || null,
    typeLabel: `商品${mediaTypeText(m.type)}`,
    status: null,
    preview:
      url && (m.type === "video" || m.type === "image")
        ? { type: m.type, url, name }
        : null,
  };
}

/** Ask Shopify's CDN for a small rendition of an image. */
export function thumbSrc(url: string): string {
  if (!url.includes("cdn.shopify.com")) return url;
  return `${url}${url.includes("?") ? "&" : "?"}width=320`;
}

/* ---------- Icons ---------- */

const ICONS = {
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM20 20l-3.8-3.8",
  refresh: "M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6",
  close: "M6 6l12 12M18 6 6 18",
  left: "M15 5l-7 7 7 7",
  right: "M9 5l7 7-7 7",
  plus: "M12 5v14M5 12h14",
  grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01",
  external: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
};

export function Icon({
  name,
  size = 14,
}: {
  name: keyof typeof ICONS;
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

/* ---------- Dialog ---------- */

export function Modal({
  title,
  className = "",
  onClose,
  children,
}: {
  title: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className={`modal ${className}`}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // The dialog has no padding, so a click on it directly is the backdrop.
      onClick={(e) => e.target === ref.current && onClose()}
    >
      <div className="modal-body">
        <header className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" aria-label="关闭" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function PreviewModal({
  preview,
  onClose,
}: {
  preview: Preview;
  onClose: () => void;
}) {
  return (
    <Modal title={preview.name} className="preview" onClose={onClose}>
      {preview.type === "video" ? (
        <video src={preview.url} controls autoPlay muted loop playsInline />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={preview.url} alt={preview.name} />
      )}
    </Modal>
  );
}

function StatusNote({ state }: { state?: UploadStatus }) {
  if (!state?.busy && !state?.message) return null;
  return (
    <div
      className={
        "upload-note" + (state.busy ? "" : state.info ? " info" : " error")
      }
      role={state.busy || state.info ? "status" : "alert"}
    >
      {state.busy && <span className="spinner" aria-hidden />}
      <span>{state.message}</span>
      {state.percent != null && (
        <progress max={100} value={state.percent} aria-label="上传进度" />
      )}
    </div>
  );
}

/* ---------- One ordered list of media for a color ---------- */

export function MediaStrip({
  title,
  help,
  emptyText,
  items,
  state,
  acceptImages = false,
  onUpload,
  onRemove,
  onReorder,
  onPreview,
  actions,
}: {
  title: string;
  help: string;
  emptyText: string;
  items: StripItem[];
  state?: UploadStatus;
  acceptImages?: boolean;
  onUpload: (files: File[]) => void;
  onRemove: (id: string) => void;
  onReorder: (order: string[]) => void;
  onPreview: (preview: Preview) => void;
  actions: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const busy = state?.busy ?? false;
  const sortable = items.length > 1;
  const { drag, onPointerDown } = useDragOrder(
    items.map((i) => i.id),
    onReorder,
  );
  const dragged = drag && items.find((i) => i.id === drag.id);
  // While dragging, show the order it would be dropped in.
  const shown = drag
    ? [...items].sort(
        (a, b) => drag.order.indexOf(a.id) - drag.order.indexOf(b.id),
      )
    : items;

  function move(id: string, to: number) {
    const ids = items.map((i) => i.id);
    const from = ids.indexOf(id);
    if (from < 0 || to < 0 || to >= ids.length || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    onReorder(ids);
  }

  // Ignore drags of page content (selected text, links); only files upload.
  const hasFiles = (e: React.DragEvent) =>
    e.dataTransfer.types.includes("Files");

  return (
    <section
      className={"media-section" + (over ? " over" : "")}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        if (!busy) setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          setOver(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setOver(false);
        if (!busy) onUpload(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="section-head">
        <h3>
          {title}
          {items.length > 0 && <span className="count-chip">{items.length}</span>}
        </h3>
        <div className="section-actions">{actions}</div>
      </div>
      <p className="help">{help}</p>
      {items.length === 0 && <p className="fallback">{emptyText}</p>}

      <ul className="strip">
        {shown.map((item, i) => (
          <li
            key={item.id}
            className={
              "strip-item" +
              (sortable ? " sortable" : "") +
              (drag?.id === item.id ? " dragging" : "")
            }
            data-drag-id={item.id}
            onPointerDown={onPointerDown}
          >
            <button
              className="strip-thumb"
              disabled={!item.preview}
              aria-label={`预览 ${item.name}`}
              onClick={() => item.preview && onPreview(item.preview)}
            >
              {item.thumb && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={thumbSrc(item.thumb)} alt="" draggable={false} />
              )}
              <span className="order-chip">{i + 1}</span>
              {item.status && item.status !== "READY" && (
                <span
                  className={
                    "state-tag" + (item.status === "FAILED" ? " failed" : "")
                  }
                >
                  {item.status === "FAILED" ? "处理失败" : "处理中…"}
                </span>
              )}
              {sortable && (
                <span className="drag-handle" data-drag-handle title="拖动排序">
                  <Icon name="grip" size={16} />
                </span>
              )}
            </button>
            <span className="strip-name" title={item.name}>
              {item.name}
            </span>
            <div className="strip-foot" data-no-drag>
              <span className="type-label">{item.typeLabel}</span>
              {sortable && (
                <>
                  <button
                    className="icon-btn"
                    aria-label={`把 ${item.name} 前移`}
                    title="前移"
                    disabled={i === 0}
                    onClick={() => move(item.id, i - 1)}
                  >
                    <Icon name="left" />
                  </button>
                  <button
                    className="icon-btn"
                    aria-label={`把 ${item.name} 后移`}
                    title="后移"
                    disabled={i === items.length - 1}
                    onClick={() => move(item.id, i + 1)}
                  >
                    <Icon name="right" />
                  </button>
                </>
              )}
              <button
                className="icon-btn danger"
                aria-label={`移除 ${item.name}`}
                title="移除"
                onClick={() => setConfirmId(item.id)}
              >
                <Icon name="close" />
              </button>
            </div>
            {confirmId === item.id && (
              <div
                className="confirm"
                data-no-drag
                role="alertdialog"
                aria-label={`确认移除 ${item.name}`}
                onKeyDown={(e) => e.key === "Escape" && setConfirmId(null)}
              >
                <p>从这里移除？</p>
                <span>线上会立即更新，原文件保留。</span>
                <button
                  className="btn sm danger"
                  onClick={() => {
                    setConfirmId(null);
                    onRemove(item.id);
                  }}
                >
                  移除
                </button>
                <button
                  className="btn sm"
                  autoFocus
                  onClick={() => setConfirmId(null)}
                >
                  取消
                </button>
              </div>
            )}
          </li>
        ))}
        <li className="strip-slot">
          <input
            ref={input}
            type="file"
            accept={acceptImages ? "image/*,video/*" : "video/*"}
            multiple
            hidden
            onChange={(e) => {
              onUpload(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
          <button
            className="drop-tile"
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            <Icon name="plus" size={20} />
            <strong>
              {busy ? "请稍候…" : acceptImages ? "上传图片或视频" : "上传视频"}
            </strong>
            {!busy && <span>点击选择，或把文件拖到这一栏</span>}
          </button>
        </li>
      </ul>
      <StatusNote state={state} />
      {drag &&
        dragged &&
        createPortal(
          <div
            className="drag-ghost"
            style={{
              width: drag.width,
              transform: `translate(${drag.x}px, ${drag.y}px)`,
            }}
            aria-hidden
          >
            {dragged.thumb && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={thumbSrc(dragged.thumb)} alt="" />
            )}
            <span className="order-chip">{drag.order.indexOf(drag.id) + 1}</span>
          </div>,
          document.body,
        )}
    </section>
  );
}

/* ---------- Pickers ---------- */

const LIBRARY_PAGE = 40;

/** Searchable grid of videos already in Shopify Files. */
export function LibraryPicker({
  videos,
  load,
  suggestion,
  target,
  usedIds,
  state,
  onPick,
  onClose,
}: {
  videos: LibraryVideo[] | null;
  load: () => Promise<LibraryVideo[]>;
  /** Initial search word, used only when it matches something. */
  suggestion: string;
  target: string;
  usedIds: Set<string>;
  state?: UploadStatus;
  onPick: (video: LibraryVideo) => void;
  onClose: () => void;
}) {
  // null = untouched, so the suggestion applies.
  const [typed, setTyped] = useState<string | null>(null);
  const [limit, setLimit] = useState(LIBRARY_PAGE);
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState<string | null>(null);

  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current().catch((e) =>
      setError(e instanceof Error ? e.message : "加载已上传视频失败"),
    );
  }, []);

  const match = (query: string) => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (videos ?? []).filter((v) => {
      const name = v.filename.toLowerCase();
      return words.every((w) => name.includes(w));
    });
  };
  const query =
    typed ?? (suggestion && match(suggestion).length > 0 ? suggestion : "");
  const matches = match(query);

  return (
    <Modal title="选择已上传的视频" className="picker" onClose={onClose}>
      <p className="help">
        添加到「{target}」。使用已有视频不会占用新的视频名额。
      </p>
      {!videos ? (
        <p className={"modal-empty" + (error ? " error" : "")}>
          {error || "正在加载视频…"}
        </p>
      ) : (
        <>
          <div className="picker-search">
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setTyped(e.target.value);
                setLimit(LIBRARY_PAGE);
              }}
              placeholder="按文件名搜索"
              aria-label="按文件名搜索已上传视频"
            />
            <span className="help">
              {query
                ? `找到 ${matches.length} 个，共 ${videos.length} 个`
                : `共 ${videos.length} 个`}
            </span>
          </div>
          <StatusNote state={state} />
          <div className="picker-scroll">
            {matches.length === 0 && (
              <p className="modal-empty">没有匹配的视频，换个文件名试试。</p>
            )}
            <div className="picker-grid">
              {matches.slice(0, limit).map((v) => {
                const used = usedIds.has(v.id);
                return (
                  <div key={v.id} className="picker-tile">
                    {playing === v.id ? (
                      <video src={v.url} controls autoPlay muted playsInline />
                    ) : (
                      <button
                        className="picker-thumb"
                        disabled={!v.url}
                        aria-label={`预览 ${v.filename}`}
                        onClick={() => setPlaying(v.id)}
                      >
                        {v.poster && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={thumbSrc(v.poster)} alt="" loading="lazy" />
                        )}
                        {v.duration != null && (
                          <span className="duration">
                            {Math.round(v.duration / 1000)} 秒
                          </span>
                        )}
                      </button>
                    )}
                    <span className="picker-name" title={v.filename}>
                      {v.filename}
                    </span>
                    <span className="help">{v.createdAt.slice(0, 10)}</span>
                    <button
                      className="btn sm"
                      disabled={used || state?.busy}
                      aria-label={`${used ? "已添加" : "添加"} ${v.filename}`}
                      onClick={() => onPick(v)}
                    >
                      {used ? "已添加" : "添加"}
                    </button>
                  </div>
                );
              })}
            </div>
            {matches.length > limit && (
              <button
                className="btn sm more"
                onClick={() => setLimit((n) => n + LIBRARY_PAGE)}
              >
                再显示一些（还有 {matches.length - limit} 个）
              </button>
            )}
          </div>
        </>
      )}
      <footer className="modal-foot">
        <button className="btn primary" onClick={onClose}>
          完成
        </button>
      </footer>
    </Modal>
  );
}

/** Pick from the product's own media (null while loading). */
export function ProductMediaPicker({
  media,
  target,
  usedIds,
  state,
  onPick,
  onClose,
}: {
  media: ProductMediaItem[] | null;
  target: string;
  usedIds: Set<string>;
  state?: UploadStatus;
  onPick: (item: ProductMediaItem) => void;
  onClose: () => void;
}) {
  // Only offer what the theme can render.
  const pickable = (media ?? []).filter(
    (p) => p.type === "image" || (p.type === "video" && p.status === "READY"),
  );
  return (
    <Modal title="选择商品自己的图片和视频" className="picker" onClose={onClose}>
      <p className="help">添加到「{target}」。</p>
      <StatusNote state={state} />
      <div className="picker-scroll">
        {pickable.length === 0 && (
          <p className="modal-empty">
            {media ? "这个商品还没有可用的图片或视频。" : "正在加载商品媒体…"}
          </p>
        )}
        <div className="picker-grid">
          {pickable.map((p) => {
            const used = usedIds.has(p.id);
            return (
              <div key={p.id} className="picker-tile">
                <span className="picker-thumb">
                  {p.previewUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={thumbSrc(p.previewUrl)} alt="" loading="lazy" />
                  )}
                  {p.type === "video" && <span className="duration">视频</span>}
                </span>
                <span className="picker-name" title={p.alt}>
                  {p.alt || "未填写 alt"}
                </span>
                <button
                  className="btn sm"
                  disabled={used || state?.busy}
                  aria-label={`${used ? "已添加" : "添加"} ${p.alt || mediaTypeText(p.type)}`}
                  onClick={() => onPick(p)}
                >
                  {used ? "已添加" : "添加"}
                </button>
              </div>
            );
          })}
        </div>
      </div>
      <footer className="modal-foot">
        <button className="btn primary" onClick={onClose}>
          完成
        </button>
      </footer>
    </Modal>
  );
}
