import assert from 'node:assert/strict';
import test from 'node:test';
import {createRenderer} from '../src/render.mjs';

const url = query => new URL(`/pokemon-card-price-tracker${query ?? ''}`, 'https://tcgcard.fun');
const card = {publicCardId:'review-card', name:'Review Card', set_name:'Review Set', card_number:'1/1', image_url:'/assets/cards/review.jpg', price_usd:145.78, price_as_of:'2026-11-06', price_change_7d_percent:4.9};

test('live unavailable tracker does not render review snapshot prices or deltas', () => {
  const html = createRenderer({liveSite:true, trackerData:{status:'unavailable'}, cards:[card], catalog:{trend:{card_ref:'review-card', series:[{date:'2026-11-01',price:145.78}]}}}).resolvePage(url()).html;
  assert.ok(!html.includes('$145.78'));
  assert.ok(!html.includes('4.9%'));
  assert.match(html, /Published price data is temporarily unavailable/);
});

test('tracker offers a text lookup and a functional scan entry', () => {
  const html = createRenderer({liveSite:true, trackerData:{status:'unavailable'}}).resolvePage(url('?q=Charizard')).html;
  assert.match(html, /name="q"/);
  assert.match(html, /href="\/pokemon-card-scanner"[^>]*>Scan a card</);
});
