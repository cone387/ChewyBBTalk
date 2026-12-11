import { useEffect, useState } from 'react';
import type { UploadItem, SubmissionSession } from '../../shared/ipc-types';

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function FileTypeIcon({ type }: { type: UploadItem['type'] }) {
  if (type === 'video') {
    return (
      <svg className="file-type-svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="5" width="14" height="14" rx="2" />
        <path d="M16 10l6-3v10l-6-3v-4z" />
      </svg>
    );
  }
  if (type === 'audio') {
    return (
      <svg className="file-type-svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M9 18V5l12-2v13" />
        <circle cx="6" cy="18" r="3" />
        <circle cx="18" cy="16" r="3" />
      </svg>
    );
  }
  return (
    <svg className="file-type-svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
      <path d="M14 2v6h6M8 13h8M8 17h5" />
    </svg>
  );
}

export function AttachmentPreview({ item, session, onPreview }: { item: UploadItem; session: SubmissionSession; onPreview: (url: string) => void }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let disposed = false;
    let objectUrl = '';
    setError(false);
    if (item.type === 'image') void window.desktop.compose.previewUpload(session, item.id).then(data => {
      if (disposed) return;
      objectUrl = URL.createObjectURL(new Blob([new Uint8Array(data.bytes)], { type: data.mimeType }));
      setUrl(objectUrl);
    }).catch(() => { if (!disposed) setError(true); });
    return () => { disposed = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [item.id, session.scope, session.generation, attempt]);

  if (item.type !== 'image') {
    const sizeText = formatFileSize(item.fileSize);
    return (
      <div className="file-preview-card" title={item.name}>
        <FileTypeIcon type={item.type} />
        {sizeText && <span className="file-preview-size">{sizeText}</span>}
      </div>
    );
  }
  if (error) return <button className="preview-retry" onClick={() => setAttempt(value => value + 1)}>重试预览</button>;
  return url ? <img src={url} alt={item.name} className="file-preview-img" onError={() => setError(true)} onClick={() => onPreview(url)} /> : <span className="file-preview-loading">加载预览…</span>;
}
