import assert from 'node:assert/strict';
import test from 'node:test';
import {createRenderer} from '../src/render.mjs';
import {resolveServicePage} from '../src/live-render.mjs';
import {mayIndex,publishHtml} from '../src/publication.mjs';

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

test('available and ok tracker responses are indexable and preserve truthful change windows', async () => {
  const liveCard={...card,price_change_7d_percent:null};
  const data={status:'ok',card:liveCard,raw:{amount:145.78,priceAsOf:'2026-11-06',change30dPercent:null,history:[]},psa10:null,rankings:{gainers:[{...liveCard,trackerChangePercent:12.5,trackerChangeWindow:'30d'},{...liveCard,publicCardId:'weekly',trackerChangePercent:2.25,trackerChangeWindow:'7d'}],losers:[{...liveCard,publicCardId:'falling',trackerChangePercent:-3,trackerChangeWindow:'7d'}],highest:[]}};
  const result=await resolveServicePage(url(),{fetch:async()=>new Response(JSON.stringify({success:true,meta:{datasetMode:'published-read-only',catalogVersion:'published-test'},data}),{headers:{'Content-Type':'application/json'}})});
  assert.equal(result.dataAvailable,true);
  assert.equal(mayIndex(url(),result.status,result),true);
  const html=publishHtml(result.html,url(),result.status,result);
  assert.match(html,/<meta name="robots" content="index,follow">/);
  assert.match(html,/12\.5% 30d/);
  assert.match(html,/2\.3% 7d/);
  assert.match(html,/-3\.0% 7d/);
  assert.match(html,/<h2>Last 30-day change<\/h2><p>—<\/p>/);
  assert.doesNotMatch(html,/0\.0%/);
});

test('highest-priced row and selected card distinguish missing changes from zero', () => {
  for (const change of [null, undefined, NaN, Infinity, -Infinity, 0]) {
    const highest = {...card, trackerChangePercent: change, price_change_7d_percent: null, price_change_30d_percent: change};
    const trackerData = {status: 'available', card: highest, rankings: {highest: [highest]}};
    const html = createRenderer({liveSite: true, trackerData}).resolvePage(url()).html;
    if (change === 0) {
      assert.match(html, /<td>0\.0% published change<\/td>/);
      assert.match(html, /Last 30-day change<\/h2><p>0\.0%<\/p>/);
    } else {
      assert.match(html, /<td>—<\/td><\/tr>/);
      assert.match(html, /Last 30-day change<\/h2><p>—<\/p>/);
      assert.doesNotMatch(html, /0\.0%/);
    }
  }
});

test('empty and unavailable tracker responses stay noindex and do not leak review values', async () => {
  for (const status of ['empty','unavailable']) {
    const response=status==='empty'
      ? new Response(JSON.stringify({success:true,meta:{datasetMode:'published-read-only'},data:{status,card:null,raw:null,psa10:null,rankings:{}}}),{headers:{'Content-Type':'application/json'}})
      : new Response('offline',{status:503});
    const result=await resolveServicePage(url(),{fetch:async()=>response.clone()});
    assert.equal(result.dataAvailable,false);
    assert.equal(mayIndex(url(),result.status,result),false);
    assert.match(publishHtml(result.html,url(),result.status,result),/<meta name="robots" content="noindex,follow">/);
    assert.doesNotMatch(result.html,/\$145\.78|4\.9%|0\.0%/);
  }
});

test('published boards render when default card history is unavailable', () => {
  const highest = {...card, trackerChangePercent: null};
  const trackerData = {status: 'unavailable', card: null, rankings: {highest: [highest]}};
  const html = createRenderer({liveSite: true, trackerData}).resolvePage(url()).html;
  assert.match(html, /20 highest-priced Pokémon cards/);
  assert.match(html, /<td>—<\/td><\/tr>/);
});
