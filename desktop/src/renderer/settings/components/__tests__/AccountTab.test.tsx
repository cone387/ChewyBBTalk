import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installMiniDom, type MiniDom } from '../../../__tests__/miniDom';
import { AccountTab } from '../AccountTab';
import type { AuthState } from '../../../../shared/ipc-types';

let dom: MiniDom;
let react: typeof import('react');
let client: typeof import('react-dom/client');
let root: import('react-dom/client').Root;

beforeEach(async () => {
  dom = installMiniDom();
  react = await import('react');
  client = await import('react-dom/client');
});

afterEach(async () => {
  if (root) await act(() => root.unmount());
  root = undefined as unknown as import('react-dom/client').Root;
  dom.restore();
});

async function act(fn: () => void) {
  const { act: run } = await import('react');
  let error: unknown;
  await run(async () => { try { fn(); } catch (e) { error = e; } });
  if (error) throw error;
}

async function renderTab(authState: AuthState | null, loggedIn: boolean) {
  const container = dom.document.createElement('div');
  dom.document.body.appendChild(container);
  root = client.createRoot(container as any);
  await act(() => root.render(react.createElement(AccountTab, {
    authState,
    loggedIn,
    apiUrl: authState?.apiUrl || 'https://bbtalk.space',
    onLogout: vi.fn(),
    onLogin: vi.fn(),
    onOpenWeb: vi.fn(),
  })));
}

const q = (selector: string) => dom.document.querySelectorAll(selector);
const text = (selector: string) => q(selector).map(el => el.textContent).join('|');

it('shows displayName, email subtitle, and avatar initial when authenticated', async () => {
  await renderTab({
    status: 'authenticated',
    email: 'alice@example.com',
    displayName: 'Alice',
    apiUrl: 'https://server.test',
    persistent: true,
  }, true);

  expect(text('.settings-account-status-text')).toBe('已登录 · Alice');
  expect(text('.settings-account-email')).toBe('alice@example.com');
  expect(text('.settings-avatar')).toBe('A');
});

it('falls back to email without duplicating subtitle when displayName matches email or is empty', async () => {
  await renderTab({
    status: 'authenticated',
    email: 'bob@example.com',
    displayName: '',
    apiUrl: 'https://server.test',
    persistent: true,
  }, true);

  expect(text('.settings-account-status-text')).toBe('已登录 · bob@example.com');
  expect(q('.settings-account-email')).toHaveLength(0);
  expect(text('.settings-avatar')).toBe('B');
});

it('renders 已登录 without a trailing separator when authenticated with empty email and displayName', async () => {
  await renderTab({
    status: 'authenticated',
    email: '',
    displayName: '',
    apiUrl: 'https://server.test',
    persistent: true,
  }, true);

  expect(text('.settings-account-status-text')).toBe('已登录');
  expect(q('.settings-account-email')).toHaveLength(0);
});
