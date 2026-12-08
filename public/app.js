/* Chas Berger Site App - phone app. Talks to /api/rpc; data lives on the server. */

/* ---------- helpers ---------- */
const $=(s,r=document)=>r.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const day=86400000;
function fmtDate(ts){return ts?new Date(ts).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}):''}
function fmtDue(iso){return iso?fmtDate(new Date(iso+'T12:00').getTime()):''}
function ago(ts){if(!ts)return'';const d=Math.floor((Date.now()-ts)/day);return d<=0?'today':d===1?'yesterday':d<30?d+' days ago':fmtDate(ts)}
function todayISO(){return new Date().toISOString().slice(0,10)}
function isOverdue(s){return s.status!=='closed'&&s.due&&new Date(s.due+'T23:59:59').getTime()<Date.now()}
function snagRef(s){return 'SN-'+String(s.ref_no||0).padStart(4,'0')}
const PC=/\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;
function normKey(a,p){return (a+'|'+p).toLowerCase().replace(/[^a-z0-9|]/g,'')}
const I={
 plus:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
 search:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>',
 chev:'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6l6 6-6 6"/></svg>',
 back:'<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M15 6l-6 6 6 6"/></svg>',
 x:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
 cam:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
 clip:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4h6v3H9z"/><path d="M9 12h6M9 16h4"/></svg>',
 warn:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 3l9 16H3z"/><path d="M12 10v4"/></svg>',
 dl:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
 up:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 20V9M7 14l5-5 5 5M5 4h14"/></svg>'};
const LOGO='<svg viewBox="0 0 792 525" aria-hidden="true"><path fill="var(--red)" d="M367 0H27Q0 0 0 27V498Q0 525 27 525H367V439H87V87H367Z"/><path fill="var(--logo-ink)" d="M422 0H765Q792 0 792 27V498Q792 525 765 525H422V439H707V306H509V387H422V138H509V219H707V87H422Z"/></svg>';
const BRAND=`<div class="brand">${LOGO}<div class="wm"><b>Chas</b><span>Berger</span></div></div>`;

let toastT;
function toast(msg){const t=$('#toast');t.textContent=msg;t.hidden=false;clearTimeout(toastT);toastT=setTimeout(()=>t.hidden=true,3400)}

/* ---------- state ---------- */
const S={token:'',ctoken:'',name:'',email:'',role:'',mode:'pm',ready:false,emailReady:false,
 pms:new Map(),projects:new Map(),contractors:new Map(),props:new Map(),surveys:new Map(),snags:new Map(),scaffolds:new Map(),delays:new Map(),trackers:{},repProj:'all',ptab:'overview',tOpen:new Set(),trkProj:'',asb:'all',delayF:false,
 tab:'addresses',view:null,rendered:null,q:'',work:'all',scheme:'all',snagQ:'',snagF:'open',cF:'open',
 selecting:false,sel:new Set(),photos:{},sheetActs:{}};
function saved(){try{return JSON.parse(localStorage.getItem('cbsa')||'{}')}catch(e){return{}}}
function save(){try{localStorage.setItem('cbsa',JSON.stringify({token:S.token,name:S.name,email:S.email}))}catch(e){}}

/* ---------- server ---------- */
/* ---------- offline: a copy of the jobs on the phone, and an outbox for work done with no signal ---------- */
// Things that can be done with no signal; they're held on the phone and sent in order later
const QUEUEABLE=new Set(['createSnag','saveSurvey','updateTracker','saveDelay','saveAsbestos','snagAction','closeOut','scaffoldReply','createScaffold','updateProperty']);
const CREATES=new Set(['createSnag','saveSurvey','saveDelay','createScaffold']);
const uuid=()=>crypto.randomUUID?crypto.randomUUID():'10000000-1000-4000-8000-100000000000'.replace(/[018]/g,c=>(c^crypto.getRandomValues(new Uint8Array(1))[0]&15>>c/4).toString(16));
const idb=(()=>{
  let dbp;
  const open=()=>dbp||(dbp=new Promise((res,rej)=>{const r=indexedDB.open('cbsa',1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('kv');d.createObjectStore('outbox',{keyPath:'id'});d.createObjectStore('blobs')};r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)}));
  const run=async(store,mode,fn)=>{const d=await open();return new Promise((res,rej)=>{const t=d.transaction(store,mode);const req=fn(t.objectStore(store));t.oncomplete=()=>res(req&&'result' in req?req.result:undefined);t.onerror=()=>rej(t.error)})};
  const safe=f=>async(...a)=>{try{return await f(...a)}catch(e){return undefined}};
  return{get:safe((st,k)=>run(st,'readonly',s=>s.get(k))),put:safe((st,v,k)=>run(st,'readwrite',s=>k===undefined?s.put(v):s.put(v,k))),del:safe((st,k)=>run(st,'readwrite',s=>s.delete(k))),all:safe(st=>run(st,'readonly',s=>s.getAll()))};
})();
S.outbox=[];S.problems=[];S.localUrls={};S.offline=false;
const snapKey=()=>(S.ctoken?'c:'+S.ctoken:'s:'+S.role)+':data';
const QUEUED_MSG='No signal: saved on this phone. It will send by itself when you\'re back in signal.';
async function queueWork(action,payload){
  const item={id:uuid(),action,payload,at:Date.now(),who:S.name};
  S.outbox.push(item);await idb.put('outbox',item);
  closeSheet();S.offline=true;renderBody();
  throw{queued:true,message:QUEUED_MSG};
}
async function api(action,payload,opts={}){
  payload=payload||{};
  if(CREATES.has(action)&&!payload.id&&!payload.create_id)payload.create_id=uuid();
  // Keep things in order: while anything is waiting, new work joins the queue
  if(!opts.direct&&QUEUEABLE.has(action)&&(S.outbox.length||navigator.onLine===false))return queueWork(action,payload);
  const h={'content-type':'application/json'};
  if(S.ctoken)h['x-contractor']=S.ctoken;else if(S.token)h.authorization='Bearer '+S.token;
  if(S.name)h['x-name']=encodeURIComponent(S.name);
  let r;
  try{r=await fetch('/api/rpc',{method:'POST',headers:h,body:JSON.stringify({action,payload})})}
  catch(e){
    if(!opts.direct&&QUEUEABLE.has(action))return queueWork(action,payload);
    S.offline=true;throw{network:true,message:'No signal. This needs signal, so try again when you\'re back in signal.'};
  }
  if(S.offline&&r.ok){S.offline=false;setTimeout(flushOutbox,50)}
  const j=await r.json().catch(()=>({}));
  if(!r.ok||!j.ok){
    if(r.status===401&&!S.ctoken&&action!=='login'){signOut(j.error||'Enter your PIN again.')}
    throw{status:r.status,message:j.error||'Something went wrong. Try again.'};
  }
  return j.data;
}
// Photos taken with no signal are kept on the phone and uploaded before the work they belong to
async function keepPhotoOffline(blob){const key='local:'+uuid();await idb.put('blobs',blob,key);S.localUrls[key]=URL.createObjectURL(blob);return key}
async function swapLocalPhotos(item){
  const found=new Set();JSON.stringify(item.payload,(k,v)=>{if(typeof v==='string'&&v.startsWith('local:'))found.add(v);return v});
  for(const key of found){
    const blob=await idb.get('blobs',key);
    if(!blob){item.payload=JSON.parse(JSON.stringify(item.payload,(k,v)=>Array.isArray(v)?v.filter(x=>x!==key):v));continue}
    const type=blob.type==='application/pdf'?'application/pdf':'image/jpeg';
    const r=await api('uploadPhoto',{data:await toB64(blob),type},{direct:true});
    item.payload=JSON.parse(JSON.stringify(item.payload,(k,v)=>v===key?r.path:v));
    await idb.put('outbox',item);await idb.del('blobs',key);
  }
}
let flushing=false;
async function flushOutbox(){
  if(flushing||!S.outbox.length||navigator.onLine===false)return;
  flushing=true;let sent=0;
  try{
    while(S.outbox.length){
      const item=S.outbox[0];
      try{await swapLocalPhotos(item);await api(item.action,item.payload,{direct:true});sent++}
      catch(e){
        if(e.network)break;
        // Done already (e.g. sent before the signal dropped) counts as sent; anything else is kept to show why
        if(/already/i.test(e.message||''))sent++;else{item.problem=e.message;S.problems.push(item);await idb.put('kv',S.problems,'problems')}
      }
      S.outbox.shift();await idb.del('outbox',item.id);
    }
  }finally{flushing=false;renderBody();if(sent){toast(`Sent ${sent} thing${sent>1?'s':''} saved while you had no signal`);load()}}
}
function describeWork(it){
  const p=it.payload||{};const prop=S.props.get(p.property_id)||{};const at=prop.address?' · '+prop.address:'';
  return({createSnag:`New snag: ${p.title||''}${at}`,saveSurvey:`${WORKS[p.type]||''} survey${at}`,updateTracker:`Tracker update${at}`,saveDelay:`Delay: ${p.reason||''}${at}`,saveAsbestos:`Asbestos check`,snagAction:`Snag ${p.op==='fixed'?'marked fixed':p.op==='close'?'signed off':'reopened'}`,closeOut:'Snag closed out',scaffoldReply:p.op==='confirm'?'Scaffold date confirmed':'Scaffold marked done',createScaffold:`Scaffold call-off${at}`,updateProperty:'Status change'})[it.action]||it.action;
}
function offlineBanner(){
  let h='';
  if(S.offline)h+=`<div class="banner" style="background:var(--info-soft);color:var(--info)"><b>No signal.</b> ${S.savedAt?`Showing what was saved ${ago(S.savedAt)==='today'?'today':ago(S.savedAt)} at ${new Date(S.savedAt).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'})}. `:''}You can still raise snags, do surveys and update the tracker. They'll send when you're back in signal.</div>`;
  if(S.outbox.length)h+=`<div class="email-line unsent"><span style="flex:1;min-width:0"><b>${S.outbox.length} waiting to send</b> from this phone.</span><button type="button" class="btn" data-act="outbox">See them</button></div>`;
  if(S.problems.length)h+=`<div class="email-line unsent" style="background:var(--bad-soft);color:var(--bad)"><span style="flex:1;min-width:0"><b>${S.problems.length} couldn't be sent.</b></span><button type="button" class="btn" data-act="outbox">See why</button></div>`;
  return h;
}
function outboxSheet(){
  openSheet({title:'Saved on this phone',
   body:`${S.outbox.length?`<div class="field"><span class="lab">Waiting to send (${S.outbox.length})</span><div class="notes-box" style="white-space:normal">${S.outbox.map(it=>`${esc(describeWork(it))} <span class="meta">· ${fmtDate(it.at)}</span>`).join('<br>')}</div><p class="help">These send by themselves when you're back in signal. Keep the app open on this phone until they've gone.</p></div>`:'<p class="meta" style="margin:0">Nothing waiting to send.</p>'}
   ${S.problems.length?`<div class="field"><span class="lab">Couldn't be sent (${S.problems.length})</span><div class="notes-box" style="white-space:normal">${S.problems.map(it=>`<b>${esc(describeWork(it))}</b><br><span class="meta">${esc(it.problem||'')}</span>`).join('<br><br>')}</div><p class="help">Usually because something changed while you had no signal. Do it again in the app.</p></div>`:''}`,
   foot:`${S.problems.length?`<button type="button" class="btn" data-act="ob-clear">Clear the problems list</button>`:''}${S.outbox.length?`<button type="button" class="btn primary" data-act="ob-send">Try sending now</button>`:''}`,
   acts:{'ob-send':async b=>{b.disabled=true;await flushOutbox();closeSheet();if(S.outbox.length)toast('Still no signal. They\'ll send when it comes back.')},
         'ob-clear':async()=>{S.problems=[];await idb.put('kv',[],'problems');closeSheet();renderBody()}}});
}
let loading=null;
async function load(){
  if(loading)return loading;
  loading=(async()=>{
    try{
      let d;
      try{d=await api('data');S.offline=false;S.savedAt=Date.now();idb.put('kv',{d,at:S.savedAt},(S.ctoken?'c:'+S.ctoken:'s:'+(d.role||''))+':data');idb.put('kv',d.role,'lastRole')}
      catch(e){
        if(!e.network)throw e;
        const role=S.role||await idb.get('kv','lastRole');const snap=await idb.get('kv',(S.ctoken?'c:'+S.ctoken:'s:'+(role||''))+':data');
        if(!snap)throw{message:'No signal, and this phone hasn\'t loaded the jobs yet. Open the app once with signal first.'};
        d=snap.d;S.savedAt=snap.at;S.offline=true;
      }
      S.role=d.role;S.emailReady=d.emailReady;S.questions=d.questions||null;useQuestions(d.questions);S.trackers=d.trackers||{};
      for(const [k,list] of [['pms',d.pms||[]],['projects',d.projects],['contractors',d.contractors],['props',d.properties],['surveys',d.surveys],['snags',d.snags],['scaffolds',d.scaffolds||[]],['delays',d.delays||[]]]){S[k]=new Map(list.map(x=>[x.id,x]))}
      S.me=d.me;if(d.role==='contractor')S.mode='contractor';
      S.ready=true;S.loadError='';render();
    }catch(e){
      if(S.ctoken){$('#main').innerHTML=`<div class="empty"><h3>This link isn't working</h3><p>${esc(e.message)}</p></div>`;return}
      if(!S.ready){S.loadError=e.message;S.rendered=null;render()}
      else toast(e.message);
    }finally{loading=null}
  })();
  return loading;
}
const src=p=>String(p).startsWith('local:')?(S.localUrls[p]||''):'/api/photo?p='+encodeURIComponent(p)+'&s='+encodeURIComponent(S.ctoken||S.token);

/* ---------- PIN screen ---------- */
function showGate(msg){
  $('#appwrap').hidden=true;const g=$('#gate');g.hidden=false;
  g.innerHTML=`<form class="gate-card" id="gate-form" autocomplete="off">
    <div class="gate-logo">${LOGO}<div class="wm"><b>Chas</b><span>Berger</span></div></div>
    <div><h1 class="page-title">Site App</h1><p class="lead">Enter your project PIN. You only need to do this once on this phone.</p></div>
    <div class="field"><label for="g-name">Your name</label><p class="help">So the team knows who raised what.</p><input id="g-name" class="inp" autocomplete="name" value="${esc(S.name)}" placeholder="e.g. Dave Hughes" required></div>
    <div class="field"><label for="g-pin">Your PIN</label><input id="g-pin" class="inp pin-input" inputmode="numeric" pattern="[0-9]*" maxlength="12" autocomplete="one-time-code" required></div>
    <p class="err" id="g-err">${esc(msg||'')}</p>
    <button class="btn primary block" type="submit" style="min-height:58px;font-size:18px">Open the app</button>
    <p class="meta">Don't know the PIN? Ask your project manager.</p></form>`;
  $('#g-pin').focus();
  $('#gate-form').addEventListener('submit',async e=>{
    e.preventDefault();const btn=e.submitter||$('#gate-form button');
    const name=$('#g-name').value.trim(),pin=$('#g-pin').value.trim();
    if(!name){$('#g-err').textContent='Put your name in first.';return}
    btn.disabled=true;$('#g-err').textContent='';
    try{const r=await api('login',{pin});S.token=r.token;S.name=name;save();startApp()}
    catch(err){$('#g-err').textContent=err.message;btn.disabled=false}
  });
}
function signOut(msg){S.token='';S.ready=false;S.rendered=null;save();closeSheet();showGate(msg)}
function startApp(){$('#gate').hidden=true;$('#appwrap').hidden=false;render();load()}

/* ---------- render ---------- */
function viewKey(){return S.mode==='contractor'?'contractor':S.view?S.view.name+':'+S.view.id:S.tab+':'+S.role}
function render(){
  document.body.classList.toggle('contractor',S.mode==='contractor');
  const k=viewKey();
  if(k!==S.rendered){
    S.rendered=k;
    $('#top').innerHTML=S.view&&S.mode!=='contractor'
      ?`<button type="button" class="back" data-act="back">${I.back} Back</button><span class="sub">Property</span>`
      :`${BRAND}<span class="sub">${S.mode==='contractor'?'Contractor app':'Site App'}</span>`;
    $('#main').innerHTML=shell();
    document.querySelectorAll('.nav button').forEach(b=>b.setAttribute('aria-current',!S.view&&b.dataset.tab===S.tab?'page':'false'));
    window.scrollTo(0,0);
  }
  renderBody();
}
function shell(){
  const vb=`<div id="vbody" style="display:flex;flex-direction:column;gap:16px"></div>`;
  if(S.mode==='contractor')return vb;
  if(S.view)return vb;
  if(S.tab==='projects')return`<div class="h-row"><div><h1 class="page-title">Projects</h1><p class="lead">${!S.role?'':canManage()?'Set up each job: its PIN, your email, and the contractors who close out snags.':'The projects unlocked on this phone.'}</p></div></div>
    ${!S.role?'':canManage()?`<button type="button" class="btn primary block" data-act="new-project" style="min-height:60px;font-size:17px">${I.plus} New project</button>`:`<button type="button" class="btn primary block" data-act="add-pin" style="min-height:60px;font-size:17px">${I.plus} Add another project PIN</button>`}${vb}`;
  if(S.tab==='addresses')return`
    <div class="h-row"><div><h1 class="page-title">Addresses</h1><p class="lead">Tap an address to survey it or raise a snag.</p></div></div>
    <div class="big-actions"><button type="button" class="btn primary" data-act="add-addresses">${I.plus} Add addresses</button><button type="button" class="btn" data-act="new-snag">${I.warn} Raise a snag</button></div>
    <div class="search">${I.search}<input id="addr-q" type="search" placeholder="Search street, postcode or ref" value="${esc(S.q)}" autocomplete="off"></div>${vb}`;
  if(S.tab==='snags')return`
    <div class="h-row"><div><h1 class="page-title">Snags</h1><p class="lead">Raise it, fix it, sign it off.</p></div></div>
    <button type="button" class="btn primary block" data-act="new-snag" style="min-height:60px;font-size:17px">${I.cam} Raise a snag</button>
    <div class="search">${I.search}<input id="snag-q" type="search" placeholder="Search address, room, trade or ref" value="${esc(S.snagQ)}" autocomplete="off"></div>${vb}`;
  return`<div class="h-row"><div><h1 class="page-title">Progress</h1><p class="lead">Where every job stands, and spreadsheets to send on.</p></div></div>${vb}`;
}
function renderBody(){
  const el=$('#vbody');if(!el)return;
  const nOpen=[...S.snags.values()].filter(s=>s.status!=='closed').length;
  const nc=$('#nav-snag-count');nc.hidden=!nOpen;nc.textContent=nOpen;
  if(!S.ready){el.innerHTML=S.loadError?`<div class="empty"><h3>Couldn't load your jobs</h3><p>${esc(S.loadError)}</p><button type="button" class="btn primary" data-act="retry">Try again</button></div>`:'<div class="loading">Loading your jobs…</div>';return}
  if(S.mode==='contractor'){el.innerHTML=offlineBanner()+contractorBody();return}
  el.innerHTML=offlineBanner()+(S.view?propertyBody():S.tab==='addresses'?addressesBody():S.tab==='snags'?snagsBody():S.tab==='projects'?projectsBody():reportsBody());
}

/* ---------- projects & contractors ---------- */
const projectOf=p=>p&&S.projects.get(p.project_id)||null;
const projectName=p=>{const pr=projectOf(p);return pr?pr.name:''};
const contractorsOf=pid=>[...S.contractors.values()].filter(c=>c.project_id===pid).sort((a,b)=>a.name.localeCompare(b.name));
const canManage=()=>S.role==='admin'||S.role==='pm';
const contractorLink=c=>c&&c.token?location.origin+'/?c='+c.token:'';
function projectList(){return[...S.projects.values()].sort((a,b)=>a.name.localeCompare(b.name))}

/* ---------- copy me in ---------- */
function copyMeField(id,what){return`<div class="field" id="${id}-row"><label class="check"><input type="checkbox" id="${id}" ${S.email?'checked':''}><span><b>Copy me in</b><br><span class="meta">${what}</span></span></label><input id="${id}-email" class="inp" type="email" inputmode="email" autocapitalize="off" autocomplete="email" placeholder="your.name@chasberger.co.uk" value="${esc(S.email)}" aria-label="Your work email"></div>`}
// Returns the email to copy in ('' if not ticked), or null if ticked but missing
function copyMeValue(id){if(!$('#'+id)||!$('#'+id).checked)return'';const v=$('#'+id+'-email').value.trim();return v||null}
function rememberEmail(v){if(v&&v!==S.email){S.email=v;save()}}

/* ---------- delays ---------- */
const isoDay=iso=>new Date(iso+'T12:00').getTime();
// Calendar days lost, counting the start and end day
function delayDays(d){if(!d.started)return 0;const end=d.ended?isoDay(d.ended):isoDay(todayISO());return Math.max(1,Math.round((end-isoDay(d.started))/day)+1)}
const delaysOf=pid=>[...S.delays.values()].filter(d=>d.property_id===pid).sort((a,b)=>((a.status==='resolved')-(b.status==='resolved'))||String(b.started).localeCompare(String(a.started)));
const openDelay=pid=>[...S.delays.values()].some(d=>d.property_id===pid&&d.status!=='resolved');
function delayRow(d,showAddr){
  const p=S.props.get(d.property_id)||{};const open=d.status!=='resolved';const n=delayDays(d);
  return`<button type="button" class="row" data-act="open-delay" data-id="${d.id}"><div class="main"><span class="t">${esc(d.reason)}${showAddr?' · '+esc(p.address||''):''}</span><span class="s"><span>${fmtDue(d.started)} to ${d.ended?fmtDue(d.ended):'ongoing'}</span>${d.cause?`<span class="tag">${esc(d.cause)}</span>`:''}${d.logged_by?`<span>${esc(d.logged_by)}</span>`:''}</span></div><div class="end"><span class="pill ${open?'p-warn':'p-grey'}">${open?'Ongoing':'Resolved'}</span><span class="meta" style="font-weight:700">${n} day${n>1?'s':''}</span></div></button>`;
}
function delaySheet(p,d){
  d=d||{reason:'',cause:'',started:todayISO(),ended:'',notes:'',photos:[]};
  openSheet({title:d.id?'Delay':'Log a delay',
   body:`<p class="meta" style="margin:0"><b style="color:var(--ink)">${esc(p.address)}</b> · <span class="mono">${esc(p.postcode)}</span></p>
   <div class="field"><label for="dl-r">1. What's causing the delay?</label><select id="dl-r" class="inp"><option value="">Choose a reason…</option>${DELAY_REASONS.map(x=>`<option ${d.reason===x?'selected':''}>${esc(x)}</option>`).join('')}</select></div>
   <div class="field"><span class="lab">2. Whose responsibility is it?</span><p class="help">Used for extension-of-time claims.</p><div class="opts">${DELAY_CAUSES.map(x=>`<label class="opt"><input type="radio" name="dl-c" value="${esc(x)}" ${d.cause===x?'checked':''}><span>${esc(x)}</span></label>`).join('')}</div></div>
   <div class="field"><label for="dl-s">3. Started</label><input id="dl-s" class="inp" type="date" value="${esc(d.started)}" max="${todayISO()}"></div>
   <label class="check"><input type="checkbox" id="dl-on" ${d.ended?'':'checked'}><span><b>Still ongoing</b><br><span class="meta">Untick and add the end date when it's sorted.</span></span></label>
   <div class="field" id="dl-e-wrap" ${d.ended?'':'hidden'}><label for="dl-e">Ended</label><input id="dl-e" class="inp" type="date" value="${esc(d.ended)}" max="${todayISO()}"></div>
   <p class="meta" id="dl-days" style="margin:0"></p>
   <div class="field"><label for="dl-n">Notes</label><p class="help">What happened, who you spoke to, what's needed to get going again.</p><textarea id="dl-n" class="inp" rows="4" placeholder="e.g. Called tenant 3 times, card left. Housing officer asked to help.">${esc(d.notes)}</textarea></div>
   <div class="field"><span class="lab">Evidence photos (optional)</span><p class="help">e.g. calling card left, blocked access, damage found.</p>${photoField('dl',d.photos||[])}</div>
   ${d.id?`<p class="meta" style="margin:0">Logged ${fmtDate(d.logged_at)}${d.logged_by?' by '+esc(d.logged_by):''}${d.resolved_at&&d.status==='resolved'?` · resolved ${fmtDate(d.resolved_at)}${d.resolved_by?' by '+esc(d.resolved_by):''}`:''}</p><button type="button" class="btn danger" data-act="dl-del" style="align-self:flex-start">Delete this delay</button>`:''}`,
   foot:`<button type="button" class="btn primary" data-act="dl-save">${d.id?'Save':'Log delay'}</button>`,
   mount(sh){
     const upd=()=>{const on=$('#dl-on').checked;$('#dl-e-wrap').hidden=on;const x={started:$('#dl-s').value,ended:on?'':$('#dl-e').value};$('#dl-days').textContent=x.started?`${delayDays(x)} calendar day${delayDays(x)>1?'s':''} lost${on?' so far':''}`:''};
     ['#dl-on','#dl-s','#dl-e'].forEach(q=>$(q,sh).addEventListener('change',upd));
     $('#dl-on',sh).addEventListener('change',()=>{if(!$('#dl-on').checked&&!$('#dl-e').value){$('#dl-e').value=todayISO();upd()}});upd();
   },
   acts:{
    'dl-save':async b=>{
      const reason=$('#dl-r').value;if(!reason){toast('Pick the reason for the delay');return}
      if(photosBusy()){toast('Wait for photos to finish uploading');return}
      const ended=$('#dl-on').checked?'':$('#dl-e').value;
      b.disabled=true;
      try{await api('saveDelay',{id:d.id,property_id:p.id,reason,cause:(document.querySelector('input[name="dl-c"]:checked')||{}).value||'',started:$('#dl-s').value,ended,notes:$('#dl-n').value,photos:photoPaths('dl')});await load();closeSheet();toast(d.id?'Delay saved':'Delay logged')}
      catch(e){b.disabled=false;toast(e.message)}
    },
    'dl-del':async b=>{if(b.dataset.armed!=='1'){b.dataset.armed='1';b.textContent='Tap again to delete it';setTimeout(()=>{if(b.isConnected){b.dataset.armed='';b.textContent='Delete this delay'}},4000);return}
      try{await api('deleteDelay',{id:d.id});await load();closeSheet();toast('Delay deleted')}catch(e){toast(e.message)}}}});
}

/* ---------- asbestos ---------- */
const asbStatus=p=>(p&&p.asb_status)||'Not checked';
function asbPill(p){const s=asbStatus(p);return s==='Asbestos present'?'<span class="pill p-bad">Asbestos</span>':s==='No asbestos found'?'<span class="pill p-ok">No asbestos</span>':s==='No survey available'?'<span class="pill p-warn">No asbestos survey</span>':'<span class="pill p-grey">Asbestos not checked</span>'}
// Red warning shown wherever someone might work at the address
function asbBanner(p,compact){
  const s=asbStatus(p);
  if(s==='Asbestos present')return`<div class="banner" style="background:var(--bad-soft);color:var(--bad)"><b>⚠ Asbestos present.</b> ${esc(p.asb_notes)}${p.asb_impact?` <b>${esc(p.asb_impact)}.</b>`:''} Do not disturb.</div>`;
  if(compact)return'';
  if(s==='Not checked'||s==='No survey available')return`<div class="banner"><b>Asbestos ${s==='Not checked'?'not checked yet':'survey not available'}.</b> Check with the PM before disturbing anything.</div>`;
  return'';
}

/* ---------- addresses ---------- */
function openSnagCount(pid){let n=0;for(const s of S.snags.values())if(s.property_id===pid&&s.status!=='closed')n++;return n}
function sortedProps(){return[...S.props.values()].sort((a,b)=>projectName(a).localeCompare(projectName(b))||(a.postcode||'').localeCompare(b.postcode||'')||(a.address||'').localeCompare(b.address||'',undefined,{numeric:true}))}
function filteredProps(){
  const q=S.q.trim().toLowerCase();
  return sortedProps().filter(p=>(!S.delayF||openDelay(p.id))&&(S.asb==='all'||asbStatus(p)===S.asb||(S.asb==='Not checked'&&asbStatus(p)==='No survey available'))&&(S.work==='all'||(p.works||[]).includes(S.work))&&(S.scheme==='all'||(p.project_id||'')===S.scheme)&&(!q||[p.address,p.postcode,p.ref,projectName(p)].join(' ').toLowerCase().includes(q)));
}
function addressesBody(){
  const all=sortedProps();
  if(!all.length)return`<div class="empty"><h3>No addresses yet</h3><p>Upload the Excel address template, or copy the list from your schedule and paste it in. The postcode gets picked out for you.</p><button type="button" class="btn primary" data-act="add-addresses">${I.plus} Add addresses</button></div>`;
  const projs=projectList();const list=filteredProps();
  const worksUsed=Object.keys(WORKS).filter(w=>all.some(p=>(p.works||[]).includes(w)));
  let chips='';
  if(projs.length>1||all.some(p=>!p.project_id))chips+=`<div class="chips">${[['all','All projects'],...projs.map(p=>[p.id,p.name]),...(all.some(p=>!p.project_id)?[['','No project']]:[])].map(([v,l])=>`<button type="button" class="chip-btn" data-act="scheme" data-v="${esc(v)}" aria-pressed="${S.scheme===v}">${esc(l)}</button>`).join('')}</div>`;
  if(worksUsed.length>1)chips+=`<div class="chips">${['all',...worksUsed].map(w=>`<button type="button" class="chip-btn" data-act="work" data-v="${w}" aria-pressed="${S.work===w}">${w==='all'?'All work':WORKS[w]}<span class="n">${w==='all'?all.length:all.filter(p=>(p.works||[]).includes(w)).length}</span></button>`).join('')}</div>`;
  const asbN=k=>all.filter(p=>asbStatus(p)===k||(k==='Not checked'&&asbStatus(p)==='No survey available')).length;
  chips+=`<div class="chips">${[['all','Asbestos: all'],['Not checked','Not checked'],['Asbestos present','Asbestos present'],['No asbestos found','No asbestos']].map(([v,l])=>`<button type="button" class="chip-btn" data-act="asb-f" data-v="${v}" aria-pressed="${S.asb===v}">${l}${v==='all'?'':`<span class="n">${asbN(v)}</span>`}</button>`).join('')}<button type="button" class="chip-btn" data-act="delay-f" aria-pressed="${S.delayF}">Delayed<span class="n">${all.filter(p=>openDelay(p.id)).length}</span></button></div>`;
  const surveyed=all.filter(p=>p.status&&p.status!=='To survey').length;
  let rows='',last=null;const groups=S.scheme==='all'&&projs.length>1;
  for(const p of list){
    if(groups&&p.project_id!==last){last=p.project_id;rows+=`<div class="group-h">${esc(projectName(p)||'No project')}</div>`}
    const n=openSnagCount(p.id);const si=statusInfo(p);const site=trackerOf(p)&&(p.tracker||{})._site;
    const main=`<div class="main"><span class="t">${esc(p.address)}</span><span class="s"><span class="mono">${esc(p.postcode||'No postcode')}</span>${site?`<span class="tag">${esc(site)}</span>`:''}${(p.works||[]).map(w=>`<span class="tag">${WORKS[w]||w}</span>`).join('')}</span></div><div class="end">${si.label?`<span class="pill ${si.cls}">${esc(si.label)}</span>`:''}${asbStatus(p)==='Asbestos present'?'<span class="pill p-bad">Asbestos</span>':''}${openScaffold(p.id)?'<span class="tag">Scaffold call-off</span>':''}${openDelay(p.id)?'<span class="pill p-warn">Delayed</span>':''}${n?`<span class="badge-snags">${n} snag${n>1?'s':''}</span>`:''}</div>`;
    rows+=S.selecting?`<label class="row"><input type="checkbox" data-sel="${p.id}" ${S.sel.has(p.id)?'checked':''} style="width:24px;height:24px;accent-color:var(--red);flex:none">${main}</label>`
      :`<button type="button" class="row" data-act="open-prop" data-id="${p.id}">${main}<span class="chev">${I.chev}</span></button>`;
  }
  const selbar=S.selecting?`<div class="selbar"><b>${S.sel.size} picked</b><button type="button" class="btn" data-act="sel-all" style="background:var(--surface);color:var(--ink)">Pick all ${list.length} shown</button><select id="move-to" aria-label="Move to project"><option value="">Move to project…</option>${projs.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select><button type="button" class="btn primary" data-act="move-go">Move</button>${canManage()?`<button type="button" class="btn danger" data-act="del-go" style="background:var(--surface)">Delete</button>`:''}<button type="button" class="btn" data-act="sel-cancel" style="background:transparent;color:var(--bg);border-color:var(--muted)">Cancel</button></div>`:'';
  return`${chips}<div class="h-row" style="align-items:center"><p class="meta" style="margin:0">${list.length} of ${all.length} addresses · ${surveyed} surveyed</p>${(projs.length||canManage())&&!S.selecting?`<button type="button" class="btn" data-act="sel-start" style="min-height:40px;font-size:14px">${canManage()?'Select to move or delete':'Move to a project'}</button>`:''}</div>${list.length?`<div class="list">${rows}</div>`:`<div class="empty"><h3>Nothing matches</h3><p>Try fewer letters, or just the first half of the postcode.</p></div>`}${selbar}`;
}

/* ---------- snags ---------- */
function snagRow(s,showAddr=true){
  const p=S.props.get(s.property_id)||{};const [lab,cls]=snagLabel(s);
  const cx=s.contractor_id&&S.contractors.get(s.contractor_id);
  const unsent=S.mode==='pm'&&s.contractor_id&&s.status==='open'&&(s.email_status==='pending'||s.email_status==='failed');
  const th=s.photos&&s.photos[0]?`<img class="snag-thumb" src="${src(s.photos[0])}" alt="" loading="lazy">`:`<span class="snag-thumb none">${I.cam}</span>`;
  return`<button type="button" class="row" data-act="open-snag" data-id="${s.id}">${th}<div class="main"><span class="t">${esc(s.title)}</span><span class="s">${showAddr?`<span>${esc(p.address||'')}</span>`:''}${s.location?`<span>${esc(s.location)}</span>`:''}${s.trade?`<span class="tag">${esc(s.trade)}</span>`:''}</span><span class="s"><span class="mono">${snagRef(s)}</span>${S.mode==='pm'&&cx?`<span>${esc(cx.name)}</span>`:''}<span>raised ${ago(s.raised_at)}</span>${isOverdue(s)?'<span style="color:var(--bad);font-weight:700">Overdue</span>':''}${S.mode==='pm'&&s.chase_count&&s.status==='open'?`<span>Chased ${s.chase_count}×</span>`:''}${unsent?'<span style="color:var(--warn);font-weight:700">Not emailed</span>':''}</span></div><div class="end"><span class="pill ${cls}">${lab}</span>${s.priority==='High'?'<span class="pill p-bad">High</span>':''}</div></button>`;
}
function snagsBody(){
  const all=[...S.snags.values()].sort((a,b)=>(b.raised_at||0)-(a.raised_at||0));
  const cnt={open:0,fixed:0,closed:0};all.forEach(s=>cnt[s.status||'open']++);
  const overdue=all.filter(isOverdue).length;
  const F=[['open','Open',cnt.open],['fixed','Done - check it',cnt.fixed],['overdue','Overdue',overdue],['closed','Closed',cnt.closed],['all','All',all.length]];
  const unsent=all.filter(s=>s.contractor_id&&s.status==='open'&&(s.email_status==='pending'||s.email_status==='failed')).length;
  const chips=(unsent?`<div class="email-line unsent"><span style="flex:1;min-width:0"><b>${unsent} snag email${unsent>1?'s':''} not sent.</b> ${S.emailReady?'Tap to try again.':'Email isn\'t set up on the server yet.'}</span>${S.emailReady?`<button type="button" class="btn" data-act="send-unsent">Send now</button>`:''}</div>`:'')+`<div class="chips">${F.map(([k,l,n])=>`<button type="button" class="chip-btn" data-act="snag-f" data-v="${k}" aria-pressed="${S.snagF===k}">${l}<span class="n">${n}</span></button>`).join('')}</div>`;
  if(!all.length)return chips+`<div class="empty"><h3>No snags raised</h3><p>When you spot something, tap <b>Raise a snag</b>, take a photo and say what's wrong. It takes about 30 seconds.</p></div>`;
  const q=S.snagQ.trim().toLowerCase();
  const list=all.filter(s=>(S.snagF==='all'||(S.snagF==='overdue'?isOverdue(s):(s.status||'open')===S.snagF))&&(!q||[s.title,s.location,s.trade,snagRef(s),(S.props.get(s.property_id)||{}).address,(S.props.get(s.property_id)||{}).postcode].join(' ').toLowerCase().includes(q)));
  return chips+(list.length?`<div class="list">${list.map(s=>snagRow(s)).join('')}</div>`:`<div class="empty"><h3>Nothing here</h3><p>${S.snagF==='open'?'No open snags. Good work.':'No snags match this filter.'}</p></div>`);
}

/* ---------- property ---------- */
function flagsOf(sv){let n=0;for(const sec of surveySections(sv.type,sv))for(const [id,,,,flag] of sec.qs){const a=sv.answers&&sv.answers[id];if(flag&&(a===flag||(Array.isArray(a)&&a.includes(flag))))n++}return n}
function propertyBody(){
  const p=S.props.get(S.view.id);
  if(!p)return`<div class="empty"><h3>This address has been removed</h3><button type="button" class="btn" data-act="back">Back to addresses</button></div>`;
  const st=p.status||'To survey';
  const svs=[...S.surveys.values()].filter(s=>s.property_id===p.id).sort((a,b)=>(b.updated_at||0)-(a.updated_at||0));
  const dls=delaysOf(p.id);
  const sc=[...S.scaffolds.values()].filter(x=>x.property_id===p.id).sort((a,b)=>(b.requested_at||0)-(a.requested_at||0));
  const sns=[...S.snags.values()].filter(s=>s.property_id===p.id).sort((a,b)=>((a.status==='closed')-(b.status==='closed'))||(b.raised_at||0)-(a.raised_at||0));
  return`${asbBanner(p,true)}<div class="prop-head"><h1>${esc(p.address)}</h1><div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><span class="pc">${esc(p.postcode||'')}</span>${p.ref?`<span class="meta mono">Ref ${esc(p.ref)}</span>`:''}${projectName(p)?`<span class="tag">${esc(projectName(p))}</span>`:''}</div><div style="display:flex;gap:6px;flex-wrap:wrap">${(p.works||[]).map(w=>`<span class="tag">${WORKS[w]||w}</span>`).join('')}${openDelay(p.id)?`<span class="pill p-warn">Delayed ${delaysOf(p.id).filter(d=>d.status!=='resolved').reduce((n,d)=>n+delayDays(d),0)} days</span>`:''}</div></div>`+waitingFor(p)+tabsFor(p)+(trackerOf(p)&&S.ptab==='tracker'?trackerTab(p):`
  ${statusBlock(p)}
  ${p.notes?`<div class="field"><span class="lab">Access notes</span><div class="notes-box">${esc(p.notes)}</div></div>`:''}
  <div class="panel" style="display:flex;flex-direction:column;gap:10px">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap"><b style="font-size:17px">Asbestos</b>${asbPill(p)}</div>
    ${asbStatus(p)==='Not checked'?`<p class="meta" style="margin:0">Check the asbestos survey for this address before works start.</p>`:`<dl class="kv">${p.asb_type?`<dt>Survey</dt><dd>${esc(p.asb_type)}</dd>`:''}${p.asb_ref?`<dt>Ref</dt><dd>${esc(p.asb_ref)}</dd>`:''}${p.asb_date?`<dt>Dated</dt><dd>${fmtDue(p.asb_date)}</dd>`:''}${p.asb_notes?`<dt>Where</dt><dd>${esc(p.asb_notes)}</dd>`:''}${p.asb_impact?`<dt>Our works</dt><dd>${esc(p.asb_impact)}</dd>`:''}<dt>Checked</dt><dd>${fmtDate(p.asb_checked_at)}${p.asb_checked_by?' by '+esc(p.asb_checked_by):''}</dd></dl>${(p.asb_docs||[]).length?`<div class="photos">${p.asb_docs.map(d=>docThumb(d)).join('')}</div>`:''}`}
    <button type="button" class="btn ${asbStatus(p)==='Not checked'?'primary':''}" data-act="asb-edit" style="align-self:flex-start">${asbStatus(p)==='Not checked'?'Record asbestos check':'Update asbestos check'}</button>
  </div>
  <div class="big-actions"><button type="button" class="btn primary" data-act="new-survey">${I.clip} Start survey</button><button type="button" class="btn dark" data-act="new-snag" data-pid="${p.id}">${I.cam} Raise snag</button></div>
  <div class="section-h"><h3>Surveys</h3><span class="meta">${svs.length}</span></div>
  ${svs.length?`<div class="list">${svs.map(s=>{const f=flagsOf(s);return`<button type="button" class="row" data-act="open-survey" data-id="${s.id}"><div class="main"><span class="t">${WORKS[s.type]||s.type} survey</span><span class="s">${esc(s.by_name||'')} · ${fmtDate(s.updated_at)}${f?` · <span style="color:var(--bad);font-weight:700">${f} to check</span>`:''}</span></div><span class="pill ${s.status==='submitted'?'p-ok':'p-warn'}">${s.status==='submitted'?'Submitted':'Draft'}</span><span class="chev">${I.chev}</span></button>`}).join('')}</div>`:`<p class="meta" style="margin:0">No survey yet. Tap <b>Start survey</b> when you're at the door.</p>`}
  <div class="section-h"><h3>Snags</h3><span class="meta">${sns.filter(s=>s.status!=='closed').length} open</span></div>
  ${sns.length?`<div class="list">${sns.map(s=>snagRow(s,false)).join('')}</div>`:`<p class="meta" style="margin:0">No snags at this address.</p>`}
  <div class="section-h"><h3>Scaffold</h3>${sc.length?`<span class="meta">${sc.length}</span>`:''}</div>
  ${sc.length?`<div class="list">${sc.map(scaffRow).join('')}</div>`:''}
  <div style="display:flex;gap:10px;flex-wrap:wrap"><button type="button" class="btn" data-act="new-scaffold" data-v="erect">Call off scaffold to go up</button><button type="button" class="btn" data-act="new-scaffold" data-v="strike">Call off scaffold to come down</button></div>
  <div class="section-h"><h3>Delays</h3>${dls.length?`<span class="meta">${dls.reduce((n,d)=>n+delayDays(d),0)} days lost</span>`:''}</div>
  ${dls.length?`<div class="list">${dls.map(d=>delayRow(d,false)).join('')}</div>`:''}
  <button type="button" class="btn" data-act="new-delay" style="align-self:flex-start">Log a delay</button>
  <button type="button" class="btn" data-act="edit-prop" style="align-self:flex-start">Edit address details</button>`);
}

/* ---------- works tracker ---------- */
const T_GROUP_CLS={'Not started':'p-info','In progress':'p-warn','Complete':'p-ok','Left out of totals':'p-grey'};
const trackerOf=p=>p&&p.project_id&&S.trackers[p.project_id]?S.trackers[p.project_id].config:null;
// Status label, colour and group, from the project's tracker if it has one
function statusInfo(p){
  const tr=trackerOf(p);
  if(tr){const x=tr.statuses.find(y=>y.name===p.status);return x?{label:x.name,cls:T_GROUP_CLS[x.group],group:x.group}:{label:'',cls:'',group:''}}
  const st=p.status||'To survey';return{label:st,cls:PSTATUS_CLS[st],group:st==='Complete'?'Complete':st==='In progress'?'In progress':'Not started'};
}
function statusBlock(p){
  const tr=trackerOf(p);
  if(!tr){const st=p.status||'To survey';return`<div class="field"><span class="lab">Job status</span><div class="seg">${PSTATUS.map(s=>`<button type="button" data-act="set-status" data-v="${s}" aria-pressed="${st===s}">${s}</button>`).join('')}</div></div>`}
  return`<div class="field"><label for="p-status">Status</label><select id="p-status" class="inp" data-status-for="${p.id}"><option value="">No status yet</option>${tr.statuses.map(x=>`<option ${p.status===x.name?'selected':''}>${esc(x.name)}</option>`).join('')}</select></div>`;
}
function tabsFor(p){
  if(!trackerOf(p))return'';
  return`<div class="seg" style="grid-template-columns:1fr 1fr"><button type="button" data-act="ptab" data-v="overview" aria-pressed="${S.ptab!=='tracker'}">Overview</button><button type="button" data-act="ptab" data-v="tracker" aria-pressed="${S.ptab==='tracker'}">Tracker</button></div>`;
}
const tFmt=(f,v)=>!v?'':(f.type==='date'||f.type==='date_na')&&/^\d{4}-/.test(v)?fmtDue(v):v;
function trackerGroups(tr){const g=[];tr.fields.forEach(f=>{let x=g.find(y=>y.name===f.group);if(!x)g.push(x={name:f.group,fields:[]});x.fields.push(f)});return g}
function waitingFor(p){
  const mine=S.outbox.filter(it=>(it.payload||{}).property_id===p.id||(it.payload||{}).id===p.id);
  return mine.length?`<div class="panel" style="display:flex;flex-direction:column;gap:6px;border-color:var(--warn)"><b>Waiting to send from this phone</b><div class="meta">${mine.map(it=>esc(describeWork(it))).join('<br>')}</div></div>`:'';
}
function trackerTab(p){
  const tr=trackerOf(p);const v=p.tracker||{};
  return`<p class="meta" style="margin:0">${p.tracker_updated_at?`Updated ${ago(p.tracker_updated_at)}${p.tracker_updated_by?' by '+esc(p.tracker_updated_by):''}.`:'Nothing filled in yet.'} Tap a group to see it.</p>
  <div class="panel" style="display:flex;flex-direction:column;gap:6px"><dl class="kv"><dt>Status</dt><dd>${statusInfo(p).label?`<span class="pill ${statusInfo(p).cls}">${esc(statusInfo(p).label)}</span>`:'<span class="meta">No status yet</span>'}</dd>${tr.sites.length||v._site?`<dt>Site</dt><dd>${esc(v._site||'')||'<span class="meta">Not set</span>'}</dd>`:''}<dt>UPRN</dt><dd class="mono">${esc(p.ref||'')||'<span class="meta">Not set</span>'}</dd></dl></div>
  ${trackerGroups(tr).map(g=>{const open=S.tOpen.has(g.name);const filled=g.fields.filter(f=>v[f.key]).length;
    return`<div class="panel" style="padding:0;overflow:hidden"><button type="button" data-act="tgroup" data-v="${esc(g.name)}" aria-expanded="${open}" style="all:unset;box-sizing:border-box;width:100%;display:flex;align-items:center;gap:10px;padding:16px 18px;cursor:pointer;min-height:56px"><b style="font-size:16px;flex:1">${esc(g.name)}</b><span class="meta">${filled}/${g.fields.length}</span><span style="display:inline-block;transform:rotate(${open?90:0}deg)">${I.chev}</span></button>
    ${open?`<div style="padding:0 18px 16px"><dl class="kv">${g.fields.map(f=>`<dt>${esc(f.name)}</dt><dd>${v[f.key]?esc(tFmt(f,v[f.key])):'<span class="meta">Not filled in</span>'}</dd>`).join('')}</dl></div>`:''}</div>`}).join('')}
  <button type="button" class="btn primary block" data-act="tracker-edit" style="min-height:56px">Update tracker</button>`;
}
function tControl(f,v,i){
  const id='tf'+i;const opts=f.options||[];
  if(f.type==='yn')return`<div class="opts yn">${['Yes','No'].map(x=>`<label class="opt"><input type="radio" name="${id}" value="${x}" ${v===x?'checked':''}><span>${x}</span></label>`).join('')}<label class="opt"><input type="radio" name="${id}" value="" ${!v?'checked':''}><span>Not set</span></label></div>`;
  if(f.type==='date')return`<input class="inp" type="date" name="${id}" value="${esc(/^\d/.test(v||'')?v:'')}">`;
  if(f.type==='date_na')return`<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><input class="inp" type="date" name="${id}" value="${esc(/^\d/.test(v||'')?v:'')}" style="max-width:220px" ${v==='N/A'?'disabled':''}><label class="check" style="align-items:center"><input type="checkbox" data-na="${id}" ${v==='N/A'?'checked':''}><span>N/A</span></label></div>`;
  if(f.type==='notes')return`<textarea class="inp" rows="3" name="${id}">${esc(v)}</textarea>`;
  if(f.type==='number')return`<input class="inp" type="number" inputmode="decimal" name="${id}" value="${esc(v)}">`;
  if(f.type==='pick'||f.type==='pick_add'){
    const other=f.type==='pick_add'&&v&&!opts.includes(v);
    return`<select class="inp" name="${id}" ${f.type==='pick_add'?`data-other="${id}"`:''}><option value="">Not set</option>${opts.map(x=>`<option ${v===x?'selected':''}>${esc(x)}</option>`).join('')}${f.type==='pick_add'?`<option value="__other" ${other?'selected':''}>Something else…</option>`:''}</select>${f.type==='pick_add'?`<input class="inp" name="${id}-other" placeholder="Type it here" value="${esc(other?v:'')}" ${other?'':'hidden'} style="margin-top:8px">`:''}`;
  }
  return`<input class="inp" name="${id}" value="${esc(v)}">`;
}
function trackerSheet(p){
  const tr=trackerOf(p);const v=p.tracker||{};
  openSheet({title:'Update tracker',
   body:`<p class="meta" style="margin:0"><b style="color:var(--ink)">${esc(p.address)}</b> · <span class="mono">${esc(p.postcode||'')}</span></p>
   <form id="tr-form" style="display:flex;flex-direction:column;gap:14px">
   <section class="sec"><div class="sec-h"><h3>Status</h3></div>
     <div class="field"><label for="tr-status">Status</label><select id="tr-status" class="inp"><option value="">No status yet</option>${tr.statuses.map(x=>`<option ${p.status===x.name?'selected':''}>${esc(x.name)}</option>`).join('')}</select></div>
     ${tr.sites.length?`<div class="field"><label for="tr-site">Site</label><select id="tr-site" class="inp"><option value="">Not set</option>${tr.sites.map(x=>`<option ${v._site===x?'selected':''}>${esc(x)}</option>`).join('')}${v._site&&!tr.sites.includes(v._site)?`<option selected>${esc(v._site)}</option>`:''}</select></div>`:''}
   </section>
   ${trackerGroups(tr).map(g=>`<section class="sec"><div class="sec-h"><h3>${esc(g.name)}</h3></div>${g.fields.map(f=>{const i=tr.fields.indexOf(f);return`<div class="field"><span class="lab">${esc(f.name)}</span>${tControl(f,v[f.key]||'',i)}</div>`}).join('')}</section>`).join('')}
   </form>`,
   foot:`<button type="button" class="btn primary" data-act="tr-save">Save</button>`,
   mount(sh){
     sh.querySelectorAll('[data-na]').forEach(cb=>cb.addEventListener('change',()=>{const d=sh.querySelector(`input[type=date][name="${cb.dataset.na}"]`);d.disabled=cb.checked;if(cb.checked)d.value=''}));
     sh.querySelectorAll('[data-other]').forEach(sel=>sel.addEventListener('change',()=>{const o=sh.querySelector(`[name="${sel.dataset.other}-other"]`);o.hidden=sel.value!=='__other';if(!o.hidden)o.focus()}));
   },
   acts:{'tr-save':async b=>{
     const fd=new FormData($('#tr-form'));const values={};
     tr.fields.forEach((f,i)=>{const id='tf'+i;let x;
       if(f.type==='date_na'&&$(`[data-na="${id}"]`).checked)x='N/A';
       else if(f.type==='pick_add'&&fd.get(id)==='__other')x=String(fd.get(id+'-other')||'').trim();
       else x=String(fd.get(id)??'').trim();
       values[f.key]=x});
     b.disabled=true;
     try{await api('updateTracker',{property_id:p.id,values,status:$('#tr-status').value,...($('#tr-site')?{site:$('#tr-site').value}:{})});await load();closeSheet();toast('Tracker saved')}
     catch(e){b.disabled=false;toast(e.message)}
   }}});
}
// The project's dashboard, worked out the same way as the spreadsheet's
function trackerDashboard(pid){
  const tr=(S.trackers[pid]||{}).config;if(!tr)return'';
  const props=[...S.props.values()].filter(p=>p.project_id===pid);
  const grp=p=>statusInfo(p).group;
  const fk=name=>{const f=tr.fields.find(x=>x.name.toLowerCase()===name.toLowerCase());return f&&f.key};
  const val=(p,name)=>{const k=fk(name);return k?((p.tracker||{})[k]||''):''};
  const isDate=v=>/^\d{4}-\d{2}-\d{2}$/.test(v);const today=todayISO();const in7=new Date(Date.now()+7*day).toISOString().slice(0,10);
  const live=props.filter(p=>grp(p)!=='Left out of totals');const done=live.filter(p=>grp(p)==='Complete').length;
  const active=p=>grp(p)==='Not started'||grp(p)==='In progress';
  const strikes=['Scaffold Elevation Strike','Scaffold Handrail Strike'];
  const hasScaff=!!fk('Scaffold Elevation Strike');
  const up=hasScaff&&fk('Scaffold Elevation Erection')?props.filter(p=>{const e=val(p,'Scaffold Elevation Erection'),x=val(p,'Scaffold Elevation Strike');return isDate(e)&&e<=today&&!(isDate(x)&&x<=today)}).length:'–';
  const overdue=hasScaff?props.filter(p=>active(p)&&strikes.some(n=>isDate(val(p,n))&&val(p,n)<today)).length:'–';
  const next7=hasScaff?props.filter(p=>grp(p)!=='Complete'&&grp(p)!=='Left out of totals'&&strikes.some(n=>isDate(val(p,n))&&val(p,n)>=today&&val(p,n)<=in7)).length:'–';
  const asbNo=fk('Visual Asbestos Check Against Scope')?props.filter(p=>val(p,'Visual Asbestos Check Against Scope')==='No').length:'–';
  const pct=live.length?Math.round(done/live.length*100):0;
  const table=(label,items,get)=>{const rows=items.map(it=>{const ps=live.filter(p=>get(p)===it);if(!ps.length)return'';const c=ps.filter(p=>grp(p)==='Complete').length;const od=hasScaff?ps.filter(p=>active(p)&&strikes.some(n=>isDate(val(p,n))&&val(p,n)<today)).length:'–';
    return`<tr><td>${esc(it)}</td><td class="n">${ps.length}</td><td class="n">${ps.filter(p=>grp(p)==='Not started').length}</td><td class="n">${ps.filter(p=>grp(p)==='In progress').length}</td><td class="n">${c}</td><td class="n">${Math.round(c/ps.length*100)}%</td><td class="n">${od}</td></tr>`}).join('');
    return rows?`<div class="tbl-wrap"><table><thead><tr><th>${label}</th><th class="n">Props</th><th class="n">Not started</th><th class="n">In progress</th><th class="n">Complete</th><th class="n">%</th><th class="n">Overdue strikes</th></tr></thead><tbody>${rows}</tbody></table></div>`:''};
  const contractorField=tr.fields.find(f=>f.name.toLowerCase()==='contractors');
  return`<div class="tiles"><div class="tile"><div class="v">${live.length}</div><div class="l">Total properties</div></div><div class="tile"><div class="v">${pct}%</div><div class="l">Works complete (${done})</div><div class="bar"><i style="width:${pct}%"></i></div></div><div class="tile"><div class="v">${up}</div><div class="l">Scaffolds up now</div></div><div class="tile ${overdue>0?'alert':''}"><div class="v">${overdue}</div><div class="l">Overdue strikes</div></div><div class="tile"><div class="v">${next7}</div><div class="l">Strikes due next 7 days</div></div><div class="tile ${asbNo>0?'alert':''}"><div class="v">${asbNo}</div><div class="l">Asbestos check = No</div></div></div>
  <div class="tbl-wrap"><table><thead><tr><th>Status</th><th class="n">Properties</th><th class="n">%</th></tr></thead><tbody>${tr.statuses.map(x=>{const n=props.filter(p=>p.status===x.name).length;return`<tr><td>${esc(x.name)}</td><td class="n">${n}</td><td class="n">${x.group==='Left out of totals'?'excl.':live.length?Math.round(n/live.length*100)+'%':'0%'}</td></tr>`}).join('')}<tr><td>No status set</td><td class="n">${props.filter(p=>!statusInfo(p).label).length}</td><td class="n"></td></tr></tbody></table></div>
  ${tr.sites.length?table('Site',tr.sites,p=>(p.tracker||{})._site||''):''}
  ${contractorField?table('Contractor',contractorField.options||[],p=>(p.tracker||{})[contractorField.key]||''):''}
  <button type="button" class="btn block" data-act="trk-download" data-id="${pid}">${I.dl} Download tracker (.xlsx)</button>`;
}
async function downloadTracker(pid,btn){
  const h={'content-type':'application/json'};if(S.token)h.authorization='Bearer '+S.token;
  if(btn)btn.disabled=true;
  try{
    const r=await fetch('/api/tracker-download',{method:'POST',headers:h,body:JSON.stringify({project_id:pid})});
    if(!r.ok){const j=await r.json().catch(()=>({}));throw{message:j.error||'The tracker couldn\'t be made. Try again.'}}
    const url=URL.createObjectURL(await r.blob());const a=document.createElement('a');a.href=url;a.download=`${((S.projects.get(pid)||{}).name||'Project').replace(/[\\/:*?"<>|]+/g,'')} - Works Tracker.xlsx`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);
  }catch(e){toast(e.message||'Download didn\'t work')}finally{if(btn)btn.disabled=false}
}
// PM set-up: upload the tracker template, check what was read, apply
function trackerSetupPanel(pr){
  const t=S.trackers[pr.id];
  return`<div class="section-h"><h3>Works tracker</h3></div>
  <div class="panel" style="display:flex;flex-direction:column;gap:12px">
    <div class="meta">${t?`Set up ${fmtDate(t.updated_at)}${t.updated_by?' by '+esc(t.updated_by):''}: ${t.config.fields.length} columns, ${t.config.statuses.length} statuses.`:'Not set up. The project uses the standard job statuses.'}</div>
    <div style="display:flex;gap:10px;flex-wrap:wrap">
      <a class="btn" href="${templateUrl('CB Works Tracker - Blank Template.xlsx')}" download>${I.dl} Blank template</a>
      <label class="btn primary" style="cursor:pointer">${I.up} ${t?'Upload new set-up':'Upload tracker'}<input type="file" accept=".xlsx" id="trk-upload" data-pid="${pr.id}" hidden></label>
      ${t?`<button type="button" class="btn" data-act="trk-download" data-id="${pr.id}">${I.dl} Download tracker</button>`:''}
    </div>
    ${t?`<div class="field"><label for="trk-folder">SharePoint folder for the spreadsheet</label><p class="help">In SharePoint, open the project folder, then ⋯ > Copy link and paste it here. The spreadsheet will appear there once IT has finished connecting SharePoint.</p><div class="copy-row"><input id="trk-folder" class="inp" value="${esc(t.folder||'')}" placeholder="https://chasberger.sharepoint.com/..."><button type="button" class="btn" data-act="trk-folder" data-id="${pr.id}">Save</button></div></div>
    <button type="button" class="btn danger" data-act="trk-remove" data-id="${pr.id}" style="align-self:flex-start">Stop using the tracker</button>`:''}
  </div>`;
}
async function uploadTrackerFile(file,pid){
  try{
    toast('Reading '+file.name+'…');
    const data=await toB64(file);
    const r=await api('trackerPreview',{project_id:pid,data});
    const pr=S.projects.get(pid)||{};
    if(r.problems.length){openSheet({title:'Check the tracker',body:`<div class="banner" style="background:var(--bad-soft);color:var(--bad)"><b>${r.problems.length} thing${r.problems.length>1?'s':''} to fix in the spreadsheet first</b><ul style="margin:8px 0 0;padding-left:18px">${r.problems.map(e=>`<li>${esc(e)}</li>`).join('')}</ul></div>`,foot:`<button type="button" class="btn" data-act="close-sheet">OK</button>`});return}
    const m=r.summary;
    const groups=m.groups.map(g=>`<div class="field"><span class="lab">${esc(g)} (${m.fields.filter(f=>f.group===g).length})</span><div class="notes-box" style="white-space:normal">${m.fields.filter(f=>f.group===g).map(f=>`${esc(f.name)} <span class="meta">· ${esc(f.type)}${f.options!=null?` (${f.options} options)`:''}</span>`).join('<br>')}</div></div>`).join('');
    openSheet({title:'Check the tracker',
     body:`<div><h3 style="font-size:20px">${esc(pr.name||'')}</h3><p class="meta" style="margin:4px 0 0">From "${esc(file.name)}"</p></div>
     <p style="margin:0"><b>${m.columns} columns</b> in <b>${m.groups.length} groups</b> will show on the Tracker tab of every address on this project, with <b>${m.lists} drop-down lists</b>.</p>
     ${r.changes?`<div class="field"><span class="lab">What changes</span><div class="notes-box" style="white-space:normal">${r.changes.length?r.changes.map(([k,v])=>`<b>${esc(k)}:</b> ${esc(v)}`).join('<br>'):'Nothing has changed.'}</div></div>`:''}
     <div class="field"><span class="lab">Statuses (${m.statuses.length})</span><div class="notes-box" style="white-space:normal">${m.statuses.map(x=>`${esc(x.name)} <span class="meta">· counts as ${esc(x.group)}</span>`).join('<br>')}</div></div>
     ${m.sites.length?`<div class="field"><span class="lab">Sites</span><div class="notes-box" style="white-space:normal">${m.sites.map(esc).join(', ')}</div></div>`:''}
     ${groups}
     <div class="banner">These statuses replace the standard job statuses on this project. Answers already filled in are kept.</div>`,
     foot:`<button type="button" class="btn" data-act="close-sheet">Cancel</button><button type="button" class="btn primary" data-act="trk-apply">Apply to ${esc(pr.name||'project')}</button>`,
     acts:{'trk-apply':async b=>{b.disabled=true;try{await api('trackerApply',{project_id:pid,data});await load();closeSheet();toast('Tracker set up')}catch(e){b.disabled=false;toast(e.message)}}}});
  }catch(e){toast(e.message||'Couldn\'t read that file')}
}

/* ---------- projects tab ---------- */
function projectsBody(){
  const list=projectList();
  let out='';
  if(!list.length)out=canManage()?`<div class="empty"><h3>No projects yet</h3><p>Make one project per contract. Each gets its own PIN for the site team, and its contractors get snags emailed straight to them.</p></div>`:`<div class="empty"><h3>No projects unlocked</h3><p>Ask your project manager for the project PIN.</p></div>`;
  else out=`<div class="list">${list.map(pr=>{
    const props=[...S.props.values()].filter(p=>p.project_id===pr.id);const ids=new Set(props.map(p=>p.id));
    const open=[...S.snags.values()].filter(s=>ids.has(s.property_id)&&s.status!=='closed').length;const cs=contractorsOf(pr.id);
    return`<button type="button" class="row" data-act="open-project" data-id="${pr.id}"><div class="main"><span class="t">${esc(pr.name)}</span><span class="s"><span>${props.length} address${props.length===1?'':'es'}</span><span>${cs.length} contractor${cs.length===1?'':'s'}</span>${pr.manages?`<span class="mono">PIN ${esc(pr.pin)}</span>`:''}${S.role==='admin'?`<span>${esc((S.pms.get(pr.pm_id)||{}).name||'Run by you')}</span>`:''}</span></div><div class="end">${open?`<span class="badge-snags">${open} open</span>`:''}</div><span class="chev">${I.chev}</span></button>`}).join('')}</div>`;
  if(canManage()||S.role==='staff'){
    // PMs: projects they run. Site managers: the projects their PIN is for (never the company questions).
    const mine=S.role==='staff'?list:list.filter(pr=>pr.manages);
    const qs=S.questions||{};const stamp=x=>x&&x.value?`Changed ${fmtDate(x.updated_at)}${x.updated_by?' by '+esc(x.updated_by):''}`:'';
    const rows=[...(S.role==='admin'?[['','Company questions',stamp(qs.company)||'The original questions','Used on every project that hasn\'t got its own']]:[]),
      ...mine.map(pr=>{const own=(qs.projects||{})[pr.id];return[pr.id,pr.name,own&&own.value?'Own questions · '+stamp(own):'Uses the company questions','']})];
    if(rows.length)out+=`<div class="section-h"><h3>Survey questions</h3></div>
    <p class="meta" style="margin:-8px 0 0">Change the survey questions${S.role==='admin'?' for everyone, or':''} for ${S.role==='staff'?'your project':'a project you run'}. Download the template, edit it in Excel, then upload it.</p>
    <div class="list">${rows.map(([id,t,st,h])=>`<button type="button" class="row" data-act="q-scope" data-id="${esc(id)}"><div class="main"><span class="t">${esc(t)}</span><span class="s"><span>${st}</span>${h?`<span>${esc(h)}</span>`:''}</span></div><span class="chev">${I.chev}</span></button>`).join('')}</div>`;
  }
  if(S.role==='admin'){
    const pms=[...S.pms.values()].sort((a,b)=>a.name.localeCompare(b.name));
    out+=`<div class="section-h"><h3>Project managers</h3><span class="meta">${pms.length}</span></div>
    <p class="meta" style="margin:-8px 0 0">Give each PM their own PIN. They can set up and run their own projects, and only see theirs.</p>
    ${pms.length?`<div class="list">${pms.map(m=>{const n=[...S.projects.values()].filter(p=>p.pm_id===m.id).length;return`<button type="button" class="row" data-act="open-pm" data-id="${m.id}"><div class="main"><span class="t">${esc(m.name)}</span><span class="s"><span>${esc(m.email||'')}</span><span class="mono">PIN ${esc(m.pin)}</span><span>${n} project${n===1?'':'s'}</span></span></div><span class="chev">${I.chev}</span></button>`}).join('')}</div>`:''}
    <button type="button" class="btn" data-act="new-pm" style="align-self:flex-start">${I.plus} Add a project manager</button>`;
  }
  return out+`<div class="panel" style="display:flex;flex-direction:column;gap:10px"><div><b>On this phone</b><div class="meta">${esc(S.name||'No name')}${S.email?' · '+esc(S.email):''} · ${S.role==='admin'?'Admin (all projects)':S.role==='pm'?'Project manager':'Site team'}</div></div><div style="display:flex;gap:10px;flex-wrap:wrap"><button type="button" class="btn" data-act="change-name">Change my name or email</button><button type="button" class="btn danger" data-act="sign-out">Lock this phone</button></div></div>`;
}
function genPin(){const b=new Uint32Array(1);crypto.getRandomValues(b);return String(100000+b[0]%900000)}
function projectSheet(pr){
  if(pr&&!pr.manages||!canManage())return projectInfoSheet(pr);
  pr=pr||{name:'',pm_email:S.role==='pm'&&S.me?S.me.email:'',pin:genPin(),pm_id:null};
  let rows=pr.id?contractorsOf(pr.id).map(c=>({...c})):[];
  const readRows=()=>{document.querySelectorAll('.c-row').forEach((el,i)=>{if(!rows[i])return;rows[i].name=$('.c-name',el).value.trim();rows[i].email=$('.c-email',el).value.trim();rows[i].trade=$('.c-trade',el).value})};
  const drawRows=()=>{$('#c-rows').innerHTML=rows.length?rows.map((c,i)=>`<div class="c-row">
      <div class="field"><label for="cn${i}">Contractor / company name</label><input id="cn${i}" class="inp c-name" value="${esc(c.name)}" placeholder="e.g. Smith Plumbing Ltd"></div>
      <div class="field"><label for="ce${i}">Their email</label><input id="ce${i}" class="inp c-email" type="email" inputmode="email" autocapitalize="off" value="${esc(c.email)}" placeholder="snags@smithplumbing.co.uk"></div>
      <div class="field"><label for="ct${i}">Trade</label><select id="ct${i}" class="inp c-trade"><option value="">Any</option>${TRADES.map(t=>`<option ${c.trade===t?'selected':''}>${t}</option>`).join('')}</select></div>
      ${c.token?`<div class="field"><span class="lab" style="font-size:14px">Their link (no login needed)</span><div class="copy-row"><input class="inp" readonly value="${esc(contractorLink(c))}" aria-label="Contractor link"><button type="button" class="btn" data-act="copy" data-v="${esc(contractorLink(c))}">Copy</button></div><button type="button" class="btn" data-act="c-newlink" data-id="${c.id}" style="align-self:flex-start;min-height:40px;font-size:14px">Stop old link and make a new one</button></div>`:''}
      <button type="button" class="btn danger" data-act="c-rm" data-i="${i}" style="align-self:flex-start;min-height:42px">Remove</button></div>`).join(''):'<p class="meta" style="margin:0">No contractors yet.</p>'};
  openSheet({title:pr.id?'Edit project':'New project',
   body:`<div class="field"><label for="pj-n">Project name</label><p class="help">What your team calls the contract, e.g. "Leeds K&amp;B Phase 2".</p><input id="pj-n" class="inp" value="${esc(pr.name)}"></div>
   <div class="field"><label for="pj-pin">Site team PIN</label><p class="help">Give this to your site team. It opens this project only. Change it if it gets passed around.</p><div class="copy-row"><input id="pj-pin" class="inp mono" inputmode="numeric" maxlength="6" value="${esc(pr.pin)}" style="font-size:22px;letter-spacing:.2em"><button type="button" class="btn" data-act="pj-newpin">New PIN</button></div>${pr.id?`<button type="button" class="btn" data-act="pj-share" style="align-self:flex-start">Copy message for site team</button>`:''}</div>
   ${S.role==='admin'&&S.pms.size?`<div class="field"><label for="pj-pm">Run by</label><select id="pj-pm" class="inp"><option value="">You (admin)</option>${[...S.pms.values()].sort((a,b)=>a.name.localeCompare(b.name)).map(m=>`<option value="${m.id}" ${pr.pm_id===m.id?'selected':''}>${esc(m.name)}</option>`).join('')}</select></div>`:''}
   <div class="field"><label for="pj-e">Project manager's work email</label><p class="help">Copied in on every snag email, and told when a contractor closes one out.</p><input id="pj-e" class="inp" type="email" inputmode="email" autocapitalize="off" value="${esc(pr.pm_email)}" placeholder="you@chasberger.co.uk"></div>
   <div class="section-h"><h3>Contractors</h3></div>
   <p class="meta" style="margin:-8px 0 0">Snags you assign to them get emailed with photos and a link. The link shows only their snags, with no login.</p>
   <div id="c-rows" style="display:flex;flex-direction:column;gap:10px"></div>
   <button type="button" class="btn" data-act="c-add" style="align-self:flex-start">${I.plus} Add contractor</button>
   ${pr.id?trackerSetupPanel(pr):''}
   ${pr.id?`<button type="button" class="btn danger" data-act="pj-del" style="align-self:flex-start">Delete project</button>`:''}`,
   foot:`<button type="button" class="btn primary" data-act="pj-save">Save project</button>`,
   mount(){drawRows()},
   acts:{
    'pj-newpin':()=>{$('#pj-pin').value=genPin()},
    'pj-share':b=>copyText(`Here's the Chas Berger Site App for ${$('#pj-n').value.trim()}: ${location.origin}\n\nOpen it, type your name, and enter the project PIN: ${$('#pj-pin').value.trim()}\n\nYou only need to do this once. Then add it to your home screen (iPhone: Share > Add to Home Screen. Android: menu > Add to Home screen).\n\nPlease don't pass the PIN on to anyone outside the site team.`,b),
    'c-add':()=>{readRows();rows.push({name:'',email:'',trade:''});drawRows();const el=document.querySelectorAll('.c-name');if(el.length)el[el.length-1].focus()},
    'c-rm':b=>{readRows();rows.splice(+b.dataset.i,1);drawRows()},
    'c-newlink':async b=>{try{await api('newContractorLink',{id:b.dataset.id});await load();closeSheet();projectSheet(S.projects.get(pr.id));toast('New link made. The old one no longer works.')}catch(e){toast(e.message)}},
    'pj-save':async btn=>{
      readRows();btn.disabled=true;
      try{await api('saveProject',{id:pr.id,pm_id:$('#pj-pm')?$('#pj-pm').value||null:pr.pm_id,name:$('#pj-n').value,pm_email:$('#pj-e').value,pin:$('#pj-pin').value.trim(),contractors:rows.map(c=>({id:c.id,name:c.name,email:c.email,trade:c.trade}))});await load();closeSheet();toast(pr.id?'Project saved':'Project created. Open it again to copy the contractor links.')}
      catch(e){btn.disabled=false;toast(e.message)}
    },
    'pj-del':async btn=>{if(btn.dataset.armed!=='1'){btn.dataset.armed='1';btn.textContent='Tap again to delete (addresses are kept)';setTimeout(()=>{btn.dataset.armed='';btn.textContent='Delete project'},4000);return}
      try{await api('deleteProject',{id:pr.id});await load();closeSheet();toast('Project deleted')}catch(e){toast(e.message)}}}});
}
function pmSheet(m){
  m=m||{name:'',email:'',pin:genPin()};
  openSheet({title:m.id?'Project manager':'Add a project manager',
   body:`<div class="field"><label for="pm-n">Name</label><input id="pm-n" class="inp" value="${esc(m.name)}" placeholder="e.g. Sarah Khan"></div>
   <div class="field"><label for="pm-e">Work email</label><p class="help">Filled in for them on each new project, so they get copied in on snag emails.</p><input id="pm-e" class="inp" type="email" inputmode="email" autocapitalize="off" value="${esc(m.email)}" placeholder="s.khan@chasberger.co.uk"></div>
   <div class="field"><label for="pm-pin">Their PM PIN</label><p class="help">Give them this and the app link. It lets them set up their own projects. Keep it separate from site team PINs.</p><div class="copy-row"><input id="pm-pin" class="inp mono" inputmode="numeric" maxlength="6" value="${esc(m.pin)}" style="font-size:22px;letter-spacing:.2em"><button type="button" class="btn" data-act="pm-newpin">New PIN</button></div></div>
   <div class="panel" style="font-size:15px"><b>Message to send them</b><div class="copy-row" style="flex-direction:column;margin-top:8px"><textarea id="pm-msg" class="inp" readonly rows="5"></textarea><button type="button" class="btn" data-act="pm-copy">Copy message</button></div></div>
   ${m.id?`<button type="button" class="btn danger" data-act="pm-del" style="align-self:flex-start">Remove this project manager</button>`:''}`,
   foot:`<button type="button" class="btn primary" data-act="pm-save">${m.id?'Save':'Add project manager'}</button>`,
   mount(sh){const msg=()=>{$('#pm-msg').value=`Hi ${$('#pm-n').value.trim().split(' ')[0]||''}, here's the Chas Berger Site App: ${location.origin}\n\nYour PM PIN is ${$('#pm-pin').value}. Enter it once and you can set up your own projects, site team PINs and contractors.\n\nDon't share this PIN with site teams. Each project gets its own PIN for them.`};['#pm-n','#pm-pin'].forEach(x=>$(x,sh).addEventListener('input',msg));msg()},
   acts:{
    'pm-newpin':()=>{$('#pm-pin').value=genPin();$('#pm-pin').dispatchEvent(new Event('input',{bubbles:true}))},
    'pm-copy':b=>copyText($('#pm-msg').value,b),
    'pm-save':async b=>{b.disabled=true;try{await api('savePm',{id:m.id,name:$('#pm-n').value,email:$('#pm-e').value,pin:$('#pm-pin').value.trim()});await load();closeSheet();toast(m.id?'Saved':'Project manager added. Send them the message with their PIN.')}catch(e){b.disabled=false;toast(e.message)}},
    'pm-del':async btn=>{if(btn.dataset.armed!=='1'){btn.dataset.armed='1';btn.textContent='Tap again: their PIN stops working, their projects move to you';setTimeout(()=>{btn.dataset.armed='';btn.textContent='Remove this project manager'},4000);return}
      try{await api('deletePm',{id:m.id});await load();closeSheet();toast('Removed')}catch(e){toast(e.message)}}}});
}
function projectInfoSheet(pr){
  const cs=contractorsOf(pr.id);
  openSheet({title:pr.name,body:`${S.trackers[pr.id]?`<button type="button" class="btn" data-act="trk-download" data-id="${pr.id}" style="align-self:flex-start">${I.dl} Download works tracker</button>`:''}<dl class="kv"><dt>Project manager</dt><dd>${esc(pr.pm_email||'Not set')}</dd></dl><div class="section-h"><h3>Contractors</h3></div>${cs.length?`<div class="list">${cs.map(c=>`<div class="row" style="cursor:default"><div class="main"><span class="t">${esc(c.name)}</span><span class="s"><span>${esc(c.email)}</span>${c.trade?`<span class="tag">${esc(c.trade)}</span>`:''}</span></div></div>`).join('')}</div>`:'<p class="meta">No contractors set up yet.</p>'}`});
}
function addPinSheet(){
  openSheet({title:'Add a project',body:`<p class="meta" style="margin:0">Enter the PIN for another project. You'll then see both on this phone.</p><div class="field"><label for="ap-pin">Project PIN</label><input id="ap-pin" class="inp pin-input" inputmode="numeric" pattern="[0-9]*" maxlength="12" autocomplete="one-time-code"></div>`,
   foot:`<button type="button" class="btn primary" data-act="ap-go">Add project</button>`,mount(){$('#ap-pin').focus()},
   acts:{'ap-go':async btn=>{btn.disabled=true;try{const r=await api('login',{pin:$('#ap-pin').value.trim(),current:S.token});S.token=r.token;save();await load();closeSheet();toast(r.project?r.project+' added':'Done')}catch(e){btn.disabled=false;toast(e.message)}}}});
}
function nameSheet(){
  openSheet({title:'Your details',body:`<div class="field"><label for="nm">Name shown on snags and surveys you raise</label><input id="nm" class="inp" value="${esc(S.name)}"></div><div class="field"><label for="nm-e">Work email</label><p class="help">So you can be copied into the snag and scaffold emails you send.</p><input id="nm-e" class="inp" type="email" inputmode="email" autocapitalize="off" value="${esc(S.email)}" placeholder="your.name@chasberger.co.uk"></div>`,foot:`<button type="button" class="btn primary" data-act="nm-save">Save</button>`,
   acts:{'nm-save':()=>{const v=$('#nm').value.trim();if(!v){toast('Put your name in');return}S.name=v;S.email=$('#nm-e').value.trim();save();closeSheet();renderBody();toast('Saved')}}});
}

/* ---------- reports ---------- */
// Which addresses the Progress page and its downloads cover: all projects, or the one picked
const repScope=()=>{const ids=new Set([...S.props.values()].filter(p=>S.repProj==='all'||!S.projects.has(S.repProj)||p.project_id===S.repProj).map(p=>p.id));return id=>ids.has(id)};
function reportsBody(){
  const inRep=repScope();
  const props=[...S.props.values()].filter(p=>inRep(p.id)),snags=[...S.snags.values()].filter(x=>inRep(x.property_id)),svs=[...S.surveys.values()].filter(x=>inRep(x.property_id));
  const delaysR=[...S.delays.values()].filter(x=>inRep(x.property_id)),scaffR=[...S.scaffolds.values()].filter(x=>inRep(x.property_id));
  const projs=projectList();
  const pick=projs.length>1?`<div class="chips">${[['all','All projects'],...projs.map(p=>[p.id,p.name])].map(([v,l])=>`<button type="button" class="chip-btn" data-act="rep-proj" data-v="${esc(v)}" aria-pressed="${(S.repProj==='all'||!S.projects.has(S.repProj)?'all':S.repProj)===v}">${esc(l)}</button>`).join('')}</div>`:'';
  const surveyed=props.filter(p=>p.status&&p.status!=='To survey').length;
  const complete=props.filter(p=>statusInfo(p).group==='Complete').length;
  const open=snags.filter(s=>s.status==='open').length,ready=snags.filter(s=>s.status==='fixed').length,overdue=snags.filter(isOverdue).length;
  const pct=(a,b)=>b?Math.round(a/b*100):0;
  const rows=Object.keys(WORKS).map(w=>{const ps=props.filter(p=>(p.works||[]).includes(w));if(!ps.length)return'';const ids=new Set(ps.map(p=>p.id));const sv=ps.filter(p=>p.status&&p.status!=='To survey').length;const cm=ps.filter(p=>statusInfo(p).group==='Complete').length;const os=snags.filter(s=>ids.has(s.property_id)&&s.status!=='closed').length;return`<tr><td>${WORKS[w]}</td><td class="n">${ps.length}</td><td class="n">${sv}</td><td class="n">${cm}</td><td class="n">${os}</td></tr>`}).join('');
  const flagged=svs.filter(s=>s.status==='submitted'&&flagsOf(s)>0);
  return`${pick}<div class="tiles">
   <div class="tile"><div class="v">${props.length}</div><div class="l">Addresses</div></div>
   <div class="tile"><div class="v">${pct(surveyed,props.length)}%</div><div class="l">Surveyed (${surveyed})</div><div class="bar"><i style="width:${pct(surveyed,props.length)}%"></i></div></div>
   <div class="tile"><div class="v">${pct(complete,props.length)}%</div><div class="l">Complete (${complete})</div><div class="bar"><i style="width:${pct(complete,props.length)}%"></i></div></div>
   <div class="tile ${overdue?'alert':''}"><div class="v">${open+ready}</div><div class="l">Snags not closed${overdue?` · ${overdue} overdue`:''}</div></div></div>
  ${rows?`<div class="section-h"><h3>By type of work</h3></div><div class="tbl-wrap"><table><thead><tr><th>Work</th><th class="n">Addresses</th><th class="n">Surveyed</th><th class="n">Complete</th><th class="n">Open snags</th></tr></thead><tbody>${rows}</tbody></table></div>`:''}
  ${ready?`<div class="panel" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap"><div><b>${ready} snag${ready>1?'s':''} waiting for you to check</b><div class="meta">Marked done by the contractor or trade.</div></div><button type="button" class="btn" data-act="goto-ready">Show them</button></div>`:''}
  ${flagged.length?`<div class="section-h"><h3>Surveys with things to check</h3><span class="meta">${flagged.length}</span></div><div class="list">${flagged.map(s=>{const p=S.props.get(s.property_id)||{};return`<button type="button" class="row" data-act="open-survey" data-id="${s.id}"><div class="main"><span class="t">${esc(p.address||'Unknown')}</span><span class="s">${WORKS[s.type]} · <span style="color:var(--bad);font-weight:700">${flagsOf(s)} flagged</span></span></div><span class="chev">${I.chev}</span></button>`}).join('')}</div>`:''}
  ${(()=>{const asbN=k=>props.filter(p=>asbStatus(p)===k).length;const nc=asbN('Not checked')+asbN('No survey available');return props.length?`<div class="section-h"><h3>Asbestos</h3></div><div class="tiles"><div class="tile ${nc?'alert':''}"><div class="v">${nc}</div><div class="l">Not checked / no survey</div></div><div class="tile ${asbN('Asbestos present')?'alert':''}"><div class="v">${asbN('Asbestos present')}</div><div class="l">Asbestos present</div></div><div class="tile"><div class="v">${asbN('No asbestos found')}</div><div class="l">No asbestos</div></div><div class="tile"><div class="v">${props.filter(p=>asbStatus(p)==='Asbestos present'&&p.asb_impact==='Removal needed before works').length}</div><div class="l">Need removal first</div></div></div>`:''})()}
  ${(()=>{const live=scaffR.filter(x=>x.status==='requested'||x.status==='confirmed').sort((a,b)=>String(a.strike_date).localeCompare(String(b.strike_date)));return live.length?`<div class="section-h"><h3>Scaffold call-offs</h3><span class="meta">${live.length}</span></div><div class="list">${live.map(scaffRow).join('')}</div>`:''})()}
  ${(()=>{const ds=delaysR;if(!ds.length)return'';const open=ds.filter(d=>d.status!=='resolved');const lost=ds.reduce((n,d)=>n+delayDays(d),0);
    const by=(k,list)=>list.map(v=>{const x=ds.filter(d=>(d[k]||'Not set')===v);return x.length?`<tr><td>${esc(v)}</td><td class="n">${x.length}</td><td class="n">${x.reduce((n,d)=>n+delayDays(d),0)}</td></tr>`:''}).join('');
    return`<div class="section-h"><h3>Delays</h3></div><div class="tiles"><div class="tile ${open.length?'alert':''}"><div class="v">${open.length}</div><div class="l">Ongoing delays</div></div><div class="tile"><div class="v">${lost}</div><div class="l">Days lost in total</div></div><div class="tile"><div class="v">${new Set(ds.map(d=>d.property_id)).size}</div><div class="l">Addresses delayed</div></div><div class="tile"><div class="v">${ds.filter(d=>d.cause==='Tenant'||d.cause==='Client').reduce((n,d)=>n+delayDays(d),0)}</div><div class="l">Days down to tenant or client</div></div></div>
    <div class="tbl-wrap"><table><thead><tr><th>Who's responsible</th><th class="n">Delays</th><th class="n">Days lost</th></tr></thead><tbody>${by('cause',[...DELAY_CAUSES,'Not set'])}</tbody></table></div>
    <div class="tbl-wrap"><table><thead><tr><th>Reason</th><th class="n">Delays</th><th class="n">Days lost</th></tr></thead><tbody>${by('reason',DELAY_REASONS)}</tbody></table></div>
    ${open.length?`<div class="list">${open.sort((a,b)=>String(a.started).localeCompare(String(b.started))).map(d=>delayRow(d,true)).join('')}</div>`:''}`})()}
  ${S.role==='admin'?`<div class="panel" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap"><div><b>Chase emails</b><div class="meta">Sent automatically at 7am every working day for missed snags and scaffold strikes.</div></div><button type="button" class="btn" data-act="chase-now">Send today's chases now</button></div>`:''}
  ${(()=>{const ids=Object.keys(S.trackers).filter(id=>S.projects.has(id)&&(S.repProj==='all'||!S.projects.has(S.repProj)||id===S.repProj));if(!ids.length)return'';const pid=ids.includes(S.trkProj)?S.trkProj:ids[0];
    return`<div class="section-h"><h3>Works tracker</h3></div>${ids.length>1?`<div class="chips">${ids.map(id=>`<button type="button" class="chip-btn" data-act="trk-proj" data-v="${id}" aria-pressed="${id===pid}">${esc(S.projects.get(id).name)}</button>`).join('')}</div>`:`<p class="meta" style="margin:-8px 0 0">${esc(S.projects.get(pid).name)}</p>`}${trackerDashboard(pid)}`})()}
  <div class="section-h"><h3>Download for Excel</h3></div>
  <div style="display:flex;flex-direction:column;gap:10px">
    <button type="button" class="btn block" data-act="export" data-v="snags">${I.dl} Snag register (.csv)</button>
    <button type="button" class="btn block" data-act="export" data-v="surveys">${I.dl} Survey answers (.csv)</button>
    <button type="button" class="btn block" data-act="export" data-v="props">${I.dl} Address list with status and asbestos (.csv)</button>
    <button type="button" class="btn block" data-act="export" data-v="scaffold">${I.dl} Scaffold call-offs (.csv)</button>
    <button type="button" class="btn block" data-act="export" data-v="delays">${I.dl} Delays log (.csv)</button></div>
  ${templatesPanel()}`;
}

/* ---------- templates ---------- */
const TEMPLATE_FILES=[
  ['CB Site App - Address Upload Template.xlsx','Address upload','Fill in and upload under Addresses > Add addresses.'],
  ['CB Site App - Projects and Contractors Setup.xlsx','Projects & contractors setup','Gather PINs, emails and contractors before setting up a project.'],
  ['CB Works Tracker - Blank Template.xlsx','Works tracker (blank)','Set up a project\'s own tracker columns, statuses and lists. Upload it on the project in the Projects tab.']];
const templateUrl=f=>'/templates/'+encodeURIComponent(f);
function templatesPanel(){return`<div class="section-h"><h3>Templates</h3></div><div class="list"><button type="button" class="row" data-act="q-template"><div class="main"><span class="t">Survey questions</span><span class="s"><span>The questions ${S.projects.size===1?'this project uses':'the app is using'} now.${S.role==='contractor'?'':' Change them on the Projects tab.'}</span></span></div><span class="tag">Excel</span>${I.dl.replace('<svg ','<svg width="22" height="22" ')}</button>${TEMPLATE_FILES.map(([f,t,d])=>`<a class="row" href="${templateUrl(f)}" download style="text-decoration:none;color:inherit"><div class="main"><span class="t">${esc(t)}</span><span class="s"><span>${esc(d)}</span></span></div><span class="tag">Excel</span>${I.dl.replace('<svg ','<svg width="22" height="22" ')}</a>`).join('')}</div>`}

/* ---------- survey questions upload ---------- */
const TYPE_LABELS={yn:'Yes / No / N/A',choice:'Pick one',multi:'Tick all that apply',number:'Number',text:'Free text'};
const typeFromLabel=v=>{v=String(v||'').trim().toLowerCase();for(const [k,l] of Object.entries(TYPE_LABELS))if(l.toLowerCase()===v||k===v)return k;if(/yes|y\/n/.test(v))return'yn';if(/tick|multi/.test(v))return'multi';if(/pick|choice|one/.test(v))return'choice';if(/num/.test(v))return'number';if(/text|free/.test(v))return'text';return''};
// Options are separated by semicolons; commas work too when no option needs one
const splitOpts=v=>{v=String(v||'');return v.split(/[;\n]/.test(v)?/[;\n]/:/,/).map(x=>x.trim()).filter(Boolean)};
const scopeName=pid=>pid?((S.projects.get(pid)||{}).name||'Project'):'Company questions (all projects)';
async function downloadQuestionsTemplate(btn,pid){
  const h={'content-type':'application/json'};if(S.token)h.authorization='Bearer '+S.token;if(S.name)h['x-name']=encodeURIComponent(S.name);
  if(btn)btn.disabled=true;
  try{
    const r=await fetch('/api/questions-template',{method:'POST',headers:h,body:JSON.stringify({questions:qsetFor(pid||null),works:WORKS,project_id:pid||null,scope:scopeName(pid)})});
    if(!r.ok){const j=await r.json().catch(()=>({}));throw{message:j.error||'The template couldn\'t be made. Try again.'}}
    const url=URL.createObjectURL(await r.blob());const a=document.createElement('a');a.href=url;a.download=`Survey questions - ${scopeName(pid).replace(/[\\/:*?"<>|]+/g,'')}.xlsx`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);
  }catch(e){toast(e.message||'Download didn\'t work')}finally{if(btn)btn.disabled=false}
}
// Reads an edited template and works out exactly what would change
function readQuestionsUpload(wb,X,pid){
  const q=JSON.parse(JSON.stringify(qsetFor(pid||null)));
  const errors=[],changes=[];
  const rowsOf=name=>{const n=wb.SheetNames.find(x=>x.toLowerCase()===name);return n?X.utils.sheet_to_json(wb.Sheets[n],{header:1,defval:''}):null};
  const cols=(head,map)=>Object.fromEntries(Object.entries(map).map(([k,re])=>[k,head.findIndex(h=>re.test(String(h)))]));
  const all=[];const where={};
  const addAll=(sec,label)=>sec.qs.forEach(x=>{all.push(x);where[x[0]]=`${label} > ${sec.title}`});
  addAll(q.COMMON,'All surveys');for(const [k,l] of Object.entries(q.TEMPLATES))l.forEach(sec=>addAll(sec,WORKS[k]));addAll(q.CLOSE,'All surveys');
  const byId=Object.fromEntries(all.map(x=>[x[0],x]));
  const cur=rowsOf('current questions');
  if(!cur){errors.push('This isn\'t the survey questions template (there\'s no "Current questions" tab). Download a fresh one and try again.');return{q,errors,changes}}
  const c=cols(cur[0]||[],{id:/^id/i,question:/^question/i,type:/answer type/i,opts:/answer options/i,flag:/flags red/i,help:/help/i,action:/keep|remove/i});
  if(c.id<0||c.question<0){errors.push('The ID or Question column is missing. Download a fresh template and try again.');return{q,errors,changes}}
  cur.slice(1).forEach((r,i)=>{
    const id=String(r[c.id]||'').trim();if(!id)return;
    const x=byId[id];const rowNo=i+2;
    if(!x){errors.push(`Row ${rowNo}: ID "${id}" isn't one of the app's questions. Don't change the ID column.`);return}
    if(x[6])return;
    const name=`${where[id]}: "${x[1]}"`;
    if(/remove/i.test(String(r[c.action]||''))){x[6]=1;changes.push(['Removed',name]);return}
    const label=String(r[c.question]||'').replace(/\s+/g,' ').trim();
    if(!label){errors.push(`Row ${rowNo}: the question is blank. To remove it, pick Remove instead.`);return}
    const type=c.type>=0?typeFromLabel(r[c.type]):x[2];
    if(!type){errors.push(`Row ${rowNo}: "${r[c.type]}" isn't an answer type. Use one from the drop-down.`);return}
    const opts=type==='choice'||type==='multi'?splitOpts(c.opts>=0?r[c.opts]:(x[3]||[]).join(',')):null;
    if(opts&&opts.length<2){errors.push(`Row ${rowNo} ("${label}"): needs at least 2 answer options, separated by semicolons (;).`);return}
    const flag=c.flag>=0?String(r[c.flag]||'').trim()||null:x[4];
    const allowed=type==='yn'?['Yes','No','N/A']:opts||[];
    if(flag&&!allowed.includes(flag)){errors.push(`Row ${rowNo} ("${label}"): the red-flag answer "${flag}" must be one of: ${allowed.join(', ')||'(none for this type)'}.`);return}
    const help=c.help>=0?String(r[c.help]||'').trim()||null:x[5];
    if(label!==x[1])changes.push(['Reworded',`${where[id]}: "${x[1]}" → "${label}"`]);
    if(type!==x[2])changes.push(['Answer type changed',`"${label}": ${TYPE_LABELS[x[2]]} → ${TYPE_LABELS[type]}`]);
    else if(opts&&(opts.join('|')!==(x[3]||[]).join('|')))changes.push(['Options changed',`"${label}": ${opts.join(', ')}`]);
    if((flag||'')!==(x[4]||''))changes.push(['Red flag changed',`"${label}": ${flag?'flags red on '+flag:'no longer flags red'}`]);
    if((help||'')!==(x[5]||''))changes.push(['Help text changed',`"${label}"`]);
    x[1]=label;x[2]=type;x[3]=opts;x[4]=flag;x[5]=help;
  });
  const nq=rowsOf('new questions');
  if(nq&&nq.length>1){
    const n=cols(nq[0],{survey:/^survey/i,section:/^section/i,question:/^question/i,type:/answer type/i,opts:/answer options/i,flag:/flags red/i,help:/help/i});
    const workKey=v=>{v=String(v||'').trim().toLowerCase();if(!v)return'';if(/^all/.test(v))return'all';return Object.keys(WORKS).find(k=>WORKS[k].toLowerCase()===v||k===v)||null};
    nq.slice(1).forEach((r,i)=>{
      const label=String(r[n.question]||'').replace(/\s+/g,' ').trim();if(!label)return;const rowNo=i+2;
      const wk=workKey(r[n.survey]);const st=String(r[n.section]||'').trim();
      if(!wk){errors.push(`New questions row ${rowNo} ("${label}"): pick the survey from the drop-down.`);return}
      if(!st){errors.push(`New questions row ${rowNo} ("${label}"): say which section it goes in.`);return}
      const type=typeFromLabel(r[n.type]);if(!type){errors.push(`New questions row ${rowNo} ("${label}"): pick an answer type from the drop-down.`);return}
      const opts=type==='choice'||type==='multi'?splitOpts(r[n.opts]):null;
      if(opts&&opts.length<2){errors.push(`New questions row ${rowNo} ("${label}"): needs at least 2 answer options, separated by semicolons (;).`);return}
      const flag=String(r[n.flag]||'').trim()||null;const allowed=type==='yn'?['Yes','No','N/A']:opts||[];
      if(flag&&!allowed.includes(flag)){errors.push(`New questions row ${rowNo} ("${label}"): the red-flag answer "${flag}" must be one of: ${allowed.join(', ')||'(none for this type)'}.`);return}
      let sec,label2;
      if(wk==='all'){sec=[q.COMMON,q.CLOSE].find(x=>x.title.toLowerCase()===st.toLowerCase());if(!sec){errors.push(`New questions row ${rowNo} ("${label}"): for All surveys, the section must be "${q.COMMON.title}" or "${q.CLOSE.title}".`);return}label2='All surveys'}
      else{sec=q.TEMPLATES[wk].find(x=>x.title.toLowerCase()===st.toLowerCase());if(!sec){sec={title:st,qs:[],key:'n'+rid(8)};q.TEMPLATES[wk].push(sec);changes.push(['New section',`${WORKS[wk]} > ${st}`])}label2=WORKS[wk]}
      sec.qs.push(['u'+rid(10),label,type,opts,flag,String(r[n.help]||'').trim()||null,0]);
      changes.push(['Added',`${label2} > ${sec.title}: "${label}"`]);
    });
  }
  return{q,errors,changes};
}
function questionsSheet(pid){
  const qs=S.questions||{};const cur=pid?(qs.projects||{})[pid]:qs.company;const own=cur&&cur.value;
  S.qScope=pid||null;
  openSheet({title:'Survey questions',
   body:`<div><h3 style="font-size:20px">${esc(scopeName(pid))}</h3><p class="meta" style="margin:4px 0 0">${own?`${pid?'This project has its own questions. ':''}Changed ${fmtDate(cur.updated_at)}${cur.updated_by?' by '+esc(cur.updated_by):''}.`:pid?'Uses the company questions. Upload a template to give this project its own.':'The original questions.'}</p></div>
   <div class="panel" style="display:flex;flex-direction:column;gap:12px">
     <div><b>1.</b> Download the template. It has the questions ${pid?'this project':'every project'} uses now.</div>
     <button type="button" class="btn" data-act="q-template" data-id="${esc(pid||'')}" style="align-self:flex-start">${I.dl} Download template</button>
     <div><b>2.</b> Change the questions in Excel and save it.</div>
     <div><b>3.</b> Upload it. You'll see every change before anything is saved.</div>
     <label class="btn primary" style="cursor:pointer;align-self:flex-start">${I.up} Upload edited template<input type="file" accept=".xlsx" id="q-upload" hidden></label>
   </div>
   <p class="meta" style="margin:0">Changes apply to new surveys ${pid?'on this project only':'on every project without its own questions'}. Surveys already done keep their answers and photos.</p>
   <div style="display:flex;gap:10px;flex-wrap:wrap">${cur&&cur.canUndo?`<button type="button" class="btn" data-act="q-undo">Undo last change</button>`:''}${pid&&own?`<button type="button" class="btn danger" data-act="q-reset">Go back to the company questions</button>`:''}</div>`,
   acts:{
    'q-template':b=>downloadQuestionsTemplate(b,pid),
    'q-undo':async b=>{if(b.dataset.armed!=='1'){b.dataset.armed='1';b.textContent='Tap again to put the previous questions back';return}
      try{await api('undoQuestions',{project_id:pid||null});await load();closeSheet();toast('Previous questions put back')}catch(e){toast(e.message)}},
    'q-reset':async b=>{if(b.dataset.armed!=='1'){b.dataset.armed='1';b.textContent='Tap again: new surveys use the company questions';return}
      try{await api('resetQuestions',{project_id:pid});await load();closeSheet();toast('This project now uses the company questions')}catch(e){toast(e.message)}}}});
}
async function uploadQuestions(file,pid){
  try{
    toast('Reading '+file.name+'…');const X=await loadSheetJS();
    const wb=X.read(await file.arrayBuffer(),{type:'array'});
    const {q,errors,changes}=readQuestionsUpload(wb,X,pid);
    const groups={};changes.forEach(([k,v])=>(groups[k]=groups[k]||[]).push(v));
    const order=['Reworded','Answer type changed','Options changed','Red flag changed','Help text changed','Removed','New section','Added'];
    openSheet({title:'Check the changes',
     body:`${errors.length?`<div class="banner" style="background:var(--bad-soft);color:var(--bad)"><b>${errors.length} thing${errors.length>1?'s':''} to fix in the spreadsheet first</b><ul style="margin:8px 0 0;padding-left:18px">${errors.map(e=>`<li>${esc(e)}</li>`).join('')}</ul></div>`:''}
     ${!changes.length&&!errors.length?'<div class="empty"><h3>No changes found</h3><p>The file matches the questions the app is using now.</p></div>':''}
     ${changes.length?`<p style="margin:0"><b>${changes.length} change${changes.length>1?'s':''}</b> will apply to <b>new surveys ${pid?'on '+esc(scopeName(pid)):'on every project using the company questions'}</b>. Surveys already done keep their answers and photos.</p>`:''}
     ${order.filter(k=>groups[k]).map(k=>`<div class="field"><span class="lab">${esc(k)} (${groups[k].length})</span><div class="notes-box" style="white-space:normal">${groups[k].map(esc).join('<br>')}</div></div>`).join('')}`,
     foot:`<button type="button" class="btn" data-act="close-sheet">Cancel</button><button type="button" class="btn primary" data-act="q-apply" ${errors.length||!changes.length?'disabled':''}>Apply changes</button>`,
     acts:{'q-apply':async b=>{b.disabled=true;try{await api('saveQuestions',{questions:q,project_id:pid||null});await load();closeSheet();toast('Survey questions updated')}catch(e){b.disabled=false;toast(e.message)}}}});
  }catch(e){toast('Couldn\'t read that file. Use the survey questions template, saved as .xlsx.')}
}

/* ---------- sheet ---------- */
function openSheet({title,body,foot,acts={},mount}){
  const sh=$('#sheet');
  sh.innerHTML=`<div class="sh-head"><div class="in"><button type="button" class="icon-btn" data-act="close-sheet" aria-label="Close">${I.x}</button><h2>${esc(title)}</h2></div></div><div class="sh-body"><div class="in">${body}</div></div>${foot?`<div class="sh-foot"><div class="in">${foot}</div></div>`:''}`;
  sh.hidden=false;document.body.classList.add('locked');S.sheetActs=acts;if(mount)mount(sh);
}
function closeSheet(){const sh=$('#sheet');sh.hidden=true;sh.innerHTML='';S.sheetActs={};S.photos={};document.body.classList.remove('locked')}

/* photo picker */
function photoField(key,paths=[],opts={}){S.photos[key]=paths.map(path=>({path}));S.photos[key].pdf=!!opts.pdf;return`<div class="photos" data-photos="${key}">${thumbs(key)}</div>`}
const isPdf=p=>/\.pdf$/i.test(p||'');
function docThumb(path){return isPdf(path)?`<a class="thumb" href="${src(path)}" target="_blank" rel="noopener" style="display:grid;place-items:center;font-weight:700;color:var(--red);text-decoration:none">PDF<br><span class="meta" style="font-weight:400">Open</span></a>`:`<div class="thumb"><img src="${src(path)}" alt="Document page" data-act="view-photo" data-src="${src(path)}"></div>`}
function thumbs(key){
  const l=S.photos[key]||[];
  return l.map((p,i)=>(p.pdf||isPdf(p.path))?`<div class="thumb ${p.pending?'pending':''}" style="display:grid;place-items:center;font-weight:700;color:var(--red)">PDF${p.pending?'':`<button type="button" class="thumb-x" data-act="rm-photo" data-key="${key}" data-i="${i}" aria-label="Remove file">×</button>`}</div>`:`<div class="thumb ${p.pending?'pending':''}"><img src="${p.pending?p.local:src(p.path)}" alt="Photo ${i+1}" ${p.pending?'':`data-act="view-photo" data-src="${src(p.path)}"`}>${p.pending?'':`<button type="button" class="thumb-x" data-act="rm-photo" data-key="${key}" data-i="${i}" aria-label="Remove photo">×</button>`}</div>`).join('')
   +`<label class="thumb add">${I.cam}<span>Take photo</span><input type="file" accept="image/*" capture="environment" data-photo-cam="${key}" aria-label="Take a photo with the camera"></label>`
   +`<label class="thumb add">${I.up}<span>${l.pdf?'PDF or gallery':'From gallery'}</span><input type="file" accept="${l.pdf?'image/*,application/pdf':'image/*'}" multiple data-photo-input="${key}" aria-label="Add from gallery"></label>`;
}
function refreshThumbs(key){const el=document.querySelector(`[data-photos="${key}"]`);if(el)el.innerHTML=thumbs(key)}
const photoPaths=key=>(S.photos[key]||[]).filter(p=>p.path).map(p=>p.path);
const photosBusy=()=>Object.values(S.photos).some(l=>l.some(p=>p.pending));
async function shrink(file){
  const url=URL.createObjectURL(file);
  try{
    const img=await new Promise((res,rej)=>{const i=new Image();i.onload=()=>res(i);i.onerror=rej;i.src=url});
    const s=Math.min(1,1600/Math.max(img.naturalWidth,img.naturalHeight));
    const c=document.createElement('canvas');c.width=Math.round(img.naturalWidth*s);c.height=Math.round(img.naturalHeight*s);
    c.getContext('2d').drawImage(img,0,0,c.width,c.height);
    return await new Promise(r=>c.toBlob(r,'image/jpeg',0.8));
  }finally{URL.revokeObjectURL(url)}
}
const toB64=blob=>new Promise((res,rej)=>{const f=new FileReader();f.onload=()=>res(String(f.result).split(',')[1]);f.onerror=rej;f.readAsDataURL(blob)});
document.addEventListener('change',async e=>{
  if(e.target.id==='trk-upload'){const f=e.target.files[0];const pid=e.target.dataset.pid;e.target.value='';if(f)uploadTrackerFile(f,pid);return}
  if(e.target.dataset&&e.target.dataset.statusFor){const v=e.target.value;api('updateProperty',{id:e.target.dataset.statusFor,patch:{status:v}}).then(()=>load()).then(()=>toast(v?'Status: '+v:'Status cleared')).catch(err=>toast(err.message));return}
  if(e.target.id==='q-upload'){const f=e.target.files[0];e.target.value='';if(f)uploadQuestions(f,S.qScope);return}
  const sel=e.target.closest&&e.target.closest('[data-sel]');
  if(sel){sel.checked?S.sel.add(sel.dataset.sel):S.sel.delete(sel.dataset.sel);const b=$('.selbar b');if(b)b.textContent=S.sel.size+' picked';return}
  const inp=e.target.closest&&e.target.closest('[data-photo-input],[data-photo-cam]');if(!inp)return;
  const key=inp.dataset.photoInput||inp.dataset.photoCam;const files=[...inp.files];inp.value='';
  for(const f of files){
    const pdf=f.type==='application/pdf'||/\.pdf$/i.test(f.name);
    const item={pending:true,pdf,local:pdf?'':URL.createObjectURL(f)};S.photos[key].push(item);refreshThumbs(key);
    try{
      const up=async(blob,type)=>{
        if(navigator.onLine!==false){try{return(await api('uploadPhoto',{data:await toB64(blob),type})).path}catch(err){if(!err.network)throw err}}
        return keepPhotoOffline(blob);
      };
      if(pdf){if(f.size>3*1024*1024)throw{message:'That PDF is over 3 MB. Take photos of the key pages instead.'};item.path=await up(f,'application/pdf');item.pending=false}
      else{const blob=await shrink(f);if(!blob)throw{message:'That photo couldn\'t be read'};item.path=await up(blob,'image/jpeg');item.pending=false}
    }
    catch(err){const l=S.photos[key];if(l)l.splice(l.indexOf(item),1);toast(err.message||'That photo didn\'t upload. Try again.')}
    refreshThumbs(key);
  }
});
document.addEventListener('error',e=>{if(e.target.tagName==='IMG')e.target.classList.add('broken')},true);

/* ---------- add addresses ---------- */
function splitCsv(line){const r=[];let cur='',q=false;for(let i=0;i<line.length;i++){const c=line[i];if(q){if(c==='"'){if(line[i+1]==='"'){cur+='"';i++}else q=false}else cur+=c}else if(c==='"')q=true;else if(c===','){r.push(cur);cur=''}else cur+=c}r.push(cur);return r}
function worksFrom(txt){
  const t=String(txt||'').toLowerCase();const w=[];
  if(/kitchen/.test(t))w.push('kitchen');if(/bath/.test(t))w.push('bathroom');if(/window|door/.test(t))w.push('windows');
  if(/roof/.test(t))w.push('roofing');if(/external/.test(t))w.push('external');if(/structur/.test(t))w.push('structural');
  return w;
}
function parseAddresses(text){
  const out=[];let map=null;
  for(const line of text.split(/\r?\n/)){
    if(!line.trim())continue;
    // Header row from the Excel template (or any sheet with Address + Postcode headings): read columns by name
    const raw=(line.includes('\t')?line.split('\t'):splitCsv(line)).map(c=>c.trim());
    if(!map&&raw.some(c=>/^address/i.test(c))&&raw.some(c=>/post\s*code/i.test(c))){
      const f=re=>raw.findIndex(c=>re.test(c));
      map={ref:f(/uprn|ref/i),address:f(/^address/i),postcode:f(/post\s*code/i),works:f(/work/i),notes:f(/access|note/i)};continue;
    }
    if(map){
      const g=k=>map[k]>=0?(raw[map[k]]||'').trim():'';
      const address=g('address').replace(/\s+/g,' ');if(!address)continue;
      const m=g('postcode').match(PC);
      out.push({ref:g('ref'),address,postcode:m?(m[1]+' '+m[2]).toUpperCase():g('postcode').toUpperCase(),works:worksFrom(g('works')),notes:g('notes')});continue;
    }
    let cells=raw.filter(Boolean);
    if(!cells.length)continue;
    if(!PC.test(line)&&/^(uprn|ref|address|property|house|postcode|no\.?)\b/i.test(cells[0]))continue;
    let postcode='';
    for(let i=cells.length-1;i>=0;i--){const m=cells[i].match(PC);if(m){postcode=(m[1]+' '+m[2]).toUpperCase();cells[i]=cells[i].replace(m[0],'').replace(/[,\s]+$/,'').trim();break}}
    cells=cells.filter(Boolean);
    let ref='';
    if(cells.length>1&&/^[A-Z0-9\-\/]{4,20}$/i.test(cells[0])&&/\d/.test(cells[0])&&!/^\d{1,3}[A-Z]?$/i.test(cells[0]))ref=cells.shift();
    const address=cells.join(', ').replace(/\s+/g,' ');
    if(address)out.push({ref,address,postcode,works:[],notes:''});
  }
  return out;
}
let sheetJS;
function loadSheetJS(){
  if(window.XLSX)return Promise.resolve(window.XLSX);
  return sheetJS||(sheetJS=new Promise((res,rej)=>{const sc=document.createElement('script');sc.src='https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';sc.onload=()=>res(window.XLSX);sc.onerror=()=>{sheetJS=null;rej(new Error('load'))};document.head.appendChild(sc)}));
}
function addAddressesSheet(){
  const projs=projectList();
  if(!projs.length&&S.role!=='admin'){toast('Unlock a project first');return}
  let parsed=[];
  const preview=()=>{
    const pid=$('#imp-proj').value;parsed=parseAddresses($('#imp-text').value);
    const have=new Set([...S.props.values()].filter(p=>(p.project_id||'')===pid).map(p=>normKey(p.address,p.postcode)));const seen=new Set();
    parsed.forEach(p=>{const k=normKey(p.address,p.postcode);p.dup=have.has(k)||seen.has(k);seen.add(k)});
    const fresh=parsed.filter(p=>!p.dup).length,dups=parsed.length-fresh,nopc=parsed.filter(p=>!p.postcode&&!p.dup).length;
    $('#imp-summary').innerHTML=parsed.length?`<b>${fresh} address${fresh===1?'':'es'} ready to add</b>${dups?` · ${dups} already in this project (skipped)`:''}${nopc?` · <span style="color:var(--warn)">${nopc} with no postcode</span>`:''}`:'Nothing added yet.';
    $('#imp-list').innerHTML=parsed.slice(0,300).map(p=>`<div class="${p.dup?'dup':''}"><span>${p.ref?`<span class="mono meta">${esc(p.ref)}</span> `:''}${esc(p.address)}</span><span class="mono">${esc(p.postcode||'—')}</span></div>`).join('');
    $('#imp-list').hidden=!parsed.length;
    $('#imp-go').disabled=!fresh;$('#imp-go').textContent=fresh?`Add ${fresh} address${fresh===1?'':'es'}`:'Add addresses';
  };
  openSheet({title:'Add addresses',
   body:`<div class="field"><label for="imp-proj">1. Which project?</label><select id="imp-proj" class="inp">${projs.map(pr=>`<option value="${pr.id}" ${S.scheme===pr.id?'selected':''}>${esc(pr.name)}</option>`).join('')}${S.role==='admin'?'<option value="">No project</option>':''}</select></div>
   <div class="field"><span class="lab">2. Upload the Excel template</span><p class="help">Don't have it? <a href="${templateUrl(TEMPLATE_FILES[0][0])}" download style="color:var(--red);font-weight:500">Download the address template</a></p><label class="btn" style="align-self:flex-start;cursor:pointer">${I.up} Choose Excel file<input type="file" accept=".xlsx,.xls,.csv,.txt" id="imp-file" hidden></label></div>
   <div class="field"><label for="imp-text">…or paste the list</label><p class="help">Copy straight from Excel (UPRN, address, postcode columns) or type one per line.</p>
   <textarea id="imp-text" class="inp paste" placeholder="12 Elm Grove, Leeds, LS6 2AB&#10;14 Elm Grove, Leeds, LS6 2AB" spellcheck="false"></textarea></div>
   <div class="field"><span class="lab">3. What work is planned?</span><p class="help">Tick all that apply. If your spreadsheet has a Work planned column, that's used instead for those rows.</p><div class="opts">${Object.entries(WORKS).map(([k,v])=>`<label class="opt"><input type="checkbox" name="imp-work" value="${k}"><span>${v}</span></label>`).join('')}</div></div>
   <div class="field"><span class="lab">4. Check before adding</span><p class="meta" id="imp-summary" style="margin:0">Nothing added yet.</p><div class="preview-list" id="imp-list" hidden></div></div>
   <div id="imp-prog" hidden class="field"><span class="lab" id="imp-prog-t">Adding…</span><div class="progress"><i id="imp-bar"></i></div></div>`,
   foot:`<button type="button" class="btn primary" id="imp-go" data-act="imp-go" disabled>Add addresses</button>`,
   mount(sh){
     $('#imp-text',sh).addEventListener('input',preview);$('#imp-proj',sh).addEventListener('change',preview);
     $('#imp-file',sh).addEventListener('change',async e=>{
       const f=e.target.files[0];e.target.value='';if(!f)return;
       try{
         if(/\.xlsx?$/i.test(f.name)){
           toast('Reading '+f.name+'…');const X=await loadSheetJS();
           const wb=X.read(await f.arrayBuffer(),{type:'array'});
           const name=wb.SheetNames.find(n=>/address/i.test(n))||wb.SheetNames[0];
           $('#imp-text').value=X.utils.sheet_to_csv(wb.Sheets[name],{FS:'\t',blankrows:false});
         }else $('#imp-text').value=await f.text();
         preview();
       }catch(err){toast('Couldn\'t read that file. Use the Chas Berger address template, saved as .xlsx.')}
     });
   },
   acts:{'imp-go':async btn=>{
     const todo=parsed.filter(p=>!p.dup);if(!todo.length)return;
     const works=[...document.querySelectorAll('input[name="imp-work"]:checked')].map(i=>i.value);
     const project_id=$('#imp-proj').value||null;
     btn.disabled=true;$('#imp-prog').hidden=false;let done=0,added=0;
     try{
       for(let i=0;i<todo.length;i+=400){
         const r=await api('addProperties',{project_id,works,rows:todo.slice(i,i+400).map(({ref,address,postcode,works,notes})=>({ref,address,postcode,works,notes}))});
         added+=r.added;done=Math.min(todo.length,i+400);$('#imp-bar').style.width=(done/todo.length*100)+'%';$('#imp-prog-t').textContent=`Adding ${done} of ${todo.length}…`;
       }
       await load();closeSheet();toast(`Added ${added} address${added===1?'':'es'}`);
     }catch(e){btn.disabled=false;await load();toast(`${e.message} ${done?`(${added} were added before it stopped)`:''}`)}
   }}});
}
function editPropSheet(p){
  openSheet({title:'Edit address',
   body:`<div class="field"><label for="ep-a">Address</label><input id="ep-a" class="inp" value="${esc(p.address)}"></div>
   <div class="field"><label for="ep-pc">Postcode</label><input id="ep-pc" class="inp mono" value="${esc(p.postcode)}" autocapitalize="characters"></div>
   <div class="field"><label for="ep-ref">UPRN / property ref</label><input id="ep-ref" class="inp mono" value="${esc(p.ref)}"></div>
   <div class="field"><label for="ep-s">Project</label><select id="ep-s" class="inp">${S.role==='admin'?'<option value="">No project</option>':''}${projectList().map(pr=>`<option value="${pr.id}" ${p.project_id===pr.id?'selected':''}>${esc(pr.name)}</option>`).join('')}</select></div>
   <div class="field"><span class="lab">Work planned</span><div class="opts">${Object.entries(WORKS).map(([k,v])=>`<label class="opt"><input type="checkbox" name="ep-w" value="${k}" ${(p.works||[]).includes(k)?'checked':''}><span>${v}</span></label>`).join('')}</div></div>
   <div class="field"><label for="ep-n">Access notes</label><p class="help">Best times, tenant needs, where the key safe is. Contractors on this job can see this, so no key safe codes.</p><textarea id="ep-n" class="inp">${esc(p.notes)}</textarea></div>
   <button type="button" class="btn danger" data-act="ep-del" style="align-self:flex-start">Delete this address</button>`,
   foot:`<button type="button" class="btn primary" data-act="ep-save">Save changes</button>`,
   acts:{
    'ep-save':async()=>{try{await api('updateProperty',{id:p.id,patch:{address:$('#ep-a').value,postcode:$('#ep-pc').value,ref:$('#ep-ref').value,project_id:$('#ep-s').value||null,works:[...document.querySelectorAll('input[name="ep-w"]:checked')].map(i=>i.value),notes:$('#ep-n').value}});await load();closeSheet();toast('Saved')}catch(e){toast(e.message)}},
    'ep-del':async btn=>{if(btn.dataset.armed!=='1'){btn.dataset.armed='1';btn.textContent='Tap again to delete it and its snags and surveys';setTimeout(()=>{btn.dataset.armed='';btn.textContent='Delete this address'},4000);return}
      try{await api('deleteProperty',{id:p.id});closeSheet();S.view=null;await load();render();toast('Address deleted')}catch(e){toast(e.message)}}}});
}

/* ---------- surveys ---------- */
function pickSurveyType(p){
  const mine=(p.works||[]).filter(w=>WORKS[w]);
  const order=[...mine,...Object.keys(WORKS).filter(w=>!mine.includes(w))];
  openSheet({title:'Which survey?',body:`<p class="meta" style="margin:0">${esc(p.address)}</p><div class="type-list">${order.map(w=>`<button type="button" class="btn ${mine.includes(w)?'suggest':''}" data-act="pick-type" data-v="${w}"><span>${WORKS[w]}</span>${mine.includes(w)?'<span class="pill p-bad">Planned</span>':I.chev}</button>`).join('')}</div>`,
   acts:{'pick-type':b=>{closeSheet();surveySheet(p,{type:b.dataset.v,answers:{}})}}});
}
function qControl([id,label,type,opts,flag,help],a){
  const v=a[id];const name='q_'+id;let c='';
  if(type==='yn'||type==='choice'){const o=type==='yn'?['Yes','No','N/A']:opts;c=`<div class="opts ${type==='yn'?'yn':''}" role="radiogroup" aria-label="${esc(label)}">${o.map(x=>`<label class="opt"><input type="radio" name="${name}" value="${esc(x)}" ${v===x?'checked':''} ${flag===x?'data-flag':''}><span>${esc(x)}</span></label>`).join('')}</div>`}
  else if(type==='multi')c=`<div class="opts">${opts.map(x=>`<label class="opt"><input type="checkbox" name="${name}" value="${esc(x)}" ${(v||[]).includes(x)?'checked':''}><span>${esc(x)}</span></label>`).join('')}</div>`;
  else if(type==='number')c=`<div class="num-row"><input class="inp" type="number" inputmode="decimal" name="${name}" id="${name}" value="${esc(v)}"></div>`;
  else c=`<textarea class="inp" name="${name}" id="${name}" rows="3">${esc(v)}</textarea>`;
  const lab=(type==='text'||type==='number')?`<label for="${name}">${esc(label)}</label>`:`<span class="lab">${esc(label)}</span>`;
  return`<div class="field">${lab}${help?`<p class="help">${esc(help)}</p>`:''}${c}</div>`;
}
function surveySheet(p,sv){
  const secs=surveySections(sv.type,sv,p.project_id||null);const a=sv.answers||{};const total=secs.reduce((n,s)=>n+s.qs.length,0);
  const body=`<p class="meta" style="margin:0">${esc(p.address)} · <span class="mono">${esc(p.postcode)}</span>${sv.status==='submitted'?` · Submitted ${fmtDate(sv.submitted_at)}`:''}</p>
   <p class="meta" style="margin:0">Answers in <b style="color:var(--red)">red</b> are things the PM needs to know about.</p>
   ${sv.id?`<button type="button" class="btn" data-act="sv-pdf" style="align-self:flex-start">${I.dl} Download PDF</button>`:''}
   <form id="sv-form">${secs.map((s,i)=>`<section class="sec" style="margin-bottom:14px"><div class="sec-h"><span class="num">${i+1}/${secs.length}</span><h3>${esc(s.title)}</h3></div>${s.qs.map(q=>qControl(q,a)).join('')}<div class="field"><span class="lab">Photos</span>${photoField(s.pkey,(sv.photos||{})[s.pkey]||[])}</div></section>`).join('')}</form>`;
  const collect=()=>{const fd=new FormData($('#sv-form'));const out={};for(const s of secs)for(const [id,,type] of s.qs){if(type==='multi'){const v=fd.getAll('q_'+id);if(v.length)out[id]=v}else{const v=String(fd.get('q_'+id)||'').trim();if(v)out[id]=v}}return out};
  const count=()=>{const el=$('#sv-count');if(el)el.textContent=`${Object.keys(collect()).length} of ${total} answered`};
  const saveIt=async(submit,btn)=>{
    if(photosBusy()){toast('Wait for photos to finish uploading');return}
    const photos={...(sv.photos||{})};secs.forEach(s=>{const ids=photoPaths(s.pkey);if(ids.length)photos[s.pkey]=ids;else delete photos[s.pkey]});
    btn.disabled=true;
    try{await api('saveSurvey',{id:sv.id,property_id:p.id,type:sv.type,answers:collect(),photos,submit});await load();closeSheet();toast(submit||sv.status==='submitted'?'Survey submitted':'Draft saved. Finish it later from the address page.')}
    catch(e){btn.disabled=false;toast(e.message)}
  };
  openSheet({title:`${WORKS[sv.type]} survey`,body,
   foot:`<span class="progress-txt" id="sv-count"></span>${sv.status==='submitted'?`<button type="button" class="btn primary" data-act="sv-submit">Save changes</button>`:`<button type="button" class="btn" data-act="sv-draft">Save draft</button><button type="button" class="btn primary" data-act="sv-submit">Submit</button>`}`,
   mount(sh){$('#sv-form',sh).addEventListener('change',count);$('#sv-form',sh).addEventListener('input',count);count()},
   acts:{'sv-draft':b=>saveIt(false,b),'sv-submit':b=>saveIt(true,b),'sv-pdf':b=>surveyPdf(S.surveys.get(sv.id)||sv,b)}});
}

/* ---------- snags ---------- */
function newSnagSheet(pid){
  const props=sortedProps();
  if(!props.length){toast('Add the addresses first, then raise snags against them.');return}
  const fixed=pid&&S.props.get(pid);
  openSheet({title:'Raise a snag',
   body:(fixed?`${asbBanner(fixed,true)}<p class="meta" style="margin:0"><b style="color:var(--ink)">${esc(fixed.address)}</b> · <span class="mono">${esc(fixed.postcode)}</span></p>`:`<div class="field"><label for="sn-p">Which address?</label><select id="sn-p" class="inp"><option value="">Choose an address…</option>${props.map(p=>`<option value="${p.id}">${esc(p.address)} - ${esc(p.postcode)}</option>`).join('')}</select></div>`)+`
   <div class="field"><span class="lab">1. Take photos</span>${photoField('snag')}</div>
   <div class="field"><label for="sn-t">2. What's wrong?</label><input id="sn-t" class="inp" placeholder="e.g. Worktop joint not sealed by sink" maxlength="140"></div>
   <div class="field"><label for="sn-l">3. Where?</label><input id="sn-l" class="inp" list="rooms" placeholder="e.g. Kitchen"><datalist id="rooms">${ROOMS.map(r=>`<option value="${r}">`).join('')}</datalist></div>
   <div class="field"><label for="sn-c">4. Who's fixing it?</label><select id="sn-c" class="inp"></select><p class="help" id="sn-c-help"></p></div>
   <div id="sn-mail-row" hidden style="display:flex;flex-direction:column;gap:14px"><label class="check"><input type="checkbox" id="sn-mail" checked><span><b>Email it to them now</b><br><span class="meta" id="sn-mail-to"></span></span></label>
   ${copyMeField('sn-cc','Get a copy of this email, and of their close-out when it\'s done.')}</div>
   <div class="field"><span class="lab">5. How urgent?</span><div class="opts yn">${['Low','Medium','High'].map(x=>`<label class="opt"><input type="radio" name="sn-pr" value="${x}" ${x==='Medium'?'checked':''} ${x==='High'?'data-flag':''}><span>${x}</span></label>`).join('')}</div></div>
   <div class="field"><label for="sn-d">Fix by</label><p class="help">If it's missed, the contractor is chased by email automatically, then every 5 working days until it's closed out.</p><input id="sn-d" class="inp" type="date" min="${todayISO()}"></div>
   <div class="field"><label for="sn-tr">Trade (optional)</label><select id="sn-tr" class="inp"><option value="">Not sure</option>${TRADES.map(t=>`<option>${t}</option>`).join('')}</select></div>
   <div class="field"><label for="sn-n">More detail (optional)</label><textarea id="sn-n" class="inp" rows="3"></textarea></div>`,
   foot:`<button type="button" class="btn primary" data-act="sn-save">Raise snag</button>`,
   mount(sh){
     const fill=()=>{
       const id=fixed?fixed.id:$('#sn-p').value;const p=S.props.get(id);const cs=p&&p.project_id?contractorsOf(p.project_id):[];
       $('#sn-c').innerHTML=`<option value="">Our own team</option>`+cs.map(c=>`<option value="${c.id}">${esc(c.name)}${c.trade?' ('+esc(c.trade)+')':''}</option>`).join('');
       if(cs.length===1)$('#sn-c').value=cs[0].id;
       $('#sn-c-help').textContent=!id?'Pick the address first.':!p.project_id?'This address isn\'t in a project, so there are no contractors to pick.':cs.length?'':'No contractors on this project yet.';
       mailRow();
     };
     const mailRow=()=>{const c=S.contractors.get($('#sn-c').value);$('#sn-mail-row').hidden=!c;if(c){const pr=S.projects.get(c.project_id);$('#sn-mail-to').textContent=`To ${c.email}${pr&&pr.pm_email?', copy to '+pr.pm_email:''}`;if(c.trade)$('#sn-tr').value=c.trade}};
     if(!fixed)$('#sn-p',sh).addEventListener('change',fill);
     $('#sn-c',sh).addEventListener('change',mailRow);fill();
   },
   acts:{'sn-save':async btn=>{
     const property_id=fixed?fixed.id:$('#sn-p').value;const title=$('#sn-t').value.trim();
     if(!property_id){toast('Pick the address first');return}
     if(!title){toast('Say what\'s wrong in a few words');$('#sn-t').focus();return}
     if(photosBusy()){toast('Wait for photos to finish uploading');return}
     const contractor_id=$('#sn-c').value||null;const sendEmail=!!contractor_id&&$('#sn-mail').checked;
     const ccEmail=contractor_id?copyMeValue('sn-cc'):'';if(ccEmail===null){toast('Put your work email in, or untick Copy me in');$('#sn-cc-email').focus();return}
     btn.disabled=true;btn.textContent=sendEmail?'Saving and emailing…':'Saving…';
     try{
       const r=await api('createSnag',{property_id,contractor_id,title,location:$('#sn-l').value,trade:$('#sn-tr').value,priority:(document.querySelector('input[name="sn-pr"]:checked')||{}).value,due:$('#sn-d').value,notes:$('#sn-n').value,photos:photoPaths('snag'),sendEmail,ccEmail});
       rememberEmail(ccEmail);
       await load();closeSheet();
       const c=contractor_id&&S.contractors.get(contractor_id);
       toast(!sendEmail?'Snag raised':r.snag.email_status==='sent'?`Snag raised and emailed to ${c?c.name:'the contractor'}`:'Snag saved, but the email didn\'t send. Open it to try again or copy the email.');
     }catch(e){btn.disabled=false;btn.textContent='Raise snag';toast(e.message)}
   }}});
}
function emailText(s){
  const p=S.props.get(s.property_id)||{};const c=S.contractors.get(s.contractor_id);if(!c)return'';const pr=S.projects.get(c.project_id)||{};
  const lines=[['Ref',snagRef(s)],['Project',pr.name],['Address',`${p.address}, ${p.postcode}`],['Where',s.location],['Problem',s.title],['Priority',s.priority],['Fix by',fmtDue(s.due)],['Notes',s.notes],s.reopen_reason?['Why it\'s sent back',s.reopen_reason]:null].filter(l=>l&&l[1]);
  return`Subject: Snag ${snagRef(s)} - ${p.address}, ${p.postcode} - ${s.title}\n\nHi ${c.name},\n\n${s.reopen_reason?'This snag has been checked and sent back. Please go back and sort it.':'A snag has been raised for you to close out.'}\n\n${lines.map(([k,v])=>k+': '+v).join('\n')}\n\nClose it out with a photo here (no login needed):\n${contractorLink(c)}\n\nThanks,\nChas Berger${pr.pm_email?'\n'+pr.pm_email:''}`;
}
function snagSheet(s){
  if(S.mode==='contractor')return contractorSnagSheet(s);
  const p=S.props.get(s.property_id)||{};const [lab,cls]=snagLabel(s);
  const cx=s.contractor_id&&S.contractors.get(s.contractor_id);
  const gal=ids=>ids&&ids.length?`<div class="gallery">${ids.map(id=>`<img src="${src(id)}" alt="Snag photo" data-act="view-photo" data-src="${src(id)}">`).join('')}</div>`:'<p class="meta" style="margin:0">No photos.</p>';
  const txt=cx?emailText(s):'';
  const emailHtml=!cx?'':s.email_status==='sent'?`<div class="email-line sent"><span style="flex:1;min-width:0">Emailed to <b>${esc(s.emailed_to||cx.email)}</b> ${ago(s.emailed_at)}</span><button type="button" class="btn" data-act="sn-resend">Send again</button></div>`
    :`<div class="email-line unsent"><span style="flex:1;min-width:0">${s.email_status==='none'?'Not emailed.':`<b>Email not sent.</b> ${esc(s.email_error||'')}`}</span>${S.emailReady?`<button type="button" class="btn" data-act="sn-resend">Email ${esc(cx.name)}</button>`:''}</div>
      <details><summary class="meta" style="cursor:pointer;min-height:36px">Send it from Outlook instead</summary><div class="field" style="margin-top:8px"><p class="help">Copy this, paste it into a new email to ${esc(cx.email)} and attach the photos.</p><div class="copy-row" style="flex-direction:column"><textarea class="inp" readonly rows="8" aria-label="Email text">${esc(txt)}</textarea><button type="button" class="btn" data-act="copy" data-v="${esc(txt)}">Copy email</button></div></div></details>`;
  let foot='';
  if(s.status==='open')foot=`<button type="button" class="btn primary" data-act="sn-fixed">Mark as fixed</button>`;
  else if(s.status==='fixed')foot=`<button type="button" class="btn" data-act="sn-reopen">Not right, send back</button><button type="button" class="btn primary" data-act="sn-close">Checked, sign off</button>`;
  else foot=`<button type="button" class="btn" data-act="sn-reopen">Reopen snag</button>`;
  const upd=async(op,extra,msg,btn)=>{if(photosBusy()){toast('Wait for photos to finish uploading');return}if(btn)btn.disabled=true;try{const r=await api('snagAction',{id:s.id,op,...extra});await load();closeSheet();toast(typeof msg==='function'?msg(r.snag):msg)}catch(e){if(btn)btn.disabled=false;toast(e.message)}};
  openSheet({title:snagRef(s),
   body:`<div style="display:flex;gap:8px;flex-wrap:wrap"><span class="pill ${cls}">${lab}</span>${s.priority==='High'?'<span class="pill p-bad">High priority</span>':`<span class="pill p-grey">${esc(s.priority||'Medium')} priority</span>`}${isOverdue(s)?'<span class="pill p-bad">Overdue</span>':''}</div>
   <h3 style="font-size:22px">${esc(s.title)}</h3>
   ${gal(s.photos)}
   ${emailHtml}
   <dl class="kv"><dt>Address</dt><dd>${esc(p.address||'Unknown')} <span class="mono">${esc(p.postcode||'')}</span></dd>${s.location?`<dt>Where</dt><dd>${esc(s.location)}</dd>`:''}<dt>Fixing it</dt><dd>${cx?esc(cx.name):'Our own team'}</dd>${s.trade?`<dt>Trade</dt><dd>${esc(s.trade)}</dd>`:''}${s.due?`<dt>Fix by</dt><dd>${fmtDue(s.due)}</dd>`:''}${s.chase_count?`<dt>Chased</dt><dd>${s.chase_count} time${s.chase_count>1?'s':''}, last ${fmtDue(s.last_chased)}</dd>`:''}<dt>Raised</dt><dd>${fmtDate(s.raised_at)}${s.raised_by?' by '+esc(s.raised_by):''}</dd>${s.fixed_at?`<dt>Fixed</dt><dd>${fmtDate(s.fixed_at)}${s.fixed_by?' by '+esc(s.fixed_by):''}</dd>`:''}${s.closed_at&&s.status==='closed'?`<dt>Signed off</dt><dd>${fmtDate(s.closed_at)}${s.closed_by?' by '+esc(s.closed_by):''}</dd>`:''}</dl>
   ${s.notes?`<div class="notes-box">${esc(s.notes)}</div>`:''}
   ${s.fix_photos&&s.fix_photos.length?`<div class="field"><span class="lab">After photos</span>${gal(s.fix_photos)}${s.fix_note?`<div class="notes-box">${esc(s.fix_note)}</div>`:''}</div>`:''}
   ${s.status==='open'?`<div class="field"><span class="lab">After photos</span><p class="help">${cx?`${esc(cx.name)} adds these when they close it out. You can add them yourself too.`:'Take a photo of the finished repair before marking it fixed.'}</p>${photoField('fix')}</div>`:''}
   ${s.status!=='open'?`<div class="field"><label for="ro-r">If sending back, say why${cx?` (goes to ${esc(cx.name)})`:''}</label><textarea id="ro-r" class="inp" rows="2" placeholder="e.g. Silicone still gappy behind the tap"></textarea></div>`:''}
   <div style="display:flex;gap:10px;flex-wrap:wrap"><button type="button" class="btn" data-act="sn-goprop">Go to this address</button><button type="button" class="btn danger" data-act="sn-del">Delete snag</button></div>`,
   foot,
   acts:{
    'sn-fixed':b=>upd('fixed',{photos:photoPaths('fix')},'Marked as fixed',b),
    'sn-close':b=>upd('close',{},'Signed off',b),
    'sn-reopen':b=>{const reason=($('#ro-r')&&$('#ro-r').value.trim())||'';if(cx&&!reason){toast('Say why, so the contractor knows what to sort');$('#ro-r').focus();return}
      upd('reopen',{reason},sn=>cx?(sn.email_status==='sent'?'Sent back to '+cx.name:'Reopened, but the email didn\'t send. Open it to copy the email.'):'Snag reopened',b)},
    'sn-resend':async b=>{b.disabled=true;b.textContent='Sending…';try{const r=await api('resendEmail',{id:s.id});await load();closeSheet();toast(r.snag.email_status==='sent'?'Emailed to '+cx.name:'The email didn\'t send. Use "Send it from Outlook instead".')}catch(e){b.disabled=false;toast(e.message)}},
    'sn-goprop':()=>{closeSheet();if(p.id){S.view={name:'property',id:p.id};render()}},
    'sn-del':async btn=>{if(btn.dataset.armed!=='1'){btn.dataset.armed='1';btn.textContent='Tap again to delete for good';setTimeout(()=>{btn.dataset.armed='';btn.textContent='Delete snag'},4000);return}
      try{await api('deleteSnag',{id:s.id});await load();closeSheet();toast('Snag deleted')}catch(e){toast(e.message)}}}});
}

/* ---------- asbestos sheet ---------- */
function asbSheet(p){
  const st=asbStatus(p)==='Not checked'?'':asbStatus(p);
  openSheet({title:'Asbestos check',
   body:`<p class="meta" style="margin:0">${esc(p.address)} · <span class="mono">${esc(p.postcode)}</span></p>
   <div class="field"><span class="lab">1. What does the asbestos survey say?</span><div class="opts">${ASB_STATUS.map(x=>`<label class="opt"><input type="radio" name="asb-s" value="${esc(x)}" ${st===x?'checked':''} ${x==='Asbestos present'?'data-flag':''}><span>${esc(x)}</span></label>`).join('')}</div></div>
   <div id="asb-present" class="field" ${st==='Asbestos present'?'':'hidden'}>
     <label for="asb-n">2. Where is it and what is it?</label><p class="help">e.g. "Artex ceiling in kitchen. Floor tiles under lino in bathroom."</p><textarea id="asb-n" class="inp" rows="3">${esc(p.asb_notes)}</textarea>
     <span class="lab" style="margin-top:10px">3. Does it affect our works?</span><div class="opts">${ASB_IMPACT.map(x=>`<label class="opt"><input type="radio" name="asb-i" value="${esc(x)}" ${p.asb_impact===x?'checked':''} ${x==='Removal needed before works'?'data-flag':''}><span>${esc(x)}</span></label>`).join('')}</div>
   </div>
   <div class="field"><label for="asb-t">Survey type</label><select id="asb-t" class="inp"><option value="">Not known</option>${ASB_TYPES.map(x=>`<option ${p.asb_type===x?'selected':''}>${esc(x)}</option>`).join('')}</select></div>
   <div class="field"><label for="asb-r">Survey reference / company</label><input id="asb-r" class="inp" value="${esc(p.asb_ref)}" placeholder="e.g. ACM-2291 / North Surveys Ltd"></div>
   <div class="field"><label for="asb-d">Survey date</label><input id="asb-d" class="inp" type="date" value="${esc(p.asb_date)}"></div>
   <div class="field"><span class="lab">Copy of the survey</span><p class="help">The PDF report (up to 3 MB), or photos of the key pages.</p>${photoField('asb',p.asb_docs||[],{pdf:true})}</div>`,
   foot:`<button type="button" class="btn primary" data-act="asb-save">Save asbestos check</button>`,
   mount(sh){sh.querySelectorAll('input[name="asb-s"]').forEach(r=>r.addEventListener('change',()=>{$('#asb-present').hidden=r.value!=='Asbestos present'||!r.checked}))},
   acts:{'asb-save':async b=>{
     const status=(document.querySelector('input[name="asb-s"]:checked')||{}).value;
     if(!status){toast('Pick what the asbestos survey says');return}
     if(photosBusy()){toast('Wait for files to finish uploading');return}
     b.disabled=true;
     try{await api('saveAsbestos',{id:p.id,status,notes:$('#asb-n').value,impact:(document.querySelector('input[name="asb-i"]:checked')||{}).value||'',type:$('#asb-t').value,ref:$('#asb-r').value,date:$('#asb-d').value,docs:photoPaths('asb')});await load();closeSheet();toast('Asbestos check saved')}
     catch(e){b.disabled=false;toast(e.message)}
   }}});
}

/* ---------- scaffold call-offs: erect and strike ---------- */
const scaffRef=x=>'SC-'+String(x.ref_no||0).padStart(4,'0');
const openScaffold=pid=>[...S.scaffolds.values()].some(x=>x.property_id===pid&&(x.status==='requested'||x.status==='confirmed'));
// The words for each kind of call-off
const SK={
  strike:{title:'Strike scaffold',on:'Strike on or by',checks:()=>SCAFF_CHECKS,done:'Struck',doneBtn:'Mark as struck',pmDone:"It's struck",doneHead:"When it's down",donePhoto:'Photo showing the scaffold has gone',when:'When will you strike it?',cancel:'Leave the scaffold up.',cc:'the scaffolder\'s date confirmation and "struck" notice'},
  erect:{title:'Erect scaffold',on:'Erect on or by',checks:()=>ERECT_CHECKS,done:'Up',doneBtn:'Mark as up',pmDone:"It's up",doneHead:"When it's up",donePhoto:'Photo of the scaffold up',when:'When will you put it up?',cancel:"Don't put the scaffold up.",cc:'the scaffolder\'s date confirmation, "up" notice and handover certificate'}};
const kindOf=x=>x.kind==='erect'?'erect':'strike';
const scaffLabel=x=>x.status==='struck'?[SK[kindOf(x)].done,'p-ok']:(SCAFF[x.status]||SCAFF.requested);
function scaffRow(x){
  const p=S.props.get(x.property_id)||{};const c=S.contractors.get(x.contractor_id);const [lab,cls]=scaffLabel(x);const k=SK[kindOf(x)];
  const when=x.status==='confirmed'&&x.confirmed_date?x.confirmed_date:x.strike_date;
  return`<button type="button" class="row" data-act="open-scaffold" data-id="${x.id}"><div class="main"><span class="t">${k.title}${S.mode==='contractor'||!S.view?' · '+esc(p.address||''):''}</span><span class="s"><span class="mono">${scaffRef(x)}</span><span>${x.status==='struck'?k.done+' '+fmtDate(x.struck_at):'By '+fmtDue(when)}</span>${(x.status==='requested'||x.status==='confirmed')&&when<todayISO()?'<span style="color:var(--bad);font-weight:700">Overdue</span>':''}${S.mode==='pm'&&x.chase_count?`<span>Chased ${x.chase_count}×</span>`:''}${S.mode==='pm'&&c?`<span>${esc(c.name)}</span>`:''}${S.mode==='pm'&&x.email_status==='failed'?'<span style="color:var(--warn);font-weight:700">Not emailed</span>':''}</span></div><div class="end"><span class="pill ${cls}">${lab}</span></div></button>`;
}
function newScaffoldSheet(p,kind){
  const k=SK[kind]||SK.strike;const CHECKS=k.checks();
  const cs=p.project_id?contractorsOf(p.project_id):[];
  const scaffs=cs.filter(c=>c.trade==='Scaffolder');const list=scaffs.length?scaffs:cs;
  if(!list.length){toast('Add the scaffolder to this project first (Projects tab, trade: Scaffolder)');return}
  const tomorrow=new Date(Date.now()+day).toISOString().slice(0,10);
  openSheet({title:kind==='erect'?'Call off scaffold to go up':'Call off scaffold to come down',
   body:`${asbBanner(p,true)}<p class="meta" style="margin:0"><b style="color:var(--ink)">${esc(p.address)}</b> · <span class="mono">${esc(p.postcode)}</span></p>
   <div class="field"><label for="sf-c">1. Scaffolder</label><select id="sf-c" class="inp">${list.map(c=>`<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>${scaffs.length?'':'<p class="help">No contractor on this project has the trade "Scaffolder", so everyone is listed.</p>'}</div>
   <div class="field"><label for="sf-d">2. ${k.on}</label><input id="sf-d" class="inp" type="date" min="${todayISO()}" value="${tomorrow}"></div>
   <div class="field"><span class="lab">3. Before calling it off, check</span><div style="display:flex;flex-direction:column;gap:10px">${CHECKS.map(x=>`<label class="check"><input type="checkbox" name="sf-k" value="${esc(x)}"><span>${esc(x)}</span></label>`).join('')}</div></div>
   <div class="field"><label for="sf-n">Notes for the scaffolder (optional)</label><textarea id="sf-n" class="inp" rows="3" placeholder="${kind==='erect'?'e.g. Front and back, 1 lift plus handrail. Access via rear lane.':'e.g. Access via rear lane. Tenant\'s car on the drive after 5pm.'}"></textarea></div>
   <div class="field"><span class="lab">Photos (optional)</span>${photoField('sf')}</div>
   <label class="check"><input type="checkbox" id="sf-mail" checked><span><b>Email the scaffolder now</b><br><span class="meta" id="sf-to"></span></span></label>
   ${copyMeField('sf-cc','Get a copy of the call-off, and of '+k.cc+'.')}`,
   foot:`<button type="button" class="btn primary" data-act="sf-save">Call off scaffold</button>`,
   mount(sh){const to=()=>{const c=S.contractors.get($('#sf-c').value);const pr=S.projects.get(p.project_id)||{};$('#sf-to').textContent=c?`To ${c.email}${pr.pm_email?', copy to '+pr.pm_email:''}`:''};$('#sf-c',sh).addEventListener('change',to);to()},
   acts:{'sf-save':async b=>{
     const checks=[...document.querySelectorAll('input[name="sf-k"]:checked')].map(i=>i.value);
     if(checks.length<CHECKS.length&&b.dataset.armed!=='1'){b.dataset.armed='1';b.textContent=`${CHECKS.length-checks.length} check${CHECKS.length-checks.length>1?'s':''} not ticked. Tap again to call off anyway`;return}
     if(photosBusy()){toast('Wait for photos to finish uploading');return}
     const ccEmail=copyMeValue('sf-cc');if(ccEmail===null){toast('Put your work email in, or untick Copy me in');$('#sf-cc-email').focus();return}
     const sendEmail=$('#sf-mail').checked;b.disabled=true;b.textContent=sendEmail?'Sending…':'Saving…';
     try{const r=await api('createScaffold',{kind,property_id:p.id,contractor_id:$('#sf-c').value,strike_date:$('#sf-d').value,checks,notes:$('#sf-n').value,photos:photoPaths('sf'),sendEmail,ccEmail});rememberEmail(ccEmail);await load();closeSheet();toast(!sendEmail?'Call-off saved':r.scaffold.email_status==='sent'?'Scaffold called off and emailed':'Saved, but the email didn\'t send. Open it to try again.')}
     catch(e){b.disabled=false;b.textContent='Call off scaffold';toast(e.message)}
   }}});
}
function scaffoldSheet(x){
  const p=S.props.get(x.property_id)||{};const c=S.contractors.get(x.contractor_id);const [lab,cls]=scaffLabel(x);const kind=kindOf(x);const k=SK[kind];
  const gal=ids=>ids&&ids.length?`<div class="gallery">${ids.map(id=>`<img src="${src(id)}" alt="Scaffold photo" data-act="view-photo" data-src="${src(id)}">`).join('')}</div>`:'';
  const certs=(x.cert_docs||[]).length?`<div class="field"><span class="lab">Handover certificate</span><div class="photos">${x.cert_docs.map(docThumb).join('')}</div></div>`:'';
  const live=x.status==='requested'||x.status==='confirmed';
  if(S.mode==='contractor'){
    openSheet({title:scaffRef(x),
     body:`<span class="pill ${cls}" style="align-self:flex-start">${lab}</span>${asbBanner(p)}
     <h3 style="font-size:22px">${k.title}</h3>
     <dl class="kv"><dt>Address</dt><dd>${esc(p.address||'')} <span class="mono">${esc(p.postcode||'')}</span></dd><dt>${kind==='erect'?'Erect on':'Strike on'}</dt><dd>${fmtDue(x.strike_date)}</dd>${x.confirmed_date?`<dt>You confirmed</dt><dd>${fmtDue(x.confirmed_date)}</dd>`:''}${x.requested_by?`<dt>Requested by</dt><dd>${esc(x.requested_by)}</dd>`:''}</dl>
     ${x.notes?`<div class="notes-box">${esc(x.notes)}</div>`:''}${gal(x.photos)}
     ${p.notes?`<div class="field"><span class="lab">Access notes</span><div class="notes-box">${esc(p.notes)}</div></div>`:''}
     ${x.status==='cancelled'?`<div class="banner"><b>Cancelled.</b> ${k.cancel}</div>`:''}
     ${x.status==='struck'?`<div class="field"><span class="lab">Your photos</span>${gal(x.struck_photos)}</div>${certs}`:''}
     ${x.status==='requested'?`<div class="section-h"><h3>Confirm your date</h3></div><div class="field"><label for="cf-d">${k.when}</label><input id="cf-d" class="inp" type="date" min="${todayISO()}" value="${esc(x.strike_date)}"></div><div class="field"><label for="cf-n">Note (optional)</label><textarea id="cf-n" class="inp" rows="2" placeholder="e.g. Crew there 8am"></textarea></div>`:''}
     ${live?`<div class="section-h"><h3>${k.doneHead}</h3></div><div class="field"><span class="lab">${k.donePhoto}</span>${photoField('struck')}</div>${kind==='erect'?`<div class="field"><span class="lab">Handover certificate</span><p class="help">A PDF, or a photo of the signed certificate.</p>${photoField('cert',[],{pdf:true})}</div>`:''}`:''}`,
     foot:x.status==='requested'?`<button type="button" class="btn" data-act="cf-ok">Confirm date</button><button type="button" class="btn primary" data-act="cf-struck">${k.doneBtn}</button>`:x.status==='confirmed'?`<button type="button" class="btn primary" data-act="cf-struck">${k.doneBtn}</button>`:`<button type="button" class="btn" data-act="close-sheet">Done</button>`,
     acts:{
      'cf-ok':async b=>{b.disabled=true;try{await api('scaffoldReply',{id:x.id,op:'confirm',date:$('#cf-d').value,note:$('#cf-n').value});await load();closeSheet();toast('Date confirmed. The PM has been told.')}catch(e){b.disabled=false;toast(e.message)}},
      'cf-struck':async b=>{if(photosBusy()){toast('Wait for photos to finish uploading');return}const ph=photoPaths('struck');if(!ph.length){toast(kind==='erect'?'Add a photo of the scaffold up':'Add a photo showing the scaffold has gone');return}
        const certs=kind==='erect'?photoPaths('cert'):[];
        if(kind==='erect'&&!certs.length&&b.dataset.armed!=='1'){b.dataset.armed='1';b.textContent='No handover certificate. Tap again to send without';return}
        b.disabled=true;try{await api('scaffoldReply',{id:x.id,op:'struck',photos:ph,certs,note:$('#cf-n')?$('#cf-n').value:''});await load();closeSheet();toast(kind==='erect'?'Marked as up. The PM has been told.':'Marked as struck. The PM has been told.')}catch(e){b.disabled=false;toast(e.message)}}}});
    return;
  }
  openSheet({title:scaffRef(x),
   body:`<span class="pill ${cls}" style="align-self:flex-start">${lab}</span>
   <h3 style="font-size:22px">${k.title}</h3>
   ${x.email_status==='sent'?`<div class="email-line sent"><span style="flex:1;min-width:0">Emailed to <b>${esc(x.emailed_to)}</b> ${ago(x.emailed_at)}</span></div>`:x.email_status==='none'?'':`<div class="email-line unsent"><span style="flex:1;min-width:0"><b>Email not sent.</b> ${esc(x.email_error||'')}</span>${S.emailReady?`<button type="button" class="btn" data-act="sf-resend">Send again</button>`:''}</div>`}
   <dl class="kv"><dt>Address</dt><dd>${esc(p.address||'')} <span class="mono">${esc(p.postcode||'')}</span></dd><dt>Scaffolder</dt><dd>${c?esc(c.name):'Removed'}</dd><dt>You asked for</dt><dd>${fmtDue(x.strike_date)}</dd>${x.confirmed_date?`<dt>They confirmed</dt><dd>${fmtDue(x.confirmed_date)}</dd>`:''}${x.struck_at?`<dt>${k.done}</dt><dd>${fmtDate(x.struck_at)}${x.struck_by?' by '+esc(x.struck_by):''}</dd>`:''}<dt>Called off</dt><dd>${fmtDate(x.requested_at)}${x.requested_by?' by '+esc(x.requested_by):''}</dd>${x.chase_count?`<dt>Chased</dt><dd>${x.chase_count} time${x.chase_count>1?'s':''}, last ${fmtDue(x.last_chased)}</dd>`:''}</dl>
   ${(x.checks||[]).length?`<div class="field"><span class="lab">Checked before call-off</span><div class="notes-box">${x.checks.map(esc).join('<br>')}</div></div>`:''}
   ${x.notes?`<div class="notes-box">${esc(x.notes)}</div>`:''}
   ${x.scaff_note?`<div class="field"><span class="lab">Scaffolder's note</span><div class="notes-box">${esc(x.scaff_note)}</div></div>`:''}
   ${gal(x.struck_photos)}${certs}${kind==='erect'&&x.status==='struck'&&!(x.cert_docs||[]).length?'<div class="banner">No handover certificate sent. Get one before the scaffold is used.</div>':''}`,
   foot:live?`<button type="button" class="btn danger" data-act="sf-cancel">Cancel call-off</button><button type="button" class="btn primary" data-act="sf-struck">${k.pmDone}</button>`:`<button type="button" class="btn" data-act="close-sheet">Done</button>`,
   acts:{
    'sf-resend':async b=>{b.disabled=true;try{const r=await api('scaffoldAction',{id:x.id,op:'resend'});await load();closeSheet();toast(r.scaffold.email_status==='sent'?'Emailed':'The email didn\'t send')}catch(e){b.disabled=false;toast(e.message)}},
    'sf-struck':async b=>{b.disabled=true;try{await api('scaffoldAction',{id:x.id,op:'struck'});await load();closeSheet();toast(kind==='erect'?'Marked as up':'Marked as struck')}catch(e){b.disabled=false;toast(e.message)}},
    'sf-cancel':async b=>{if(b.dataset.armed!=='1'){b.dataset.armed='1';b.textContent=kind==='erect'?'Tap again: the scaffolder is told not to put it up':'Tap again: the scaffolder is emailed to leave it up';return}b.disabled=true;try{await api('scaffoldAction',{id:x.id,op:'cancel'});await load();closeSheet();toast('Call-off cancelled and scaffolder told')}catch(e){b.disabled=false;toast(e.message)}}}});
}

/* ---------- contractor view ---------- */
function contractorBody(){
  const all=[...S.snags.values()].sort((a,b)=>((b.priority==='High')-(a.priority==='High'))||(a.raised_at||0)-(b.raised_at||0));
  const cnt={open:0,fixed:0,closed:0};all.forEach(s=>cnt[s.status||'open']++);
  const list=all.filter(s=>(s.status||'open')===S.cF);
  const scs=[...S.scaffolds.values()].sort((a,b)=>((a.status==='struck'||a.status==='cancelled')-(b.status==='struck'||b.status==='cancelled'))||String(a.strike_date).localeCompare(String(b.strike_date)));
  const F=[['open','To do',cnt.open],['fixed','Done',cnt.fixed],['closed','Signed off',cnt.closed]];
  const scOnly=!all.length&&scs.length;
  const snagPart=scOnly?'':`<div class="tiles" style="grid-template-columns:repeat(3,1fr)"><div class="tile ${cnt.open?'alert':''}"><div class="v">${cnt.open}</div><div class="l">To do</div></div><div class="tile"><div class="v">${cnt.fixed}</div><div class="l">Awaiting check</div></div><div class="tile"><div class="v">${cnt.closed}</div><div class="l">Signed off</div></div></div>
  <div class="chips">${F.map(([k,l,n])=>`<button type="button" class="chip-btn" data-act="c-f" data-v="${k}" aria-pressed="${S.cF===k}">${l}<span class="n">${n}</span></button>`).join('')}</div>
  ${list.length?`<div class="list">${list.map(s=>snagRow(s)).join('')}</div>`:`<div class="empty"><h3>${S.cF==='open'?'Nothing to do':'Nothing here yet'}</h3><p>${S.cF==='open'?'You\'ve no open snags. New ones will show here and land in your email.':'Snags you close out show here.'}</p></div>`}`;
  return`<div><h1 class="page-title">${scOnly?'Your scaffold jobs':scs.length?'Your jobs':'Your snags'}</h1><p class="lead">${esc(S.me?S.me.name:'')}${S.projects.size?' · '+esc([...S.projects.values()][0].name):''}</p></div>
  ${snagPart}
  ${scs.length?`<div class="section-h"><h3>Scaffold call-offs</h3><span class="meta">${scs.filter(x=>x.status==='requested'||x.status==='confirmed').length} to do</span></div><div class="list">${scs.map(scaffRow).join('')}</div>`:''}
  <p class="meta" style="margin:0">${scOnly?'Tap a job to confirm your date, then mark it up or struck with a photo when it\'s done.':'To close out a snag: tap it, take a photo of the finished repair, then tap <b>Close out snag</b>.'} Bookmark this page to come back to it.</p>`;
}
function contractorSnagSheet(s){
  const p=S.props.get(s.property_id)||{};const [lab,cls]=snagLabel(s);
  const gal=ids=>ids&&ids.length?`<div class="gallery">${ids.map(id=>`<img src="${src(id)}" alt="Snag photo" data-act="view-photo" data-src="${src(id)}">`).join('')}</div>`:'<p class="meta" style="margin:0">No photos.</p>';
  openSheet({title:snagRef(s),
   body:`<div style="display:flex;gap:8px;flex-wrap:wrap"><span class="pill ${cls}">${lab}</span>${s.priority==='High'?'<span class="pill p-bad">High priority</span>':''}${isOverdue(s)?'<span class="pill p-bad">Overdue</span>':''}</div>
   ${asbBanner(p)}
   ${s.reopen_reason&&s.status==='open'?`<div class="banner"><b>Sent back:</b> ${esc(s.reopen_reason)}</div>`:''}
   ${s.status==='open'&&isOverdue(s)?`<div class="banner" style="background:var(--bad-soft);color:var(--bad)"><b>Overdue.</b> This was due by ${fmtDue(s.due)}. Please close it out as soon as you can.</div>`:''}
   <h3 style="font-size:22px">${esc(s.title)}</h3>
   ${gal(s.photos)}
   <dl class="kv"><dt>Address</dt><dd>${esc(p.address||'')} <span class="mono">${esc(p.postcode||'')}</span></dd>${s.location?`<dt>Where</dt><dd>${esc(s.location)}</dd>`:''}${s.due?`<dt>Fix by</dt><dd>${fmtDue(s.due)}</dd>`:''}<dt>Raised</dt><dd>${fmtDate(s.raised_at)}</dd></dl>
   ${s.notes?`<div class="notes-box">${esc(s.notes)}</div>`:''}
   ${p.notes?`<div class="field"><span class="lab">Access notes</span><div class="notes-box">${esc(p.notes)}</div></div>`:''}
   ${s.fix_photos&&s.fix_photos.length?`<div class="field"><span class="lab">Close-out photos</span>${gal(s.fix_photos)}</div>`:''}
   ${s.status==='open'?`<div class="section-h"><h3>Close out</h3></div>
   <div class="field"><span class="lab">1. Photo of the finished repair</span><p class="help">At least one photo is needed.</p>${photoField('fix')}</div>
   <div class="field"><label for="fx-n">2. What did you do? (optional)</label><textarea id="fx-n" class="inp" rows="3" placeholder="e.g. Resealed worktop joint with clear silicone"></textarea></div>`:''}`,
   foot:s.status==='open'?`<button type="button" class="btn primary" data-act="fx-save">Close out snag</button>`:`<button type="button" class="btn" data-act="close-sheet">Done</button>`,
   acts:{'fx-save':async btn=>{
     if(photosBusy()){toast('Wait for photos to finish uploading');return}
     const photos=photoPaths('fix');if(!photos.length){toast('Add a photo of the finished repair first');return}
     btn.disabled=true;
     try{await api('closeOut',{id:s.id,photos,note:$('#fx-n').value});await load();closeSheet();toast('Closed out. The project manager will check it.')}catch(e){btn.disabled=false;toast(e.message)}
   }}});
}

/* ---------- exports ---------- */
function csv(rows){return rows.map(r=>r.map(v=>{v=v==null?'':String(v);if(/^[=+\-@\t\r]/.test(v))v="'"+v;return/[",\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v}).join(',')).join('\r\n')}
function exportCsv(kind){
  const P=id=>S.props.get(id)||{};let rows,name;const inRep=repScope();
  const d=todayISO()+(S.repProj!=='all'&&S.projects.has(S.repProj)?'-'+S.projects.get(S.repProj).name.replace(/[^\w-]+/g,'-'):'');
  if(kind==='snags'){name=`snag-register-${d}.csv`;rows=[['Ref','Address','Postcode','Project','Snag','Where','Contractor','Trade','Priority','Status','Raised','Raised by','Fix by','Fixed','Signed off','Overdue','Notes','Photos']];
    [...S.snags.values()].filter(x=>inRep(x.property_id)).sort((a,b)=>a.ref_no-b.ref_no).forEach(s=>{const p=P(s.property_id);const c=S.contractors.get(s.contractor_id);rows.push([snagRef(s),p.address,p.postcode,projectName(p),s.title,s.location,c?c.name:'Own team',s.trade,s.priority,(SNAG[s.status]||SNAG.open)[0],fmtDate(s.raised_at),s.raised_by,fmtDue(s.due),fmtDate(s.fixed_at),s.status==='closed'?fmtDate(s.closed_at):'',isOverdue(s)?'Yes':'',s.notes,(s.photos||[]).length])})}
  else if(kind==='surveys'){name=`survey-answers-${d}.csv`;rows=[['Address','Postcode','Project','Survey','Status','Date','Surveyor','Section','Question','Answer','Flag']];
    [...S.surveys.values()].filter(x=>inRep(x.property_id)).forEach(sv=>{const p=P(sv.property_id);surveySections(sv.type,sv).forEach(sec=>sec.qs.forEach(([id,label,,,flag])=>{const a=sv.answers&&sv.answers[id];if(a==null)return;rows.push([p.address,p.postcode,projectName(p),WORKS[sv.type],sv.status,fmtDate(sv.updated_at),sv.by_name,sec.title,label,Array.isArray(a)?a.join('; '):a,flag&&(a===flag||(Array.isArray(a)&&a.includes(flag)))?'CHECK':''])}))})}
  else if(kind==='delays'){name=`delays-${d}.csv`;rows=[['Address','Postcode','UPRN / ref','Project','Reason','Responsible','Started','Ended','Days lost','Status','Notes','Logged by','Logged on']];
    [...S.delays.values()].filter(x=>inRep(x.property_id)).sort((a,b)=>String(a.started).localeCompare(String(b.started))).forEach(x=>{const p=P(x.property_id);rows.push([p.address,p.postcode,p.ref,projectName(p),x.reason,x.cause,fmtDue(x.started),x.ended?fmtDue(x.ended):'Ongoing',delayDays(x),x.status==='resolved'?'Resolved':'Ongoing',x.notes,x.logged_by,fmtDate(x.logged_at)])})}
  else if(kind==='scaffold'){name=`scaffold-calloffs-${d}.csv`;rows=[['Ref','Type','Address','Postcode','Project','Scaffolder','Status','Requested for','Confirmed date','Done','Called off','Called off by','Checks done','Notes']];
    [...S.scaffolds.values()].filter(x=>inRep(x.property_id)).sort((a,b)=>a.ref_no-b.ref_no).forEach(x=>{const p=P(x.property_id);const c=S.contractors.get(x.contractor_id);rows.push([scaffRef(x),kindOf(x)==='erect'?'Erect':'Strike',p.address,p.postcode,projectName(p),c?c.name:'',scaffLabel(x)[0],fmtDue(x.strike_date),fmtDue(x.confirmed_date),fmtDate(x.struck_at),fmtDate(x.requested_at),x.requested_by,(x.checks||[]).join('; '),x.notes])})}
  else{name=`addresses-${d}.csv`;rows=[['UPRN / ref','Address','Postcode','Project','Work','Status','Open snags','Asbestos','Asbestos where','Affects works','Asbestos survey ref','Asbestos survey date','Access notes']];
    sortedProps().filter(p=>inRep(p.id)).forEach(p=>rows.push([p.ref,p.address,p.postcode,projectName(p),(p.works||[]).map(w=>WORKS[w]).join('; '),p.status,openSnagCount(p.id),asbStatus(p),p.asb_notes,p.asb_impact,p.asb_ref,fmtDue(p.asb_date),p.notes]))}
  if(rows.length<2){toast('Nothing to download yet');return}
  const url=URL.createObjectURL(new Blob(['﻿'+csv(rows)],{type:'text/csv'}));
  const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);
}
async function copyText(txt,btn){
  try{await navigator.clipboard.writeText(txt);toast('Copied')}catch(e){const ta=btn&&btn.parentElement&&btn.parentElement.querySelector('input,textarea');if(ta){ta.focus();ta.select()}toast('Press and hold the text to copy it')}
}

/* ---------- events ---------- */
document.addEventListener('click',e=>{
  const t=e.target.closest('[data-act]');if(!t)return;
  const a=t.dataset.act;
  if(!$('#sheet').hidden&&S.sheetActs[a]){S.sheetActs[a](t);return}
  switch(a){
    case'tab':S.tab=t.dataset.tab;S.view=null;S.selecting=false;closeSheet();render();break;
    case'back':S.view=null;render();break;
    case'retry':load();break;
    case'close-sheet':closeSheet();break;
    case'add-addresses':addAddressesSheet();break;
    case'open-prop':S.view={name:'property',id:t.dataset.id};S.ptab='overview';render();break;
    case'edit-prop':editPropSheet(S.props.get(S.view.id));break;
    case'set-status':api('updateProperty',{id:S.view.id,patch:{status:t.dataset.v}}).then(()=>load()).then(()=>toast('Status: '+t.dataset.v)).catch(err=>toast(err.message));break;
    case'new-survey':pickSurveyType(S.props.get(S.view.id));break;
    case'open-survey':{const sv=S.surveys.get(t.dataset.id);const p=sv&&S.props.get(sv.property_id);if(sv&&p){closeSheet();surveySheet(p,sv)}break}
    case'new-snag':newSnagSheet(t.dataset.pid||(S.view&&S.view.id));break;
    case'open-snag':{const s=S.snags.get(t.dataset.id);if(s)snagSheet(s);break}
    case'work':S.work=t.dataset.v;renderBody();break;
    case'scheme':S.scheme=t.dataset.v;renderBody();break;
    case'snag-f':S.snagF=t.dataset.v;renderBody();break;
    case'c-f':S.cF=t.dataset.v;renderBody();break;
    case'goto-ready':S.tab='snags';S.snagF='fixed';render();break;
    case'export':exportCsv(t.dataset.v);break;
    case'new-project':projectSheet(null);break;
    case'open-project':projectSheet(S.projects.get(t.dataset.id));break;
    case'add-pin':addPinSheet();break;
    case'new-pm':pmSheet(null);break;
    case'rep-proj':S.repProj=t.dataset.v;renderBody();break;
    case'trk-proj':S.trkProj=t.dataset.v;renderBody();break;
    case'outbox':outboxSheet();break;
    case'ptab':S.ptab=t.dataset.v;renderBody();break;
    case'tgroup':{const g=t.dataset.v;S.tOpen.has(g)?S.tOpen.delete(g):S.tOpen.add(g);renderBody();break}
    case'tracker-edit':trackerSheet(S.props.get(S.view.id));break;
    case'trk-download':downloadTracker(t.dataset.id,t);break;
    case'trk-folder':api('trackerFolder',{project_id:t.dataset.id,folder:$('#trk-folder').value}).then(()=>load()).then(()=>toast('Folder saved')).catch(e=>toast(e.message));break;
    case'trk-remove':if(t.dataset.armed!=='1'){t.dataset.armed='1';t.textContent='Tap again: the project goes back to the standard statuses (answers are kept)';return}
      api('trackerRemove',{project_id:t.dataset.id}).then(()=>load()).then(()=>{closeSheet();toast('Tracker switched off')}).catch(e=>toast(e.message));break;
    case'asb-f':S.asb=t.dataset.v;renderBody();break;
    case'q-template':{const ids=[...S.projects.keys()];downloadQuestionsTemplate(t,ids.length===1?ids[0]:null);break}
    case'chase-now':t.disabled=true;api('runChaseNow',{}).then(async r=>{await load();toast(r.skipped?r.skipped:`Sent ${r.snags} snag and ${r.scaffolds} scaffold chase${r.snags+r.scaffolds===1?'':'s'}${r.failed?`, ${r.failed} failed`:''}`)}).catch(e=>{t.disabled=false;toast(e.message)});break;
    case'q-scope':questionsSheet(t.dataset.id||null);break;
    case'delay-f':S.delayF=!S.delayF;renderBody();break;
    case'new-delay':delaySheet(S.props.get(S.view.id));break;
    case'open-delay':{const d=S.delays.get(t.dataset.id);const p=d&&S.props.get(d.property_id);if(p)delaySheet(p,d);break}
    case'asb-edit':asbSheet(S.props.get(S.view.id));break;
    case'new-scaffold':newScaffoldSheet(S.props.get(S.view.id),t.dataset.v||'strike');break;
    case'open-scaffold':{const x=S.scaffolds.get(t.dataset.id);if(x)scaffoldSheet(x);break}
    case'open-pm':pmSheet(S.pms.get(t.dataset.id));break;
    case'change-name':nameSheet();break;
    case'sign-out':if(t.dataset.armed!=='1'){t.dataset.armed='1';t.textContent=S.outbox.length?`Tap again: ${S.outbox.length} unsent item${S.outbox.length>1?'s':''} will be lost`:'Tap again: you\'ll need the PIN to get back in';return}
      // Locking the phone also wipes the saved copy of the jobs from it
      ['admin','pm','staff'].forEach(r=>idb.del('kv','s:'+r+':data'));S.outbox.forEach(it=>idb.del('outbox',it.id));S.outbox=[];signOut();break;
    case'copy':copyText(t.dataset.v,t);break;
    case'sel-start':S.selecting=true;S.sel=new Set();renderBody();break;
    case'sel-cancel':S.selecting=false;S.sel.clear();renderBody();break;
    case'sel-all':filteredProps().forEach(p=>S.sel.add(p.id));renderBody();break;
    case'del-go':{if(!S.sel.size){toast('Tick some addresses first');break}
      const n=S.sel.size;const pids=new Set([...S.sel].map(id=>(S.props.get(id)||{}).id));
      const sn=[...S.snags.values()].filter(x=>pids.has(x.property_id)).length,sv=[...S.surveys.values()].filter(x=>pids.has(x.property_id)).length;
      if(t.dataset.armed!=='1'){t.dataset.armed='1';t.textContent=`Tap again: deletes ${n} address${n>1?'es':''}${sn?`, ${sn} snag${sn>1?'s':''}`:''}${sv?`, ${sv} survey${sv>1?'s':''}`:''}`;setTimeout(()=>{if(t.isConnected){t.dataset.armed='';t.textContent='Delete'}},5000);break}
      t.disabled=true;api('deleteProperties',{ids:[...S.sel]}).then(async r=>{S.selecting=false;S.sel.clear();await load();toast(`Deleted ${r.deleted} address${r.deleted===1?'':'es'}`)}).catch(err=>{t.disabled=false;toast(err.message)});break}
    case'move-go':{const pid=$('#move-to').value;if(!S.sel.size){toast('Tick some addresses first');break}if(!pid){toast('Pick the project to move them to');break}
      t.disabled=true;api('moveProperties',{ids:[...S.sel],project_id:pid}).then(async r=>{S.selecting=false;S.sel.clear();await load();toast(`Moved ${r.moved} to ${S.projects.get(pid).name}`)}).catch(err=>{t.disabled=false;toast(err.message)});break}
    case'send-unsent':(async()=>{t.disabled=true;t.textContent='Sending…';let ok=0,n=0;for(const s of [...S.snags.values()].filter(s=>s.contractor_id&&s.status==='open'&&(s.email_status==='pending'||s.email_status==='failed'))){n++;try{const r=await api('resendEmail',{id:s.id});if(r.snag.email_status==='sent')ok++}catch(e){}}await load();toast(ok===n?`Sent ${ok} email${ok>1?'s':''}`:`Sent ${ok} of ${n}. Open the others to see why.`)})();break;
    case'view-photo':$('#lb-img').src=t.dataset.src;$('#lightbox').hidden=false;break;
    case'close-lb':$('#lightbox').hidden=true;$('#lb-img').removeAttribute('src');break;
    case'rm-photo':{const l=S.photos[t.dataset.key];if(l){l.splice(+t.dataset.i,1);refreshThumbs(t.dataset.key)}break}
  }
});
document.addEventListener('input',e=>{
  if(e.target.id==='addr-q'){S.q=e.target.value;renderBody()}
  if(e.target.id==='snag-q'){S.snagQ=e.target.value;renderBody()}
});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(!$('#lightbox').hidden)$('#lightbox').hidden=true;else if(!$('#sheet').hidden)closeSheet()}});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&S.ready)load()});
setInterval(()=>{if(!document.hidden&&S.ready)load()},30000);

/* ---------- boot ---------- */
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
window.addEventListener('online',()=>{flushOutbox();if(S.ready)load()});
window.addEventListener('offline',()=>{S.offline=true;renderBody()});
setInterval(()=>{if(S.outbox.length)flushOutbox()},20000);
(async function readOutbox(){
  const items=await idb.all('outbox')||[];S.outbox=items.sort((a,b)=>a.at-b.at);S.problems=await idb.get('kv','problems')||[];
  const found=new Set();JSON.stringify(S.outbox,(k,v)=>{if(typeof v==='string'&&v.startsWith('local:'))found.add(v);return v});
  for(const key of found){const b=await idb.get('blobs',key);if(b)S.localUrls[key]=URL.createObjectURL(b)}
  if(S.ready)renderBody();if(S.outbox.length)flushOutbox();
})();
(function boot(){
  const c=new URLSearchParams(location.search).get('c');
  if(c){S.ctoken=c;S.mode='contractor';startApp();return}
  const sv=saved();S.name=sv.name||'';S.token=sv.token||'';S.email=sv.email||'';
  if(S.token)startApp();else showGate();
})();
