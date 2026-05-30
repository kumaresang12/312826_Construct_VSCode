import '@vscode/codicons/dist/codicon.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';

const root = createRoot(
  document.getElementById('journey-root') ?? document.getElementById('root')!
);
root.render(<App />);
