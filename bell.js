// Alerts: works on the list that are about to come out, and manga that were paused and are being published again.
// The page and the service worker share this file. What is watched stays on the device; only the numbers of the titles are asked about, at AniList.
self.bell={
  C:'seen-bell',
  day(t=Date.now()){const d=new Date(t);return Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/864e5},
  num(s){return Date.UTC(+s.slice(0,4),+s.slice(5,7)-1,+s.slice(8,10))/864e5},
  async load(){try{const r=await(await caches.open(this.C)).match('bell.json');if(r)return{w:[],st:{},ev:[],sent:{},...await r.json()}}catch{}return{w:[],st:{},ev:[],sent:{}}},
  async save(b){await(await caches.open(this.C)).put('bell.json',new Response(JSON.stringify(b),{headers:{'Content-Type':'application/json'}}))},
  async ask(ids,type){const r=await fetch('https://graphql.anilist.co',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({query:`query($l:[Int]){Page(perPage:50){media(idMal_in:$l,type:${type}){idMal status(version:2) startDate{year month day}}}}`,variables:{l:ids}}),signal:AbortSignal.timeout(25000)});if(!r.ok)throw Error(r.status);return(await r.json()).data.Page.media},
  // once a day: the state of every unfinished manga, and the dates of anime that are not out
  async check(b,force){const t=this.day();if(!force&&b.asked===t)return b;
    for(const[type,re,l]of[['MANGA',/^mal-m-(\d+)$/,b.w.filter(x=>x.k==='manga'&&b.st[x.i]!=='FINISHED')],['ANIME',/^mal-a-(\d+)$/,b.w.filter(x=>x.k==='anime'&&x.d!==undefined)]]){
      const by=new Map(l.map(x=>[+(re.exec(x.i)||[])[1],x]).filter(x=>x[0])),ids=[...by.keys()];
      for(let i=0;i<ids.length;i+=50){for(const m of await this.ask(ids.slice(i,i+50),type)){const x=by.get(m.idMal);if(!x)continue;const d=m.startDate,was=b.st[x.i];
          if(type==='ANIME'){if(d?.year)x.d=[d.year,d.month,d.day].filter(Boolean).map(n=>String(n).padStart(2,'0')).join('-')}
          else{b.st[x.i]=m.status;if(was&&was!==m.status)b.ev=[...b.ev.filter(e=>e.i!==x.i),...(was==='HIATUS'||was==='CANCELLED')&&m.status==='RELEASING'?[{i:x.i,t:x.t,k:'back',at:t}]:[]]}}
        if(i+50<ids.length)await new Promise(r=>setTimeout(r,2200))}}
    b.asked=t;b.ev=b.ev.filter(e=>t-e.at<60);return b},
  when(n){return n<=0?'اليوم':n===1?'باچر':n===2?'بعد يومين':n<11?`بعد ${n} أيام`:`بعد ${n} يوم`},
  // the notices that are due now and were not sent: a week before, the day before, the day itself, and a return
  due(b){const t=this.day(),o=[],V={manga:'تنزل',series:'يبدأ عرضه',game:'تنزل',movie:'ينزل',anime:'يبدأ عرضه'};
    for(const x of b.w){if(!x.d||x.d.length<10)continue;const n=this.num(x.d)-t;if(n<0||n>7)continue;const s=n>1?7:n;o.push({key:`${x.i}:${x.d}:${s}`,i:x.i,title:x.t,body:`${V[x.k]||'ينزل'} ${this.when(n)}`})}
    for(const e of b.ev)o.push({key:`${e.i}:back:${e.at}`,i:e.i,title:e.t,body:'رجعت المانجا للنشر بعد التوقف'});
    return o.filter(x=>!b.sent[x.key])},
  async notify(reg,b){const l=this.due(b),t=this.day();for(const x of l.slice(0,5)){await reg.showNotification(x.title,{body:x.body,icon:'icon-192.png',lang:'ar',dir:'rtl',tag:x.key,data:{i:x.i}});b.sent[x.key]=t}
    if(l.length>5)await reg.showNotification('Seen',{body:`و${l.length-5} تنبيهات ثانية داخل التطبيق`,icon:'icon-192.png',lang:'ar',dir:'rtl',tag:'more'});for(const x of l)b.sent[x.key]=t;for(const k in b.sent)if(t-b.sent[k]>90)delete b.sent[k];return b},
  async run(reg){const b=await this.load();if(!b.on||!b.w.length)return;try{await this.check(b)}catch{}await this.notify(reg,b);await this.save(b)}
};
