import { createRoot } from 'react-dom/client';
import '@fontsource-variable/space-grotesk';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';
import App from './App';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element was not found.');
}

// No StrictMode here: its development-only double-mount would fire the global
// weather snapshot fetch twice on first load.
createRoot(rootElement).render(<App />);
