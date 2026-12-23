import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {createPostgresStore,usd} from '../src/postgres-store.mjs';
import {refreshWebsiteSnapshot,snapshotKey} from '../src/site-snapshots.mjs';
const db=new PGlite();await db.exec(await readFile(new URL('./fixtures/catalog.sql',import.meta.url),'utf8'));
const queries=[];const store=createPostgresStore(async(sql,params)=>{queries.push(sql);return (await db.query(sql,params)).rows;});const ctx=await store.context();test.after(()=>db.close());
test('all-card browsing preserves string IDs, zero and missing prices with honest totals',async()=>{const r=await store.listCards(new URLSearchParams({pageSize:'2'}),ctx);assert.equal(r.total,null);assert.equal(r.returnedCount,2);assert.equal(r.hasMore,true);assert.equal(r.nextCursor,'002');assert.equal(r.items[0].card_ref,'001');assert.equal(r.items[0].price_usd,123.45);assert.equal(r.items[1].price_usd,0);const tail=await store.listCards(new URLSearchParams({after:r.nextCursor}),ctx);assert.deepEqual(tail.items.map(c=>c.card_ref),['003']);assert.equal(tail.items[0].price_usd,null)});
test('only active sources, active series and pointed published batches are exposed',async()=>{const c=await store.getCard('001',new URLSearchParams(),ctx);assert.deepEqual(c.references.map(r=>r.seriesId).sort(),['100','101','102']);assert.equal(c.reference.sourceLabel,'TCGplayer');assert.equal(c.reference.metric,'market');assert.equal(c.reference.priceAsOf,'2026-11-06')});
test('price references expose dated 30-day baselines and preserve unavailable baselines',async()=>{const c=await store.getCard('001',new URLSearchParams(),ctx);assert.equal(c.reference.baseline30dOn,'2026-10-07');assert.equal(c.reference.baseline30dAmount,100);assert.equal(c.reference.change30dPercent,null);assert.equal(c.references.find(r=>r.seriesId==='101').baseline30dOn,null)});
test('language and finish filters select the matching price before choosing its default',async()=>{const r=await store.listCards(new URLSearchParams({language:'Japanese',finish:'Holofoil'}),ctx);assert.equal(r.items.length,1);assert.equal(r.items[0].price_usd,20);assert.equal(r.items[0].reference.seriesId,'101');assert.equal(r.items[0].language,'Japanese')});
test('a graded selection stays separate and another card cannot request its series',async()=>{const graded=await store.getCard('001',new URLSearchParams({series:'102'}),ctx);assert.equal(graded.price_usd,999);assert.equal(graded.reference.grader,'PSA');assert.equal(graded.reference.gradeMin,10);await assert.rejects(()=>store.getCard('002',new URLSearchParams({series:'102'}),ctx),/not published for this card/)});
test('30-day history uses one series and excludes older or future observations',async()=>{const r=await store.trend('001',new URLSearchParams({series:'100'}),ctx);assert.equal(r.days,30);assert.equal(r.windowStart,'2026-10-08');assert.equal(r.windowEnd,'2026-11-06');assert.deepEqual(r.points.map(p=>p.date),['2026-10-08','2026-10-20','2026-11-05','2026-11-06']);assert.equal(r.points.at(-1).price,123.45);const jp=await store.trend('001',new URLSearchParams({series:'101'}),ctx);assert.equal(jp.points[0].price,19);await assert.rejects(()=>store.trend('001',new URLSearchParams({days:'90'}),ctx),/Only 30/);await assert.rejects(()=>store.trend('001',new URLSearchParams({series:'100',language:'Japanese'}),ctx),/dimensions/)});
test('unknown or disabled records are absent; missing history is not zero',async()=>{assert.equal(await store.getCard('999',new URLSearchParams(),ctx),null);assert.equal(await store.getCard('unknown',new URLSearchParams(),ctx),null);const r=await store.trend('003',new URLSearchParams(),ctx);assert.equal(r.status,'missing');assert.deepEqual(r.points,[])});
test('search values remain parameters and invalid pagination is rejected',async()=>{assert.deepEqual((await store.listCards(new URLSearchParams({q:"' OR 1=1 --"}),ctx)).items,[]);await assert.rejects(()=>store.listCards(new URLSearchParams({pageSize:'49'}),ctx),/Invalid page/);await assert.rejects(()=>store.listCards(new URLSearchParams({after:'002',sort:'price-desc'}),ctx),/Cursor/);assert.ok(queries.every(sql=>/^\s*(SELECT|WITH)\b/i.test(sql)))});
test('set source count never becomes verified catalog completeness and page aggregate uses the same context',async()=>{const r=await store.listSets(new URLSearchParams(),ctx);assert.equal(r.items[0].sourceReportedCount,999);assert.equal(r.items[0].catalogedCount,null);assert.equal(r.items[0].complete,false);const page=await store.pageData(new URLSearchParams({path:'/cards/001',series:'101'}),ctx);assert.equal(page.card.reference.seriesId,'101');assert.equal(page.trend.reference.seriesId,'101');assert.equal(page.catalogVersion,ctx.catalogVersion)});
test('unsafe numeric prices fail instead of losing precision',()=>{assert.equal(usd('0'),0);assert.throws(()=>usd('9007199254740992'),/Unsafe/)});

test('legacy decimal-string history is supported and malformed dates fail visibly',async()=>{await db.exec('BEGIN');try{await db.query("UPDATE price_history_month SET points=$1::jsonb WHERE series_id=100 AND month_start='2026-11-01'",[JSON.stringify([{date:'2026-11-04',price:'119.99'}])]);const trend=await store.trend('001',new URLSearchParams(),ctx);assert.equal(trend.points.find(p=>p.date==='2026-11-04').price,119.99);await db.query("UPDATE price_history_month SET points=$1::jsonb WHERE series_id=100 AND month_start='2026-11-01'",[JSON.stringify([{date:'2026-11-31',price:'119.99'}])]);await assert.rejects(()=>store.trend('001',new URLSearchParams(),ctx),/Invalid price history/)}finally{await db.exec('ROLLBACK')}});


test('published price ranges compare numeric micros and keep a real zero distinct from missing data',async()=>{
 const below=await store.listCards(new URLSearchParams({price:'under20'}),ctx);assert.deepEqual(below.items.map(c=>c.card_ref),['002']);
 const middle=await store.listCards(new URLSearchParams({price:'20to100',language:'Japanese'}),ctx);assert.deepEqual(middle.items.map(c=>c.card_ref),['001']);assert.equal(middle.items[0].price_usd,20);
 const above=await store.listCards(new URLSearchParams({price:'over100'}),ctx);assert.deepEqual(above.items.map(c=>c.card_ref),['001']);assert.equal(above.items[0].price_usd,123.45);
});

test('tracker rankings use bounded SQL, strict directions, and per-row change windows',async()=>{
 await db.exec('BEGIN');
 try{
  await db.exec(`INSERT INTO cards_all VALUES
   ('004',1,'Pokemon','A','Test Set','TEST','004/010','Falling Card',NULL,'Cards','2026-11-06'),
   ('005',1,'Pokemon','A','Test Set','TEST','005/010','Rising Card',NULL,'Cards','2026-11-06'),
   ('006',1,'Pokemon','A','Test Set','TEST','006/010','Weekly Fall',NULL,'Cards','2026-11-06'),
   ('007',1,'Pokemon','A','Test Set','TEST','007/010','No Change Baseline',NULL,'Cards','2026-11-06');
   INSERT INTO price_series VALUES
    (400,1,'falling','market','004','USD','NM','Near Mint','EN','English','N','Normal','RAW',NULL,NULL,true),
    (500,1,'rising','market','005','USD','NM','Near Mint','EN','English','N','Normal','RAW',NULL,NULL,true),
    (600,1,'weekly-fall','market','006','USD','NM','Near Mint','EN','English','N','Normal','RAW',NULL,NULL,true),
    (700,1,'no-baseline','market','007','USD','NM','Near Mint','EN','English','N','Normal','RAW',NULL,NULL,true);
   INSERT INTO price_current_snapshot(batch_id,series_id,observed_on,amount_micros,change_7d_percent,change_30d_percent)
    VALUES(10,400,'2026-11-06',5000000,-5,-5),(10,500,'2026-11-06',6000000,7,10),(10,600,'2026-11-06',7000000,-2,NULL),(10,700,'2026-11-06',8000000,NULL,NULL);`);
  await db.exec("UPDATE price_current_snapshot SET baseline_30d_on='2026-10-07' WHERE series_id=500; UPDATE price_current_snapshot SET baseline_7d_on='2026-10-30' WHERE series_id=600");
  // A priced card sorts first, but its preferred raw series has no chart history.
  await db.exec("UPDATE cards_all SET product_id='000' WHERE product_id='002'; UPDATE price_series SET card_ref='000' WHERE card_ref='002'");
  const saved=new Map();
  const kv={get:async()=>null,put:async(key,value)=>saved.set(key,JSON.parse(value))};
  await refreshWebsiteSnapshot(kv,async(_,run)=>run(store),'fixture');
  const trackerSnapshot=saved.get(snapshotKey).tracker;
  assert.equal(trackerSnapshot.defaultCardId,'001');
  assert.ok(trackerSnapshot.defaultView.raw.history.length>1);
  queries.length=0;
  const result=await store.tracker(new URLSearchParams({card_ref:'001'}),{...ctx,trackerSnapshot});
  assert.deepEqual(result.rankings.gainers,[]);
  assert.deepEqual(result.rankings.losers,[]);
  assert.equal(result.rankings.highest.length,5);
  assert.equal(result.rankings.highest.find(card=>card.publicCardId==='007').trackerChangePercent,null);
  assert.equal(queries.length,3);
  assert.match(queries[0],/c.product_id=\$1/);
  assert.match(queries[1],/s.card_ref=\$1/);
  assert.match(queries[2],/h.series_id IN/);
 } finally { await db.exec('ROLLBACK'); }
});

async function refreshFixture(){
 const saved=new Map();
 const kv={get:async key=>saved.get(key)??null,put:async(key,value)=>saved.set(key,JSON.parse(value))};
 const result=await refreshWebsiteSnapshot(kv,async(_,run)=>run(store),'fixture');
 assert.equal(result.updated,true);
 return saved.get(snapshotKey);
}

test('a default card with over 200 published contexts updates both price and tracker boards',async()=>{
 await db.exec('BEGIN');
 try{
  await db.exec(`INSERT INTO price_series(series_id,source_id,source_record_id,metric_code,card_ref,currency_code,grader_code,is_active)
   SELECT 1000+i,1,'extra-'||i,'market','001','USD','RAW',true FROM generate_series(1,201) i;
   INSERT INTO price_current_snapshot(batch_id,series_id,observed_on,amount_micros)
   SELECT 10,1000+i,'2026-11-06',1000000 FROM generate_series(1,201) i;
   UPDATE price_current_snapshot SET baseline_7d_on='2026-10-30',baseline_7d_amount_micros=100000000 WHERE series_id=100;
   UPDATE price_current_snapshot SET amount_micros=5000000,change_7d_percent=-5 WHERE series_id=200`);
  const {boards,tracker}=await refreshFixture();
  for(const board of [boards.gainers,boards.highest])assert.equal(board.items[0].publicCardId,'001');
  assert.equal(tracker.defaultCardId,'001');
  assert.deepEqual(tracker.defaultView.card.references.map(r=>r.seriesId).sort(),['100','102']);
  assert.equal(tracker.defaultView.raw.seriesId,'100');
  assert.equal(tracker.defaultView.psa10.seriesId,'102');
  assert.ok(tracker.defaultView.raw.history.length>1);
  assert.equal(tracker.rankings.gainers[0].publicCardId,'001');
  assert.equal(tracker.rankings.losers.length,0);
  assert.equal(tracker.rankings.highest[0].publicCardId,'001');
 }finally{await db.exec('ROLLBACK')}
});

test('tracker reports the actual two-day span and leaves its monthly metric unavailable',async()=>{
 await db.exec('BEGIN');
 try{
  await db.exec("UPDATE price_current_snapshot SET change_30d_percent=23.45,baseline_30d_on='2026-11-04' WHERE series_id=100");
  const {tracker}=await refreshFixture();
  assert.equal(tracker.rankings.gainers[0].trackerChangePercent,23.45);
  assert.equal(tracker.rankings.gainers[0].trackerChangeWindow,'2d');
  assert.equal(tracker.defaultView.raw.change30dPercent,23.45);
 }finally{await db.exec('ROLLBACK')}
});

test('non-finite published changes stay null and a priced card remains on highest boards',async()=>{
 await db.exec('BEGIN');
 try{
  await db.exec("UPDATE price_current_snapshot SET change_30d_percent='Infinity',change_7d_percent='NaN' WHERE series_id IN (100,101)");
  const {boards,tracker}=await refreshFixture();
  assert.equal(boards.highest.items[0].price_change_7d_percent,null);
  assert.equal(tracker.rankings.highest[0].trackerChangePercent,null);
  assert.equal(tracker.rankings.highest[0].trackerChangeWindow,null);
  assert.equal(tracker.defaultView.raw.change30dPercent,null);
  assert.equal(tracker.rankings.gainers.length,0);
  assert.equal(tracker.rankings.losers.length,0);
 }finally{await db.exec('ROLLBACK')}
});

test('bad history on the default card leaves the published boards available',async()=>{
 await db.exec('BEGIN');
 try{
  await db.exec(`UPDATE price_history_month SET points='[{"d":"2026-11-05","a":"bad"}]' WHERE series_id=100 AND month_start='2026-11-01'`);
  const {boards,tracker}=await refreshFixture();
  assert.equal(boards.highest.items[0].publicCardId,'001');
  assert.equal(tracker.rankings.gainers.length,0);
  assert.equal(tracker.defaultView.status,'unavailable');
 }finally{await db.exec('ROLLBACK')}
});

test('single-card prices use the existing active-card partial index at catalog scale',async()=>{
 await db.exec('BEGIN');
 try{
  await db.exec(`CREATE UNIQUE INDEX series_pk ON price_series(series_id);CREATE UNIQUE INDEX snapshot_pk ON price_current_snapshot(batch_id,series_id);
   CREATE INDEX active_card_prices ON price_series(card_ref,grader_code,grade_min_x10,grade_max_x10,condition_code,language_code,finish_code) INCLUDE(series_id,source_id,metric_code,currency_code) WHERE is_active;
   INSERT INTO price_series(series_id,source_id,source_record_id,metric_code,card_ref,currency_code,grader_code,is_active) SELECT 1000+i,1,'extra-'||i,'market','extra-'||i,'USD','RAW',true FROM generate_series(1,20000) i;
   INSERT INTO price_current_snapshot(batch_id,series_id,observed_on,amount_micros) SELECT 10,1000+i,'2026-11-07',1000000 FROM generate_series(1,20000) i;ANALYZE;`);
  await db.exec(`CREATE INDEX idx_cards_all_game_product ON cards_all(game_id,product_id);
   INSERT INTO cards_all(product_id,game_id) SELECT 'extra-'||i,1 FROM generate_series(1,20000) i; ANALYZE cards_all;`);
  let captured;const actual=createPostgresStore(async(sql,values)=>{if(sql.includes('FROM price_series s'))captured={sql,values};return (await db.query(sql,values)).rows});
  const meta=await actual.context();await actual.getCard('001',new URLSearchParams(),meta);
  const plan=(await db.query('EXPLAIN (FORMAT JSON,COSTS OFF) '+captured.sql,captured.values)).rows[0]['QUERY PLAN'][0].Plan;
  const indexes=[];function walk(p){if(p['Index Name'])indexes.push(p['Index Name']);for(const child of p.Plans??[])walk(child)}walk(plan);
  assert.ok(indexes.includes('active_card_prices'),JSON.stringify(plan));
  const rows=await actual.trackerChunk(1,'',true);
  assert.equal(rows.length,100);
  const chunkPlan=(await db.query('EXPLAIN (FORMAT JSON,COSTS OFF) '+captured.sql,captured.values)).rows[0]['QUERY PLAN'][0].Plan;
  const nodes=[];function collect(node){nodes.push(node);for(const child of node.Plans??[])collect(child)}collect(chunkPlan);
  assert.ok(nodes.some(n=>n['Node Type']==='Limit'&&n.Plans?.[0]?.['Index Name']==='idx_cards_all_game_product'));
  for(const relation of ['cards_all','price_series','price_current_snapshot']){
   assert.ok(!nodes.some(n=>n['Relation Name']===relation&&n['Node Type']==='Seq Scan'),relation);
  }
 }finally{await db.exec('ROLLBACK')}
});


test('global sorting cannot scan the full production catalog; a selected set keeps exact prices and missing-last order',async()=>{
 for(const sort of ['name','recent','price-asc','price-desc'])await assert.rejects(()=>store.listCards(new URLSearchParams({sort}),ctx),/Choose a set/);
 const result=await store.listCards(new URLSearchParams({set:'db-A',sort:'price-asc'}),ctx);assert.deepEqual(result.items.map(c=>c.card_ref),['002','001','003']);assert.equal(result.items[0].price_usd,0);assert.equal(result.items.at(-1).price_usd,null);
});

test('One Piece Card Game resolves the public One Piece category to its catalog records',async()=>{
 await db.exec('BEGIN');
 try{
  await db.exec("INSERT INTO games VALUES(62,'One Piece Card Game',1,62); INSERT INTO cards_all(product_id,game_id,game,set_id,set_name,set_code,number,name,product_type_name,has_image) VALUES('op-test',62,'One Piece Card Game','OP','One Piece Set','OP','001','One Piece Test Card','Cards',2)");
  const meta=await store.context();assert.equal(meta.games.find(g=>g.id==='62').slug,'one-piece');
  const page=await store.pageData(new URLSearchParams({path:'/games/one-piece'}),meta);
  assert.equal(page.notFound,undefined);assert.deepEqual(page.cards.map(c=>c.publicCardId),['op-test']);
 }finally{await db.exec('ROLLBACK');}
});

test('homepage selects confirmed featured records in editorial order, without unrelated directory fallback',async()=>{
 await db.exec('BEGIN');
 try{
  await db.exec("INSERT INTO cards_all(product_id,game_id,game,set_id,set_name,set_code,number,name,product_type_name,has_image) VALUES('714372',1,'Pokemon','A','Test Set','TEST','4/102','Home Charizard','Cards',2),('712954',1,'Pokemon','A','Test Set','TEST','150/128','Home Pikachu','Cards',2),('717605',1,'Pokemon','A','Test Set','TEST','152/128','Home Mew','Cards',2),('101520',1,'Pokemon','A','Test Set','TEST','98/98','No public image','Cards',1)");
  const home=await store.pageData(new URLSearchParams({path:'/',q:'unrelated',page:'99'}),ctx);
  assert.deepEqual(home.cards.map(c=>c.publicCardId),['714372','712954','717605']);assert.equal(home.cards[0].price_usd,null);
  const normal=await store.listCards(new URLSearchParams({pageSize:'2'}),ctx);assert.deepEqual(normal.items.map(c=>c.publicCardId),['001','002']);
 }finally{await db.exec('ROLLBACK');}
});

test('tracker preserves ~37-day published monthly baselines on Rayquaza-shaped cards and excludes extreme/sparse/stale/sub-$1 board jumps',async()=>{
 await db.exec('BEGIN');
 try{
  await db.exec(`INSERT INTO cards_all(product_id,game_id,game,set_id,set_name,set_code,number,name,rarity,product_type_name,has_image) VALUES
   ('100515',1,'Pokemon','A','XY Promos','PR','XY66','Rayquaza EX - XY66','Promo','Cards',2),
   ('598634',1,'Pokemon','A','Deck Kit','SMD','005/026','Ash''s Pikachu GX','Promo','Cards',2),
   ('84760',1,'Pokemon','A','Holon Phantoms','HP','3/110','Deoxys (Delta Species - Attack Forme)','Holo','Cards',2),
   ('900001',1,'Pokemon','A','Test Set','TEST','1/10','Over 500 Monthly Cap','Rare','Cards',2),
   ('900002',1,'Pokemon','A','Test Set','TEST','2/10','Sub Dollar Baseline','Rare','Cards',2),
   ('900003',1,'Pokemon','A','Test Set','TEST','3/10','Duplicate Single Date','Rare','Cards',2),
   ('900004',1,'Pokemon','A','Test Set','TEST','4/10','Stale Gap Card','Rare','Cards',2),
   ('900005',1,'Pokemon','A','Test Set','TEST','5/10','Valid Gainer','Rare','Cards',2),
   ('900006',1,'Pokemon','A','Test Set','TEST','6/10','Valid Loser','Rare','Cards',2);
  INSERT INTO price_series(series_id,source_id,source_record_id,metric_code,card_ref,currency_code,condition_code,condition_name,language_code,language_name,finish_code,finish_name,grader_code,grade_min_x10,grade_max_x10,is_active) VALUES
   (2066,1,'ray-raw','ungraded','100515','USD','NM','Near Mint','EN','English','H','Holofoil','RAW',NULL,NULL,true),
   (2071,1,'ray-psa','psa_100','100515','USD','NM','Near Mint','EN','English','N','Normal','PSA',100,100,true),
   (2850,1,'ash-pika','ungraded','598634','USD','NM','Near Mint','JP','Japanese','H','Holofoil','RAW',NULL,NULL,true),
   (1222,1,'deoxys','ungraded','84760','USD','NM','Near Mint','EN','English','N','Normal','RAW',NULL,NULL,true),
   (9001,1,'over-500','market','900001','USD','NM','Near Mint','EN','English','N','Normal','RAW',NULL,NULL,true),
   (9002,1,'sub-dollar','market','900002','USD','NM','Near Mint','EN','English','N','Normal','RAW',NULL,NULL,true),
   (9003,1,'dup-date','market','900003','USD','NM','Near Mint','EN','English','N','Normal','RAW',NULL,NULL,true),
   (9004,1,'stale-gap','market','900004','USD','NM','Near Mint','EN','English','N','Normal','RAW',NULL,NULL,true),
   (9005,1,'valid-gain','market','900005','USD','NM','Near Mint','EN','English','N','Normal','RAW',NULL,NULL,true),
   (9006,1,'valid-loss','market','900006','USD','NM','Near Mint','EN','English','N','Normal','RAW',NULL,NULL,true);
  INSERT INTO price_current_snapshot(batch_id,series_id,observed_on,amount_micros,baseline_7d_on,baseline_7d_amount_micros,change_7d_percent,baseline_30d_on,baseline_30d_amount_micros,change_30d_percent) VALUES
   (10,2066,'2026-12-04',110050000,'2026-11-27',110470000,-0.380194,'2026-10-28',99900000,10.16016),
   (10,2071,'2026-12-04',665000000,NULL,NULL,NULL,NULL,NULL,NULL),
   (10,2850,'2026-11-14',350000000,'2026-10-24',1000000,34900,NULL,NULL,NULL),
   (10,1222,'2026-10-17',1498990000,'2026-10-02',5000000,29879.8,'2026-01-26',70000000,2041.414286),
   (10,9001,'2026-11-06',7000000,NULL,NULL,NULL,'2026-10-07',1000000,600),
   (10,9002,'2026-11-06',1500000,'2026-10-30',500000,200,NULL,NULL,NULL),
   (10,9003,'2026-11-06',2500000,'2026-10-30',1000000,150,NULL,NULL,NULL),
   (10,9004,'2026-11-06',2200000,'2026-10-06',1000000,120,NULL,NULL,NULL),
   (10,9005,'2026-11-06',2250000,'2026-10-30',1000000,125,NULL,NULL,NULL),
   (10,9006,'2026-11-06',5500000,'2026-10-30',10000000,-45,'2026-10-07',11000000,-50);
  INSERT INTO price_history_month(series_id,month_start,points,last_batch_id) VALUES
   (2066,'2026-11-01','[{"d":"2026-11-10","a":101000000},{"d":"2026-11-27","a":110470000}]',10),
   (2850,'2026-10-01','[{"d":"2026-10-24","a":1000000}]',10),
   (2850,'2026-11-01','[{"d":"2026-11-14","a":350000000}]',10),
   (1222,'2026-10-01','[{"d":"2026-10-02","a":5000000},{"d":"2026-10-13","a":752000000}]',10),
   (9001,'2026-10-01','[{"d":"2026-10-10","a":1000000},{"d":"2026-10-20","a":3000000}]',10),
   (9002,'2026-10-01','[{"d":"2026-10-10","a":500000},{"d":"2026-10-30","a":500000}]',10),
   (9003,'2026-11-01','[{"d":"2026-11-01","a":1000000},{"d":"2026-11-01","a":1100000}]',10),
   (9004,'2026-10-01','[{"d":"2026-10-10","a":1000000},{"d":"2026-10-20","a":1500000}]',10),
   (9005,'2026-10-01','[{"d":"2026-10-15","a":1000000},{"d":"2026-10-30","a":1000000}]',10),
   (9006,'2026-10-01','[{"d":"2026-10-07","a":11000000},{"d":"2026-10-30","a":10000000}]',10);`);
  const {tracker}=await refreshFixture();
  assert.equal(tracker.defaultCardId,'100515');
  assert.equal(tracker.defaultView.raw.change30dPercent,10.16016);
  assert.equal(tracker.defaultView.card.reference.change30dPercent,10.16016);
  const direct=await store.tracker(new URLSearchParams({card_ref:'100515'}),{...ctx,trackerSnapshot:tracker});
  assert.equal(direct.raw.change30dPercent,10.16016);
  assert.deepEqual(tracker.rankings.gainers.map(c=>c.publicCardId),['900005']);
  assert.deepEqual(tracker.rankings.losers.map(c=>c.publicCardId),['100515','900006'].sort((a,b)=>a==='900006'?-1:1));
  assert.equal(tracker.rankings.highest.find(c=>c.publicCardId==='84760')?.trackerChangePercent,null);
  assert.equal(tracker.rankings.highest.find(c=>c.publicCardId==='598634')?.trackerChangePercent,null);
 }finally{await db.exec('ROLLBACK');}
});
