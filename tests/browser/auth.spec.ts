import { randomUUID } from 'node:crypto';
import { expect, test, type Browser } from '@playwright/test';
import type { WorkspaceSnapshot } from '../../shared/types';

// Real sign-in screens: this context must not receive the test server's automatic session.
const anonymousContext = (browser: Browser, baseURL: string | undefined) =>
  browser.newContext({ baseURL, extraHTTPHeaders: { 'X-Donefac-Test-No-Auto-Session': '1' } });

test('관리자가 추가한 팀원이 링크로 비밀번호를 정하고 로그아웃·로그인하며, 비활성화되면 다시 로그인을 요구받는다', async ({ page, browser, baseURL, request }) => {
  const workspace = await (await request.get('/api/workspace')).json() as WorkspaceSnapshot;
  const suffix = randomUUID().slice(0, 8);
  const name = `합성 팀원 ${suffix}`;
  const email = `member-${suffix}@example.test`;
  const password = randomUUID().slice(0, 8);
  await page.goto(`/#/${workspace.projects[0].id}/settings`);
  await expect(page.getByRole('button', { name: /^계정 메뉴: / }).first()).toBeVisible();
  await page.getByLabel('새 팀원 이름').fill(name);
  await page.getByLabel('새 팀원 이메일').fill(email);
  await page.getByRole('button', { name: '팀원 추가' }).click();
  const linkDialog = page.getByRole('dialog', { name: `${name} 님의 비밀번호 설정 링크` });
  const link = await linkDialog.getByLabel('비밀번호 설정 링크').inputValue();
  expect(link).toMatch(/\/#\/password\/[A-Za-z0-9_-]{43}$/);
  await linkDialog.getByRole('button', { name: '닫기' }).last().click();
  const row = page.locator('.team-row').filter({ hasText: email });
  await expect(row.getByText('활성화 전')).toBeVisible();

  const context = await anonymousContext(browser, baseURL);
  const member = await context.newPage();
  try {
    await member.goto(new URL(link).pathname + new URL(link).hash);
    await expect(member.getByRole('heading', { name: '계정 활성화' })).toBeVisible();
    const newPassword = member.getByLabel('새 비밀번호 (8자 이상)', { exact: true });
    await expect(newPassword).toHaveAttribute('minlength', '8');
    await newPassword.fill(password.slice(0, 7));
    expect(await newPassword.evaluate((input: HTMLInputElement) => input.validity.tooShort)).toBe(true);
    await newPassword.fill(password);
    await member.getByLabel('새 비밀번호 확인').fill(`${password}-x`);
    await member.getByRole('button', { name: '비밀번호 저장하고 로그인' }).click();
    await expect(member.getByRole('alert')).toHaveText('두 비밀번호가 같지 않습니다.');
    await member.getByLabel('새 비밀번호 확인').fill(password);
    await member.getByRole('button', { name: '비밀번호 저장하고 로그인' }).click();
    const account = member.getByRole('button', { name: `계정 메뉴: ${name}` }).first();
    await expect(account).toBeVisible();
    expect(new URL(member.url()).hash).not.toContain('password');

    await account.click();
    await member.getByRole('menuitem', { name: '로그아웃' }).click();
    await member.getByRole('button', { name: '기존 계정으로 로그인' }).click();
    await expect(member.getByRole('heading', { name: '로그인' })).toBeVisible();
    await member.getByLabel('이메일').fill(email);
    await member.getByLabel('비밀번호').fill('wrong-password-x');
    await member.getByRole('button', { name: '로그인' }).click();
    await expect(member.getByRole('alert')).toHaveText('이메일 또는 비밀번호가 맞지 않습니다.');
    await member.getByLabel('비밀번호').fill(password);
    await member.getByRole('button', { name: '로그인' }).click();
    await expect(member.getByRole('button', { name: `계정 메뉴: ${name}` }).first()).toBeVisible();

    await page.reload();
    await expect(row.getByText('활성화 전')).toHaveCount(0);
    await row.getByRole('button', { name: `${name} 팀원 동작` }).click();
    page.once('dialog', confirmation => confirmation.accept());
    await page.getByRole('menuitem', { name: '비활성화', exact: true }).click();
    await expect(row.getByText('비활성')).toBeVisible();

    await member.getByRole('button', { name: '워크스페이스 설정' }).first().click();
    const reauth = member.getByRole('dialog', { name: '다시 로그인해 주세요' });
    await expect(reauth).toBeVisible();
    await reauth.getByLabel('비밀번호').fill(password);
    await reauth.getByRole('button', { name: '다시 로그인' }).click();
    await expect(reauth.getByRole('alert')).toHaveText('비활성화된 계정입니다. 워크스페이스 관리자에게 문의해 주세요.');
  } finally {
    await context.close();
  }
});

test('로그인하지 않은 브라우저는 로그인 화면만 보고 API는 401을 받는다', async ({ browser, baseURL }) => {
  const context = await anonymousContext(browser, baseURL);
  const page = await context.newPage();
  try {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: '첫 관리자 설정이 필요합니다' })).toBeVisible();
    await expect(page.getByLabel('이메일')).toHaveCount(0);
    await page.getByRole('button', { name: '설정 완료 확인' }).click();
    await expect(page.getByRole('alert')).toContainText('아직 첫 관리자 설정이 끝나지 않았습니다.');
    await page.getByRole('button', { name: '기존 계정으로 로그인' }).click();
    await expect(page.getByRole('heading', { name: '로그인' })).toBeVisible();
    await expect(page.getByRole('navigation')).toHaveCount(0);
    expect((await context.request.get('/api/workspace', { headers: { Cookie: 'donefac-session=invalid' } })).status()).toBe(401);
    await page.goto('/#/password/' + 'x'.repeat(43));
    await expect(page.getByRole('alert')).toContainText('링크가 만료되었거나 이미 사용되었습니다.');
  } finally {
    await context.close();
  }
});
