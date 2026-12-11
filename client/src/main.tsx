import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'leaflet/dist/leaflet.css';
import App from './App.tsx';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// 정적 배포(GitHub Pages)에서는 오프라인에서도 마지막 화면·자료를 볼 수 있게 한다
if (import.meta.env.MODE === 'static' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      /* 지원하지 않거나 막혀 있으면 그냥 온라인으로만 */
    });
  });
}
