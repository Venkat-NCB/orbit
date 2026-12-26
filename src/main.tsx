import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { TestPage } from './page/TestPage.tsx';
import './page/styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TestPage />
  </StrictMode>,
);
