// Seen sync: reads what was watched in Plex and Emby and read in Kavita and Mangati, and leaves an encrypted copy in a secret GitHub gist for the Seen app.
// It only reads from them; keys stay in /data on this server. No packages needed: node seen.mjs
import http from 'node:http';import fs from 'node:fs';import {gzipSync,gunzipSync} from 'node:zlib';import {randomBytes,scryptSync,timingSafeEqual,createCipheriv,createDecipheriv,createHash,randomUUID} from 'node:crypto';
const DIR=process.env.DATA_DIR||'/data',PORT=+process.env.PORT||8377,EVERY=Math.max(5,+process.env.EVERY_MINUTES||10)*6e4;
const GH=process.env.GITHUB_API||'https://api.github.com',PX=process.env.PLEX_API||'https://plex.tv/api/v2',APP='https://bohasan88.github.io/seen/';
fs.mkdirSync(DIR,{recursive:true});
const load=(f,d)=>{try{return JSON.parse(fs.readFileSync(`${DIR}/${f}`,'utf8'))}catch{return d}},keep=(f,o)=>{const p=`${DIR}/${f}`;fs.writeFileSync(p+'.tmp',JSON.stringify(o),{mode:0o600});fs.renameSync(p+'.tmp',p)};
const C=load('config.json',{}),M=load('cache.json',{});C.id??=randomUUID();C.key??=randomBytes(32).toString('base64url');keep('config.json',C);
const save=()=>keep('config.json',C),S={busy:false,at:0,err:'',src:M.src||{}};
class Bad extends Error{}
async function ask(u,{method='GET',headers={},body,text}={}){let r;try{r=await fetch(u,{method,headers:{Accept:'application/json',...(body?{'Content-Type':'application/json'}:{}),...headers},body:body&&JSON.stringify(body),signal:AbortSignal.timeout(60000)})}catch(e){throw new Bad(e.name==='TimeoutError'?'ما رد السيرفر':'ما قدرنا نوصل للعنوان')}
  if(r.status===401||r.status===403)throw new Bad('المفتاح غير صحيح أو ما له صلاحية');if(!r.ok){const e=new Bad('رد غير متوقع: '+r.status);e.code=r.status;throw e}if(text)return r.text();try{return await r.json()}catch{throw new Bad('العنوان هذا مو للبرنامج المطلوب')}}
const base=u=>{u=String(u||'').trim().replace(/\/+(web.*)?$/,'');if(u&&!/^https?:\/\//.test(u))u='http://'+u;try{new URL(u)}catch{throw new Bad('العنوان مكتوب غلط')}return u};
const sec=d=>{if(!d)return 0;if(typeof d==='number')return d;const t=Date.parse(/Z$|[+-]\d\d:\d\d$/.test(d)?d:d+'Z')/1000|0;return t>0?t:0};

// --- Plex
const pxh=t=>({'X-Plex-Client-Identifier':C.id,'X-Plex-Product':'Seen','X-Plex-Token':t||''});
const guids=x=>{const g={};for(const s of[x.guid,...(x.Guid||[]).map(y=>y.id)]){const m=/(tmdb|themoviedb|tvdb|thetvdb|imdb|anidb|myanimelist|anilist|hama)[^:]*:\/\/(?:(anidb|tvdb|tmdb|imdb)\d?-)?(tt\d+|\d+)/.exec(s||'');if(m){const k=m[2]||{themoviedb:'tmdb',thetvdb:'tvdb',myanimelist:'mal'}[m[1]]||m[1];if(k!=='hama')g[k]=m[3]}}return g};
// where a title sits: the name of its library and of its file or folder, so an odd name can be traced
const leaf=p=>String(p||'').split(/[\\/]/).filter(Boolean).pop()?.slice(0,160)||'';
async function pages(u,h,get){const out=[];for(let a=0;;a+=500){const l=await get(a);out.push(...l);if(l.length<500)return out}}
async function plex(c,old){const g=p=>ask(c.url+p,{headers:pxh(c.token)}).then(r=>r.MediaContainer||{}),out=[];
  for(const d of(await g('/library/sections')).Directory||[]){if(d.type!=='movie'&&d.type!=='show')continue;
    const l=await pages(0,0,a=>g(`/library/sections/${d.key}/all?type=${d.type==='movie'?1:2}&includeGuids=1&X-Plex-Container-Start=${a}&X-Plex-Container-Size=500`).then(m=>m.Metadata||[]));
    for(const x of l){const o={s:'plex',id:String(x.ratingKey),k:d.type,t:x.title,o:x.originalTitle||'',y:x.year||0,g:guids(x),a:x.addedAt||0,b:d.title||'',f:leaf(x.Media?.[0]?.Part?.[0]?.file)};if(x.deletedAt){if(!x.viewCount&&!x.viewedLeafCount)continue;o.x=1} // its file is gone, Plex only remembers it
      if(d.type==='movie'){if(x.viewCount)o.d=x.lastViewedAt||1}
      else{o.c=x.leafCount||0;if(x.viewedLeafCount){const sig=[x.leafCount,x.viewedLeafCount,x.lastViewedAt].join(),h=old.get('plex'+o.id);
        if(h?.q===sig)Object.assign(o,{q:sig,n:h.n,w:h.w});else{o.q=sig;eps(o,((await g(`/library/metadata/${x.ratingKey}/allLeaves`)).Metadata||[]).map(e=>[e.parentIndex,e.index,e.index,e.viewCount?e.lastViewedAt||1:0]))}}}
      out.push(o)}}
  return out}
// episodes [season, number, last number in the file, when watched]: n = lowest and highest number in every season, w = watched ones
function eps(o,l){o.n={};o.w=[];for(const[s,a,b,t]of l){if(s==null||a==null)continue;const z=o.n[s]||=[a,0];z[0]=Math.min(z[0],a);z[1]=Math.max(z[1],b||a);if(t)for(let i=a;i<=Math.min(b||a,a+20);i++)o.w.push([s,i,t])}}

// --- Emby
const emh=k=>({'X-Emby-Token':k});
async function emby(c,old){const F='ProviderIds,OriginalTitle,ProductionYear,DateCreated,RecursiveItemCount,Path,UserDataLastPlayedDate';
  const items=async q=>pages(0,0,a=>ask(`${c.url}/emby/Users/${encodeURIComponent(c.user)}/Items?Recursive=true&EnableImages=false&Fields=${F}&SortBy=SortName&StartIndex=${a}&Limit=500&${q}`,{headers:emh(c.key)}).then(r=>r.Items||[]));
  const out=[],ids=x=>{const g={};for(const[k,v]of Object.entries(x.ProviderIds||{})){const n={tmdb:'tmdb',imdb:'imdb',tvdb:'tvdb',anidb:'anidb',anilist:'anilist',myanimelist:'mal',mal:'mal'}[k.toLowerCase()];if(n&&v)g[n]=String(v)}return g};
  const one=(x,k)=>({s:'emby',id:String(x.Id),k,t:x.Name,o:x.OriginalTitle||'',y:x.ProductionYear||0,g:ids(x),a:sec(x.DateCreated),b:'',f:leaf(x.Path)}),gone=x=>x.LocationType==='Virtual'&&!x.UserData?.Played&&!seen.has(String(x.Id)),seen=new Map;
  for(const x of await items('IncludeItemTypes=Movie')){if(gone(x))continue;const o=one(x,'movie');if(x.UserData?.Played)o.d=sec(x.UserData.LastPlayedDate)||1;out.push(o)}
  for(const e of await items('IncludeItemTypes=Episode&Filters=IsPlayed')){const l=seen.get(String(e.SeriesId))||[];l.push(e.Id+':'+(e.UserData?.LastPlayedDate||''));seen.set(String(e.SeriesId),l)}
  for(const x of await items('IncludeItemTypes=Series')){if(gone(x))continue;const o=one(x,'show'),p=seen.get(o.id);o.c=x.RecursiveItemCount||0;if(p){const sig=createHash('md5').update(o.c+p.sort().join()).digest('hex'),h=old.get('emby'+o.id);
      if(h?.q===sig)Object.assign(o,{q:sig,n:h.n,w:h.w});else{o.q=sig;const r=await ask(`${c.url}/emby/Shows/${o.id}/Episodes?UserId=${encodeURIComponent(c.user)}&EnableImages=false&Fields=UserDataLastPlayedDate`,{headers:emh(c.key)});
        eps(o,(r.Items||[]).filter(e=>e.LocationType!=='Virtual').map(e=>[e.ParentIndexNumber,e.IndexNumber,e.IndexNumberEnd,e.UserData?.Played?sec(e.UserData.LastPlayedDate)||1:0]))}}
    out.push(o)}
  return out}

// --- Kavita: newer versions take the key itself, older ones exchange it for a pass
async function kavh(c){try{await ask(c.url+'/api/Library/libraries',{headers:{'x-api-key':c.key}});return{'x-api-key':c.key}}catch(e){if(e.code&&e.code!==404)throw e}
  const r=await ask(`${c.url}/api/Plugin/authenticate?apiKey=${encodeURIComponent(c.key)}&pluginName=Seen`,{method:'POST'});if(!r.token)throw new Bad('المفتاح غير صحيح');return{Authorization:'Bearer '+r.token}}
async function kavita(c,old){const headers=await kavh(c),out=[],LOOSE=1e5;
  const list=await(async()=>{const all=[];for(let p=1;;p++){const l=await ask(`${c.url}/api/Series/all-v2?PageNumber=${p}&PageSize=200`,{method:'POST',headers,body:{id:0,name:'',statements:[],combination:1,sortOptions:{sortField:1,isAscending:true},limitTo:0}});all.push(...l);if(l.length<200)return all}})();
  for(const x of list){const o={s:'kavita',id:String(x.id),k:'manga',t:x.name,o:x.originalName||'',l:x.localizedName||'',y:0,g:{},a:sec(x.created),b:x.libraryName||'',f:leaf(x.folderPath)},h=old.get('kavita'+o.id),sig=[x.pages,x.pagesRead,x.latestReadDate].join();
    if(x.malId>0)o.g.mal=String(x.malId);if(x.aniListId>0)o.g.anilist=String(x.aniListId);
    if(h?.m)o.m=1,Object.assign(o.g,h.g);else try{const m=await ask(`${c.url}/api/Series/metadata?seriesId=${x.id}`,{headers}),w=m.webLinks||'';o.m=1;o.y=m.releaseYear||0;const a=/myanimelist\.net\/manga\/(\d+)/.exec(w),b=/anilist\.co\/manga\/(\d+)/.exec(w);if(a)o.g.mal=a[1];if(b)o.g.anilist=b[1]}catch{}
    if(h?.m)o.y=h.y;
    if(x.pagesRead){o.q=sig;if(h?.q===sig)Object.assign(o,{w:h.w,v:h.v,full:h.full});else{o.w=[];o.v=[];o.full=x.pagesRead>=x.pages?1:0;
      for(const v of await ask(`${c.url}/api/Series/volumes?seriesId=${x.id}`,{headers}))for(const ch of v.chapters||[]){if(ch.isSpecial||!ch.pages||ch.pagesRead<ch.pages)continue;const n=ch.maxNumber??+String(ch.number||ch.range).split('-').pop(),t=sec(ch.lastReadingProgressUtc||ch.lastReadingProgress)||1;
        if(n>-LOOSE&&n<LOOSE&&(n>0||String(ch.range)!=='0'))o.w.push([0,Math.floor(n),t]);else{const k=v.maxNumber??v.number;if(k>0&&k<LOOSE)o.v.push([k,t])}}}}
    out.push(o)}
  return out}

// --- Mangati: his own manga app, which hands over the whole list in one answer
const mgh=c=>({'x-api-key':c.key}),num=x=>{x=+x;return Number.isFinite(x)&&x>0?x:0},str=(x,n=300)=>typeof x==='string'?x.slice(0,n):'',pairs=l=>(Array.isArray(l)?l:[]).filter(e=>Array.isArray(e)&&Number.isFinite(+e[0])&&+e[0]>=0&&+e[0]<1e5);
async function mangati(c){const r=await ask(c.url+'/api/seen',{headers:mgh(c)});if(r?.app!=='mangati'||!Array.isArray(r.l))throw new Bad('العنوان هذا مو لـMangati، أو نسخته قديمة');const now=Date.now()/1000|0,when=t=>Math.min(num(t)|0||1,now);
  return r.l.filter(x=>x&&str(x.t)&&/^[\w-]{1,64}$/.test(x.id)).map(x=>{const o={s:'mangati',id:String(x.id),k:'manga',t:str(x.t),o:str(x.o),l:str(x.l),y:num(x.y)|0,g:{},a:num(x.a)|0,b:str(x.b,160),f:str(x.f,160)};if(num(x.mal))o.g.mal=String(x.mal|0);if(num(x.anilist))o.g.anilist=String(x.anilist|0);
    const w=pairs(x.w),v=pairs(x.v);if(w.length||v.length){const m=new Map;for(const[n,t]of w){const q=Math.floor(n),z=when(t);if(q>0||+n===0)m.set(q,Math.max(m.get(q)||0,z))}o.w=[...m].map(([n,t])=>[0,n,t]);o.v=v.filter(e=>+e[0]>0).map(e=>[+e[0],when(e[1])]);o.full=x.full?1:0}
    if(/^(now|hold|drop|done|plan)$/.test(x.st))o.st=[x.st,num(x.stAt)?when(x.stAt):0];if(x.full&&!o.w?.length&&!o.v?.length)o.one=1;return o})}
// --- the encrypted copy
const seal=o=>{const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',Buffer.from(C.key,'base64url'),iv),b=Buffer.concat([c.update(gzipSync(JSON.stringify(o))),c.final()]);return Buffer.concat([iv,b,c.getAuthTag()]).toString('base64')};
const ghh=()=>({Authorization:'Bearer '+C.github,'User-Agent':'seen-sync','X-GitHub-Api-Version':'2022-11-28'});
const gist=(path,method,body)=>ask(GH+path,{method,headers:ghh(),body}).catch(e=>{e.message='GitHub: '+e.message;throw e});
// --- full details and poster of the titles the app asks for (the ones its own database does not have)
async function image(u,headers,max=3e5){try{const r=await fetch(u,{headers,signal:AbortSignal.timeout(30000)}),t=(r.headers.get('content-type')||'').split(';')[0];if(!r.ok||!/^image\/(jpeg|png|webp)$/.test(t))return;const b=Buffer.from(await r.arrayBuffer());return b.length>500&&b.length<max?[t,b.toString('base64')]:undefined}catch{}}
const tags=l=>(l||[]).map(x=>x.tag||x.Name||x.title||x.name).filter(Boolean),day=d=>String(d||'').slice(0,10);
const D={
  async plex(c,id){const h=pxh(c.token),x=(await ask(`${c.url}/library/metadata/${id}`,{headers:h})).MediaContainer?.Metadata?.[0];if(!x)return;
    const im=x.thumb&&(await image(`${c.url}/photo/:/transcode?width=300&height=450&minSize=1&upscale=0&quality=70&format=jpeg&url=${encodeURIComponent(x.thumb)}`,h)||await image(c.url+x.thumb,h));
    return{t:x.title,o:x.originalTitle,y:x.year,s:x.summary,g:tags(x.Genre),co:tags(x.Country),stu:x.studio?[x.studio]:[],sc:x.audienceRating||x.rating||0,dur:x.duration/6e4|0,sd:day(x.originallyAvailableAt),sea:x.childCount||0,e:x.type==='show'?x.leafCount||0:0,
      c:(x.Role||[]).slice(0,30).map(p=>[p.tag,p.role||'',/^https:/.test(p.thumb||'')?p.thumb:'']),w:[...tags(x.Director).map(n=>[n,'Director']),...tags(x.Writer).map(n=>[n,'Writer'])].slice(0,20),im}},
  async emby(c,id){const h=emh(c.key),x=await ask(`${c.url}/emby/Users/${encodeURIComponent(c.user)}/Items/${id}`,{headers:h}),P=x.People||[];
    return{t:x.Name,o:x.OriginalTitle,y:x.ProductionYear,s:x.Overview,g:x.Genres||[],co:x.ProductionLocations||[],stu:tags(x.Studios).slice(0,4),sc:x.CommunityRating||0,dur:x.RunTimeTicks/6e8|0,sd:day(x.PremiereDate),ed:day(x.EndDate),st:{Continuing:'Returning Series',Ended:'Ended'}[x.Status]||'',sea:x.Type==='Series'?x.ChildCount||0:0,e:x.Type==='Series'?x.RecursiveItemCount||0:0,
      c:P.filter(p=>/Actor|GuestStar/.test(p.Type)).slice(0,30).map(p=>[p.Name,p.Role||'','']),w:P.filter(p=>/^(Director|Writer)$/.test(p.Type)).slice(0,20).map(p=>[p.Name,p.Type]),im:await image(`${c.url}/emby/Items/${id}/Images/Primary?maxWidth=300&quality=70&format=jpg`,h)}},
  async kavita(c,id){const headers=await kavh(c),x=await ask(`${c.url}/api/Series/${id}`,{headers}),m=await ask(`${c.url}/api/Series/metadata?seriesId=${id}`,{headers}),v=await ask(`${c.url}/api/Series/volumes?seriesId=${id}`,{headers}).catch(()=>[]),
      lo=v.flatMap(y=>y.chapters||[]).filter(h=>!h.isSpecial),loose=lo.every(h=>(h.maxNumber??1)>-1e5&&String(h.range)!=='0'),over=m.publicationStatus===2||m.publicationStatus===4;
    return{nv:x.format===3?1:0,ch:over&&loose?lo.length:0,t:x.name,o:x.originalName,y:m.releaseYear||0,s:String(m.summary||'').replace(/<[^>]+>/g,' '),g:tags(m.genres),co:[],stu:tags(m.publishers),sc:0,st:['RELEASING','HIATUS','FINISHED','CANCELLED','FINISHED'][m.publicationStatus]||'',e:0,c:[],w:[...tags(m.writers).map(n=>[n,'Story']),...tags(m.pencillers).map(n=>[n,'Art'])].slice(0,12),
      im:await image(`${c.url}/api/Image/series-cover?seriesId=${id}&apiKey=${encodeURIComponent(c.key)}`,headers,8e5)}},
  async mangati(c,id){const headers=mgh(c),x=await ask(`${c.url}/api/seen/${id}`,{headers});return{nv:x.nv?1:0,ch:num(x.ch)|0,t:str(x.t),o:str(x.o),y:num(x.y)|0,s:str(x.s,6000).replace(/<[^>]+>/g,' '),g:(Array.isArray(x.g)?x.g:[]).filter(g=>typeof g==='string').slice(0,30),co:[],stu:[],sc:0,st:/^(RELEASING|HIATUS|FINISHED|CANCELLED)$/.test(x.st)?x.st:'',e:0,c:[],
      w:pairs2(x.w).slice(0,12),im:await image(`${c.url}/api/seen/${id}/cover`,headers,8e5)}}};
function pairs2(l){return(Array.isArray(l)?l:[]).filter(e=>Array.isArray(e)&&typeof e[0]==='string').map(e=>[e[0].slice(0,120),e[1]==='Art'?'Art':'Story'])}
async function detail(l){let o=null;for(const[s,id]of l){if(!Object.hasOwn(D,s)||!C[s]||!/^[\w-]{1,64}$/.test(id))continue;try{const x=await D[s](C[s],id);if(!x)continue;x.by=[s];if(!o)o=x;else{o.by.push(s);for(const k in x)if(k!=='by'&&(!o[k]||Array.isArray(o[k])&&!o[k].length))o[k]=x[k]}if(o.im&&o.s&&o.c.length&&o.st)break}catch(e){if(!(e instanceof Bad))console.error('detail',s,e)}}
  if(o){const g=o.g.map(x=>x.toLowerCase());o.an=g.includes('anime')||(g.includes('animation')&&o.co.some(x=>/japan/i.test(x)))?1:0}return o}
const unseal=s=>{const b=Buffer.from(s,'base64'),d=createDecipheriv('aes-256-gcm',Buffer.from(C.key,'base64url'),b.subarray(0,12));d.setAuthTag(b.subarray(-16));return JSON.parse(gunzipSync(Buffer.concat([d.update(b.subarray(12,-16)),d.final()]),{maxOutputLength:2e8}))};
let etag='';const INF=load('info.json',{}); // INF: {title id:{w:asked for,at,d:details}}
async function wants(){if(S.busy||S.det||!C.github||!C.gist)return;S.det=true;
  try{const r=await fetch(GH+'/gists/'+C.gist,{headers:{...ghh(),Accept:'application/vnd.github+json',...(etag?{'If-None-Match':etag}:{})},signal:AbortSignal.timeout(60000)});
    if(r.ok){const f=(await r.json()).files?.['lib.txt'];if(f){const w=unseal(f.truncated?await ask(f.raw_url,{text:true}):f.content).want;M.want=w&&typeof w==='object'?w:{}}etag=r.headers.get('etag')||''}
    let n=0;for(const[id,l]of Object.entries(M.want||{}).slice(0,1500)){if(!/^[\w-]{3,80}$/.test(id)||!Array.isArray(l))continue;const h=INF[id],w='3'+JSON.stringify(l),old=h&&Date.now()-h.at>(h.d?30*864e5:6*36e5);if(h&&h.w===w&&!old)continue;const d=await detail(l);INF[id]={w,at:Date.now(),d:d||h?.d||null};if(++n%25===0)keep('info.json',INF)}
    for(const id in INF)if(!M.want?.[id]){delete INF[id];n++}if(n)keep('info.json',INF);
    // 32 files in a second secret gist; only the ones that changed go up, a few at a time
    const part={};for(const id of Object.keys(INF).sort())if(INF[id].d){const k='i'+createHash('md5').update(id).digest()[0]%32+'.txt';(part[k]||={})[id]=INF[id].d}
    M.info||={};const up=Object.entries(part).map(([k,v])=>[k,v,createHash('md5').update(JSON.stringify(v)).digest('hex').slice(0,12)]).filter(([k,,h])=>M.info[k]?.[1]!==h);
    for(let i=0;i<up.length;i+=4){const files={};for(const[k,v]of up.slice(i,i+4))files[k]={content:seal(v)};let g;try{g=C.info?await gist('/gists/'+C.info,'PATCH',{files}):null}catch(e){if(e.code!==404)throw e;C.info='';M.info={};save();break}
      if(!g){g=await gist('/gists','POST',{description:'Seen info',public:false,files});C.info=g.id;save()}for(const[k,,h]of up.slice(i,i+4))if(g.files?.[k]?.raw_url)M.info[k]=[g.files[k].raw_url,h];M.sent='';keep('cache.json',M)}
    for(const k in M.info)if(!part[k]){delete M.info[k];M.sent=''}}
  catch(e){if(!(e instanceof Bad))console.error('wants',e)}S.det=false;if(!M.sent)sync()}
setInterval(wants,+process.env.WANT_MS||6e4);
const R={plex,emby,kavita,mangati};let again=false;
async function sync(){if(S.busy){again=true;return}S.busy=true;S.err='';
  try{const l=[];for(const k in R){const was=(M.l||[]).filter(x=>x.s===k);if(!C[k]){delete S.src[k];continue}
      try{const r=await R[k](C[k],new Map(was.map(x=>[x.s+x.id,x])));l.push(...r);S.src[k]={ok:1,n:r.length,at:Date.now()/1000|0}}catch(e){if(!(e instanceof Bad))console.error(k,e);l.push(...was);S.src[k]={...S.src[k],ok:0,n:was.length,err:e instanceof Bad?e.message:'صار خطأ غير متوقع'}}}
    M.l=l;M.src=S.src;
    if(C.github&&C.gist){const h=createHash('md5').update('4'+JSON.stringify(l)+Object.entries(S.src).map(([k,v])=>k+v.ok)).digest('hex');
      if(h!==M.sent||Date.now()-(M.sentAt||0)>6*36e5){await gist('/gists/'+C.gist,'PATCH',{files:{'nas.txt':{content:seal({v:5,at:Date.now()/1000|0,src:S.src,info:M.info||{},l:l.map(({q,m,...x})=>x)})}}});M.sent=h;M.sentAt=Date.now()}}
    keep('cache.json',M);S.at=Date.now()}catch(e){S.err=e instanceof Bad?e.message:'صار خطأ غير متوقع';if(!(e instanceof Bad))console.error(e)}
  S.busy=false;if(again){again=false;setTimeout(sync,500)}}
setInterval(sync,EVERY);setTimeout(sync,3000);

// --- the set-up page, for the home network
const A={
  async github({token}){token=String(token||'').trim();if(!token)throw new Bad('الصق المفتاح أول');const was=C.github;C.github=token;try{if(C.gist)await gist('/gists/'+C.gist,'GET').catch(e=>{if(e.code===404)C.gist='';else throw e});if(!C.gist)C.gist=(await gist('/gists','POST',{description:'Seen',public:false,files:{'nas.txt':{content:seal({v:1,at:0,src:{},l:[]})}}})).id;M.sent=''}catch(e){C.github=was;throw e}},
  async pin(){const r=await ask(PX+'/pins?strong=true',{method:'POST',headers:pxh()});C.pin=r.id;return{open:`https://app.plex.tv/auth#?clientID=${encodeURIComponent(C.id)}&code=${encodeURIComponent(r.code)}&context%5Bdevice%5D%5Bproduct%5D=Seen`}},
  async pinned({url}){if(!C.pin)throw new Bad('اضغط تسجيل الدخول أول');const t=(await ask(`${PX}/pins/${C.pin}`,{headers:pxh()})).authToken;if(!t)throw new Bad('ما كمل تسجيل الدخول في Plex للحين');
    const l=(await ask(PX+'/resources?includeHttps=1',{headers:pxh(t)})).filter(x=>/server/.test(x.provides)&&x.owned),bad=new Bad('ما لقينا سيرفر Plex. اكتب عنوانه وجرب مرة ثانية');
    for(const s of l){const u=[...(url?[base(url)]:[]),...s.connections.filter(c=>c.local).flatMap(c=>[`http://${c.address}:${c.port}`,c.uri]),...s.connections.filter(c=>!c.local).map(c=>c.uri)];
      for(const x of new Set(u))try{const m=await fetch(x+'/identity',{headers:{Accept:'application/json'},signal:AbortSignal.timeout(4000)}).then(r=>r.json());if(m.MediaContainer?.machineIdentifier!==s.clientIdentifier)continue;C.plex={url:x,token:s.accessToken||t,name:s.name};delete C.pin;return}catch{}}
    throw bad},
  async emby({url,key,user}){const u=base(url),k=String(key||'').trim()||(C.emby?.url===u?C.emby.key:''),l=(await ask(u+'/emby/Users',{headers:emh(k)})).map(x=>({id:x.Id,name:x.Name}));if(!l.length)throw new Bad('ما لقينا مستخدمين');const p=l.find(x=>x.id===user)||(l.length===1?l[0]:0);if(!p)return{users:l};C.emby={url:u,key:k,user:p.id,name:p.name}},
  async kavita({url,key}){const c={url:base(url),key:String(key||'').trim()};await kavh(c);C.kavita=c},
  async mangati({url,key}){const u=base(url),c={url:u,key:String(key||'').trim()||(C.mangati?.url===u?C.mangati.key:'')};if(!c.key)throw new Bad('الصق المفتاح أول');await mangati(c);C.mangati=c},
  async off({k}){if(R[k])delete C[k]},async now(){}};
const kit=u=>({pass:!!C.pass,in:u,...(u?{busy:S.busy,at:S.at,err:S.err,src:S.src,github:!!(C.github&&C.gist),plex:C.plex&&{url:C.plex.url,name:C.plex.name},emby:C.emby&&{url:C.emby.url,name:C.emby.name},kavita:C.kavita&&{url:C.kavita.url},mangati:C.mangati&&{url:C.mangati.url},
  code:C.github&&C.gist?'SEEN1.'+Buffer.from(JSON.stringify({g:C.gist,k:C.key,t:C.github})).toString('base64url'):''}:{})});
const hash=(p,s)=>scryptSync(p,s,32),live=new Set;let slow=0;
http.createServer(async(q,r)=>{const end=(c,b,h={})=>{r.writeHead(c,{'Content-Type':'application/json','Cache-Control':'no-store','X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff',...h});r.end(typeof b==='string'?b:JSON.stringify(b))};
  try{const sid=/(?:^|; )sid=([\w-]+)/.exec(q.headers.cookie||'')?.[1],u=live.has(sid),p=q.url.split('?')[0];
    if(q.method==='GET'&&p==='/')return end(200,PAGE,{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none';style-src 'unsafe-inline';script-src 'unsafe-inline';connect-src 'self';form-action 'none';frame-ancestors 'none'",'Referrer-Policy':'no-referrer'});
    if(q.method==='GET'&&p==='/state')return end(200,kit(u));
    if(q.method!=='POST'||!/^application\/json/.test(q.headers['content-type']||''))return end(404,{});
    let b='';for await(const x of q){b+=x;if(b.length>2e4)return end(413,{})}b=JSON.parse(b||'{}');
    if(p==='/login'){const w=String(b.pass||'');if(Date.now()<slow)throw new Bad('انتظر كم ثانية وجرب مرة ثانية');if(!C.pass){if(w.length<8)throw new Bad('كلمة السر 8 حروف أو أكثر');const s=randomBytes(16).toString('hex');C.pass=[s,hash(w,s).toString('hex')];save()}else if(!timingSafeEqual(hash(w,C.pass[0]),Buffer.from(C.pass[1],'hex'))){slow=Date.now()+3000;throw new Bad('كلمة السر غلط')}
      const n=randomBytes(24).toString('base64url');live.add(n);return end(200,kit(true),{'Set-Cookie':`sid=${n}; HttpOnly; SameSite=Strict; Path=/`})}
    if(!u)return end(401,{error:'سجل دخولك من جديد'});const f=Object.hasOwn(A,p.slice(1))&&A[p.slice(1)];if(!f)return end(404,{});
    const x=await f(b)||{};save();if(!x.users&&!x.open)sync();end(200,{...kit(true),...x})}
  catch(e){if(!(e instanceof Bad)&&!(e instanceof SyntaxError))console.error(e);end(400,{error:e instanceof Bad?e.message:'صار خطأ غير متوقع'})}}).listen(PORT,()=>console.log('Seen sync: port '+PORT));

const PAGE=`<!DOCTYPE html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ربط Seen</title><style>
:root{color-scheme:light dark;--b:#f4f4f1;--c:#fff;--t:#15181c;--d:#5d646d;--l:#dcdcd6;--g:#0f7a5a}@media(prefers-color-scheme:dark){:root{--b:#121417;--c:#1c2025;--t:#f1f2f3;--d:#a4abb3;--l:#333940;--g:#3cc795}}
*{box-sizing:border-box}body{margin:0;background:var(--b);color:var(--t);font:17px/1.65 system-ui,'Segoe UI',Tahoma,sans-serif}main{max-width:640px;margin:auto;padding:28px 18px 60px}h1{font-size:28px;margin:0}h2{font-size:20px;margin:0 0 4px}p{margin:4px 0;color:var(--d)}
section{background:var(--c);border:1px solid var(--l);border-radius:14px;padding:18px;margin-top:14px}label{display:block;margin-top:10px;font-weight:600}input,select{width:100%;font:inherit;padding:10px 12px;margin-top:4px;border:1px solid var(--l);border-radius:9px;background:var(--b);color:var(--t)}
button,.b{display:inline-block;font:inherit;font-weight:700;padding:9px 18px;margin:12px 0 0 8px;border:0;border-radius:9px;background:var(--g);color:#fff;cursor:pointer;text-decoration:none}@media(prefers-color-scheme:dark){button,.b{color:#08130f}}button.q{background:none;color:var(--t);border:1px solid var(--l)}button:disabled{opacity:.5}a{color:var(--g)}
.ok{color:var(--g);font-weight:700}.er{color:#c0392b;font-weight:700}@media(prefers-color-scheme:dark){.er{color:#ff8a7a}}#m{position:sticky;bottom:12px;margin-top:14px;background:var(--t);color:var(--b);border-radius:10px;padding:10px 16px}#m:empty{display:none}textarea{width:100%;height:96px;font:13px monospace;border-radius:9px;border:1px solid var(--l);background:var(--b);color:var(--t);padding:10px;margin-top:8px}</style>
<main><h1>ربط Seen بالسيرفر</h1><div id="a"></div><div id="m" role="status"></div></main><script>
const $=i=>document.getElementById(i),esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt()+';');let s={},users=null,last='';
const post=async(p,b={})=>{$('m').textContent='لحظة…';document.querySelectorAll('button').forEach(x=>x.disabled=true);try{const r=await fetch(p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}),j=await r.json();if(!r.ok)throw Error(j.error||'صار خطأ');$('m').textContent='';return j}catch(e){$('m').textContent=e.message==='Failed to fetch'?'انقطع الاتصال بالسيرفر':e.message}finally{document.querySelectorAll('button').forEach(x=>x.disabled=false)}};
const v=i=>$(i)?.value||'',H=location.hostname;
const st=k=>{const x=s.src?.[k];return !s[k]?'':x&&!x.ok?'<p class="er">'+esc(x.err)+'</p>':'<p class="ok">✓ مربوط'+(x?' · '+x.n+' عنوان':'')+'</p>'},off=k=>s[k]?'<button class="q" onclick="go(\\'off\\',{k:\\''+k+'\\'})">افصله</button>':'';
function draw(){const h=!s.in?'<section><h2>'+(s.pass?'سجل دخولك':'اختر كلمة سر لهذي الصفحة')+'</h2><p>'+(s.pass?'كلمة السر اللي اخترتها أول مرة.':'8 حروف أو أكثر. تحمي مفاتيحك من أي أحد ثاني على شبكة بيتك.')+'</p><label>كلمة السر<input id="pw" type="password"></label><button onclick="go(\\'login\\',{pass:v(\\'pw\\')})">دخول</button></section>'
:'<section><h2>1. مكان النسخة المشفرة (GitHub)</h2>'+(s.github?'<p class="ok">✓ جاهز</p>':'<p>افتح الرابط وإنت مسجل دخول بحسابك، اضغط <bdi>Generate token</bdi> تحت، وانسخ المفتاح هني.</p><a class="b" target="_blank" rel="noopener" href="https://github.com/settings/tokens/new?scopes=gist&description=Seen">افتح GitHub</a>')+'<label>'+(s.github?'مفتاح جديد':'المفتاح')+'<input id="gt" type="password" dir="ltr" autocomplete="off"></label><button onclick="go(\\'github\\',{token:v(\\'gt\\')})">احفظ</button></section>'
+'<section><h2>2. Plex</h2>'+st('plex')+'<p>'+(s.plex?esc(s.plex.name)+' · <bdi>'+esc(s.plex.url)+'</bdi>':'سجل دخولك في الصفحة اللي تفتح، وارجع هني واضغط «كمّل».')+'</p><button onclick="pin()">سجل دخولك في Plex</button><button onclick="go(\\'pinned\\',{url:v(\\'pu\\')})">كمّل</button>'+off('plex')+'<label>عنوان Plex<input id="pu" dir="ltr" value="'+esc(s.plex?.url||'http://'+H+':32400')+'"></label></section>'
+'<section><h2>3. Emby</h2>'+st('emby')+(s.emby?'<p>المستخدم: <bdi>'+esc(s.emby.name)+'</bdi></p>':'')+'<p>المفتاح من إعدادات Emby: <bdi>Advanced › API Keys › New API Key</bdi></p><label>العنوان<input id="eu" dir="ltr" value="'+esc(s.emby?.url||'http://'+H+':8096')+'"></label><label>المفتاح<input id="ek" type="password" dir="ltr" autocomplete="off"></label>'+(users?'<label>أي مستخدم إنت؟<select id="ep">'+users.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.name)+'</option>').join('')+'</select></label>':'')+'<button onclick="go(\\'emby\\',{url:v(\\'eu\\'),key:v(\\'ek\\'),user:v(\\'ep\\')})">اربط</button>'+off('emby')+'</section>'
+'<section><h2>4. Kavita</h2>'+st('kavita')+'<p>المفتاح من إعدادات حسابك في Kavita: <bdi>Auth Keys</bdi> أو <bdi>API Key</bdi> في النسخ القديمة.</p><label>العنوان<input id="ku" dir="ltr" placeholder="http://'+H+':8778" value="'+esc(s.kavita?.url||'')+'"></label><label>المفتاح<input id="kk" type="password" dir="ltr" autocomplete="off"></label><button onclick="go(\\'kavita\\',{url:v(\\'ku\\'),key:v(\\'kk\\')})">اربط</button>'+off('kavita')+'</section>'
+'<section><h2>5. Mangati</h2>'+st('mangati')+'<p>المفتاح والعنوان من تطبيقك: <bdi>Mangati</bdi> › الإعدادات › ربط <bdi>Seen</bdi>.</p><label>العنوان<input id="mu" dir="ltr" placeholder="http://'+H+':18378" value="'+esc(s.mangati?.url||'')+'"></label><label>المفتاح<input id="mk" type="password" dir="ltr" autocomplete="off"></label><button onclick="go(\\'mangati\\',{url:v(\\'mu\\'),key:v(\\'mk\\')})">اربط</button>'+off('mangati')+'</section>'
+(s.code?'<section><h2>6. اربط التطبيق</h2><p>انسخ الرمز، وافتح Seen › استيراد › ربط السيرفر، والصقه هناك. سوها في كل جهاز تستخدم عليه التطبيق. لا ترسل الرمز لأحد.</p><textarea id="co" readonly dir="ltr">'+esc(s.code)+'</textarea><button onclick="copy()">انسخ الرمز</button></section>':'')
+'<section><h2>الحالة</h2><p id="sx"></p><button onclick="go(\\'now\\')">حدّث الحين</button></section>';
if(h!==last){last=h;const old=users?[...document.querySelectorAll('input')].map(x=>[x.id,x.value]):[];$('a').innerHTML=h;for(const[i,x]of old)if($(i))$(i).value=x}if($('sx')){$('sx').className=s.err?'er':'';$('sx').textContent=s.err||(s.busy?'جاري القراءة من برامجك… أول مرة تاخذ دقايق.':s.at?'آخر تحديث '+new Date(s.at).toLocaleTimeString('ar',{hour:'numeric',minute:'2-digit'}):'ما بدا للحين')}}
async function go(p,b){const r=await post('/'+p,b);if(r){users=r.users||null;s=r;draw();if(users)$('m').textContent='اختر المستخدم واضغط «اربط»'}}
async function pin(){const w=open('about:blank'),r=await post('/pin');if(r){if(w)w.location=r.open;else location=r.open}else w?.close()}
function copy(){const t=$('co');t.select();document.execCommand('copy');$('m').textContent='انتسخ'}
const tick=async()=>{const a=document.activeElement;if(!users&&(!a||!/INPUT|SELECT|TEXTAREA/.test(a.tagName))&&![...document.querySelectorAll('input[type=password]')].some(x=>x.value)){try{s=await(await fetch('/state')).json();draw()}catch{}}};tick();setInterval(tick,3000);
</script></html>`;
