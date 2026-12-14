import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { t, type Locale } from "./i18n";

export type SignatureInfo = {
  id: string;
  name: string;
  path: string;
  createdAt: number;
};

type Props = {
  locale: Locale;
  open: boolean;
  busy: boolean;
  hasDoc: boolean;
  onClose: () => void;
  onPlace: (sig: SignatureInfo) => void;
  onStatus: (msg: string) => void;
};

export function SignaturesModal({
  locale,
  open: isOpen,
  busy,
  hasDoc,
  onClose,
  onPlace,
  onStatus,
}: Props) {
  const [list, setList] = useState<SignatureInfo[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [drawing, setDrawing] = useState(false);
  const [hasInk, setHasInk] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPt = useRef<{ x: number; y: number } | null>(null);

  async function reload() {
    try {
      const rows = await invoke<SignatureInfo[]>("signature_list");
      setList(rows);
      const next: Record<string, string> = {};
      await Promise.all(
        rows.map(async (s) => {
          try {
            next[s.id] = await invoke<string>("signature_data_url", {
              path: s.path,
            });
          } catch {
            /* ignore thumb errors */
          }
        }),
      );
      setThumbs(next);
    } catch (e) {
      onStatus(String(e));
    }
  }

  useEffect(() => {
    if (!isOpen) return;
    setHasInk(false);
    reload().catch(() => undefined);
    requestAnimationFrame(() => {
      const c = canvasRef.current;
      if (!c) return;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.strokeStyle = "#111111";
      ctx.lineWidth = 2.5;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
    });
  }, [isOpen]);

  function clearCanvas() {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    setHasInk(false);
  }

  function canvasPos(e: React.PointerEvent<HTMLCanvasElement>) {
    const c = e.currentTarget;
    const r = c.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * c.width;
    const y = ((e.clientY - r.top) / r.height) * c.height;
    return { x, y };
  }

  function onDrawDown(e: React.PointerEvent<HTMLCanvasElement>) {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drawingRef.current = true;
    setDrawing(true);
    lastPt.current = canvasPos(e);
  }

  /** Draw one segment to (x, y). Skips duplicates: the frame handler and the
   *  window-level listener below can both fire for the same physical move. */
  function drawSegment(x: number, y: number) {
    const prev = lastPt.current;
    if (prev && prev.x === x && prev.y === y) return;
    const c = canvasRef.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    if (prev) {
      ctx.beginPath();
      ctx.moveTo(prev.x, prev.y);
      ctx.lineTo(x, y);
      ctx.stroke();
      setHasInk(true);
    }
    lastPt.current = { x, y };
  }

  function onDrawMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current) return;
    const pt = canvasPos(e);
    drawSegment(pt.x, pt.y);
  }

  function onDrawUp() {
    drawingRef.current = false;
    setDrawing(false);
    lastPt.current = null;
  }

  // Window-level safety net (same fix as the page freehand stroke): if pointer
  // capture is dropped mid-stroke — seen on Windows WebView2 — the canvas's
  // own pointermove/pointerup stop firing and the stroke dies. These listeners
  // keep appending points and finalize the stroke on release anywhere.
  useEffect(() => {
    if (!drawing) return;
    const onMove = (ev: PointerEvent) => {
      if (!drawingRef.current) return;
      const c = canvasRef.current;
      if (!c) return;
      const r = c.getBoundingClientRect();
      const x = ((ev.clientX - r.left) / r.width) * c.width;
      const y = ((ev.clientY - r.top) / r.height) * c.height;
      drawSegment(x, y);
    };
    const onUp = () => {
      if (!drawingRef.current) return;
      onDrawUp();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawing]);

  async function saveDrawn() {
    const c = canvasRef.current;
    if (!c || !hasInk) {
      onStatus(t(locale, "signEmptyPad"));
      return;
    }
    const label = name.trim() || t(locale, "signDefaultName");
    const dataUrl = c.toDataURL("image/png");
    try {
      const info = await invoke<SignatureInfo>("signature_save_png", {
        name: label,
        pngBase64: dataUrl,
      });
      setName("");
      clearCanvas();
      await reload();
      onStatus(`${t(locale, "signSaved")}: ${info.name}`);
    } catch (e) {
      onStatus(String(e));
    }
  }

  function normalizePickedPath(
    selected: string | string[] | null,
  ): string | null {
    const raw = Array.isArray(selected)
      ? selected.find((s) => typeof s === "string" && s.trim())
      : typeof selected === "string"
        ? selected
        : null;
    if (!raw) return null;
    let s = raw.trim();
    if (/^file:/i.test(s)) {
      try {
        s = decodeURIComponent(
          s
            .replace(/^file:\/\/\/?/i, "")
            .replace(/^localhost[/\\]?/i, ""),
        );
      } catch {
        s = s.replace(/^file:\/\/\/?/i, "");
      }
    }
    if (/^\/[A-Za-z]:[\\/]/.test(s)) s = s.slice(1);
    return s || null;
  }

  async function importImage() {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    const picked = normalizePickedPath(selected);
    if (!picked) return;
    const label =
      name.trim() ||
      picked.split(/[/\\]/).pop()?.replace(/\.[^.]+$/, "") ||
      t(locale, "signDefaultName");
    try {
      const info = await invoke<SignatureInfo>("signature_import", {
        name: label,
        sourcePath: picked,
      });
      setName("");
      await reload();
      onStatus(`${t(locale, "signSaved")}: ${info.name}`);
    } catch (e) {
      onStatus(String(e));
    }
  }

  async function removeSig(id: string) {
    try {
      await invoke("signature_delete", { id });
      await reload();
    } catch (e) {
      onStatus(String(e));
    }
  }

  if (!isOpen) return null;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sign-dialog-title"
      >
        <h2 id="sign-dialog-title" className="modal-title">
          {t(locale, "signTitle")}
        </h2>
        <p className="modal-hint">{t(locale, "signHint")}</p>

        <label className="field">
          {t(locale, "signName")}
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t(locale, "signDefaultName")}
          />
        </label>

        <div className="sign-draw-block">
          <span className="tool-label">{t(locale, "signDraw")}</span>
          <canvas
            ref={canvasRef}
            className={`sign-canvas${drawing ? " drawing" : ""}`}
            width={480}
            height={160}
            onPointerDown={onDrawDown}
            onPointerMove={onDrawMove}
            onPointerUp={onDrawUp}
            onPointerCancel={onDrawUp}
          />
          <div className="modal-actions sign-draw-actions">
            <button type="button" className="btn-secondary" onClick={clearCanvas}>
              {t(locale, "signClearPad")}
            </button>
            <button type="button" className="btn-secondary" onClick={importImage}>
              {t(locale, "signImport")}
            </button>
            <button
              type="button"
              disabled={!hasInk}
              onClick={() => saveDrawn().catch(() => undefined)}
            >
              {t(locale, "signSaveDrawn")}
            </button>
          </div>
        </div>

        <div className="sign-library">
          <span className="tool-label">{t(locale, "signLibrary")}</span>
          {list.length === 0 ? (
            <p className="modal-empty">{t(locale, "signLibraryEmpty")}</p>
          ) : (
            <ul className="sign-list">
              {list.map((s) => (
                <li key={s.id} className="sign-item">
                  {thumbs[s.id] ? (
                    <img className="sign-thumb" src={thumbs[s.id]} alt={s.name} />
                  ) : (
                    <div className="sign-thumb sign-thumb-empty" />
                  )}
                  <div className="sign-item-meta">
                    <strong>{s.name}</strong>
                    <div className="sign-item-actions">
                      <button
                        type="button"
                        disabled={busy || !hasDoc}
                        onClick={() => {
                          onPlace(s);
                          onClose();
                        }}
                      >
                        {t(locale, "signPlace")}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={busy}
                        onClick={() => removeSig(s.id).catch(() => undefined)}
                      >
                        {t(locale, "signDelete")}
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>
            {t(locale, "scanCancel")}
          </button>
        </div>
      </div>
    </div>
  );
}
