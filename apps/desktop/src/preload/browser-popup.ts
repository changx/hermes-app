// Preload of the built-in browser's sign-in popups (window.open with window features).
// It only adds Chrome's page objects; popups have no page reader and no IPC.
import { installChromePageObjects } from './chrome-page';

installChromePageObjects();
