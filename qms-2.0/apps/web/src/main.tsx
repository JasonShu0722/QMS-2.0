import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App';
import { enableNativeDatePicker } from './native-date-picker';
import 'antd/dist/reset.css';
import './styles/global.css';

const queryClient = new QueryClient();

function mountApp() {
  enableNativeDatePicker();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  );
}

const stylesheet = document.querySelector<HTMLLinkElement>('[data-qms-app-styles]');
if (stylesheet && stylesheet.media !== 'all') stylesheet.addEventListener('load', mountApp, { once: true });
else mountApp();
