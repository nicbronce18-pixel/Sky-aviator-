import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import AdminVaultApp from './components/AdminVaultApp.tsx';
import './index.css';

const isAdminRoute =
  typeof window !== 'undefined' &&
  (window.location.pathname === '/admin-vault' ||
    window.location.pathname === '/admin-vault/');

createRoot(document.getElementById('root')!).render(
  isAdminRoute ? <AdminVaultApp /> : <App />
);
