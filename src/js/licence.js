// ══ LICENCE PRO : clé d'achat + jeton par appareil (ECDSA P-256) ══════════════
// Deux pièces signées avec la même clé (voir api/_licence.js) :
//   licence « ST1.… » : la clé que l'acheteur garde ; elle active jusqu'à 3 appareils (api/appareils.js)
//   jeton   « ST2.… » : remis par le serveur à CET appareil (identifiant aléatoire « device ») ;
//                       c'est lui qui débloque Pro, vérifié hors ligne. Copié sur un autre appareil,
//                       il ne correspond pas à son identifiant et n'ouvre rien.
// Tous les 30 jours, l'app redemande un jeton : un appareil libéré repasse en version gratuite (parties
// conservées). Sans réseau ou serveur injoignable, l'app reste complète et réessaie plus tard.
// Activation : retour de Stripe (?session_id=…), lien offert (#licence=…) ou clé collée dans la fenêtre Pro.
const LICENCE_PUBKEY='{{LICENCE_PUBKEY}}'; // coordonnées x.y de la clé publique (base64url)
const LICENCE_PRICE='{{LICENCE_PRICE}}';
const LICENCE_CHECK_DAYS=30;
const _LIC_RE={ST1:/^ST1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{86})$/,ST2:/^ST2\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{86})$/};
function _b64u(s){const b=atob(s.replace(/-/g,'+').replace(/_/g,'/')+'==='.slice((s.length+3)%4));return Uint8Array.from(b,c=>c.charCodeAt(0));}
function _licParse(pre,k){
  const m=_LIC_RE[pre].exec(String(k||'').trim());if(!m)return null;
  try{const p=JSON.parse(new TextDecoder().decode(_b64u(m[1])));return p&&typeof p==='object'?{pre,p,data:m[1],sig:m[2]}:null;}catch(e){return null;}
}
function licenceParse(k){const l=_licParse('ST1',k);return l&&l.p.v===1&&typeof l.p.id==='string'?l:null;}
function _tokenParse(k){const l=_licParse('ST2',k);return l&&l.p.v===2&&typeof l.p.lic==='string'&&typeof l.p.dev==='string'&&typeof l.p.iat==='number'?l:null;}
async function _sigOk(l){
  if(!l||!window.crypto||!crypto.subtle)return false;
  try{
    const [x,y]=LICENCE_PUBKEY.split('.');
    const key=await crypto.subtle.importKey('jwk',{kty:'EC',crv:'P-256',x,y,ext:true},{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
    return await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,_b64u(l.sig),new TextEncoder().encode(l.pre+'.'+l.data));
  }catch(e){return false;}
}
const licenceVerify=k=>_sigOk(licenceParse(k));

// Identifiant de cet appareil : 16 octets aléatoires, créé une fois, gardé même par « Supprimer toutes les données »
function licenceDevice(){
  let d=store.get('device');
  if(!/^[A-Za-z0-9_-]{22}$/.test(d||'')){
    const b=crypto.getRandomValues(new Uint8Array(16));
    d=btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    store.set('device',d);
  }
  return d;
}
// Jeton pour cette licence et cet appareil (forme seulement : la signature est revérifiée au démarrage)
function _tokenFits(tok){
  const l=licenceParse(store.get('licence'));
  return !!(tok&&l&&tok.p.lic===l.p.id&&tok.p.dev===store.get('device'));
}
// Lecture synchrone au démarrage (IS_PRO)
function licenceActive(){return _tokenFits(_tokenParse(store.get('licToken')));}

function _licenceMsg(key,isErr,vars){
  const el=document.getElementById('licence-msg');if(!el)return;
  let s=key?t(key):'';for(const k in vars||{})s=s.replace('{'+k+'}',vars[k]);
  el.textContent=s;el.classList.toggle('err',!!isErr);
}
const _licDate=sec=>new Date(sec*1000).toLocaleDateString(currentLang);

// Appel de api/appareils.js : { status, j } ; status 0 = pas de réseau
async function _licApi(action,extra){
  try{
    const r=await fetch('/api/appareils',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action,licence:store.get('licence'),device:licenceDevice(),...extra})});
    return {status:r.status,j:await r.json().catch(()=>({}))};
  }catch(e){return {status:0,j:{}};}
}
function _licOn(token){
  store.set('licToken',token);store.del('licOff');
  // Adresse nettoyée (ni session Stripe ni clé dans l'historique), puis rechargement en version Pro
  location.replace(location.pathname);
}
// Activation de la clé sur cet appareil. La clé est gardée même si l'activation n'aboutit pas
// (plus de place, pas de réseau) : l'utilisateur peut réessayer ou libérer une place.
async function licenceActivate(k,{silent}={}){
  const key=String(k||'').trim();
  if(!(await licenceVerify(key))){if(!silent)_licenceMsg('licenceInvalid',true);return false;}
  store.set('licence',key);
  _licenceMsg('licenceChecking');
  const {status,j}=await _licApi('activer');
  if(status===200&&j.token){_licOn(j.token);return true;}
  _spop();
  if(status===409){_licenceDevices(j,{activating:true});_licenceMsg('licenceFull',true);}
  else if(status===400)_licenceMsg('licenceInvalid',true);
  else _licenceMsg('licenceNetwork',true);
  _licenceRow();
  return false;
}
function licenceFromInput(){
  const inp=document.getElementById('licence-input');
  licenceActivate(inp?inp.value:'');
}

// Liste des appareils dans la fenêtre Pro. activating : cet appareil attend une place libre.
let _licActivating=false;
function _licenceDevices(j,{activating}={}){
  _licActivating=!!activating;
  const box=document.getElementById('licence-devices');if(!box)return;
  document.querySelector('#pro-popup .pro-box')?.classList.add('dev-mode');
  box.replaceChildren();
  const h=document.createElement('h4');
  h.textContent=t('devicesTitle').replace('{n}',(j.devices||[]).length).replace('{max}',j.max||3);
  const ul=document.createElement('ul');
  for(const d of j.devices||[]){
    const li=document.createElement('li');if(d.current)li.className='current';
    const name=document.createElement('span');name.className='dev-name';
    // Cet appareil : repéré par une marque ET par le texte, pas par la couleur seule
    name.textContent=(d.current?'● ':'')+(d.label||t('deviceUnknown'))+(d.current?' ('+t('deviceThis')+')':'');
    const dates=document.createElement('span');dates.className='dev-dates';
    dates.textContent=t('deviceDates').replace('{a}',_licDate(d.added)).replace('{s}',_licDate(d.seen));
    const b=document.createElement('button');b.type='button';b.className='dev-release';
    b.textContent=t('deviceRelease');b.setAttribute('aria-label',t('deviceRelease')+' : '+(d.label||t('deviceUnknown')));
    b.disabled=!j.releasesLeft;
    b.onclick=()=>_licenceRelease(d);
    li.append(name,dates,b);ul.append(li);
  }
  const left=document.createElement('p');left.className='dev-left';
  left.textContent=j.releasesLeft?t('releasesLeft').replace('{n}',j.releasesLeft)
    :t('releaseLimit').replace('{d}',_licDate(j.releaseAgain||0));
  box.append(h,ul,left);
}
async function _licenceRelease(d){
  if(!confirm(t('deviceReleaseConfirm').replace('{d}',d.label||t('deviceUnknown'))))return;
  _licenceMsg('licenceChecking');
  const {status,j}=await _licApi('liberer',{ref:d.ref});
  if(status===200){
    if(d.current){store.del('licToken');store.set('licOff','1');location.replace(location.pathname);return;}
    if(_licActivating){const a=await _licApi('activer');if(a.status===200&&a.j.token){_licOn(a.j.token);return;}}
    _licenceDevices(j,{activating:_licActivating});_licenceMsg('deviceReleased');return;
  }
  if(status===429){_licenceDevices(j,{activating:_licActivating});_licenceMsg('releaseLimit',true,{d:_licDate(j.releaseAgain||0)});return;}
  if(status===404){_licenceDevices(j,{activating:_licActivating});_licenceMsg('');return;}
  _licenceMsg('licenceNetwork',true);
}
// « Mes appareils » (réglages)
async function licenceShowDevices(){
  _spop();_licenceMsg('licenceChecking');
  const {status,j}=await _licApi('lister');
  if(status===200){_licenceDevices(j);_licenceMsg('');}else _licenceMsg('licenceNetwork',true);
}
// Fenêtre refermée : elle redevient la fenêtre d'achat (appelé par _hpop)
function _licenceReset(){
  _licActivating=false;
  document.querySelector('#pro-popup .pro-box')?.classList.remove('dev-mode');
  document.getElementById('licence-devices')?.replaceChildren();
  _licenceMsg('');
}

// Redirection vers Stripe Checkout (variable : remplaçable par les tests, qui ne naviguent pas)
let _licenceGo=url=>location.assign(url);
async function licenceBuy(){
  _licenceMsg('licenceRedirect');
  try{
    const r=await fetch('/api/checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({lang:currentLang})});
    const j=await r.json().catch(()=>({}));
    if(r.ok&&j.url&&/^https:\/\/checkout\.stripe\.com\//.test(j.url)){_licenceGo(j.url);return;}
  }catch(e){}
  _licenceMsg('licenceBuyError',true);
}
// Retour de Stripe Checkout ou lien d'activation offert
async function licenceFromUrl(){
  const sid=new URLSearchParams(location.search).get('session_id');
  const hash=/^#licence=(ST1\.[A-Za-z0-9_.-]+)$/.exec(location.hash);
  if(hash){
    window.history.replaceState(null,'',location.pathname);
    if(!(await licenceVerify(hash[1]))){_spop();_licenceMsg('licenceInvalid',true);return;}
    await licenceActivate(hash[1],{silent:true});
    return;
  }
  if(!sid)return;
  _spop();_licenceMsg('licenceChecking');
  try{
    const r=await fetch('/api/licence?session_id='+encodeURIComponent(sid));
    const j=await r.json().catch(()=>({}));
    if(r.ok&&j.licence&&(await licenceVerify(j.licence))){
      window.history.replaceState(null,'',location.pathname);
      await licenceActivate(j.licence,{silent:true});
      return;
    }
  }catch(e){}
  window.history.replaceState(null,'',location.pathname);
  _licenceMsg('licencePaymentError',true);
}
// Au démarrage : signatures revérifiées, puis contrôle des 30 jours (ou première activation d'une clé
// gardée sans jeton). Seule une réponse claire du serveur retire Pro ; sans réseau, rien ne change.
async function licenceCheckStored(){
  const pending=location.hash.startsWith('#licence=')||new URLSearchParams(location.search).has('session_id');
  const was=licenceActive();
  if(store.get('licence')&&!(await licenceVerify(store.get('licence')))){store.del('licence');store.del('licToken');}
  else if(store.get('licToken')){const tok=_tokenParse(store.get('licToken'));if(!(_tokenFits(tok)&&(await _sigOk(tok))))store.del('licToken');}
  if(was!==licenceActive()){location.replace(location.pathname);return;}
  if(pending||!store.get('licence'))return;
  if(licenceActive()){
    if(Date.now()/1000-_tokenParse(store.get('licToken')).p.iat<LICENCE_CHECK_DAYS*86400)return;
    const {status,j}=await _licApi('verifier');
    const fresh=_tokenParse(j.token);
    if(status===200&&_tokenFits(fresh)&&(await _sigOk(fresh)))store.set('licToken',j.token);
    else if(status===410||status===400){store.del('licToken');store.set('licOff','1');location.replace(location.pathname);}
  }else if(!store.get('licOff')){
    // Clé gardée sans jeton (ancienne version de l'app, ou activation interrompue faute de réseau)
    const {status,j}=await _licApi('activer');
    if(status===200&&j.token)_licOn(j.token);
    else if(status===409||status===400)store.set('licOff','1');
  }
}
function licenceCopy(){
  const k=store.get('licence')||'';
  const done=()=>_licenceRow(true);
  if(navigator.clipboard)navigator.clipboard.writeText(k).then(done,done);else done();
}
// Ligne « Licence » des réglages : active ; clé gardée mais pas active ici ; ou version gratuite
function _licenceRow(copied){
  const row=document.getElementById('licence-row');if(!row)return;
  const on=licenceActive(),has=!on&&!!licenceParse(store.get('licence'));
  const st=row.querySelector('#licence-status'),btn=row.querySelector('#licence-action'),dev=row.querySelector('#licence-devices-btn');
  st.textContent=on?t('licenceOn'):has?t('licenceInactive'):t('licenceOff');
  btn.textContent=on?(copied?t('licenceCopied'):t('licenceCopy')):has?t('licenceActivateHere'):t('proBuy').replace('{p}',LICENCE_PRICE);
  btn.onclick=on?licenceCopy:has?()=>{_spop();licenceActivate(store.get('licence'));}:()=>_spop();
  if(dev){dev.hidden=!(on||has);dev.textContent=t('licenceDevices');dev.onclick=licenceShowDevices;}
}
// Textes de la fenêtre Pro et de la ligne des réglages (appelé par applyLang)
function licenceRenderTexts(){
  const set=(id,txt)=>{const el=document.getElementById(id);if(el)el.textContent=txt;};
  set('pro-pitch',t('proPitch'));
  set('pro-price',t('proPrice').replace('{p}',LICENCE_PRICE));
  set('pro-buy',t('proBuy').replace('{p}',LICENCE_PRICE));
  set('pro-have-key',t('proHaveKey'));
  set('licence-activate',t('proActivate'));
  set('pro-close',t('ariaClose'));
  const inp=document.getElementById('licence-input');if(inp)inp.setAttribute('aria-label',t('proKeyLabel'));
  _licenceRow();
}
// Au démarrage, une fois la page entière analysée (la fenêtre Pro est placée après ce script) ;
// contrôle relancé au retour du réseau
(function(){const go=()=>{licenceCheckStored();licenceFromUrl();};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',go);else go();
  window.addEventListener('online',()=>licenceCheckStored());})();
