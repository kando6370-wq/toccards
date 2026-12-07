import assert from 'node:assert/strict';
import test from 'node:test';
import {createRenderer} from '../src/render.mjs';
import {resolveServicePage} from '../src/live-render.mjs';

const url = query => new URL(`/pokemon-card-price-tracker${query ?? ''}`, 'https://tcgcard.fun');
const card = {publicCardId:'review-card', name:'Review Card', set_name:'Review Set', card_number:'1/1', image_url:'/assets/cards/review.jpg', price_usd:145.78, price_as_of:'2026-11-06', price_change_7d_percent:4.9};

test('live unavailable tracker does not render review snapshot prices or deltas', () => {
  const html = createRenderer({liveSite:true, trackerData:{status:'unavailable'}, cards:[card], catalog:{trend:{card_ref:'review-card', series:[{date:'2026-11-01',price:145.78}]}}}).resolvePage(url()).html;
  assert.ok(!html.includes('$145.78'));
  assert.ok(!html.includes('4.9%'));
  assert.match(html, /Published price data is temporarily unavailable/);
});

test('live unavailable service response does not render review snapshot prices or deltas', async () => {
  const result = await resolveServicePage(url(), {fetch: async () => { throw new Error('offline'); }});
  assert.equal(result.dataAvailable, false);
  assert.ok(!result.html.includes('$145.78'));
  assert.ok(!result.html.includes('4.9%'));
  assert.match(result.html, /Published price data is temporarily unavailable/);
});

test('live empty service response renders an honest empty state without review snapshot data', async () => {
  const result = await resolveServicePage(url('?q=Missing card'), {
    fetch: async () => new Response(JSON.stringify({
      success: true,
      meta: {datasetMode: 'published-read-only', catalogVersion: 'published-test'},
      data: {status: 'empty', card: null, raw: null, psa10: null}
    }), {headers: {'Content-Type': 'application/json'}})
  });
  assert.equal(result.dataAvailable, false);
  assert.ok(!result.html.includes('$145.78'));
  assert.ok(!result.html.includes('4.9%'));
  assert.match(result.html, /No published card matched that search/);
  assert.match(result.html, /name="q"/);
  assert.match(result.html, /href="\/pokemon-card-scanner"[^>]*>Scan a card</);
});

test('tracker offers a text lookup and a functional scan entry', () => {
  const html = createRenderer({liveSite:true, trackerData:{status:'unavailable'}}).resolvePage(url('?q=Charizard')).html;
  assert.match(html, /name="q"/);
  assert.match(html, /href="\/pokemon-card-scanner"[^>]*>Scan a card</);
});
