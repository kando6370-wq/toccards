const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
let saved;try{saved=new Set(JSON.parse(localStorage.getItem('cardscanfox-review-saved')??'[]').filter(x=>typeof x==='string'))}catch{saved=new Set()}
let toastTimer;
function toast(message){const n=$('#toast');if(!n)return;clearTimeout(toastTimer);n.querySelector('span').textContent=message;n.classList.add('visible');toastTimer=setTimeout(()=>n.classList.remove('visible'),2500)}
let savedRenderVersion=0;
function savedCardElement(card){
 const article=document.createElement('article');article.className='catalog-card';
 const picture=document.createElement('div');picture.className='card-picture';
 const img=document.createElement('img');const url=new URL(card.image_url,location.origin);if(url.protocol==='https:'||url.origin===location.origin)img.src=url.href;img.alt=card.name+' '+(card.card_number??'');img.width=180;img.height=250;img.loading='lazy';picture.append(img);article.append(picture);
 const save=document.createElement('button');save.type='button';save.className='watch-button saved';save.dataset.save=card.publicCardId;save.setAttribute('aria-label','Remove saved reference');save.setAttribute('aria-pressed','true');const heart=$('.saved-nav svg')?.cloneNode(true);if(heart)save.append(heart);else save.textContent='Saved';article.append(save);
 const info=document.createElement('div');info.className='card-info';const title=document.createElement('h3'),link=document.createElement('a');link.href='/cards/'+encodeURIComponent(card.publicCardId);link.textContent=card.name;title.append(link);const set=document.createElement('p');set.className='card-set';set.textContent=card.set_name;const price=document.createElement('strong');price.className='card-price';price.textContent=typeof card.price_usd==='number'?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(card.price_usd):'Price unavailable';const date=document.createElement('p');date.className='card-asof';date.textContent=card.price_as_of?'USD · '+card.price_as_of:'No published price';info.append(title,set,price,date);article.append(info);return article;
}
async function renderSaved(){
 const grid=$('#savedGrid'),data=$('#savedCardData');if(!grid||!data)return;
 const version=++savedRenderVersion,known=JSON.parse(data.textContent),rows=known.filter(c=>saved.has(c.id));
 grid.innerHTML=rows.length?rows.map(c=>c.markup).join(''):'';
 const missing=[...saved].filter(id=>id.length<=128&&!known.some(c=>c.id===id)).slice(0,48);let unavailable=0;
 for(let offset=0;offset<missing.length;offset+=4){
  const results=await Promise.allSettled(missing.slice(offset,offset+4).map(async id=>{const response=await fetch('/site-api/v1/cards/'+encodeURIComponent(id));if(!response.ok)throw new Error('Reference unavailable');const body=await response.json();if(!body.success||!body.data)throw new Error('Reference unavailable');return body.data}));
  if(version!==savedRenderVersion)return;
  for(const result of results){if(result.status==='fulfilled')grid.append(savedCardElement(result.value));else unavailable++;}
 }
 if(version!==savedRenderVersion)return;
 if(!grid.children.length){const empty=document.createElement('div');empty.className='empty';const h=document.createElement('h3');h.textContent=saved.size?'Saved references are currently unavailable.':'No saved references yet.';const p=document.createElement('p');p.textContent=saved.size?'Your browser bookmarks are retained. Try again when the catalog is available.':'Save a card reference while browsing. These local bookmarks do not change your app collection.';const a=document.createElement('a');a.className='btn btn-primary';a.href='/cards';a.textContent='Explore cards';empty.append(h,p,a);grid.append(empty);}
 if(unavailable&&grid.querySelector('.catalog-card')){const p=document.createElement('p');p.className='notice';p.textContent=unavailable+' saved references could not be loaded. Your bookmarks are retained.';grid.append(p);}
 syncSaved();
}
function syncSaved(){const count=$('#savedCount');if(count){count.textContent=saved.size;count.hidden=!saved.size}$$('[data-save]').forEach(b=>{const yes=saved.has(b.dataset.save);b.classList.toggle('saved',yes);b.setAttribute('aria-pressed',String(yes));b.setAttribute('aria-label',yes?'Remove saved reference':'Save card reference');const label=b.querySelector('[data-save-label]');if(label)label.textContent=yes?'Saved':'Save reference'})}
function feature(name,focus=false){$$('[data-feature-tab]').forEach(b=>{const active=b.dataset.featureTab===name;b.classList.toggle('active',active);b.setAttribute('aria-selected',String(active));b.tabIndex=active?0:-1;if(active&&focus)b.focus()});['scan','price','collect'].forEach(id=>{const p=$('#feature-panel-'+id);if(p)p.hidden=id!==name})}
const menuToggle=$('#menuToggle'),mainNav=$('#mainNav');
function setMobileNavigation(open){
 mainNav.classList.toggle('mobile-open',open);
 menuToggle.setAttribute('aria-expanded',String(open));
 menuToggle.setAttribute('aria-label',open?'Close navigation':'Open navigation');
}
if(menuToggle&&mainNav){
 menuToggle.addEventListener('click',()=>{
  const open=!mainNav.classList.contains('mobile-open');
  setMobileNavigation(open);
  if(open)mainNav.querySelector('a')?.focus();
 });
 document.addEventListener('click',event=>{if(!event.target.closest('.header'))setMobileNavigation(false);});
 matchMedia('(max-width: 1100px)').addEventListener('change',()=>setMobileNavigation(false));
}
document.addEventListener('click',event=>{const save=event.target.closest('[data-save]');if(save){event.preventDefault();const id=save.dataset.save;saved.has(id)?saved.delete(id):saved.add(id);try{localStorage.setItem('cardscanfox-review-saved',JSON.stringify([...saved]));toast(saved.has(id)?'Reference saved on this browser.':'Saved reference removed.')}catch{toast('Browser storage is unavailable. This save lasts only for this page.')}renderSaved();syncSaved();return}const tab=event.target.closest('[data-feature-tab]');if(tab){feature(tab.dataset.featureTab);return}const enlarge=event.target.closest('[data-enlarge]');if(enlarge){const d=$('#imageDialog');d.querySelector('img').src=enlarge.dataset.enlarge;d.querySelector('img').alt=enlarge.dataset.imageTitle;d.querySelector('p').textContent=enlarge.dataset.imageTitle;d.showModal();return}if(event.target.closest('[data-close-image]'))$('#imageDialog').close();const view=event.target.closest('[data-grid-view]');if(view){$('#catalogResults').classList.toggle('native-list-view',view.dataset.gridView==='list');$$('[data-grid-view]').forEach(b=>{b.classList.toggle('active',b===view);b.setAttribute('aria-pressed',String(b===view))})}});
document.addEventListener('keydown',event=>{const tab=event.target.closest('[data-feature-tab]');if(tab){const names=['scan','price','collect'];let index=names.indexOf(tab.dataset.featureTab);if(['ArrowDown','ArrowRight'].includes(event.key))index=(index+1)%3;else if(['ArrowUp','ArrowLeft'].includes(event.key))index=(index+2)%3;else if(event.key==='Home')index=0;else if(event.key==='End')index=2;else return;event.preventDefault();feature(names[index],true)}if(event.key==='Escape'&&mainNav?.classList.contains('mobile-open')){setMobileNavigation(false);menuToggle.focus()}});
$('#imageDialog')?.addEventListener('click',event=>{if(event.target===$('#imageDialog'))$('#imageDialog').close()});
const legacyForm=$('.card-list-controls'),legacyQuery=$('#card-list-query'),legacyPrice=$('#card-list-price');
if(legacyForm&&legacyQuery&&legacyPrice){legacyForm.hidden=false;let status=legacyForm.parentElement.querySelector('[data-card-count]')??$('#card-list-filter-status');if(!status){status=document.createElement('p');status.id='card-list-filter-status';status.className='small-note';status.setAttribute('aria-live','polite');legacyForm.after(status)}const rows=$$('[data-card-row]');const filter=()=>{let visible=0;for(const row of rows){const matchText=(row.dataset.search??row.textContent).toLowerCase().includes(legacyQuery.value.trim().toLowerCase());const matchPrice=legacyPrice.value==='all'||(legacyPrice.value==='priced'?row.dataset.priced==='true':row.dataset.priced!=='true');row.hidden=!(matchText&&matchPrice);if(!row.hidden)visible++}status.textContent=`${visible} of ${rows.length} original card-list entries shown.`};legacyQuery.addEventListener('input',filter);legacyPrice.addEventListener('change',filter);legacyForm.addEventListener('submit',event=>{event.preventDefault();filter()});legacyForm.addEventListener('reset',()=>setTimeout(filter,0));filter();}
const blogQuery=$('#blogQuery'),blogTopic=$('#blogTopic');if(blogQuery&&blogTopic){const items=$$('.legacy-content .blog-card, .additional-articles .post-tile');const category=item=>item.dataset.topic??'collecting';const filter=()=>{let count=0;for(const item of items){item.hidden=!(item.textContent.toLowerCase().includes(blogQuery.value.trim().toLowerCase())&&(blogTopic.value==='all'||category(item)===blogTopic.value));if(!item.hidden)count++}$('#blogFilterCount').textContent=`${count} of ${items.length} articles shown.`};blogQuery.addEventListener('input',filter);blogTopic.addEventListener('change',filter);$('#blogFilter').addEventListener('submit',event=>event.preventDefault());filter();}
renderSaved();syncSaved();
const valueCalculator=document.querySelector('[data-value-calculator]');
valueCalculator?.addEventListener('submit',event=>{event.preventDefault();const form=event.currentTarget,price=Number(form.unitPrice.value),quantity=Number(form.quantity.value),output=form.querySelector('[data-value-total]');output.textContent=Number.isFinite(price)&&price>=0&&Number.isInteger(quantity)&&quantity>0?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(price*quantity):'Enter a valid non-negative price and whole-number quantity.';});

document.addEventListener('error',event=>{const img=event.target;if(!(img instanceof HTMLImageElement)||!img.matches('.card-picture img,.detail-image-wrap img,.hero-card img')||img.hidden)return;img.hidden=true;const label=document.createElement('span');label.className='artwork-unavailable';label.textContent='Artwork unavailable';img.parentElement.append(label);},true);
