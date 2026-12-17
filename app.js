'use strict';
const REPO_RE=/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const ID_RE=/^[a-z0-9][a-z0-9-]{0,39}$/;
const PAIR_RE=/^[0-9a-f]{16}$/;
const PREFIX='ROX-REMOTE/2 STATUS\n';
const FRESH=150000;
const KEY='rox-remote-v1';
const VAULT_KEY='rox-remote-v2-vault';
function validRepo(s){return typeof s==='string'&&REPO_RE.test(s)&&!['.','..'].includes(s.split('/')[1]);}
function validToken(s){return typeof s==='string'&&/^github_pat_\S+$/.test(s);}
function cleanConfig(v){
  let devices=[{id:'office-pc',name:'My Office PC',pair:''}];
  if(Array.isArray(v?.devices)){
    const used=new Set();
    devices=v.devices.filter(d=>d&&typeof d.id==='string'&&ID_RE.test(d.id)&&typeof d.name==='string'&&d.name.trim()&&d.name.length<=60&&!used.has(d.id)&&used.add(d.id)).slice(0,100).map(d=>({id:d.id,name:d.name,pair:typeof d.pair==='string'&&PAIR_RE.test(d.pair)?d.pair:''}));
  }
  return {repo:validRepo(v?.repo)?v.repo:'',devices};
}
class Api{
  constructor(repo,token,fetcher=fetch){
    if(!validRepo(repo)||!validToken(token))throw Error('Enter a valid repository and fine-grained token.');
    this.repo=repo;this.token=token;this.fetcher=fetcher;
  }
  async request(method,path='',body){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),18000);
    try{
      const headers={Accept:'application/vnd.github+json',Authorization:'Bearer '+this.token};
      if(body!==undefined)headers['Content-Type']='application/json';
      const prefix='https://api.github.com/repos/'+this.repo.split('/').map(encodeURIComponent).join('/');
      const r=await this.fetcher(prefix+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:controller.signal,credentials:'omit',redirect:'error',cache:'no-store'});
      if(!r.ok){
        if(r.status===401)throw Error('GitHub rejected the token. Lock the app and reconnect.');
        if(r.status===403||r.status===429)throw Error('GitHub denied or rate-limited the request. Check token permissions and try later.');
        if(r.status===404)throw Error('Repository or issue not accessible. Check the repository and token.');
        throw Error('GitHub returned HTTP '+r.status+'.');
      }
      return await r.json();
    }catch(e){if(e.name==='AbortError')throw Error('GitHub connection timed out.');if(e instanceof TypeError)throw Error('Could not reach GitHub securely.');throw e;}
    finally{clearTimeout(timer);}
  }
  async verify(){
    const repo=await this.request('GET');
    if(repo?.private!==true||repo?.has_issues!==true||typeof repo.full_name!=='string'||repo.full_name.toLowerCase()!==this.repo.toLowerCase())throw Error('The command repository must remain private, match the selected name and have Issues enabled.');
  }
  async issues(){const data=await this.request('GET','/issues?state=all&sort=updated&direction=desc&per_page=100');if(!Array.isArray(data))throw Error('Invalid GitHub issue response.');return data;}
  async send(device,kind){
    await this.verify();
    return this.request('POST','/issues',commandPayload(device,kind));
  }
  async comments(n){if(!Number.isSafeInteger(n)||n<1)throw Error('Invalid issue ID.');const result=await this.request('GET','/issues/'+n+'/comments?per_page=100');return Array.isArray(result)?result:[];}
}
function commandPayload(device,kind){
  if(!device||!ID_RE.test(device.id))throw Error('Invalid device ID.');
  if(kind==='wake')return{title:'ROX-WAKE: '+device.id,body:'ROX-REMOTE/1\nWake configured device.'};
  if(kind==='shutdown'&&PAIR_RE.test(device.pair||''))return{title:'ROX-SHUTDOWN: '+device.id,body:'ROX-REMOTE/1\nConfirm graceful shutdown.\nPairing: '+device.pair};
  throw Error('Device is not paired for shutdown.');
}
const b64=bytes=>{let s='';for(const v of bytes)s+=String.fromCharCode(v);return btoa(s);};
const unb64=s=>{if(typeof s!=='string'||s.length>12000)throw Error('Invalid saved token.');return Uint8Array.from(atob(s),c=>c.charCodeAt(0));};
async function vaultKey(pass,salt,cryptoObj){
  const enc=new TextEncoder();
  const key=await cryptoObj.subtle.importKey('raw',enc.encode(pass),'PBKDF2',false,['deriveKey']);
  return cryptoObj.subtle.deriveKey({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},key,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
async function encryptToken(repo,token,pass,cryptoObj=globalThis.crypto){
  if(!cryptoObj?.subtle||!validRepo(repo)||!validToken(token)||pass.length<10)throw Error('Use HTTPS and a passphrase of at least 10 characters.');
  const salt=cryptoObj.getRandomValues(new Uint8Array(16)),iv=cryptoObj.getRandomValues(new Uint8Array(12)),enc=new TextEncoder();
  const key=await vaultKey(pass,salt,cryptoObj);
  const data=await cryptoObj.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode('RoxRemote/2:'+repo.toLowerCase())},key,enc.encode(token));
  return {version:1,repo,salt:b64(salt),iv:b64(iv),data:b64(new Uint8Array(data))};
}
async function decryptToken(vault,pass,cryptoObj=globalThis.crypto){
  if(vault?.version!==1||!validRepo(vault.repo)||!cryptoObj?.subtle)throw Error('Invalid saved token. Connect again.');
  try{
    const salt=unb64(vault.salt),iv=unb64(vault.iv),data=unb64(vault.data);
    if(salt.length!==16||iv.length!==12||data.length<17)throw Error('Invalid vault');
    const key=await vaultKey(pass,salt,cryptoObj);
    const decoded=new TextDecoder().decode(await cryptoObj.subtle.decrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode('RoxRemote/2:'+vault.repo.toLowerCase())},key,data));
    if(!validToken(decoded))throw Error('Invalid token');
    return decoded;
  }catch(e){throw Error('Could not unlock the token. Check your passphrase.');}
}
function parseStatus(issue){
  if(!issue||issue.pull_request||issue.state!=='open'||typeof issue.body!=='string'||!issue.body.startsWith(PREFIX))return null;
  try{
    const data=JSON.parse(issue.body.slice(PREFIX.length));
    const sent=Date.parse(data.sent_at),updated=Date.parse(issue.updated_at);
    if(!Number.isFinite(sent)||!Number.isFinite(updated))return null;
    if(data.role==='bridge'&&issue.title==='ROX-STATUS: bridge'&&data.devices&&typeof data.devices==='object'&&!Array.isArray(data.devices))return{...data,sent,updated};
    if(data.role==='target'&&typeof data.device_id==='string'&&typeof data.pairing==='string'&&ID_RE.test(data.device_id)&&PAIR_RE.test(data.pairing)&&issue.title==='ROX-STATUS: agent:'+data.device_id+':'+data.pairing)return{...data,sent,updated};
  }catch(e){}
  return null;
}
function fresh(status,now){return status&&now-status.sent<=FRESH&&status.sent<=now+30000&&now-status.updated<=FRESH&&status.updated<=now+30000;}
function derive(issues,devices,now=Date.now()){
  const all=issues.map(parseStatus).filter(Boolean).sort((a,b)=>b.sent-a.sent);
  const bridge=all.find(s=>s.role==='bridge')||null,bOnline=!!fresh(bridge,now);
  const result=devices.map(device=>{
    const agent=all.find(s=>s.role==='target'&&s.device_id===device.id&&s.pairing===device.pair)||null;
    const agentOnline=!!fresh(agent,now);const lan=bOnline?bridge.devices[device.id]:null;
    if(agentOnline)return{device,state:'online',agentOnline,detail:'Paired Windows agent is responding.',seen:agent.sent};
    if(lan==='reachable')return{device,state:'online',agentOnline,detail:'Verified on LAN. Shutdown agent not responding.',seen:bridge.sent};
    if(lan==='unreachable')return{device,state:'offline',agentOnline,detail:'No LAN response. PC may be off, asleep or blocked by firewall.',seen:bridge.sent};
    if(lan==='unverified')return{device,state:'unknown',agentOnline,detail:'LAN identity could not be verified.',seen:bridge?.sent};
    if(agent)return{device,state:'offline',agentOnline,detail:'Paired agent stopped reporting. PC may be off, asleep or signed out.',seen:agent.sent};
    return{device,state:'unknown',agentOnline,detail:'No PC status yet. Upgrade the target agent or configure its LAN IPv4.',seen:null};
  });
  return{bridge,bridgeState:bOnline?'online':bridge?'offline':'unknown',devices:result};
}
function commandKind(issue){
  const m=/^ROX-(WAKE|SHUTDOWN|PING|CHECK)(?:: ([a-z0-9][a-z0-9-]{0,39}))?$/.exec(issue?.title||'');
  if(!m||issue.pull_request||!Number.isSafeInteger(issue.number))return null;
  return {kind:m[1],id:m[2]||'',issue};
}
function recentCommands(issues){return issues.map(commandKind).filter(Boolean).sort((a,b)=>b.issue.number-a.issue.number);}
function pendingCommand(issues,id,now=Date.now()){
  return recentCommands(issues).some(c=>['WAKE','SHUTDOWN'].includes(c.kind)&&c.id===id&&c.issue.state==='open'&&now-Date.parse(c.issue.created_at)<(c.kind==='WAKE'?300000:120000));
}
if(typeof module!=='undefined'&&module.exports)module.exports={Api,validRepo,validToken,cleanConfig,commandPayload,encryptToken,decryptToken,parseStatus,derive,pendingCommand,recentCommands};
if(typeof document!=='undefined')(()=>{
const $=id=>document.getElementById(id);
const get=k=>{try{return JSON.parse(localStorage.getItem(k)||'null')}catch{return null}};
const put=(k,v)=>{localStorage.setItem(k,JSON.stringify(v));};
let config=cleanConfig(get(KEY)),vault=get(VAULT_KEY),api=null,issues=[],comments=new Map(),busy=new Set(),localPending=new Map(),editId=null,chosen=null;
let timer,toastTimer,session=0,refreshing=false,lastSync=0,syncError='',connectBusy=false,refreshQueued=false;
const statusText={online:'Online',offline:'Offline / unreachable',unknown:'Unknown'};
function toast(msg){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,4500);}
function badge(el,state,text){el.className='pill '+(state==='online'||state==='offline'?state:'neutral');el.replaceChildren(document.createElement('i'),document.createTextNode(text||statusText[state]||'Unknown'));}
function ago(ms){if(!ms)return 'Not yet reported';const seconds=Math.max(0,Math.round((Date.now()-ms)/1000));return seconds<60?seconds+'s ago':Math.round(seconds/60)+'m ago';}
function persistConfig(){try{put(KEY,config)}catch{toast('Browser settings could not be saved.');}}
function availableVault(){return vault?.version===1&&validRepo(vault.repo);}
function loginView(){
  $('login-panel').hidden=false;$('dashboard').hidden=true;$('lock-button').hidden=true;
  badge($('session-pill'),'unknown','Locked');
  $('repo').value=config.repo;
  const saved=availableVault();
  $('login-heading').textContent=saved?'Unlock Rox Remote':'Connect Rox Remote';
  $('login-description').textContent=saved?'Your token is encrypted on this device.':'Use a fine-grained token scoped only to your private command repository.';
  $('connect-form').hidden=saved;$('unlock-form').hidden=!saved;$('saved-repo').textContent=saved?vault.repo:'';
  $('token').value='';$('passphrase').value='';$('unlock-passphrase').value='';
  $('connect-error').textContent='';$('unlock-error').textContent='';
}
function lock(forget=false){
  session++;api=null;issues=[];comments.clear();busy.clear();localPending.clear();lastSync=0;syncError='';refreshing=false;refreshQueued=false;chosen=null;clearTimeout(timer);
  for(const id of ['settings-dialog','device-dialog','shutdown-dialog'])if($(id).open)$(id).close();
  if(forget){try{localStorage.removeItem(VAULT_KEY)}catch{}vault=null;}
  loginView();
}
async function activate(repo,token,pass,remember){
  const current=new Api(repo,token);await current.verify();const initial=await current.issues();
  let saved=null;
  if(remember){saved=await encryptToken(repo,token,pass);put(VAULT_KEY,saved);}
  if(config.repo&&config.repo.toLowerCase()!==repo.toLowerCase())config.devices=config.devices.map(d=>({...d,pair:''}));
  config.repo=repo;persistConfig();if(saved)vault=saved;
  api=current;session++;issues=initial;lastSync=Date.now();syncError='';comments.clear();
  $('login-panel').hidden=true;$('dashboard').hidden=false;$('lock-button').hidden=false;
  $('token').value='';$('passphrase').value='';$('unlock-passphrase').value='';
  badge($('session-pill'),'online','Connected');render();await refresh();
}
function render(){
  if(!api)return;
  const snapshot=derive(issues,config.devices);
  badge($('bridge-status'),snapshot.bridgeState,snapshot.bridgeState==='offline'?'Not responding':undefined);
  $('bridge-detail').textContent=snapshot.bridge?'Last heartbeat '+ago(snapshot.bridge.sent)+'.':'No heartbeat. Upgrade the always-on bridge to v2.0.';
  const count=snapshot.devices.filter(d=>d.state==='online').length;
  $('online-count').textContent=String(count);
  $('device-summary').textContent=config.devices.length+' configured · '+snapshot.devices.filter(d=>d.state==='unknown').length+' unknown';
  $('last-sync').textContent=lastSync?new Date(lastSync).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):'—';
  $('sync-detail').textContent=lastSync?'Synced '+ago(lastSync):'Waiting';
  $('sync-error').hidden=!syncError;$('sync-error').textContent=syncError?'Could not refresh: '+syncError+' Showing last reported status.':'';
  $('status-notice').hidden=!!snapshot.bridge;$('status-notice').textContent='For automatic bridge status, install the v2.0 bridge update. Existing wake commands remain compatible.';
  $('device-list').replaceChildren();
  for(const s of snapshot.devices){
    const n=$('device-template').content.cloneNode(true),d=s.device;
    n.querySelector('h3').textContent=d.name;n.querySelector('.device-id').textContent='Device ID: '+d.id;
    badge(n.querySelector('.power-status'),s.state);
    n.querySelector('.device-evidence').textContent=s.detail+(s.seen?' Last report '+ago(s.seen)+'.':'');
    const pending=pendingCommand(issues,d.id)||busy.has(d.id),wake=n.querySelector('.wake'),shutdown=n.querySelector('.shutdown');
    wake.disabled=pending;shutdown.disabled=pending||!s.agentOnline||!PAIR_RE.test(d.pair||'')||!!syncError;
    wake.addEventListener('click',()=>send(d,'wake'));
    shutdown.addEventListener('click',()=>openShutdown(d));
    n.querySelector('.edit').addEventListener('click',()=>openDevice(d));
    n.querySelector('.device-help').textContent=pending?'Command pending; waiting for the agent.':!d.pair?'Pair a shutdown agent using Edit.':!s.agentOnline?'Shutdown unavailable until paired agent reports online.':'Shutdown agent ready.';
    $('device-list').append(n);
  }
  if(!snapshot.devices.length){const empty=document.createElement('div');empty.className='empty';empty.textContent='Add a PC using the same device ID as the bridge.';$('device-list').append(empty);}
  $('activity-list').replaceChildren();
  const activity=recentCommands(issues).slice(0,8);
  for(const c of activity){
    const i=c.issue,row=document.createElement('div'),left=document.createElement('div'),title=document.createElement('div'),time=document.createElement('p'),result=document.createElement('p'),state=document.createElement('span');
    row.className='activity-row';title.className='activity-title';time.className='activity-time';result.className='activity-result';
    const device=config.devices.find(d=>d.id===c.id)?.name||c.id||'Bridge';
    title.textContent=({WAKE:'Turn on',SHUTDOWN:'Shut down',PING:'Bridge test',CHECK:'Agent test'}[c.kind])+' · '+device;
    time.textContent='#'+i.number+' · '+new Date(i.created_at).toLocaleString();
    const saved=comments.get(i.number);if(saved?.text)result.textContent=saved.text;
    else result.textContent=i.state==='closed'?'Request closed. Agent result is syncing.':'Waiting for agent or request expiry.';
    const expired=i.state==='open'&&Date.now()-Date.parse(i.created_at)>(c.kind==='SHUTDOWN'?120000:300000);
    badge(state,i.state==='closed'?'unknown':expired?'offline':'unknown',i.state==='closed'?'Closed':expired?'Expired':'Pending');
    left.append(title,time,result);row.append(left,state);$('activity-list').append(row);
  }
  if(!activity.length){const empty=document.createElement('p');empty.className='empty';empty.textContent='No commands yet.';$('activity-list').append(empty);}
}
function schedule(){clearTimeout(timer);if(api&&!document.hidden)timer=setTimeout(refresh,pendingCommandAny()?6500:15000);}
function pendingCommandAny(){return config.devices.some(d=>pendingCommand(issues,d.id));}
async function refresh(){
  if(!api)return;if(refreshing){refreshQueued=true;return;}
  refreshing=true;const my=session,current=api;clearTimeout(timer);$('refresh').disabled=true;
  try{
    await current.verify();const next=await current.issues();if(my!==session)return;
    const seen=new Set(next.map(i=>i.number));
    for(const [number,i] of localPending){
      if(seen.has(number)||Date.now()-Date.parse(i.created_at)>300000)localPending.delete(number);
      else next.push(i);
    }
    issues=next;lastSync=Date.now();syncError='';render();
    const top=recentCommands(issues).filter(c=>c.issue.state==='closed'&&c.issue.comments>0).slice(0,5);
    await Promise.all(top.map(async c=>{
      const i=c.issue;if(comments.get(i.number)?.updated===i.updated_at)return;
      try{const list=await current.comments(i.number);if(my!==session)return;const message=list.filter(x=>typeof x.body==='string'&&x.body.startsWith('**Rox Remote')).at(-1)?.body;
        comments.set(i.number,{updated:i.updated_at,text:message?message.replace(/^\*\*[^\n]*\*\*\s*/,'').slice(0,700):'Request closed; no recognized agent result.'});
      }catch{}
    }));
  }catch(e){if(my===session)syncError=e.message||'Connection failed.'}
  finally{if(my===session){refreshing=false;$('refresh').disabled=false;render();if(refreshQueued){refreshQueued=false;refresh();}else schedule();}}
}
async function send(device,kind){
  if(!api||busy.has(device.id)||pendingCommand(issues,device.id))return;
  if(kind==='shutdown'&&(!derive(issues,config.devices).devices.find(s=>s.device.id===device.id)?.agentOnline||syncError)){toast('The shutdown agent is not confirmed online.');return;}
  busy.add(device.id);render();const my=session,current=api;
  try{
    const command=await current.send(device,kind);if(my!==session)return;
    if(!Number.isSafeInteger(command?.number))throw Error('GitHub did not confirm the command number.');
    localPending.set(command.number,command);
    issues=[command,...issues.filter(i=>i.number!==command.number)];
    toast(kind==='wake'?'Wake request sent. Waiting for your bridge.':'Shutdown requested. Waiting for the target agent.');
  }catch(e){if(my===session)toast('Command not confirmed. '+(e.message||'Refresh before retrying.'));}
  finally{if(my===session){busy.delete(device.id);render();refresh();}}
}
function openDevice(d){editId=d?.id||null;$('device-dialog-title').textContent=d?'Edit computer':'Add computer';$('device-name').value=d?.name||'';$('device-id').value=d?.id||'';$('device-pair').value=d?.pair||'';$('delete-device').hidden=!d;$('device-error').textContent='';$('device-dialog').showModal();}
function openShutdown(d){$('shutdown-bridge-warning').hidden=derive(issues,config.devices).bridgeState==='online';chosen=d;$('shutdown-target').textContent=d.name+' · '+d.id;$('shutdown-dialog').showModal();}
$('remember').addEventListener('change',()=>$('passphrase-section').hidden=!$('remember').checked);
$('connect-form').addEventListener('submit',async e=>{
  e.preventDefault();if(connectBusy)return;const repo=$('repo').value.trim(),token=$('token').value.trim(),remember=$('remember').checked,pass=$('passphrase').value;
  $('connect-error').textContent='';if(!validRepo(repo)||!validToken(token)){ $('connect-error').textContent='Enter owner/repository and a fine-grained token.';return;}
  if(remember&&pass.length<10){$('connect-error').textContent='Use an unlock passphrase of at least 10 characters.';return;}
  connectBusy=true;$('connect-submit').disabled=true;$('connect-submit').textContent='Connecting…';
  try{await activate(repo,token,pass,remember)}catch(e){$('connect-error').textContent=e.message||'Connection failed.';}
  finally{connectBusy=false;$('connect-submit').disabled=false;$('connect-submit').textContent='Connect securely';}
});
$('unlock-form').addEventListener('submit',async e=>{
  e.preventDefault();if(connectBusy)return;connectBusy=true;$('unlock-submit').disabled=true;$('unlock-error').textContent='';
  try{await activate(vault.repo,await decryptToken(vault,$('unlock-passphrase').value),'',false)}catch(e){$('unlock-error').textContent=e.message||'Unlock failed.';}
  finally{connectBusy=false;$('unlock-submit').disabled=false;}
});
$('forget-button').addEventListener('click',()=>{if(confirm('Forget the saved encrypted token on this browser?'))lock(true);});
$('lock-button').addEventListener('click',()=>lock());
$('settings-open').addEventListener('click',()=>{$('settings-repo').textContent=config.repo||'Not configured';$('settings-dialog').showModal();});
$('settings-close').addEventListener('click',()=>$('settings-dialog').close());
$('settings-lock').addEventListener('click',()=>lock());
$('settings-forget').addEventListener('click',()=>{if(confirm('Forget encrypted token and disconnect?'))lock(true);});
$('refresh').addEventListener('click',refresh);$('activity-link').addEventListener('click',refresh);
$('add-device').addEventListener('click',()=>openDevice(null));
$('device-close').addEventListener('click',()=>$('device-dialog').close());
$('device-form').addEventListener('submit',e=>{
  e.preventDefault();const name=$('device-name').value.trim(),id=$('device-id').value.trim().toLowerCase(),pair=$('device-pair').value.trim().toLowerCase();
  if(!name||!ID_RE.test(id)||pair&&!PAIR_RE.test(pair)){$('device-error').textContent='Enter a name, valid ID and optional 16-character pairing code.';return;}
  if(config.devices.some(d=>d.id===id&&d.id!==editId)||!editId&&config.devices.length>=100){$('device-error').textContent='This device ID already exists or the device limit was reached.';return;}
  if(editId)config.devices=config.devices.map(d=>d.id===editId?{id,name,pair}:d);else config.devices.push({id,name,pair});
  persistConfig();$('device-dialog').close();render();
});
$('delete-device').addEventListener('click',()=>{if(editId&&confirm('Remove this computer from this browser?')){config.devices=config.devices.filter(d=>d.id!==editId);persistConfig();$('device-dialog').close();render();}});
function cancelShutdown(){chosen=null;$('shutdown-dialog').close();}
$('shutdown-close').addEventListener('click',cancelShutdown);$('shutdown-cancel').addEventListener('click',cancelShutdown);
$('shutdown-confirm').addEventListener('click',()=>{const d=chosen;cancelShutdown();if(d)send(d,'shutdown');});
document.addEventListener('visibilitychange',()=>{if(document.hidden)clearTimeout(timer);else if(api)refresh();});
loginView();
})();
