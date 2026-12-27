"use client";

import { useEffect, useRef, useState } from "react";

/** Pointer travel (px) before a press on a tile becomes a drag. */
const THRESHOLD = 6;
/** Distance from the window edge (px) where dragging scrolls the page. */
const EDGE = 90;

export interface Drag {
  id: string;
  /** Current order of all ids, updated live while dragging. */
  order: string[];
  /** Top-left corner and width of the tile following the pointer. */
  x: number;
  y: number;
  width: number;
}

/**
 * Reorder a grid of tiles by dragging, with mouse, pen or touch.
 *
 * Tiles need `data-drag-id`. A mouse can drag from anywhere on the tile except
 * elements marked `data-no-drag`; touch only from a `data-drag-handle`, so the
 * page can still be scrolled by swiping over the tiles.
 */
export function useDragOrder(ids: string[], onReorder: (order: string[]) => void) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const latest = useRef({ ids, onReorder });
  useEffect(() => {
    latest.current = { ids, onReorder };
  });
  const stopRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopRef.current?.(), []);

  function onPointerDown(e: React.PointerEvent<HTMLElement>) {
    const target = e.target as HTMLElement;
    const id = e.currentTarget.dataset.dragId;
    if (!id || e.button !== 0 || !e.isPrimary || ids.length < 2) return;
    if (target.closest("[data-no-drag]")) return;
    if (e.pointerType === "touch" && !target.closest("[data-drag-handle]")) return;

    const tile = e.currentTarget;
    const list = tile.parentElement!;
    const box = tile.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY };
    const pointerId = e.pointerId;
    let point = start;
    let current: Drag | null = null;
    let frame = 0;

    const update = () => {
      if (!current) return;
      let { order } = current;
      const over = document
        .elementFromPoint(point.x, point.y)
        ?.closest<HTMLElement>("[data-drag-id]");
      const overId = over?.dataset.dragId;
      if (over?.parentElement === list && overId && overId !== id) {
        const to = order.indexOf(overId);
        order = order.filter((other) => other !== id);
        order.splice(to, 0, id);
      }
      current = {
        ...current,
        order,
        x: point.x - (start.x - box.left),
        y: point.y - (start.y - box.top),
      };
      setDrag(current);
    };

    // Keep scrolling while the pointer rests near the top or bottom edge.
    const autoScroll = () => {
      const up = EDGE - point.y;
      const down = point.y - (window.innerHeight - EDGE);
      const speed = up > 0 ? -up : down > 0 ? down : 0;
      if (speed !== 0) {
        window.scrollBy(0, speed / 6);
        update();
      }
      frame = requestAnimationFrame(autoScroll);
    };

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      point = { x: ev.clientX, y: ev.clientY };
      if (!current) {
        if (Math.hypot(point.x - start.x, point.y - start.y) < THRESHOLD) return;
        current = {
          id,
          order: latest.current.ids,
          x: box.left,
          y: box.top,
          width: box.width,
        };
        document.documentElement.classList.add("is-dragging");
        frame = requestAnimationFrame(autoScroll);
      }
      ev.preventDefault();
      update();
    };

    const finish = (commit: boolean) => {
      stop();
      if (!current) return;
      const { order } = current;
      const { ids: now, onReorder: save } = latest.current;
      // Items may have been added or removed meanwhile; keep only what exists.
      const next = [
        ...order.filter((x) => now.includes(x)),
        ...now.filter((x) => !order.includes(x)),
      ];
      if (commit && next.some((x, i) => x !== now[i])) save(next);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (current) {
        // The browser still sends a click after a drag; don't open the preview.
        const swallow = (c: MouseEvent) => {
          c.preventDefault();
          c.stopPropagation();
        };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      }
      finish(true);
    };
    const cancel = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) finish(false);
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") finish(false);
    };

    function stop() {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      document.documentElement.classList.remove("is-dragging");
      stopRef.current = null;
      setDrag(null);
    }
    stopRef.current?.();
    stopRef.current = stop;
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
  }

  return { drag, onPointerDown };
}
