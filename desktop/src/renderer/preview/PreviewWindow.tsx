/**
 * 独立大图预览窗口组件：支持滚轮缩放、1:1 / 适应窗口、90°旋转、拖拽平移、Esc 关闭。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ImagePreviewPayload } from '../../shared/ipc-types';

const MIN_SCALE = 0.25;
const MAX_SCALE = 5;

export function PreviewWindow() {
  const [title, setTitle] = useState('图片预览');
  const [url, setUrl] = useState('');
  const [scale, setScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);

  const objectUrlRef = useRef('');
  const dragStartRef = useRef({ x: 0, y: 0, ox: 0, oy: 0 });

  const applyPayload = useCallback((payload: ImagePreviewPayload | null) => {
    if (!payload) return;
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    const nextUrl = URL.createObjectURL(new Blob([new Uint8Array(payload.bytes)], { type: payload.mimeType || 'image/png' }));
    objectUrlRef.current = nextUrl;
    setUrl(nextUrl);
    setTitle(payload.title || '图片预览');
    setScale(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
  }, []);

  useEffect(() => {
    void window.desktop.preview.getImage().then(applyPayload);
    const off = window.desktop.preview.onImageChanged(applyPayload);
    return () => {
      off();
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    };
  }, [applyPayload]);

  const zoomBy = useCallback((delta: number) => {
    setScale(prev => Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round((prev + delta) * 100) / 100)));
  }, []);

  const resetView = useCallback(() => {
    setScale(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        void window.desktop.preview.close();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        zoomBy(0.25);
      } else if (e.key === '-') {
        e.preventDefault();
        zoomBy(-0.25);
      } else if (e.key === '0') {
        e.preventDefault();
        resetView();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [zoomBy, resetView]);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const step = e.deltaY < 0 ? 0.15 : -0.15;
    zoomBy(step);
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || scale <= 1) return;
    e.preventDefault();
    setDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    setOffset({
      x: dragStartRef.current.ox + (e.clientX - dragStartRef.current.x),
      y: dragStartRef.current.oy + (e.clientY - dragStartRef.current.y),
    });
  };

  const handlePointerUp = () => {
    setDragging(false);
  };

  return (
    <div className="preview-root">
      <header className="preview-titlebar">
        <span className="preview-title" title={title}>{title}</span>
        <div className="preview-spacer" />
        <button className="preview-close-btn" onClick={() => { void window.desktop.preview.close(); }} aria-label="关闭">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <path d="M2 2l8 8M10 2l-8 8" />
          </svg>
        </button>
      </header>

      <main
        className={`preview-stage ${scale > 1 ? 'can-pan' : ''} ${dragging ? 'panning' : ''}`}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={() => {
          if (scale === 1) setScale(2);
          else resetView();
        }}
      >
        {url ? (
          <img
            src={url}
            alt={title}
            draggable={false}
            className="preview-img"
            style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale}) rotate(${rotation}deg)` }}
          />
        ) : (
          <div className="preview-loading">加载图片中…</div>
        )}
      </main>

      <footer className="preview-toolbar">
        <button type="button" className="preview-tool-btn" onClick={() => zoomBy(-0.25)} title="缩小 (-)">－</button>
        <span className="preview-zoom-label">{Math.round(scale * 100)}%</span>
        <button type="button" className="preview-tool-btn" onClick={() => zoomBy(0.25)} title="放大 (+)">＋</button>
        <div className="preview-tool-divider" />
        <button type="button" className="preview-tool-btn" onClick={resetView} title="重置视图 (0)">适应窗口</button>
        <button type="button" className="preview-tool-btn" onClick={() => setRotation(r => (r + 90) % 360)} title="旋转 90°">旋转</button>
      </footer>
    </div>
  );
}
