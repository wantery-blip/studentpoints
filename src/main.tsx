import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import './ocean-theme.css';
import './illustrated-card.css';
import './space-theme.css';
import './bakery-theme.css';
import './magic-theme.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
