import { BootstrapContext, bootstrapApplication } from '@angular/platform-browser';

import { App } from './app/app';
import { config } from './app/app.config.server';
import { environment } from './environments/environment';

/**
 * Prerender / SSR entry point.
 *
 * Prerendering runs in Node where the browser storage APIs used throughout the
 * app do not exist. Providing inert in-memory shims keeps those code paths from
 * crashing while the pages are rendered to static HTML. Values are never
 * persisted; real state is always read from the browser after hydration.
 */
function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => { store.set(key, String(value)); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => { store.clear(); },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() { return store.size; }
  } as Storage;
}

const globalScope = globalThis as unknown as Record<string, unknown>;
if (!globalScope['localStorage']) globalScope['localStorage'] = createMemoryStorage();
if (!globalScope['sessionStorage']) globalScope['sessionStorage'] = createMemoryStorage();

// The build runs server-side, so the API base must be absolute. Prefer an
// explicit build-time env var; otherwise fall back to the local backend.
const nodeProcess = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process;
if (nodeProcess?.env) {
  const configured = nodeProcess.env['SSR_API_BASE_URL'] || nodeProcess.env['API_BASE_URL'];
  if (configured) {
    environment.apiUrl = configured.replace(/\/+$/, '');
  } else if (environment.apiUrl.startsWith('/')) {
    environment.apiUrl = `http://localhost:3001${environment.apiUrl}`;
  }
}

const bootstrap = (context: BootstrapContext) => bootstrapApplication(App, config, context);

export default bootstrap;
