import { expect, type BrowserContext, type Page } from '@playwright/test';
import type { AuthSession } from '../../shared/types';

/**
 * Signs a browser context (or a page's context) in as another member. The browser
 * test server enables this shortcut; real deployments require the member's
 * password. Pages that share a context share the sign-in. Before the first
 * navigation, pass `{ reload: false }`; on an open page the default reloads it so
 * the workspace shows the new member.
 */
export async function signInAs(target: Page | BrowserContext, userId: string, options: { reload?: boolean } = {}) {
  const response = await target.request.post('/api/auth/test-session', { data: { userId } });
  expect(response.status(), await response.text()).toBe(200);
  if (options.reload === false || !('reload' in target)) return;
  await target.reload();
  await expect(target.getByRole('button', { name: /^계정 메뉴: / }).first()).toBeVisible();
}

/** The member the page is signed in as (formerly the value of the actor picker). */
export async function signedInUserId(target: Page | BrowserContext): Promise<string> {
  const response = await target.request.get('/api/auth/session');
  const session = await response.json() as AuthSession;
  if (session.status !== 'authenticated') throw new Error('The page is not signed in.');
  return session.user.id;
}
