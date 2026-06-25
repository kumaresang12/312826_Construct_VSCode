import * as l10n from '@vscode/l10n';
import { createRoot } from 'react-dom/client';
import App from './App';

const __bundle = (window as unknown as { __L10N_BUNDLE__?: Record<string, string> }).__L10N_BUNDLE__;
if (__bundle) { l10n.config({ contents: __bundle }); }

const container = document.getElementById('root');
if (container) {
  const root = createRoot(container);
  root.render(<App />);
}
