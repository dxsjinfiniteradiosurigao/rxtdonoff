'use strict';
const $ = id => document.getElementById(id);
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const DEVICE_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PAIR_RE = /^[0-9a-f]{16}$/;
const SHUTDOWN_BODY = 'ROX-REMOTE/1\nConfirm graceful shutdown.\nPairing: ';
const CHECK_BODY = 'ROX-REMOTE/1\nCheck shutdown agent availability.\nPairing: ';
const WAKE_BODY = 'ROX-REMOTE/1\nWake configured device.';
const PING_BODY = 'ROX-REMOTE/1\nCheck bridge availability.';
const KEY = 'rox-remote-v1';
let config = { repo:'', devices:[{id:'office-pc',name:'My Office PC'}] };
let editId = null, toastTimer;
function validRepo(s){ return REPO_RE.test(s) && !['.','..'].includes(s.split('/')[1]); }
function validDevices(list){
  if (!Array.isArray(list)) return null;
  const ids=new Set();
  return list.filter(d => d && typeof d.id==='string' && DEVICE_RE.test(d.id) && typeof d.name==='string' && d.name.trim() && d.name.length<=60 && !ids.has(d.id) && ids.add(d.id)).slice(0,100).map(d=>({id:d.id,name:d.name,pair:typeof d.pair==='string'&&PAIR_RE.test(d.pair)?d.pair:''}));
}
try {
  const stored=JSON.parse(localStorage.getItem(KEY)||'null');
  if(stored && typeof stored==='object') {
    const devices=validDevices(stored.devices);
    config={repo:typeof stored.repo==='string' && validRepo(stored.repo)?stored.repo:'',devices:devices??config.devices};
  }
} catch(_) {}
function toast(message){ $('toast').textContent=message; $('toast').hidden=false; clearTimeout(toastTimer); toastTimer=setTimeout(()=>{ $('toast').hidden=true; },4000); }
function save(){ try{localStorage.setItem(KEY,JSON.stringify(config));return true;}catch(_){toast('Settings could not be saved. Keep this page open.');return false;} }
function issueUrl(title, body){
  if(!validRepo(config.repo))return null;
  const [owner,repo]=config.repo.split('/');
  return 'https://github.com/'+encodeURIComponent(owner)+'/'+encodeURIComponent(repo)+'/issues/new?'+new URLSearchParams({title,body});
}
function link(a, url){
  if(url){a.href=url;a.removeAttribute('aria-disabled');a.removeAttribute('tabindex');}
  else{a.removeAttribute('href');a.setAttribute('aria-disabled','true');a.setAttribute('tabindex','-1');}
}
function render(){
  const configured=validRepo(config.repo);
  $('setup-callout').hidden=configured;
  $('repo-display').textContent=configured?'Private inbox: '+config.repo+' · Bridge status not verified':'No command inbox configured.';
  $('device-count').textContent=config.devices.length+' configured '+(config.devices.length===1?'computer':'computers');
  link($('activity-link'),configured?'https://github.com/'+config.repo+'/issues':null);
  link($('ping-link'),issueUrl('ROX-PING',PING_BODY));
  $('device-list').replaceChildren();
  for(const device of config.devices){
    const node=$('device-template').content.cloneNode(true);
    node.querySelector('.device-name').textContent=device.name;
    node.querySelector('.device-id').textContent='Device ID: '+device.id;
    const wake=node.querySelector('.wake');
    link(wake,issueUrl('ROX-WAKE: '+device.id,WAKE_BODY));
    wake.setAttribute('aria-label','Wake '+device.name+' on GitHub');
    const paired=PAIR_RE.test(device.pair||'');
    const shutdown=node.querySelector('.shutdown');
    shutdown.disabled=!configured||!paired;
    shutdown.setAttribute('aria-label','Shut down '+device.name);
    shutdown.addEventListener('click',()=>openShutdown(device));
    node.querySelector('.shutdown-state').textContent=paired?'Shutdown paired · not verified':'Shutdown not paired · use Edit';
    const test=node.querySelector('.test-shutdown');
    test.hidden=!paired;
    link(test,paired?issueUrl('ROX-CHECK: '+device.id,CHECK_BODY+device.pair):null);
    node.querySelector('.edit').addEventListener('click',()=>openDevice(device));
    $('device-list').append(node);
  }
  if(!config.devices.length){const empty=document.createElement('div');empty.className='empty';empty.textContent='No computers yet. Select Add PC to register a device ID.';$('device-list').append(empty);}
}
function openShutdown(device){
  if(!validRepo(config.repo)||!PAIR_RE.test(device.pair||''))return;
  $('shutdown-target').textContent=device.name+' · '+device.id;
  link($('shutdown-continue'),issueUrl('ROX-SHUTDOWN: '+device.id,SHUTDOWN_BODY+device.pair));
  $('shutdown-dialog').showModal();
}
$('shutdown-close').addEventListener('click',()=>$('shutdown-dialog').close());
$('shutdown-cancel').addEventListener('click',()=>$('shutdown-dialog').close());
$('shutdown-continue').addEventListener('click',()=>$('shutdown-dialog').close());
function openSettings(){ $('repo').value=config.repo;$('settings-error').textContent='';$('settings-dialog').showModal(); }
function openDevice(device=null){
  editId=device?.id??null;$('device-dialog-title').textContent=device?'Edit computer':'Add computer';
  $('device-name').value=device?.name??'';$('device-id').value=device?.id??'';$('device-pair').value=device?.pair??'';
  $('delete-device').hidden=!device;$('device-error').textContent='';$('device-dialog').showModal();
}
$('settings-open').addEventListener('click',openSettings);
$('setup-button').addEventListener('click',openSettings);
$('settings-close').addEventListener('click',()=>$('settings-dialog').close());
$('settings-form').addEventListener('submit',e=>{
  e.preventDefault();
  const repo=$('repo').value.trim();
  if(!validRepo(repo)){$('settings-error').textContent='Enter a GitHub repository as owner/repository.';return;}
  if(config.repo&&config.repo.toLowerCase()!==repo.toLowerCase())config.devices=config.devices.map(d=>({...d,pair:''}));
  config.repo=repo;const saved=save();render();$('settings-dialog').close();if(saved)toast('Settings saved on this device.');
});
$('reset-settings').addEventListener('click',()=>{
  if(!confirm('Clear the repository and all locally configured computers?'))return;
  config={repo:'',devices:[]};save();render();$('settings-dialog').close();
});
$('add-device').addEventListener('click',()=>openDevice());
$('device-close').addEventListener('click',()=>$('device-dialog').close());
$('device-form').addEventListener('submit',e=>{
  e.preventDefault();
  const name=$('device-name').value.trim(),id=$('device-id').value.trim().toLowerCase(),pair=$('device-pair').value.trim().toLowerCase();
  if(!name||!DEVICE_RE.test(id)){$('device-error').textContent='Enter a name and valid device ID.';return;}
  if(pair&&!PAIR_RE.test(pair)){$('device-error').textContent='The shutdown pairing code must contain exactly 16 hexadecimal characters.';return;}
  if(config.devices.some(d=>d.id===id && d.id!==editId)){$('device-error').textContent='This device ID is already registered.';return;}
  if(!editId&&config.devices.length>=100){$('device-error').textContent='Limit: 100 computers.';return;}
  if(editId)config.devices=config.devices.map(d=>d.id===editId?{name,id,pair}:d);
  else config.devices.push({name,id,pair});
  const saved=save();render();$('device-dialog').close();if(saved)toast('Computer saved. Match its ID on your bridge.');
});
$('delete-device').addEventListener('click',()=>{
  if(!editId||!confirm('Remove this computer from the website?'))return;
  config.devices=config.devices.filter(d=>d.id!==editId);save();render();$('device-dialog').close();
});
render();
