import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const executablePath = process.env.NEON_TEST_CHROMIUM;
test('interactive cards preserve option values, typed answers, multiple choices and failed submissions', { skip: !executablePath }, async () => {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.route('http://cards.test/**', async (route) => {
      if (new URL(route.request().url()).pathname === '/ask-card.css') return route.fulfill({contentType:'text/css',body:await fs.readFile(new URL('../web/ui/ambient/ask-card.css',import.meta.url),'utf8')});
      if (new URL(route.request().url()).pathname === '/ask-card.js') return route.fulfill({ contentType: 'text/javascript', body: await fs.readFile(new URL('../web/ui/ambient/ask-card.js', import.meta.url), 'utf8') });
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><body><script type="module">
      import { buildAskCard } from '/ask-card.js';
      window.answers = []; window.fail = true;
      window.card = buildAskCard({ askId:'ask1', kind:'question', question:'Choose where to work', fields:[
        {key:'destination', title:'Destination', type:'string', custom:true, required:true, options:[{value:'here', label:'Here'},{value:'there',label:'There'}]},
        {key:'tools', title:'Tools', type:'multiselect', minItems:1, options:[{value:'edit',label:'Editor'},{value:'term',label:'Terminal'}]},
        {key:'confirm', title:'Confirmation', type:'boolean', required:true},
        {key:'secret', title:'HIDDEN', type:'string', hidden:true},
        {key:'other', title:'Other place', type:'string', required:true, when:[{key:'destination',op:'eq',value:'other'}]}
      ]}, async (body) => { if(window.fail) { window.fail=false; throw new Error('Try again'); } answers.push(body); });
      document.body.append(card.el);
      window.approve = () => document.body.replaceChildren(buildAskCard({askId:'ask2',kind:'approval',question:'Run echo hello?',details:['echo hello']}, async body => answers.push(body)).el);
      </script>` });
    });
    await page.goto('http://cards.test');
    await page.getByRole('button', { name: 'There', exact: true }).click();
    assert.equal(await page.getByLabel('Destination', { exact: true }).inputValue(), 'there');
    assert.equal(await page.getByText('HIDDEN', { exact: true }).count(), 0);
    await page.getByRole('checkbox', { name: 'Editor' }).check();
    await page.getByLabel('Confirmation', { exact: true }).selectOption('false');
    await page.getByRole('button', { name: 'Send answer' }).click();
    await page.getByRole('status').filter({ hasText: 'Try again' }).waitFor();
    assert.equal(await page.getByLabel('Destination', { exact: true }).inputValue(), 'there');
    await page.getByRole('button', { name: 'Send answer' }).click();
    await page.getByRole('status').filter({ hasText: 'Answered' }).waitFor();
    assert.deepEqual(await page.evaluate(() => answers), [{ answer:{destination:'there', tools:['edit'], confirm:false} }]);
    assert.equal(await page.getByRole('button', { name: 'Send answer' }).isDisabled(), true);
    await page.evaluate(() => approve());
    await page.getByRole('button', { name:'Approve once' }).click();
    await page.getByRole('status').filter({ hasText:'Approved for this request' }).waitFor();
    assert.deepEqual(await page.evaluate(() => answers.at(-1)), {choice:'Approve'});
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
