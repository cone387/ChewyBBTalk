import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PreviewWindow } from './PreviewWindow';
import './preview.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PreviewWindow />
  </StrictMode>,
);
