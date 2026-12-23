import { readBoundedJson } from './read-json.mjs';
import { CatalogResponseError } from './catalog-error.mjs';
import { createRenderer, legacyByPath, errorPage } from './render.mjs';
import { hasPriceCheckerQuery } from './price-checker-template.mjs';
export const isCatalogPage = path => ['/', '/cards', '/games', '/sets', '/prices', '/saved'].includes(path) || /^\/(cards|games|sets)\/[^/]+$/.test(path);
function homeWithoutCatalog(url,busy=false){const renderer=createRenderer({catalog:{mode:'published-read-only',catalogVersion:'unavailable',capturedAt:null},cards:[],sets:[],games:[],getCard:()=>null});const result=renderer.resolvePage(url);const message=busy?'The card catalog is temporarily busy. Please try again shortly.':'The card catalog is temporarily unavailable.';result.html=result.html.replace('<section id="homeView">',`<section id="homeView"><p class="notice" role="status">${message} Product information and existing guides remain available.</p>`);return result;}
export async function resolveServicePage(url, binding) {
 if(url.pathname==='/pokemon-card-price-tracker'){
  const params=new URLSearchParams(url.searchParams);params.set('days','365');
  try{
   const response=await binding.fetch(new Request('https://site-data.internal/site-api/v1/price-tracker?'+params,{signal:AbortSignal.timeout(6500)}));
   const payload=response.ok?await readBoundedJson(response):null;
   if(payload?.success!==true||payload.meta?.datasetMode!=='published-read-only'||!payload.data)return {...createRenderer({liveSite:true,trackerData:{status:'unavailable'}}).resolvePage(url),dataAvailable:false};
   const data=payload.data,renderer=createRenderer({liveSite:true,trackerData:data,catalog:{mode:'published-read-only',catalogVersion:payload.meta.catalogVersion,capturedAt:data.windowEnd??null}});
   return {...renderer.resolvePage(url),dataAvailable:['available','ok'].includes(data.status)&&data.card!=null};
  }catch{return {...createRenderer({liveSite:true,trackerData:{status:'unavailable'}}).resolvePage(url),dataAvailable:false};}
 }
 if(url.pathname==='/card-price-checker'){
  if(!hasPriceCheckerQuery(url))return createRenderer({liveSite:true,games:[],sets:[],cards:[]}).resolvePage(url);
  const failed=(priceCheckerError,status=503,retryAfter=null)=>({...createRenderer({liveSite:true,games:[],sets:[],cards:[],priceCheckerError}).resolvePage(url),status,dataAvailable:false,retryAfter});
  const params=new URLSearchParams(url.searchParams);params.set('path','/cards');params.set('pageSize','24');
  try{
   const response=await binding.fetch(new Request('https://site-data.internal/site-api/v1/page-data?'+params,{signal:AbortSignal.timeout(6500)}));
   if(response.status===400)return failed('invalid',400);
   if(!response.ok){const error=new CatalogResponseError(response);return failed(response.status===429?'busy':'unavailable',503,error.retryAfter);}
   const payload=await readBoundedJson(response),data=payload.data;
   if(payload.success!==true||payload.meta?.datasetMode!=='published-read-only'||!data||!Array.isArray(data.games)||!Array.isArray(data.sets)||!Array.isArray(data.cards)||!Array.isArray(data.result?.items))return failed('unavailable');
   const renderer=createRenderer({liveSite:true,games:data.games,sets:data.sets,cards:data.cards,queryCards:()=>data.result});
   return {...renderer.resolvePage(url),dataAvailable:data.cards.length>0};
  }catch{return failed('unavailable');}
 }
 const scanner=['/pokemon-card-scanner','/sports-card-scanner','/card-identifier'].includes(url.pathname);
 if(['/sports-card-scanner','/card-identifier'].includes(url.pathname)&&(!url.searchParams.has('q')||!url.searchParams.get('game'))){
  try{const response=await binding.fetch(new Request('https://site-data.internal/site-api/v1/games',{signal:AbortSignal.timeout(6500)}));const payload=response.ok?await readBoundedJson(response):null;if(payload?.success!==true||payload.meta?.datasetMode!=='published-read-only'||!Array.isArray(payload.data?.items))throw new Error('Catalog unavailable.');return createRenderer({liveSite:true,games:payload.data.items}).resolvePage(url);}catch{return createRenderer({liveSite:true,games:[],scannerLookupError:true}).resolvePage(url);}
 }
 if(scanner&&url.searchParams.has('q')){
  const params=new URLSearchParams(url.searchParams);params.set('path',url.pathname==='/pokemon-card-scanner'?'/games/pokemon':'/cards');params.set('pageSize','6');
  try{
   const response=await binding.fetch(new Request('https://site-data.internal/site-api/v1/page-data?'+params,{signal:AbortSignal.timeout(6500)}));
   if(response.status===400){const error=new Error('Check the card name or collector number.');error.name='QueryError';throw error;}
   const payload=response.ok?await readBoundedJson(response):null;
   if(payload?.success!==true||payload.meta?.datasetMode!=='published-read-only'||!Array.isArray(payload.data?.result?.items))throw new Error('Scanner lookup unavailable.');
   const data=payload.data,renderer=createRenderer({liveSite:true,games:data.games??[],cards:data.cards??[],queryCards:()=>data.result});return {...renderer.resolvePage(url),dataAvailable:true};
  }catch(error){if(error?.name==='QueryError')throw error;return {...createRenderer({liveSite:true,games:[],scannerLookupError:true}).resolvePage(url),dataAvailable:false};}
 }
 const rankingKind={'/prices/top-gainers':'gainers','/prices/most-valuable':'highest'}[url.pathname];
 if(rankingKind){
  let response;try{response=await binding.fetch(new Request('https://site-data.internal/site-api/v1/rankings/'+rankingKind,{signal:AbortSignal.timeout(6500)}));}catch{}
  if(response?.status===429)throw new CatalogResponseError(response);
  const payload=response?.ok?await readBoundedJson(response):null;
  const ranking=payload?.success&&payload.meta?.datasetMode==='published-read-only'?payload.data:null;
  const rendered=createRenderer({liveSite:true,rankings:ranking??{kind:rankingKind,items:[],status:'updating'},catalog:{mode:'published-read-only',catalogVersion:payload?.meta?.catalogVersion??'unavailable',capturedAt:null}}).resolvePage(url);
  return {...rendered,status:ranking?200:503,dataAvailable:Boolean(ranking?.items?.length)};
 }

 if (!isCatalogPage(url.pathname) || (legacyByPath.has(url.pathname) && url.pathname !== '/')) return null;
 const params=new URLSearchParams(url.searchParams);params.set('path',url.pathname);
 let response;try{response=await binding.fetch(new Request('https://site-data.internal/site-api/v1/page-data?'+params,{signal:AbortSignal.timeout(6500)}));}catch(error){if(url.pathname==='/')return homeWithoutCatalog(url);throw error;}
 if(response.status===400){const error=new Error('Check the catalog query and selected price context.');error.name='QueryError';throw error;}
 if(!response.ok){if(url.pathname==='/')return homeWithoutCatalog(url,response.status===429);throw new CatalogResponseError(response);}
 const payload=await readBoundedJson(response);const data=payload.data;
 if(payload.meta?.datasetMode!=='published-read-only'||!payload.success||!data||!Array.isArray(data.games)||!Array.isArray(data.cards)||!Array.isArray(data.sets))throw new Error('INVALID_CATALOG_RESPONSE');
 if(data.notFound)return {html:errorPage(404,'This catalog record does not exist or is not published.'),status:404};
 const labels=Object.fromEntries(data.games.map(g=>[g.slug,g.name]));
 const model={setPage:url.pathname==='/sets'?data.result:null,catalog:{mode:'published-read-only',catalogVersion:payload.meta.catalogVersion,capturedAt:data.capturedAt,sourceUrl:'https://api.tcgcard.fun/api/v1'},gameLabels:labels,games:data.games,sets:data.sets,cards:data.cards,getCard:id=>data.cards.find(c=>c.publicCardId===id)??null,getSet:id=>data.sets.find(s=>s.id===id)??null,getTrend:()=>data.trend??{points:[]},queryCards:()=>data.result??{items:[],page:1,pageSize:24,total:null,returnedCount:0,hasMore:false,nextPage:null}};
 const result=createRenderer(model).resolvePage(url);return {...result,dataAvailable:url.pathname==='/sets'?data.sets.length>0:url.pathname==='/games'?data.games.length>0:data.cards.length>0};
}
