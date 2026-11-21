import { test, expect } from '@playwright/test';
import { API, waitForBoard } from './helpers';

test('Open in chat sends the exact TaskCard reference to Neon without including its description', async ({ page, request }) => {
  const title = `Neon handoff ${Date.now()}`;
  const response = await request.post(`${API}/api/tasks`, { data: { title, description: 'PRIVATE TEST DESCRIPTION: must stay off the URL' } });
  expect(response.ok()).toBeTruthy();
  const task = await response.json();
  try {
    await page.goto('/');
    await waitForBoard(page);
    await page.evaluate(() => {
      (window as any).__openedChat = null;
      window.open = ((...args: any[]) => { (window as any).__openedChat = args; return null; }) as typeof window.open;
    });
    const card = page.locator('.group').filter({ has: page.getByRole('heading', { name: title }) });
    await card.hover();
    await card.getByRole('button', { name: 'Open in chat', exact: true }).click();
    const opened = await page.evaluate(() => (window as any).__openedChat);
    expect(opened[1]).toBe('_blank');
    expect(opened[2]).toBe('noopener');
    const url = new URL(opened[0]);
    expect(url.origin).toBe('https://neon.localhost');
    expect(url.search).toBe('');
    const params = new URLSearchParams(url.hash.split('?')[1]);
    expect(params.get('card')).toBe(task.id);
    expect(params.get('project')).toBe(task.projectId);
    expect(params.get('title')).toBe(title);
    expect(opened[0]).not.toContain('DESCRIPTION');
    expect(opened[0]).not.toContain('omnigent');
    await expect(page.getByText('No agent activity yet')).toHaveCount(0);
  } finally {
    await request.delete(`${API}/api/tasks/${task.id}`).catch(() => {});
  }
});
