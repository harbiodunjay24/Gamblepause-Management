import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {registerSW} from 'virtual:pwa-register';
import {ErrorBoundary} from './components/common/ErrorBoundary';
import {monitoringService} from './services/monitoringService';

monitoringService.installGlobalErrorHandlers();

// Register service worker with auto-update for offline and low-connectivity readiness in production
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  registerSW({
    immediate: true,
    onNeedRefresh() {
      console.log('[PWA] New version available, updated in background.');
    },
    onOfflineReady() {
      console.log('[PWA] GamblePause forms and materials are cached for offline access.');
    },
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
