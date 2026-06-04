import '@vscode/codicons/dist/codicon.css';
import * as l10n from '@vscode/l10n';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

const __bundle = (window as unknown as { __L10N_BUNDLE__?: Record<string, string> }).__L10N_BUNDLE__;
if (__bundle) { l10n.config({ contents: __bundle }); }

const root = createRoot(document.getElementById('board-root') ?? document.getElementById('root')!);
root.render(<App />);
