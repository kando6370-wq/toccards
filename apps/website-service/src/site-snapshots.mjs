import { changeWindow, finitePercent } from './price-changes.mjs';
export const snapshotKey='website:market-snapshot:v1';
export const snapshotSchema=1;
export const refreshJobKey='website:refresh-job:v3';
const retryKey='website:snapshot-retry:v2';
const intervalMs=60*60*1000;
const minimumBoardAmountMicros=1000000;
const maximumBoardChangePercent=500;
const maximumBoardGapDays=30;
export async function readWebsiteSnapshot(cache){
 if(!cache)return null;
 const value=await cache.get(snapshotKey,{type:'json',cacheTtl:60});
 return value?.schemaVersion===snapshotSchema&&Array.isArray(value.boards?.gainers?.items)&&Array.isArray(value.boards?.highest?.items)?value:null;
}
export async function readRefreshStatus(cache){
 if(!cache)return null;
 const [job,retry]=await Promise.all([cache.get(refreshJobKey,{type:'json',cacheTtl:60}),cache.get(retryKey,{type:'json',cacheTtl:60})]);
 return {phase:job?.phase??'waiting',cardsScanned:job?.cardsScanned??0,pricesScanned:job?.pricesScanned??0,updatedAt:job?.updatedAt??null,nextAttemptAt:retry?.nextAttemptAt??null,failedStage:retry?.stage??null,databaseCode:retry?.databaseCode??null};
}
export function compareLeader(a,b,kind){
 const metric=kind==='highest'?'amount':'gain';
 return (kind==='losers'?a[metric]-b[metric]:b[metric]-a[metric])||b.amount-a.amount||b.observed_on.localeCompare(a.observed_on)||(a.card_ref<b.card_ref?-1:a.card_ref>b.card_ref?1:0)||(BigInt(a.series_id)<BigInt(b.series_id)?-1:BigInt(a.series_id)>BigInt(b.series_id)?1:0);
}
export function createLeaderAccumulator(items,kind,limit=100){
 const rows=[...items],byCard=new Map(rows.map(row=>[row.card_ref,row]));
 return {rows,add(row){
  const old=byCard.get(row.card_ref);
  if(old&&compareLeader(row,old,kind)>=0)return;
  if(!old&&rows.length===limit&&compareLeader(row,rows.at(-1),kind)>=0)return;
  if(old)rows.splice(rows.indexOf(old),1);
  rows.push(row);byCard.set(row.card_ref,row);rows.sort((a,b)=>compareLeader(a,b,kind));
  if(rows.length>limit){const removed=rows.pop();byCard.delete(removed.card_ref);}
 }};
}
function candidate(row){
 const amount=Number(row.amount_micros);
 if(!Number.isSafeInteger(amount)||amount<=0)throw new Error('Invalid ranking amount.');
 const gain=finitePercent(row.change_7d_percent);
 return {...row,amount,gain};
}
const popularPokemon=/charizard|umbreon|pikachu|mew|rayquaza/i;
function trackerChange(row){
 if(row.tracker_change_percent===undefined&&row.has_board_history===undefined)return finitePercent(row.change_30d_percent)??finitePercent(row.change_7d_percent);
 const amount=Number(row.amount_micros);
 const baselineKind=row.tracker_baseline_kind;
 if(baselineKind!=='30d'&&baselineKind!=='7d')return null;
 const baseline=Number(baselineKind==='30d'?row.baseline_30d_amount_micros:row.baseline_7d_amount_micros);
 const baselineOn=baselineKind==='30d'?row.baseline_30d_on:row.baseline_7d_on;
 const span=row.observed_on&&baselineOn?changeWindow(row.observed_on,baselineOn):row.tracker_change_window;
 const spanDays=span?Number.parseInt(span,10):null;
 const change=finitePercent(row.tracker_change_percent);
 if(!Number.isSafeInteger(amount)||amount<minimumBoardAmountMicros||!Number.isSafeInteger(baseline)||baseline<minimumBoardAmountMicros||!Number.isSafeInteger(spanDays)||spanDays<1||spanDays>maximumBoardGapDays||change===null||Math.abs(change)>maximumBoardChangePercent||row.has_board_history!==true)return null;
 return change;
}
function defaultScore(row){
 const change=trackerChange(row);
 if(change===null||row.default_series_id==null||(row.has_board_history===undefined&&row.has_history!==true))return null;
 return (popularPokemon.test(String(row.card_name??''))?1000000000:0)+(row.has_psa10?100000000:0)+Number(row.amount_micros);
}
export async function refreshWebsiteSnapshot(cache,read,connectionString,now=Date.now(),workMs=38000){
 if(!cache)throw new Error('SITE_CACHE_NOT_CONFIGURED');
 const previous=await readWebsiteSnapshot(cache);
 if(previous?.tracker&&now-Date.parse(previous.generatedAt)<intervalMs)return {updated:false};
 const failure=await cache.get(retryKey,{type:'json',cacheTtl:60});
 if(failure?.nextAttemptAt>now)return {updated:false,retryAfter:failure.nextAttemptAt};
 let job=await cache.get(refreshJobKey,{type:'json',cacheTtl:60}),stage='context';
 const deadline=Date.now()+workMs;
 try{
  const outcome=await read(connectionString,async store=>{
   const meta=await store.context();
   if(job?.schemaVersion!==3||job.catalogVersion!==meta.catalogVersion||job.phase==='complete')job={schemaVersion:3,catalogVersion:meta.catalogVersion,anchorDate:meta.anchorDate,startedAt:new Date(now).toISOString(),phase:'counts',cardCursor:'',publicationIndex:0,seriesCursor:'0',cardsScanned:0,pricesScanned:0,counts:{total:0,byGame:{},bySet:{}},leaders:{gainers:[],highest:[]},trackerCursor:'',defaultCardId:null,defaultFallbackId:null,defaultCardScore:null,hasHistory:false,trackerLeaders:{gainers:[],losers:[],highest:[]}};
   if(job.defaultCardScore===undefined)job.defaultCardScore=null;
   const allowedGames=new Set(meta.games.map(g=>g.id)),gainers=createLeaderAccumulator(job.leaders.gainers,'gainers'),highest=createLeaderAccumulator(job.leaders.highest,'highest');
   const pokemon=meta.games.find(game=>game.slug==='pokemon');
   const trackerBoards=Object.fromEntries(Object.entries(job.trackerLeaders).map(([kind,rows])=>
    [kind,createLeaderAccumulator(rows,kind,kind==='highest'?20:10)]));
   while(Date.now()<deadline){
    stage=job.phase;
    if(job.phase==='counts'){
     const rows=await store.directoryChunk(job.cardCursor);
     for(const row of rows){if(allowedGames.has(row.game_id)&&row.product_type_name==='Cards'&&Number(row.has_image)===2){job.counts.total++;job.counts.byGame[row.game_id]=(job.counts.byGame[row.game_id]??0)+1;if(row.set_id)job.counts.bySet[row.set_id]=(job.counts.bySet[row.set_id]??0)+1;}}
     job.cardsScanned+=rows.length;
     if(rows.length){const cursor=rows.at(-1).product_id;if(cursor<=job.cardCursor)throw new Error('Directory cursor did not advance.');job.cardCursor=cursor;}
     if(rows.length<5000)job.phase='prices';
    }else if(job.phase==='prices'){
     const publication=meta.publications[job.publicationIndex];
     if(!publication){job.phase='tracker';continue;}
     const packet=await store.priceChunk(publication,job.seriesCursor,meta);
     for(const value of packet.items){const row=candidate(value);highest.add(row);const baseline=Number(row.baseline_7d_amount_micros),start=new Date(row.observed_on+'T00:00:00Z');start.setUTCDate(start.getUTCDate()-7);if(baseline>0&&Number.isSafeInteger(baseline)&&row.gain>0&&row.baseline_7d_on===start.toISOString().slice(0,10))gainers.add(row);}
     job.pricesScanned+=packet.scanned;
     if(packet.scanned){if(BigInt(packet.cursor)<=BigInt(job.seriesCursor))throw new Error('Price cursor did not advance.');job.seriesCursor=packet.cursor;}
     if(packet.scanned<500){job.publicationIndex++;job.seriesCursor='0';}
    }else if(job.phase==='tracker'){
     const rows=pokemon?await store.trackerChunk(pokemon.id,job.trackerCursor,!job.hasHistory):[];
     for(const row of rows){
      if(row.default_series_id!=null&&row.has_history===true&&!job.defaultFallbackId)job.defaultFallbackId=row.card_ref;
      const score=defaultScore(row);
      if(score!==null&&(job.defaultCardScore===null||score>job.defaultCardScore)){job.defaultCardId=row.card_ref;job.defaultCardScore=score;job.hasHistory=true;}
      if(!row.series_id)continue;
      const leader=candidate(row);
      leader.gain=trackerChange(row);
      leader.changeWindow=leader.gain===null?null:(row.tracker_change_window??null);
      trackerBoards.highest.add(leader);
      if(leader.gain!==null&&leader.gain>0)trackerBoards.gainers.add(leader);
      if(leader.gain!==null&&leader.gain<0)trackerBoards.losers.add(leader);
     }
     if(rows.length)job.trackerCursor=rows.at(-1).card_ref;
     if(rows.length<100)job.phase='hydrate';
    }else if(job.phase==='hydrate'){
     const boards={gainers:{kind:'gainers',returnedCount:gainers.rows.length,items:await store.hydrateRanking(gainers.rows,meta)},highest:{kind:'highest',returnedCount:highest.rows.length,items:await store.hydrateRanking(highest.rows,meta)}};
     const rankings={};
     for(const [kind,board] of Object.entries(trackerBoards)){
      const cards=await store.hydrateRanking(board.rows,meta);
      const leaderBySeries=new Map(board.rows.map(row=>[String(row.series_id),row]));
      rankings[kind]=cards.map(card=>{
       const leader=leaderBySeries.get(String(card.reference?.seriesId));
       const monthly=card.reference.change30dPercent,weekly=card.price_change_7d_percent;
       const change=leader?leader.gain:(monthly??weekly);
       return {...card,trackerChangePercent:change,trackerChangeWindow:leader?leader.changeWindow:(change==null?null:changeWindow(card.price_as_of,monthly!=null?card.reference.baseline30dOn:card.baseline_7d_on))};
      });
     }
     const tracker={rankings,defaultCardId:job.defaultCardId??job.defaultFallbackId};
     try{
      tracker.defaultView=await store.tracker(new URLSearchParams(),{...meta,trackerSnapshot:tracker});
      delete tracker.defaultView.rankings;
     }catch{
      console.warn(JSON.stringify({event:'website_tracker_default_unavailable',cardRef:job.defaultCardId}));
      tracker.defaultView={status:'unavailable',card:null,raw:null,psa10:null};
     }
     const snapshot={schemaVersion:snapshotSchema,generatedAt:new Date(now).toISOString(),scanStartedAt:job.startedAt,catalogVersion:meta.catalogVersion,anchorDate:meta.anchorDate,directorySnapshot:false,counts:job.counts,boards,tracker};
     job.phase='complete';return {snapshot};
    }
   }
   job.trackerLeaders=Object.fromEntries(Object.entries(trackerBoards).map(([kind,board])=>[kind,board.rows]));
   job.leaders={gainers:gainers.rows,highest:highest.rows};return {snapshot:null};
  },{statementTimeoutMs:1500,operationBudgetMs:45000});
  job.updatedAt=new Date(now).toISOString();
  await cache.put(refreshJobKey,JSON.stringify(job));
  if(outcome.snapshot){await cache.put(snapshotKey,JSON.stringify(outcome.snapshot));return {updated:true,gainers:outcome.snapshot.boards.gainers.items.length,highest:outcome.snapshot.boards.highest.items.length};}
  return {updated:false,phase:job.phase,cardsScanned:job.cardsScanned,pricesScanned:job.pricesScanned};
 }catch(error){
  const code=error&&typeof error==='object'?Reflect.get(error,'code'):null;
  console.error(JSON.stringify({event:'website_snapshot_stage_failed',stage,databaseCode:typeof code==='string'?code:null}));
  await cache.put(retryKey,JSON.stringify({nextAttemptAt:now+5*60*1000,stage,databaseCode:typeof code==='string'&&/^[0-9A-Z]{5}$/.test(code)?code:null}),{expirationTtl:5*60});
  throw error;
 }
}
