import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import test from 'node:test';
import {cardMetadata,cardIndexEligibility} from '@kando/website-content/seo';
import {generateCatalogSitemaps,splitSitemapEntries,readCatalogExport} from '../scripts/catalog-sitemaps.mjs';
import {copyCatalogSitemaps} from '../scripts/copy-sitemaps.mjs';
import {redirectTarget} from '../src/redirects.mjs';
import {createRenderer,legacyPages} from '../src/render.mjs';
import {mayIndex,publishHtml,sitemapIndex} from '../src/publication.mjs';
import {htmlCacheKey,htmlEtag,conditionalHtml} from '../src/html-cache.mjs';
import registry from '../content/seo-pages.json' with {type:'json'};
const directory=await mkdtemp(join(tmpdir(),'cardscanfox-seo-'));test.after(()=>rm(directory,{recursive:true,force:true}));
const card=(id,extra={})=>({publicCardId:id,card_ref:id,name:'Card '+id,gameSlug:'pokemon',set_name:'Named Set',set_code:'SET',card_number:id+'/100',image_url:'https://image.tcgcard.fun/cards/'+encodeURIComponent(id)+'.jpg',price_usd:null,...extra});
const exportData=async(name,cards)=>{const file=join(directory,name+'.json');await writeFile(file,JSON.stringify({mode:'published-export',completeTraversal:true,cardCount:cards.length,cards}));return file;};
test('card metadata answers exact printing intent, preserves zero, and does not invent price or history',()=>{const zero=cardMetadata(card('001',{price_usd:0,price_as_of:'2026-11-06'}));assert.match(zero.title,/Card 001 001\/100 \(SET\): Price/);assert.match(zero.description,/6 Nov 2026/);assert.doesNotMatch(zero.description,/30-day|\$0|live|real-time/i);const missing=cardMetadata(card('002'));assert.match(missing.title,/Card Details/);assert.doesNotMatch(missing.title,/Price/);assert.match(missing.description,/not currently available/);const history=cardMetadata(card('001',{price_usd:0}),{hasTrend:true});assert.match(history.description,/30-day trend/);assert.notEqual(cardMetadata(card('001',{set_code:'OTHER'})).title,zero.title)});
test('all protected pages receive intent-specific metadata while original H1 and body remain owned by legacy sources',()=>{assert.ok(Object.keys(registry).length>=77);for(const p of legacyPages.filter(p=>!redirectTarget(p.path))){const html=createRenderer().resolvePage(new URL(p.path,'https://tcgcard.fun')).html;assert.ok(registry[p.path].intent);const title=registry[p.path].title;assert.ok(html.includes(title.replaceAll('&','&amp;'))||html.includes(title.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))),p.path);}});
test('valid missing-price identity pages can be indexed, while review and incomplete records cannot',()=>{const c=card('717605');assert.equal(cardIndexEligibility(c,'published-read-only').eligible,true);assert.equal(cardIndexEligibility(c,'review-snapshot').eligible,false);assert.equal(cardIndexEligibility(card('001',{card_number:''}),'published-read-only').eligible,false);assert.equal(cardIndexEligibility(card('001',{canonicalPublicCardId:'other'}),'published-read-only').eligible,false);const url=new URL('/cards/717605','https://tcgcard.fun');assert.equal(mayIndex(url,200,{seo:{kind:'card',...cardIndexEligibility(c,'published-read-only')}}),true);assert.equal(mayIndex(url,200),false);assert.equal(mayIndex(new URL('/cards/717605?series=1',url),200,{seo:{kind:'card',eligible:true}}),false);assert.equal(mayIndex(url,503,{seo:{kind:'card',eligible:true}}),false)});
test('300000 simulated canonical URLs split into 30 bounded files without a site-wide 50000 limit',()=>{const entries=Array.from({length:300000},(_,i)=>({path:'/cards/'+String(i).padStart(6,'0'),lastmod:null}));const shards=splitSitemapEntries(entries);assert.equal(shards.length,30);assert.equal(shards.reduce((sum,s)=>sum+s.urlCount,0),300000);assert.ok(shards.every(s=>s.urlCount===10000&&Buffer.byteLength(s.xml)<50*1024*1024));assert.match(shards.at(-1).xml,/\/cards\/299999/);assert.match(sitemapIndex(shards.map((s,i)=>({path:'/sitemaps/cards-'+String(i+1).padStart(5,'0')+'.xml'}))),/sitemapindex/)});
test('sitemap splitting observes UTF-8 byte limits as well as URL counts',()=>{const shards=splitSitemapEntries(Array.from({length:12},(_,i)=>({path:'/cards/'+i,lastmod:null})),{urlsPerFile:50000,maxBytes:400});assert.ok(shards.length>1);assert.ok(shards.every(s=>Buffer.byteLength(s.xml)<=400));assert.throws(()=>splitSitemapEntries([],{urlsPerFile:50001}),/limits/)});
test('candidate generation excludes ambiguous or incomplete records, preserves useful missing-price pages and omits fabricated lastmod',async()=>{const cards=[card('001'),card('002',{name:'Duplicate',card_number:'D/100'}),card('003',{name:'Duplicate',card_number:'D/100'}),card('004',{card_number:''}),card("O'Brien&Co",{contentModifiedAt:'2025-12-01'})];const input=await exportData('candidate',cards),output=join(directory,'candidate');const manifest=await generateCatalogSitemaps(input,output,{maxUrls:1000});assert.equal(manifest.scanned,5);assert.equal(manifest.eligibleCount,2);assert.equal(manifest.ambiguousRecordCount,2);assert.equal(manifest.excluded['missing-collector-number'],1);const xml=await readFile(join(output,'cards-00001.xml'),'utf8');assert.match(xml,/\/cards\/001/);assert.match(xml,/O&apos;Brien%26Co/);assert.equal((xml.match(/<lastmod>/g)??[]).length,1);const copied=await copyCatalogSitemaps(output,join(directory,'copied'));assert.equal(copied.discoveryCount,2);const runtime=JSON.parse(await readFile(join(directory,'copied/catalog-manifest.json'),'utf8'));assert.equal(runtime.selectedIds,undefined);assert.equal(runtime.metadataSamples,undefined)});
test('discovery budgets retain prior eligible URLs and refuse a shrinking budget',async()=>{const input=await exportData('rollout',[card('001'),card('002'),card('003')]),first=join(directory,'first'),second=join(directory,'second');await generateCatalogSitemaps(input,first,{maxUrls:2});const r=await generateCatalogSitemaps(input,second,{maxUrls:3,previous:first});assert.deepEqual(r.selectedIds,['001','002','003']);await assert.rejects(()=>generateCatalogSitemaps(input,join(directory,'smaller'),{maxUrls:1,previous:first}),/withdraw/)});
test('incomplete or review exports cannot replace an existing candidate',async()=>{const out=join(directory,'protected');await mkdir(out);await writeFile(join(out,'keep'),'existing');const input=join(directory,'broken.ndjson');await writeFile(input,JSON.stringify({recordType:'catalog',mode:'published-export',catalogVersion:'v1'})+'\n'+JSON.stringify({recordType:'card',card:card('001')})+'\n');await assert.rejects(()=>generateCatalogSitemaps(input,out,{maxUrls:1000}),/Incomplete/);assert.equal(await readFile(join(out,'keep'),'utf8'),'existing');const review=join(directory,'review.json');await writeFile(review,JSON.stringify({mode:'review-snapshot',cards:[card('001')]}));await assert.rejects(async()=>{for await(const c of readCatalogExport(review)){}},/published/)});
test('public HTML cache keys exclude queries and personal contexts, separate versions, and support 304',async()=>{const request=new Request('https://tcgcard.fun/cards/001');assert.notEqual(htmlCacheKey(request,'v1').url,htmlCacheKey(request,'v2').url);for(const r of [new Request(request.url+'?series=1'),new Request(request.url,{headers:{Cookie:'x=y'}}),new Request('https://tcgcard.fun/saved')])assert.equal(htmlCacheKey(r,'v1'),null);const tag=await htmlEtag('<main>unchanged</main>');const headers=new Headers({'ETag':tag,'Content-Type':'text/html'});const response=conditionalHtml(new Request(request.url,{headers:{'If-None-Match':'W/'+tag}}),'<main>unchanged</main>',headers);assert.equal(response.status,304);assert.equal(await response.text(),'')});


test('long edition names retain the edition while bringing the collector number to the start of the title',()=>{const metadata=cardMetadata(card('luffy',{name:'Monkey.D.Luffy (Large Scale Extra Grand Battle 2026)',card_number:'OP11-040',set_code:'OP-PR'}));assert.ok(metadata.title.indexOf('OP11-040')<25);assert.match(metadata.title,/Large Scale Extra Grand Battle 2026/);assert.match(metadata.description,/Monkey.D.Luffy OP11-040/)});

test('fixed public page owners have a clear intent and use English task copy in raw HTML metadata',()=>{
 const renderer=createRenderer({liveSite:true});
 for(const [path,meta] of Object.entries(registry)){
  assert.ok(meta.intent&&meta.question,path);assert.ok(meta.title&&meta.description.length>70,path);
  const page=renderer.resolvePage(new URL(path,'https://tcgcard.fun'));assert.equal(page.status,200,path);assert.match(page.html,/<html lang="en">/);assert.doesNotMatch(page.html,/Independent review site/);
 }
 const price=renderer.resolvePage(new URL('/prices','https://tcgcard.fun')).html;assert.match(price,/<title>Trading Card Price Lookup/);assert.match(price,/Look up the price/);
});

test('MTG catalog keeps its hub title while explaining Nauctis lookup boundaries',()=>{
 const page=createRenderer({liveSite:true}).resolvePage(new URL('/games/mtg','https://tcgcard.fun'));
 assert.match(page.html,/<h1>Magic: The Gathering cards<\/h1>/);
 assert.match(page.html,/<title>Magic: The Gathering Card Database: Sets &amp; Prices \| CardScanFox<\/title>/);
 assert.match(page.html,/id="mtg-set-lookup-notes"/);
 assert.match(page.html,/MTG Nauctis is a Magic set query/);
 assert.match(page.html,/set code, full collector number, language and foil or treatment state/);
 assert.match(page.html,/href="\/sets\?game=mtg"/);
 assert.match(page.html,/An unpublished Nauctis record cannot provide a CardScanFox price reference/);
});

test('phased indexing retains observed impressions and pauses unlisted public details',()=>{
 const page={seo:{kind:'card',eligible:true},dataAvailable:true};
 assert.equal(mayIndex(new URL('https://tcgcard.fun/cards/717605'),200,page),true);
 assert.equal(mayIndex(new URL('https://tcgcard.fun/cards/unlisted-new-printing'),200,page),false);
 assert.equal(mayIndex(new URL('https://tcgcard.fun/sets/unlisted-new-set'),200,{dataAvailable:true}),false);
 assert.equal(mayIndex(new URL('https://tcgcard.fun/cards/717605'),503,page),false);
 assert.match(publishHtml('<meta name="robots" content="index,follow">',new URL('https://tcgcard.fun/cards/unlisted-new-printing'),200,page),/noindex,follow/);
});


test('publication rejects a valid export that reintroduces a paused card through an external candidate directory',async()=>{
 const input=await exportData('scope-boundary',[card('714372')]),output=join(directory,'scope-candidate');
 await generateCatalogSitemaps(input,output,{maxUrls:10});
 await assert.rejects(copyCatalogSitemaps(output,join(directory,'scope-rejected'),{allowedCardPaths:new Set(['/cards/717605'])}),/approved discovery/);
 const valid=await exportData('scope-protected',[card('717605')]),good=join(directory,'scope-good');await generateCatalogSitemaps(valid,good,{maxUrls:10});const copied=await copyCatalogSitemaps(good,join(directory,'scope-accepted'),{allowedCardPaths:new Set(['/cards/717605'])});assert.equal(copied.discoveryCount,1);
});

test('card schema identifies the printing without presenting a reference price as an offer', () => {
 const {html} = createRenderer().resolvePage(new URL('https://tcgcard.fun/cards/714372'));
 const data = [...html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)].map(match => JSON.parse(match[1]));
 const product = data.find(item => item['@type'] === 'Product');
 assert.match(product.name, /Charizard.*4\/102/);
 assert.equal(product.url, 'https://tcgcard.fun/cards/714372');
 assert.ok(product.additionalProperty.some(field => field.name === 'Finish' && field.value === 'Holofoil'));
 assert.equal(product.offers, undefined);
 assert.equal(product.aggregateRating, undefined);
});
