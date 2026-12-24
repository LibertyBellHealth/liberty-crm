// ── CONFIGURATION ─────────────────────────────────────────────
function toast(msg, type, duration){
  type = type || 'success'; duration = duration || 3000;
  var c = document.getElementById('toastContainer');
  var t = document.createElement('div');
  t.className = 'toast ' + type;
  t.textContent = msg;
  c.appendChild(t);
  requestAnimationFrame(function(){ requestAnimationFrame(function(){ t.classList.add('show'); }); });
  setTimeout(function(){ t.classList.remove('show'); setTimeout(function(){ if(t.parentNode)t.parentNode.removeChild(t); }, 300); }, duration);
}

// Only the production site talks to the production backend. Localhost and PR previews (and any other
// host) get the Health dev backend, so an untested build can never reach real patients.
// Run localhost on port 4280: that is the origin allowed by dev's CORS and registered for sign-in.
var _IS_LOCAL   = (location.hostname === 'localhost' || location.hostname === '127.0.0.1');
var _PROD_HOSTS = ['crm.libertybellhealth.com', 'polite-pebble-039f4a010.7.azurestaticapps.net'];
var PROD_API    = 'https://liberty-health-api.azurewebsites.net/api';   // Health's own backend (separated 2026-12-17)
// Health's own dev backend: fake data, its own key, sign-in on.
var HEALTH_DEV_API = 'https://liberty-health-api-dev.azurewebsites.net/api';
var _ON_PROD    = _PROD_HOSTS.indexOf(location.hostname) !== -1;
var API_BASE    = _ON_PROD ? PROD_API : HEALTH_DEV_API;

// ── Read-only mode (migration freeze) ──
// Set to true for the freeze: every write to the API is refused here, whichever button sent it.
// Reads and the access log keep working.
var READ_ONLY = false;
var READ_ONLY_MSG = 'The CRM is read-only while patient records are being moved. Nothing was saved.';
var _READ_ONLY_ALLOWED = ['/audit', '/audit/search'];  // access logging, and the history read (a POST)
function _isBlockedWrite(url, opts){
  var m = String((opts && opts.method) || 'GET').toUpperCase();
  if(m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return false;
  var u = String((url && url.url) || url);
  if(u.indexOf(API_BASE + '/') !== 0) return false;   // sign-in, Graph, ZIP lookups: not our data
  return _READ_ONLY_ALLOWED.indexOf(u.slice(API_BASE.length).split('?')[0]) === -1;
}
// An accessor rather than a wrapper taken once, so a fetch assigned later is still guarded.
(function(){
  var inner = window.fetch;
  Object.defineProperty(window, 'fetch', { configurable: true,
    get: function(){ return function(url, opts){
      if(READ_ONLY && _isBlockedWrite(url, opts)){
        try{ toast(READ_ONLY_MSG, 'error', 8000); }catch(e){}
        return Promise.reject(new Error(READ_ONLY_MSG));
      }
      return inner.apply(window, arguments);
    }; },
    set: function(f){ inner = f; } });
})();
function _renderReadOnlyBanner(){
  if(!READ_ONLY || document.getElementById('readOnlyBanner')) return;
  var b = document.createElement('div');
  b.id = 'readOnlyBanner';
  b.setAttribute('role', 'status');
  b.style.cssText = 'position:sticky;top:0;z-index:9999;background:#FFF4DB;color:#92400E;border-bottom:1px solid #F1D9A8;padding:8px 14px;font-size:13px;text-align:center;';
  b.textContent = 'Read-only: patient records are being moved. You can look things up, but changes can\'t be saved right now.';
  document.body.insertBefore(b, document.body.firstChild);
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _renderReadOnlyBanner);
else _renderReadOnlyBanner();
// Each backend accepts only tokens issued for its own app registration.
var API_APP_ID  = _ON_PROD ? 'cd91282b-ecf9-42f7-b6eb-37d81e48456d' : '28359e78-563f-48fd-a2a9-8af7939b98b2';
var _apiToken   = null; // cached Bearer token, refreshed automatically
var SP_CLIENT_ID = '63828fd5-e676-4dd7-bfaa-0055fdb9b3c7';
var SP_TENANT_ID = '12be0d3c-3e63-429f-bf46-1a2f746aa25f';
var REDIRECT_URI  = (_IS_LOCAL || _ON_PROD) ? location.origin : 'https://polite-pebble-039f4a010.7.azurestaticapps.net';

// Health CRM is Paul + Tommy only. Rob has Home Care access but must NOT reach
// Health PHI — the backend enforces this too via checkApiKey(req,'health').
var ALLOWED_USERS = [
  'tommy@mybellcare.com',
  'paul@mybellcare.com'
];

/* HTML-escape for interpolating client data into markup. Covers element text AND
   quoted attribute values. Client data reaches the DOM from paste-import and CSV,
   so it is never safe to concatenate raw. Use textContent where practical instead. */
var _fullRecordFailed=false; // true when GET /health-clients/{id} failed — blocks save
// True from opening a record until its full row arrives. Until then the form holds the list row,
// which omits ssn/card/bank, and a save would write those blanks over real values.
var _fullRecordLoading=false;
// Concurrency token for the open record, sent back on save so the server can refuse (409) a write
// over someone else's newer edit. Null means an unconditional write, as for a new record.
var _rowVersion=null;
// ── "Is this still the record on screen?" ──────────────────────────────────────────────────
// Capture before any async gap, then gate the write:
//     var ref = recordRef();
//     fetch(...).then(function(d){ if(!stillOnRef(ref)) return; ...write... });
// editingId can change with no click (routeFromHash on Back/Forward, even under an open dialog).
// Null and '' both mean an unsaved record; _recordGen tells two unsaved records apart.
var _recordGen=0;
// Identity of the record open right now, safe to compare across a gap even when it has no id yet.
function recordRef(){ return {id:(editingId==null?'':editingId),gen:_recordGen}; }
function stillOnRef(ref){
  return !!ref && ref.gen===_recordGen && String(ref.id)===String(editingId==null?'':editingId);
}
// For records that definitely have an id. Use recordRef/stillOnRef anywhere a new record can occur.
function stillOnRecord(id){
  try{
    var cur=(editingId==null?'':editingId), want=(id==null?'':id);
    return String(cur)===String(want);
  }catch(e){ return false; }
}
// Runs fn only if `id` is still the record on screen. Returns whether it ran, so a caller can
// report a skip rather than assume success.
function whenStillOnRecord(id,fn){
  if(!stillOnRecord(id))return false;
  fn();
  return true;
}
function escHtml(v){
  return String(v==null?'':v)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
// For a value inside a single-quoted JS string inside an HTML attribute. Escape backslash FIRST or
// the quote escape can be neutralised. Prefer data-* attributes and listeners.
function escJsAttr(v){
  return escHtml(String(v==null?'':v).replace(/\\/g,'\\\\').replace(/'/g,"\\'"));
}

// Telemetry leaves our control, so drop any property whose KEY looks like PHI, whatever a call site
// passes. `user` is exempt: it is workforce identity, not patient data.
var _AI_PHI_KEY = /name|client|carrier|plan|email|phone|address|street|city|zip|county|dob|ssn|medicare|medicaid|routing|account|card|premium|income|referrer|employer|notes|file/i;
function _aiScrub(props) {
  var out = {};
  if (!props) return out;
  try {
    for (var k in props) {
      if (!Object.prototype.hasOwnProperty.call(props, k)) continue;
      if (!_AI_PHI_KEY.test(k)) out[k] = props[k];
    }
  } catch (e) { return {}; }
  return out;
}
function aiTrack(name, props) {
  try {
    var ai = window.appInsights;
    if (ai && ai.trackEvent) {
      var a1 = _activeAccount();
      var user = a1 ? a1.username : 'unknown';
      ai.trackEvent({ name: name }, Object.assign({ user: user, site: 'crm' }, _aiScrub(props)));
    }
  } catch (e) { /* silent */ }
}

// HIPAA idle sign-out: warn at 43 min, sign out at 45. Only click/keydown/touchstart count, so cursor
// drift cannot keep an unattended session alive. Armed once the API token has resolved.
var _sessionTimer=null, _sessionWarnTimer=null;
var SESSION_TIMEOUT_MS = 45 * 60 * 1000;
var SESSION_WARN_MS    = 43 * 60 * 1000;
function resetSessionTimer(){
  clearTimeout(_sessionTimer);clearTimeout(_sessionWarnTimer);
  if(!_apiToken)return; // only enforce once signed in
  _sessionWarnTimer=setTimeout(function(){
    try{toast('Session expiring in 2 minutes. Click anywhere to stay signed in.','info');}catch(e){}
  },SESSION_WARN_MS);
  _sessionTimer=setTimeout(function(){
    aiTrack('SessionTimeout',{reason:'inactivity'});
    try{toast('Signed out due to inactivity','error');}catch(e){}
    signOut();
  },SESSION_TIMEOUT_MS);
}
['click','keydown','touchstart'].forEach(function(ev){
  document.addEventListener(ev,resetSessionTimer,{passive:true,capture:true});
});

// Sign-out wipes every crm_* / crmCarriers / lch_* key except the non-PHI preferences listed here,
// so a key added later is covered automatically; the rest comes back from AppSettings.
// crm_todos is a temporary exception: until migrateLegacyTodos hands it to the server it is the only
// copy of the agent's tasks. The migration deletes it once the server accepts every row.
var _KEEP_ON_SIGNOUT = /(_col_widths|_page_size|_collapsed)$|^crm_report_columns$|^crm_todos$|^lch_client_cols$|^lch_task_who$/;
// Bumped on sign-out: an export or file open still in flight when it happens is dropped.
var _sessionGen=0;
function clearCRMStorage() {
  _sessionGen++;
  try {
    Object.keys(localStorage)
      .filter(function(k){
        return (k.indexOf('crm_') === 0 || k.indexOf('crmCarriers') === 0 || k.indexOf('lch_') === 0)
               && !_KEEP_ON_SIGNOUT.test(k);
      })
      .forEach(function(k){ try{ localStorage.removeItem(k); }catch(e){} });
  } catch (e) { /* storage unavailable — nothing to wipe */ }
  // PHI also sits in memory: the roster, and decrypted ssn/card/bank in the open form. Clear it
  // explicitly rather than relying on the logout redirect to discard the page.
  try { clients = []; carriers = []; _carriersState = ''; _carriersLoose = []; _planPick = null; closeCarForm(); } catch (e) {}
  try { _listsReset(); } catch (e) {}
  try { closeTaskPanel(true); _hideUndo(); _todos = []; _taskFound = null; _tasksState = ''; } catch (e) {}
  try {
    document.querySelectorAll('#viewForm input, #viewForm textarea, #viewTodo input').forEach(function(el){
      if (el.type !== 'checkbox' && el.type !== 'radio' && el.type !== 'button') el.value = '';
    });
  } catch (e) {}
  // Every other copy of client data, and any answer still on its way (a new generation drops it).
  try { hideSecret(); _recordGen++; editingId = null; _rowVersion = null; _recordViewRow = null; _formRecords = null; _loadedSecrets = {}; } catch (e) {}
  try { csvHeaders = []; csvData = []; _reportLast = null; _advSearchResults = []; } catch (e) {}
  try {
    ['viewRecord', 'printArea', 'membersContainer', 'clientDocsSection', 'clientAuditSection', 'deletedClientsList', 'reportTableBody', 'advSearchResults', 'clientTableBody', 'todoListContainer', 'todoClientNote']
      .forEach(function(id){ var el = document.getElementById(id); if (el) el.innerHTML = ''; });
    document.body.classList.add('signed-out');
  } catch (e) {}
}

var msalInstance=null,_apiTokenTimer=null,clients=[],editingId=null,csvHeaders=[],csvData=[],carriers=[];

// ── MSAL authentication ────────────────────────────────────────
function initMSAL(){
  // sessionStorage, not localStorage: tokens must not outlive the PHI they unlock, and the sign-out
  // wipe does not touch msal.* keys. Cost: each tab does its own silent sign-in.
  var config={auth:{clientId:SP_CLIENT_ID,authority:'https://login.microsoftonline.com/'+SP_TENANT_ID,redirectUri:REDIRECT_URI},cache:{cacheLocation:'localStorage',storeAuthStateInCookie:true}};
  msalInstance=new msal.PublicClientApplication(config);
  msalInstance.initialize().then(function(){
    msalInstance.handleRedirectPromise().then(function(resp){
      if(resp&&resp.account){onSignedIn(resp.account);return;}
      var accounts=msalInstance.getAllAccounts();
      var active=null;try{active=msalInstance.getActiveAccount();}catch(e){}
      // Never "the first cached account": with more than one on this browser and none chosen, sign in again
      // and pick.
      var pickFrom=active?[active]:accounts;
      if(pickFrom.length===1){
        setAuthMsg('Signing you in…');
        onSignedIn(pickFrom[0]);
      } else {
        // No cached account — reveal the Sign In button
        showAuthScreen();
      }
    }).catch(function(){showAuthScreen();});
  });
}
/* Show the login wall with the Sign In button. While MSAL is checking silent
   auth we leave the button hidden and show 'Verifying authentication…'. */
function setAuthMsg(text){var m=document.getElementById('authScreenMsg');if(m)m.textContent=text||'';}
function showAuthScreen(){
  var scr=document.getElementById('authScreen'),btn=document.getElementById('authScreenBtn');
  if(scr)scr.style.display='flex';
  document.getElementById('mainApp').style.display='none';
  setAuthMsg('Sign in with your Microsoft 365 account to continue');
  if(btn)btn.style.display='inline-block';
}
// Signed out (or switched account) in another tab: this tab follows, rather than going on as someone gone.
window.addEventListener('storage',function(){
  if(!_signedInId||!msalInstance)return;
  var all=[];try{all=msalInstance.getAllAccounts()||[];}catch(e){}
  if(!all.some(function(x){return x.homeAccountId===_signedInId;})){clearCRMStorage();window.location.reload();}
});
function onSignedIn(account){
  var email=(account&&(account.username||account.name||'')).toLowerCase();
  if(!ALLOWED_USERS.map(function(u){return u.toLowerCase();}).includes(email)){
    // Show the denial inline on the loginWall so the user sees why before auto sign-out.
    document.getElementById('authScreen').style.display='flex';
    document.getElementById('mainApp').style.display='none';
    setAuthMsg('');
    var btn=document.getElementById('authScreenBtn');if(btn)btn.style.display='none';
    var scr=document.getElementById('authScreen');
    var existing=document.getElementById('authDeniedNote');if(existing)existing.remove();
    var note=document.createElement('div');
    note.id='authDeniedNote';
    note.style.cssText='max-width:420px;text-align:center;padding:16px 20px;background:#FEECEC;border:1px solid #E7B4B4;border-radius:8px;color:#222;font-size:13px;line-height:1.6;';
    note.innerHTML='<div style="color:#B91C1C;font-weight:700;font-size:14px;margin-bottom:6px;">Access denied</div>'+
      'The account <strong>'+escHtml(email)+'</strong> is not authorized for this application. Signing you out…';
    scr.appendChild(note);
    try{toast('Access denied for '+email,'error');}catch(e){}
    // §164.308(a)(1)(ii)(D) — an unauthorized access attempt is a reviewable event. It existed
    // only as a toast that vanished in 3 seconds.
    try{logActivity('auth','ACCESS DENIED for '+email);}catch(e){}
    setTimeout(function(){msalInstance.logoutRedirect({redirectUri:REDIRECT_URI});},4000);
    return;
  }
  // Another account than the one this page was signed in as: nothing of the last person stays on screen.
  if(_signedInId&&account.homeAccountId!==_signedInId){clearCRMStorage();window.location.reload();return;}
  _signedInId=account.homeAccountId||null;
  try{msalInstance.setActiveAccount(account);}catch(e){}
  document.getElementById('authScreen').style.display='none';
  document.getElementById('mainApp').style.display='flex';
  document.getElementById('userEmail').textContent=email;
  aiTrack('UserSignIn',{email:email});
  // Tag every subsequent App Insights event with this user so we can correlate
  // errors / usage to a specific person when debugging.
  try{window._aiUser=email;if(window.appInsights&&window.appInsights.setAuthenticatedUserContext)window.appInsights.setAuthenticatedUserContext(email);}catch(e){}
  refreshApiToken().then(function(){
    try{loadLists();}catch(e){} try{loadCarriers();}catch(e){} resetSessionTimer(); loadClients(); routeFromHash();
    // Migrate first, THEN load: anything still on this device has to reach the server before the
    // server's list replaces the in-memory one, or it is lost.
    try{migrateLegacyTodos().then(loadTasksAPI);}catch(e){} });
}
/* Hash-based deep links so URLs like /#/client/<id> open that client directly.
   Enables bookmarking and sharing a link to a specific record. */
function routeFromHash(){
  var h=(window.location.hash||'').replace(/^#/,'');
  var m=h.match(/^\/client\/(.+)$/);
  if(!m)return;
  var id=decodeURIComponent(m[1]);
  // editClient sets this hash itself; reopening here logged a second ePHI access per open.
  var form=document.getElementById('viewForm'),rec=document.getElementById('viewRecord');
  if(String(id)===String(editingId)&&((form&&form.style.display!=='none')||(rec&&rec.style.display!=='none')))return;
  // Wait a tick for clients to be in memory if we just loaded them
  var tryOpen=function(attempts){
    var c=(clients||[]).find(function(x){return String(x._id)===String(id);});
    if(c){editClient(id);}
    else if(attempts>0){setTimeout(function(){tryOpen(attempts-1);},250);}
  };
  tryOpen(8);
}
window.addEventListener('hashchange',routeFromHash);
var API_SCOPE='api://'+API_APP_ID+'/user_impersonation';
// Only Graph scopes in loginRedirect — API_SCOPE from different resource causes 400 on token endpoint.
// refreshApiToken() acquires API token silently after login (admin consent already granted).
function signIn(){msalInstance.loginRedirect({scopes:['openid','profile'],redirectUri:REDIRECT_URI,prompt:'select_account'});}
function signOut(){
  aiTrack('UserSignOut',{});
  // keepalive on the audit POST lets it survive the logout redirect below.
  try{logActivity('auth','Signed out');}catch(e){}
  _importRun=null;_importFailedRows=[];_importFailedMapping=null;
  clearCRMStorage();
  clearTimeout(_sessionTimer);clearTimeout(_sessionWarnTimer);
  clearTimeout(_apiTokenTimer);_apiTokenTimer=null;
  _apiToken=null;
  msalInstance.logoutRedirect({redirectUri:REDIRECT_URI});
}

// ── API HELPERS ────────────────────────────────────────────────
// ── AUDIT (HIPAA §164.312(b)) ──
// scope:'health' is REQUIRED, or rows land in Home Care's AuditLog (separate legal entities).
// `who`/`actor` are set server-side from the signed-in identity, so a caller cannot forge them.
function currentUserEmail(){
  try{
    var a=_activeAccount();
    return (a&&a.username)||'Unknown';
  }catch(e){return 'Unknown';}
}
// MUST match what documents.js writes for clientType=health:
//   LTRIM(RTRIM(ISNULL(first_name,'') + ' ' + ISNULL(last_name,'')))
// client_name is the audit search's only key; a mismatch splits one client's history in two.
function _auditName(c){
  if(!c)return '';
  return String((c.f_firstName||'')+' '+(c.f_lastName||'')).trim();
}
// The audit trail is server-side only. Purge the old localStorage mirror on startup: nothing read
// it, and it left patient names on disk.
function purgeLegacyAuditLog(){try{localStorage.removeItem('crm_audit');}catch(e){}}
// Resolves true once the row is written. With `stopped` (an export or print waiting on it), a failure
// says the output was stopped instead.
function _postAuditRecord(body,stopped){
  // A failure here must be VISIBLE. A silently-dropped audit row is worse than a failed save:
  // the action still happened, and nothing records it.
  var fail=function(why){toast(stopped?stopped+' The audit log could not be written'+why+'. Try again.':'Audit log write failed'+why+' — this action was not recorded.','error',15000);return false;};
  if(!_apiToken)return Promise.resolve(fail(' (not signed in)'));
  return fetch(API_BASE+'/audit',{
    method:'POST',headers:apiHeaders(),
    body:JSON.stringify(Object.assign({scope:'health'},body)),
    keepalive:true   // survives a sign-out redirect or tab close
  }).then(function(r){return r.ok?true:fail(' ('+r.status+')');},function(){return fail('');});
}
// Exports and prints: the file or print dialog only after the audit row is written.
function _logThen(type,text,go){
  var gen=_sessionGen;
  return _postAuditRecord({event_type:type,client_name:'',action:text},'Nothing was exported.').then(function(ok){if(ok&&gen===_sessionGen)go();});
}
// clientId is what the row is FOUND by; the name is kept as what the record was called at the time.
// Two patients can share a name, and a rename used to orphan a patient's whole history.
function addAuditEntry(clientName,action,clientId){
  return _postAuditRecord({event_type:'audit',client_name:clientName,action:action,client_id:(clientId==null?'':clientId)});
}
// Global (non-client) events — exports, sign-in/out, denied access. client_name:'' keeps them
// out of any one client's tab while still being in the trail.
function logActivity(type,text){ _postAuditRecord({event_type:type,client_name:'',action:text}); }

// ── Settings lists ─────────────────────────────────────────────
// People, lead sources, plan types and medications: each entry is its own record on the server, with a version.
// Every picker is filled from here, and the lists below hold only what can be picked today.
var _lists={person:[],lead_source:[],plan_type:[],medication:[]},_listsState='',_listSeq=0;   // '' not asked yet, 'loading', 'ready', 'failed'
var _me='',_isOwner=false;             // who the server says this sign-in is
var _PREF_START={opening_page:'dashboard',clients_start:'everyone',retry_days:2};
var _prefs=Object.assign({},_PREF_START),_prefsUsed=false;
var _teamNames=[],_settingsAgents=[],_settingsLeadSources=[],_settingsPlanTypes=[],_customMeds=[];
function _listsReset(){
  _lists={person:[],lead_source:[],plan_type:[],medication:[]};_listsState='';_listSeq++;
  _me='';_isOwner=false;_prefs=Object.assign({},_PREF_START);_prefsUsed=false;_listUsage=null;
  _teamNames=[];_settingsAgents=[];_settingsLeadSources=[];_settingsPlanTypes=[];_customMeds=[];
}
// Alphabetical, "Other" last.
function _byName(a,b){
  var o=function(v){return _rlo(v)==='other'?1:0;};
  return o(a)-o(b)||String(a).localeCompare(String(b),undefined,{sensitivity:'base'});
}
function _listEntries(k){return (_lists[k]||[]).slice().sort(function(a,b){return _byName(a.name,b.name);});}
function _listNames(k){return _listEntries(k).filter(function(e){return !e.hidden;}).map(function(e){return e.name;});}
// By its name today or one it used to have.
function _listByName(k,name){
  var n=_rlo(name),all=_lists[k]||[];if(!n)return null;
  return all.filter(function(e){return _rlo(e.name)===n;})[0]||all.filter(function(e){return (e.old_names||[]).some(function(o){return _rlo(o)===n;});})[0]||null;
}
function _listsDerive(){
  _teamNames=_listNames('person');
  _settingsAgents=_listEntries('person').filter(function(e){return !e.hidden&&e.role!=='Staff';}).map(function(e){return e.name;});
  _settingsLeadSources=_listNames('lead_source');_settingsPlanTypes=_listNames('plan_type');_customMeds=_listNames('medication');
  applySettingsToDropdowns();_setDraw();
  renderTodos();_dashRefresh();renderReminderBanner();
}
function loadLists(){
  if(!_apiToken)return Promise.resolve();
  var gen=_sessionGen,seq=_listSeq;
  if(_listsState!=='ready')_listsState='loading';
  return fetch(API_BASE+'/health-lists',{headers:apiHeaders()}).then(_apiOk).then(function(r){return r.json();}).then(function(d){
    if(gen!==_sessionGen)return;
    if(seq!==_listSeq)return loadLists();   // something was saved meanwhile: this answer is older
    Object.keys(_lists).forEach(function(k){_lists[k]=(d.lists&&d.lists[k])||[];});
    _me=d.me||'';_isOwner=!!d.owner;_prefs=Object.assign({},_PREF_START,d.preferences);
    _listsState='ready';_listsDerive();
    if(!_prefsUsed){_prefsUsed=true;_usePrefs();}
  }).catch(function(e){
    if(gen!==_sessionGen)return;
    if(_listsState!=='ready'){
      _listsState='failed';
      toast('The agent, lead source and plan type lists could not be loaded ('+((e&&e.message)||'network error')+'). Reload the page to try again.','error',15000);
    }
    _setDraw();
  });
}
// Once per sign-in: the page and the clients this person starts on. Whatever they already opened stays.
function _usePrefs(){
  var f=document.getElementById('filterAgent'),me=_myClientAgent(),add=document.getElementById('todoTaskInput');
  if(add&&!add.value)resetTaskAdd();   // it starts on them, and until now nobody knew who they are
  if(_prefs.clients_start==='mine'&&me&&f&&!f.value){f.value=me;if(!_clientsNotReady())filterClients();}
  var page={clients:'clients',tasks:'todo'}[_prefs.opening_page];
  if(page&&_viewSeq===0&&!/^#\/client\//.test(window.location.hash||''))showView(page);
}
// The signed-in person, by the name on the team list; '' when the list doesn't have them.
function _myAgent(){return _teamNames.indexOf(_me)>=0?_me:'';}
function _myClientAgent(){return _settingsAgents.indexOf(_me)>=0?_me:'';}
function apiHeaders(){var h={'Content-Type':'application/json'};if(_apiToken)h['Authorization']='Bearer '+_apiToken;return h;}
function authUploadHeaders(){return _apiToken?{'Authorization':'Bearer '+_apiToken}:{};}
// The one account this session signed in as. Every token is asked for that account and checked on the way
// back; a token that arrives after sign-out (another session generation) is thrown away.
var _signedInId=null;
function _activeAccount(){
  if(!msalInstance)return null;
  var a=null;try{a=msalInstance.getActiveAccount&&msalInstance.getActiveAccount();}catch(e){}
  if(a&&(!_signedInId||a.homeAccountId===_signedInId))return a;
  if(_signedInId){var all=[];try{all=msalInstance.getAllAccounts()||[];}catch(e){}return all.filter(function(x){return x.homeAccountId===_signedInId;})[0]||null;}
  return null;
}
async function refreshApiToken(){
  if(!msalInstance)return;
  var acct=_activeAccount();if(!acct)return;
  var gen=_sessionGen;
  var take=function(res){
    if(gen!==_sessionGen||!res||!res.account||res.account.homeAccountId!==acct.homeAccountId)return false;
    _apiToken=res.accessToken;
    var ttl=res.expiresOn?(res.expiresOn.getTime()-Date.now()-600000):3000000;
    // Keep the handle: an uncancelled refresh timer re-acquires a token after sign-out and defeats the
    // idle sign-out.
    clearTimeout(_apiTokenTimer);
    _apiTokenTimer=setTimeout(refreshApiToken,Math.max(ttl,60000));
    return true;
  };
  try{
    take(await msalInstance.acquireTokenSilent({scopes:[API_SCOPE],account:acct}));
  }catch(e){
    if(gen!==_sessionGen)return;
    console.warn('API token silent refresh failed, opening consent popup:',e);
    try{take(await msalInstance.acquireTokenPopup({scopes:[API_SCOPE],account:acct,loginHint:acct.username}));}
    catch(e2){console.warn('API token popup also failed:',e2);}
  }
}

// ── DATA MAPPING (form fields ↔ DB columns) ────────────────────
function clientToDbRow(d){
  return {
    first_name:d.f_firstName, middle_initial:d.f_mi, last_name:d.f_lastName,
    dob:d.f_dob, age:parseInt(d.f_age)||null, gender:d.f_gender,
    ssn:d.f_ssn, relation:d.f_relation, marital_status:d.f_marital,
    tobacco:d.f_tobacco, height:d.f_height, weight:d.f_weight, insured:d.f_insured,
    phone:d.f_phone, phone_ext:d.f_phoneExt, alt_phone:d.f_altPhone, alt_phone_ext:d.f_altPhoneExt, email:d.f_email, email2:d.f_email2,
    res_address:d.f_resAddress, res_zip:d.f_resZip, res_city:d.f_resCity,
    res_state:d.f_resSt, res_county:d.f_resCounty,
    same_address:d.f_sameAddress?1:0,
    bill_address:d.f_billAddress, bill_zip:d.f_billZip, bill_city:d.f_billCity,
    // The server keeps the purpose as its own field; one without that field ignores it and goes by the tag.
    second_address_purpose:d.f_addressPurpose, preferred_language:d.f_language,
    bill_state:d.f_billSt, bill_county:d.f_billCounty,
    plan_name:d.f_planName, plan_type:d.f_planType, plan_carrier:d.f_planCarrier, plan_network:d.f_type,
    plan_level:d.f_level, deductible:d.f_deductible, comoop:d.f_comoop,
    total_premium:d.f_totalPremium, subsidy:d.f_subsidy, premium:d.f_premium, app_fee:d.f_appFee,
    has_medicare:d.f_hasMedicare?1:0,
    medicare_num:d.f_medicareNum, medicare_a_eff:d.f_medicareA, medicare_b_eff:d.f_medicareB,
    has_medicaid:d.f_hasMedicaid?1:0, medicaid_num:d.f_medicaid, medicaid_eff:d.f_medicaidEff,
    // undefined, not 0, when the form did not supply it: the backend only updates columns present in
    // the body, and 0 is a real value that would clear the flag on every save.
    waive_dental:d.f_waiveDental===undefined?undefined:(d.f_waiveDental?1:0), total_monthly:d.f_totalMonthly,
    health_pay_date:d.f_healthPayDate, health_effective:d.f_healthEffective,
    ancil_pay_date:d.f_ancilPayDate, ancil_effective:d.f_ancilEffective,
    dental_pay_date:d.f_dentalPayDate, dental_effective:d.f_dentalEffective,
    total_first_month:d.f_totalFirstMonth,
    primary_employer:d.f_primaryEmployer, primary_income:d.f_primaryIncome,
    spouse_employer:d.f_spouseEmployer, spouse_income:d.f_spouseIncome,
    other_income1:d.f_otherIncome1, other_income_amt1:d.f_otherIncomeAmt1,
    other_income2:d.f_otherIncome2, other_income_amt2:d.f_otherIncomeAmt2,
    other_income3:d.f_otherIncome3, other_income_amt3:d.f_otherIncomeAmt3,
    total_income:d.f_totalIncome,
    emergency_name:d.f_emergencyName, emergency_relation:d.f_emergencyRelation,
    emergency_phone:d.f_emergencyPhone,
    bank_name:d.f_bankName, account_type:d.f_accountType,
    routing:d.f_routing, account_num:d.f_account, account_name:d.f_accountName,
    card_type:d.f_cardType, card_number:d.f_cardNumber, card_exp:d.f_cardExp,
    pays_self:!_paysSelfSupported||d.f_paysSelf===undefined?undefined:(d.f_paysSelf?1:0),
    agent:d.f_agent, submitted_by:d.f_submittedBy, application_date:d.f_date,
    lead_source:d.f_leadSource, lead_date:d.f_leadDate,
    mothers_maiden:d.f_mothersMaiden, notes:d.f_notes,
    // Their own columns on a newer server, which then takes the markers out of notes / lead_source.
    status:clientStatus(d), referred_by:_referredByOf(d.f_leadSource),
    app_state:_appTrackSupported?(d.f_appState||null):undefined,
    members_json:JSON.stringify(d.members||[]),
    doctors_json:JSON.stringify(d.doctors||[]),
    medications_json:JSON.stringify(d.meds||[]),
    ancil_plans_json:JSON.stringify(d.ancilPlans||[]),
    // Same for the Home Care link: null is a real value and would unlink on every save. An empty string
    // still sends null, so an intentional unlink works.
    homecare_client_id:d.f_homecareClientId===undefined?undefined:(parseInt(d.f_homecareClientId)||null),
  };
}
// Set once the server sends preferred_language (backend with the Phase 1 fields); until then a typed
// language would be dropped on save, so its box stays hidden.
var _contactFieldsSupported=false;
var _paysSelfSupported=false;   // the same, for "pays the bill on their own"
function _syncContactFields(){
  var ps=document.getElementById('paysSelfField');if(ps)ps.style.display=_paysSelfSupported?'':'none';
  var b=document.getElementById('f_language'),box=b&&b.closest('.field');
  if(box)box.style.display=_contactFieldsSupported?'':'none';
}
function dbRowToClient(row){
  if(row&&row.preferred_language!==undefined)_contactFieldsSupported=true;
  var c={
    _id:row.id,
    f_firstName:row.first_name, f_mi:row.middle_initial, f_lastName:row.last_name,
    f_dob:row.dob, f_age:row.age, f_gender:row.gender, f_ssn:row.ssn,
    // list rows carry only masked last-4s; the full values arrive via GET /{id}
    f_ssnLast4:row.ssn_last4, f_cardLast4:row.card_last4,
    f_relation:row.relation, f_marital:row.marital_status,
    f_tobacco:row.tobacco, f_height:row.height, f_weight:row.weight, f_insured:row.insured,
    f_phone:row.phone, f_phoneExt:row.phone_ext, f_altPhone:row.alt_phone, f_altPhoneExt:row.alt_phone_ext, f_email:row.email, f_email2:row.email2,
    f_resAddress:row.res_address, f_resZip:row.res_zip, f_resCity:row.res_city,
    f_resSt:row.res_state, f_resCounty:row.res_county,
    f_sameAddress:!!row.same_address,
    f_billAddress:row.bill_address, f_billZip:row.bill_zip, f_billCity:row.bill_city,
    f_addressPurpose:row.second_address_purpose, f_language:row.preferred_language,
    f_billSt:row.bill_state, f_billCounty:row.bill_county,
    f_planName:row.plan_name, f_planType:row.plan_type, f_planCarrier:row.plan_carrier, f_type:row.plan_network,
    f_level:row.plan_level, f_deductible:row.deductible, f_comoop:row.comoop,
    f_totalPremium:row.total_premium, f_subsidy:row.subsidy, f_premium:row.premium,
    f_appFee:row.app_fee,
    f_hasMedicare:!!row.has_medicare, f_medicareNum:row.medicare_num,
    f_medicareA:row.medicare_a_eff, f_medicareB:row.medicare_b_eff,
    f_hasMedicaid:!!row.has_medicaid, f_medicaid:row.medicaid_num, f_medicaidEff:row.medicaid_eff,
    f_waiveDental:!!row.waive_dental, f_totalMonthly:row.total_monthly,
    f_healthPayDate:row.health_pay_date, f_healthEffective:row.health_effective,
    f_ancilPayDate:row.ancil_pay_date, f_ancilEffective:row.ancil_effective,
    f_dentalPayDate:row.dental_pay_date, f_dentalEffective:row.dental_effective,
    f_totalFirstMonth:row.total_first_month,
    f_primaryEmployer:row.primary_employer, f_primaryIncome:row.primary_income,
    f_spouseEmployer:row.spouse_employer, f_spouseIncome:row.spouse_income,
    f_otherIncome1:row.other_income1, f_otherIncomeAmt1:row.other_income_amt1,
    f_otherIncome2:row.other_income2, f_otherIncomeAmt2:row.other_income_amt2,
    f_otherIncome3:row.other_income3, f_otherIncomeAmt3:row.other_income_amt3,
    f_totalIncome:row.total_income,
    f_emergencyName:row.emergency_name, f_emergencyRelation:row.emergency_relation,
    f_emergencyPhone:row.emergency_phone,
    f_bankName:row.bank_name, f_accountType:row.account_type,
    f_routing:row.routing, f_account:row.account_num, f_accountName:row.account_name,
    f_cardType:row.card_type, f_cardNumber:row.card_number, f_cardExp:row.card_exp,
    f_agent:row.agent, f_submittedBy:row.submitted_by, f_date:row.application_date,
    f_leadSource:row.lead_source, f_leadDate:row.lead_date,
    f_mothersMaiden:row.mothers_maiden, f_notes:row.notes,
    f_homecareClientId:row.homecare_client_id||'',
    f_rowVersion:row.row_version_hex||'',
  };
  // A newer server keeps status and referral name in their own columns. The page still carries them in
  // the older form ("[STATUS:X]" on the notes, "Referral: name"), which every screen here reads.
  if(row.status!=null&&String(row.status).trim()!=='')
    c.f_notes='[STATUS:'+String(row.status).trim()+']\n'+String(row.notes||'').replace(_STATUS_PREFIX,'');
  if(row.referred_by&&/^referral$/i.test(String(row.lead_source||'').trim()))c.f_leadSource='Referral: '+row.referred_by;
  // The client list's household summary (names, relation, birthday) and whether a bank account is on file.
  if(Array.isArray(row.household))c.household=row.household;
  if(row.own_client_id)c.ownClientId=row.own_client_id;             // the main person has their own Medicare client
  if(row.household_client_id)c.householdId=row.household_client_id; // this is someone's own client
  if(row.has_bank!==undefined)c.f_hasBank=!!row.has_bank;
  if(row.consent_count!==undefined)c.f_consentCount=Number(row.consent_count)||0;
  if(row.soa_count!==undefined)c.f_soaCount=Number(row.soa_count)||0;
  if(row.soa_members!==undefined){try{c.f_soaMembers=JSON.parse(row.soa_members||'[]');}catch(e){c.f_soaMembers=[];}}
  if(Array.isArray(row.plans))c.plans=row.plans;
  var hp=_renewPlan(c)||_currentHealth(c);c.f_planYear=hp?hp.plan_year||(Array.isArray(row.plans)?'':+_isoDay(hp.effective_date).slice(0,4)||''):'';
  if(row.pays_self!==undefined){_paysSelfSupported=true;c.f_paysSelf=!!row.pays_self;}
  if(row.source_id)c.f_sourceId=row.source_id;
  // The "Application complete" tracker, where the server has it (Round E).
  if(Object.prototype.hasOwnProperty.call(row,'app_state')){
    _appTrackSupported=true;
    c.f_appState=row.app_state||'';c.f_appReviewedBy=row.app_reviewed_by||'';c.f_appReviewedAt=row.app_reviewed_at||'';c.f_appPdfAt=row.app_pdf_at||'';
  }
  if(row.created_at)c.f_created=row.created_at;
  // A list that can't be read shows as empty but is named in _unreadable, so the open blocks saving.
  c._unreadable=[];
  [['members','members_json','household members'],['doctors','doctors_json','doctors'],
   ['meds','medications_json','medications'],['ancilPlans','ancil_plans_json','ancillary plans']].forEach(function(x){
    var v;try{v=JSON.parse(row[x[1]]||'[]');}catch(e){v=null;}
    if(Array.isArray(v))c[x[0]]=v;else{c[x[0]]=[];c._unreadable.push(x[2]);}
  });
  return c;
}

// Loads can overlap (a save, a revalidate, a sign-in); only the newest one's answer is used. Sign-out also
// drops one still in flight.
var _clientsLoadSeq=0;
var _clientsLoadFailed=false;
// Until the first list arrives, the pages say so rather than showing nothing or zeros. '' once it has.
function _clientsNotReady(){
  if(_lastClientsFetch||clients.length)return '';
  return _clientsLoadFailed?'The client list could not be loaded. Reload the page to try again.'
    :'Loading clients… The first load of the day can take up to a minute.';
}
function loadClients(){
  var seq=++_clientsLoadSeq,gen=_sessionGen;
  var current=function(){return seq===_clientsLoadSeq&&gen===_sessionGen;};
  fetch(API_BASE+'/health-clients',{headers:apiHeaders()})
  .then(_apiOk)
  .then(function(r){if(!current())return null;_noteRecordsServer(r);return r.json();})
  .then(function(data){
    if(!data||!current())return;
    clients=data.map(function(row){return dbRowToClient(row);});
    _setDashSupported(!data.length||Object.prototype.hasOwnProperty.call(data[0],'household'));
    // Seed the filtered-results cache so sort/pagination work before any filter is applied
    _clientFilteredCache=clients.slice();
    _lastClientsFetch=Date.now();_clientsLoadFailed=false;
    // If any filter is currently active, re-run it against the new data so state is preserved
    var anyFilter=false;
    ['searchInput','searchSSN4','filterAgent','filterPlan','filterSpecial','filterYear','filterLeadSource','filterStatus'].forEach(function(id){
      var el=document.getElementById(id);if(el&&el.value)anyFilter=true;
    });
    _fillFilters();
    if(anyFilter)filterClients();else renderClientTable(clients);
    renderReportCards();renderReminderBanner();refreshReferrerDatalist();_dashRefresh();renderTodos();
    renderSidebarRecent(); // names only resolvable once clients are in memory
  }).catch(function(e){
    if(!current())return;   // a newer load is on its way, or the user signed out
    // Surface a failed reload. The roster already in memory is left alone: stale but labelled beats
    // blank.
    console.error('Load error:',e);
    _clientsLoadFailed=true;_dashRefresh();
    var cv=document.getElementById('viewClients');if(cv&&cv.style.display!=='none'&&_clientsNotReady())renderClientTable(clients);
    toast('Could not refresh the client list ('+(e&&e.message||'network error')+'). What you see may be out of date.','error',10000);
  });
}
// Reject on non-2xx. The backend's 500 body is valid JSON, so without this a failed save resolved
// and took the success path. Surface the server's message when it sends one.
// Same rules as the server (health-validate.js): the problem with one value, or null. Never echoes it.
function _luhn(d){var s=0;for(var i=0;i<d.length;i++){var n=+d[d.length-1-i];if(i%2){n*=2;if(n>9)n-=9;}s+=n;}return s%10===0;}
function _abaOk(d){var w=[3,7,1],s=0;for(var i=0;i<9;i++)s+=(+d[i])*w[i%3];return s%10===0;}
var _SENSITIVE_RULES={
  ssn:function(d){return /^\d{9}$/.test(d)&&!/^0{9}$/.test(d)?null:'must be 9 digits';},
  card_number:function(d){return !/^\d{13,19}$/.test(d)?'must be 13 to 19 digits':_luhn(d)?null:'is not a valid card number (check the digits)';},
  routing:function(d){return !/^\d{9}$/.test(d)?'must be 9 digits':_abaOk(d)?null:'is not a valid routing number (check the digits)';},
  account_num:function(d){return /^\d{4,17}$/.test(d)?null:'must be 4 to 17 digits';}
};
function _sensitiveProblem(field,v){
  if(v==null||String(v).trim()===''||/•/.test(String(v))||String(v).indexOf('enc:')===0)return null;
  if(field==='card_exp'){var x=String(v).trim().match(/^(\d{1,2})\s*\/\s*(\d{2}|\d{4})$/);return x&&+x[1]>=1&&+x[1]<=12?null:'must be MM/YY';}
  var rule=_SENSITIVE_RULES[field];
  return rule?rule(String(v).replace(/[\s-]/g,'')):null;
}
var _SENSITIVE_FORM=[['f_ssn','ssn','SSN'],['f_cardNumber','card_number','Card number'],['f_cardExp','card_exp','Card expiration'],
  ['f_routing','routing','Routing number'],['f_account','account_num','Account number']];
// The problems on a form before saving, as text, or ''.
function _moneyProblem(v,noNeg){
  var t=String(v==null?'':v).trim();
  if(!t)return '';
  if(t.replace(/[^.]/g,'').length>1)return 'is not a valid amount';
  if(noNeg&&/^-|^\$?\s*-|-\$/.test(t)&&parseFloat(t.replace(/[^0-9.]/g,''))>0)return 'can\'t be negative';
  return '';
}
function _formNumberProblems(data){
  var out=[];
  _SENSITIVE_FORM.forEach(function(f){var p=_sensitiveProblem(f[1],data[f[0]]);if(p)out.push(f[2]+' '+p);});
  [['f_premium','Premium',1],['f_totalPremium','Total Premium',1],['f_subsidy','Subsidy',1]].forEach(function(f){
    var p=_moneyProblem(data[f[0]],f[2]);if(p)out.push(f[1]+' '+p);
  });
  document.querySelectorAll('.ancil-row-data [data-field="premium"]').forEach(function(el,i){
    var p=_moneyProblem(el.value,1);if(p)out.push('Other plan '+(i+1)+' premium '+p);
  });
  document.querySelectorAll('input.needs-check[oninput*="fmtMoney"]').forEach(function(el){
    if(String(el.value||'').replace(/[^.]/g,'').length>1)out.push('an amount ('+el.value+') is not valid');
  });
  ((data._records&&data._records.members)||[]).forEach(function(m,i){
    var p=_sensitiveProblem('ssn',m&&m.ssn);if(p)out.push('Household member '+(i+1)+(m.first_name?' ('+m.first_name+')':'')+' SSN '+p);
  });
  return out.join('; ');
}
// No answer came back (connection dropped, gateway timeout): the request may or may not have landed.
function _lostAnswer(e){return !!e&&(!e.status||e.status===502||e.status===504);}
function _apiOk(r){
  if(r.ok)return r;
  return r.json().catch(function(){return null;}).then(function(body){
    var msg=(body&&body.error)||('HTTP '+r.status);
    if(body&&body.detail)msg+=' — '+body.detail;
    var err=new Error(msg);
    // Carry the status so callers can distinguish a lost-update conflict (409) from a
    // generic failure — they need different handling, not just a different message.
    err.status=r.status;
    if(body&&body.current_version)err.currentVersion=body.current_version;
    if(body&&body.current)err.current=body.current;
    if(body&&body.rename)err.rename=body.rename;
    if(body&&body.duplicate_of)err.duplicateOf=body.duplicate_of;
    if(body&&Array.isArray(body.duplicates))err.duplicates=body.duplicates;
    if(body&&Array.isArray(body.row_errors))err.rowErrors=body.row_errors;
    if(body&&body.conflicts&&typeof body.conflicts==='object')err.conflicts=body.conflicts;
    if(body&&body.identity_mismatch)err.identityMismatch=true;
    if(body&&Array.isArray(body.member_identity))err.memberIdentity=body.member_identity;
    if(body&&body.client_identity)err.clientIdentity=true;
    throw err;
  });
}
// The exact name and birthday the operator said are still the same applicant (server asks on a change).
var _applicantConfirmed=null;
function saveClientAPI(data,id,allowDuplicate){
  var body=clientToDbRow(data);
  if(id)body.id=id;
  if(id&&_applicantConfirmed)body.identity_confirmed=_applicantConfirmed;
  if(allowDuplicate)body.allow_duplicate=true;
  // Every update carries the version it was edited from; the server refuses one without it.
  if(id&&_rowVersion)body.expected_version=_rowVersion;
  // The server rebuilds the old copies from the records; sent, members_json would carry masked SSNs.
  if(data._records){body.plans=data._records.plans;body.members=data._records.members;delete body.members_json;delete body.ancil_plans_json;}
  if(!id&&data._opId)body.op_id=data._opId;
  if(!id&&_moveFrom){
    body.from_member={client_id:_moveFrom.client_id,member_id:_moveFrom.member_id,expected_version:_moveFrom.expected_version};
    if(_moveFrom.stays)body.from_member.stays=true;
    // The yes is for these exact values; the server checks them again.
    if(_moveFrom.identity_confirmed)body.from_member.identity_confirmed=_moveFrom.identity_confirmed;
  }
  return fetch(API_BASE+'/health-clients',{method:'POST',headers:apiHeaders(),body:JSON.stringify(body)})
    .then(_apiOk).then(function(r){return r.json();});
}
// The server refuses a delete that doesn't name the version it was decided on, so a stale screen
// can't delete the other agent's newer edit.
function deleteClientAPI(id,version){
  return fetch(API_BASE+'/health-clients/'+encodeURIComponent(id)+'?expected_version='+encodeURIComponent(version||''),{method:'DELETE',headers:apiHeaders()})
    .then(_apiOk);
}

var VIEWS=['viewDashboard','viewClients','viewForm','viewRecord','viewImport','viewReports','viewCarriers','viewAdvSearch','viewTodo','viewSettings','viewRecent'];
function showView(v){
  // Guard against leaving the edit form with unsaved changes
  var form=document.getElementById('viewForm');
  if(form&&form.style.display!=='none'&&_formDirty&&v!=='form_edit'){
    guardUnsavedChanges(function(){_doShowView(v);});
    return;
  }
  _doShowView(v);
}
var _viewSeq=0;
function _doShowView(v){
  _viewSeq++;
  hideSecret();
  VIEWS.forEach(function(id){document.getElementById(id).style.display='none';});
  document.querySelectorAll('.nav-btn').forEach(function(b){b.classList.remove('active');});
  var map={dashboard:'viewDashboard',clients:'viewClients',form_edit:'viewForm',record:'viewRecord',import:'viewImport',reports:'viewReports',carriers:'viewCarriers',advSearch:'viewAdvSearch',todo:'viewTodo',settings:'viewSettings',recent:'viewRecent'};
  var navMap={dashboard:'navDashboard',clients:'navClients',reports:'navReports',carriers:'navCarriers',advSearch:'navAdvSearch',todo:'navTodo',settings:'navSettings',recent:'navRecent'};
  var vid=map[v];if(vid)document.getElementById(vid).style.display='block';
  // Some views (recent) no longer have a sidebar button — guard against null.
  var nid=navMap[v];var nel=nid&&document.getElementById(nid);if(nel)nel.classList.add('active');
  if(vid)document.querySelector('.main').scrollTop=0;
  // Clear the deep-link hash when leaving the edit form so URL matches the view
  if(v!=='form_edit'&&v!=='record'&&window.location.hash){try{history.replaceState(null,'','#');}catch(e){window.location.hash='';}}
  if(_SHARED_VIEWS[v])_refreshShared(v);
  if(v==='carriers'){_car.id=null;loadCarriers();renderCarriers();}
  if(v==='form_edit')setTimeout(wireCopyableFields,50);
  hideDeletedClients();
  if(!_taskPanelDirty())closeTaskPanel(true);
  _closeTaskWhen();
  if(v==='todo'){var tx=document.getElementById('todoTaskInput');if(tx&&!tx.value)resetTaskAdd();renderTodos();}
  if(v==='dashboard')renderDashboard();
  if(v==='clients'&&_clientsNotReady())renderClientTable(clients);
  if(v==='reports'){renderReportCards();loadSavedReports();}
  if(v==='advSearch'){var nr=document.getElementById('navReports');if(nr)nr.classList.add('active');}
  if(v==='settings'||v==='import'){try{_renderImportSwitch();_readImportSwitch();}catch(e){}}
  if(v==='settings')openSettings();
  if(v==='advSearch')populateAdvSearchCarriers();
  if(v==='recent')renderRecentRecords();
}

function openDiscoveryPasteModal(){var m=document.getElementById('discoveryPasteModal');if(m){document.getElementById('discoveryPasteInput').value='';m.style.display='flex';setTimeout(function(){document.getElementById('discoveryPasteInput').focus();},50);}}
function closeDiscoveryPasteModal(){var m=document.getElementById('discoveryPasteModal');if(m)m.style.display='none';}

// Parse a filled discovery template into a client + members. Labels end in "-" or ":", blanks are
// skipped, and Spouse/Child blocks only create members when they hold data.
// Every recognised label, so a list item with a dash ("Metformin 500mg - twice daily") is not taken
// for a label. Arrays + indexOf so a value like "constructor" can't test truthy.
var _DISCOVERY_LABELS=['rx','medications','primary dr','primary doctor','specialist','dr visits',
  'lead source','phone number','phone','inquiry date','lead date','time','name','email','state',
  'zip','county','household income','date of birth','gender','m/f'];
var _DISCOVERY_NORM_LABELS=['dob','age','mf','tobacco','height','weight'];
function _isDiscoveryLabel(label,norm){
  return _DISCOVERY_LABELS.indexOf(label)!==-1||_DISCOVERY_NORM_LABELS.indexOf(norm)!==-1;
}
function parseDiscoveryText(text){
  var lines=(text||'').split(/\r?\n/);
  var section='primary'; // primary | spouse | child1 | child2 | child3 | child4
  var data={};        // top-level primary values (f_firstName etc.)
  var members={};      // section -> {firstName,mi,lastName,relation,...}
  var meds=[]; // parsed from Rx: (single-line or multi-line)
  var doctors=[]; // parsed from Primary Dr / Specialist / Dr Visits lines
  var notesExtras=[];

  function setPrimary(field,val){data['f_'+field]=val;}
  function setMember(sec,rel,field,val){
    if(!members[sec])members[sec]={relation:rel};
    members[sec][field]=val;
  }
  function addMed(str){
    var s=(str||'').trim();if(!s)return;
    _splitMedLine(s).forEach(function(part){
      var p=parseMedLine(part);
      if(p&&(p.name||p.mg))meds.push(p);
    });
  }
  function addDoc(name,specialty){
    var n=(name||'').trim();if(!n)return;
    // parseDoctorLine already splits "Dr. Smith - Cardiology"; the section ('Primary'/'Specialist')
    // is the fallback for a line that names no specialty of its own.
    var p=parseDoctorLine(n)||{name:n,specialty:''};
    doctors.push({name:p.name||n,specialty:p.specialty||specialty||''});
  }

  // Multi-line collector: after a label like "Rx-" (empty value), subsequent
  // unlabeled non-blank lines belong to that field until the next label.
  var collecting=null; // 'rx' | 'primary_dr' | 'specialist' | null

  for(var i=0;i<lines.length;i++){
    var raw=lines[i]; var line=raw.trim();
    if(!line){collecting=null;continue;} // blank line ends multi-line mode
    // Section headers first (bare labels, not "field-value" lines)
    if(/^spouse\s*[-:]?\s*$/i.test(line)){section='spouse';collecting=null;continue;}
    var childMatch=line.match(/^child\s*(\d+)\s*[-:]?\s*$/i);
    if(childMatch){section='child'+childMatch[1];collecting=null;continue;}
    // Parse "Label- value" or "Label: value"
    var m=line.match(/^([^\-:]+?)\s*[-:]\s*(.*)$/);
    if(!m){
      // Unlabeled continuation of a multi-line field
      if(collecting==='rx')addMed(line);
      else if(collecting==='primary_dr')addDoc(line,'Primary');
      else if(collecting==='specialist')addDoc(line,'Specialist');
      continue;
    }
    var label=m[1].trim().toLowerCase(),val=m[2].trim();

    // Multi-line trigger labels — accept either same-line values OR set collecting mode for following lines
    if(label==='rx'||label==='medications'){
      collecting='rx';
      if(val){_splitMedLine(val).forEach(function(ln){addMed(ln);});}
      continue;
    }
    if(label==='primary dr'||label==='primary doctor'){
      collecting='primary_dr';
      if(val)addDoc(val,'Primary');
      continue;
    }
    if(label==='specialist'){
      collecting='specialist';
      if(val)addDoc(val,'Specialist');
      continue;
    }
    if(label==='dr visits'){
      // Just informational; drop into notes if there's a value
      collecting=null;
      if(val)notesExtras.push('Dr Visits: '+val);
      continue;
    }
    // Inside a collector, an unrecognised "label" is a list item containing a dash or colon. Keep it as
    // data rather than dropping it and the rest of the list.
    if(collecting&&!_isDiscoveryLabel(label,label.replace(/[^\w]/g,''))){
      if(collecting==='rx')addMed(line);
      else if(collecting==='primary_dr')addDoc(line,'Primary');
      else if(collecting==='specialist')addDoc(line,'Specialist');
      continue;
    }
    // Any other label line resets the multi-line collector
    collecting=null;
    if(!val)continue; // skip blanks after non-multi-line labels

    // Primary-only single-value fields
    if(section==='primary'){
      if(label==='lead source'){setPrimary('leadSource',val);continue;}
      if(label==='phone number'||label==='phone'){var px=_splitPhoneExt(val);setPrimary('phone',formatPhoneStr(px?px[1]:val));if(px)setPrimary('phoneExt',px[2]);continue;}
      if(label==='inquiry date'||label==='lead date'){setPrimary('leadDate',parseDateStr(val));continue;}
      if(label==='time'){notesExtras.push('Inquiry time: '+val);continue;}
      if(label==='name'){
        var parts=val.split(/\s+/);
        setPrimary('firstName',parts.shift()||'');
        if(parts.length){var last=parts.pop();setPrimary('lastName',last);if(parts.length)setPrimary('mi',parts.join(' ').charAt(0));}
        continue;
      }
      if(label==='email'){setPrimary('email',val);continue;}
      if(label==='state'){setPrimary('resSt',val.toUpperCase().slice(0,2));continue;}
      if(label==='zip'){setPrimary('resZip',val.replace(/\D/g,'').slice(0,5));continue;}
      if(label==='county'){setPrimary('resCounty',val);continue;}
      if(label==='household income'){setPrimary('primaryIncome',_moneyChars(val));continue;}
    }

    // A household member's name: "First [Middle] Last", same split as the primary.
    if(section!=='primary'&&label==='name'){
      var np=val.split(/\s+/),rel=section==='spouse'?'Spouse':'Child';
      setMember(section,rel,'firstName',np.shift()||'');
      if(np.length){setMember(section,rel,'lastName',np.pop());if(np.length)setMember(section,rel,'mi',np.join(' ').charAt(0));}
      continue;
    }
    // Shared "person" fields — always apply to whichever section we're in
    var normLabel=label.replace(/[^\w]/g,''); // "m/f" → "mf"
    var isPrimaryScope=(section==='primary');
    var mapField=null;
    if(normLabel==='dob'||label==='date of birth')mapField='dob';
    else if(normLabel==='age')mapField='age';
    else if(normLabel==='mf'||label==='gender'||label==='m/f')mapField='gender';
    else if(normLabel==='tobacco')mapField='tobacco';
    else if(normLabel==='height')mapField='height';
    else if(normLabel==='weight')mapField='weight';
    if(!mapField)continue;
    // Normalize DOB to yyyy-mm-dd; normalize M/F to M or F
    if(mapField==='dob')val=parseDateStr(val,true);
    if(mapField==='gender'){var g=val.toUpperCase().charAt(0);val=(g==='M'||g==='F')?g:'';if(!val)continue;}
    if(mapField==='tobacco'){
      // Only a clear answer becomes Yes/No; anything else (quit, vaping, "non-smoker") stays blank and is kept
      // word for word in the notes for the agent to check.
      var tob=_tobaccoAnswer(val);
      if(!tob){notesExtras.push('Tobacco, check'+(isPrimaryScope?'':' ('+section.replace(/(\d+)$/,' $1')+')')+': '+val);continue;}
      val=tob;
    }

    if(isPrimaryScope){setPrimary(mapField,val);}
    else if(section==='spouse'){setMember('spouse','Spouse',mapField,val);}
    else if(section.indexOf('child')===0){setMember(section,'Child',mapField,val);}
  }

  // Build members array in order, filtering out any that ended up empty
  var memberList=[];
  var childSecs=Object.keys(members).filter(function(k){return /^child\d+$/.test(k);})
    .sort(function(a,b){return parseInt(a.slice(5),10)-parseInt(b.slice(5),10);});
  ['spouse'].concat(childSecs).forEach(function(sec){
    var mem=members[sec];if(!mem)return;
    var hasData=Object.keys(mem).some(function(k){return k!=='relation'&&(mem[k]||'').toString().trim();});
    if(hasData)memberList.push(mem);
  });

  return {data:data,members:memberList,meds:meds,doctors:doctors,notesExtras:notesExtras};
}
function _tobaccoAnswer(v){
  var t=String(v||'').trim().toLowerCase().replace(/[.!]+$/,'');
  if(/^(yes|y|smoker|current smoker|current tobacco user|tobacco user|smokes)$/.test(t))return 'Yes';
  if(/^(no|n|never|never smoked|never used tobacco|none)$/.test(t))return 'No';
  return '';
}
// born: a two-digit year is the latest one not in the future (a birthday is never ahead of today).
function parseDateStr(s,born){
  // Accepts YYYY-MM-DD, MM/DD/YYYY, MM/DD/YY, M-D-YY, etc. Returns YYYY-MM-DD or original.
  if(!s)return s;var t=s.trim();
  var iso=t.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/);
  if(iso)return iso[1]+'-'+String(iso[2]).padStart(2,'0')+'-'+String(iso[3]).padStart(2,'0');
  var us=t.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{2,4})$/);
  if(us){var y=us[3],mo=String(us[1]).padStart(2,'0'),dd=String(us[2]).padStart(2,'0');
    if(y.length===2){
      if(born){var now=new Date(),c=now.getFullYear()-now.getFullYear()%100,iso=(c+ +y)+'-'+mo+'-'+dd,today=now.toISOString().slice(0,10);y=String(iso>today?c-100+ +y:c+ +y);}
      else y=(parseInt(y)>30?'19':'20')+y;
    }
    return y+'-'+mo+'-'+dd;}
  return t;
}
// Strict date reader for values that land in <input type="date">, which shows (and saves) '' for
// anything but YYYY-MM-DD. Returns YYYY-MM-DD, '' for blank, or null when the value isn't a real
// date. Two-digit years are refused: the century can't be told apart for birth vs effective dates.
function _isoDate(s){
  var t=String(s==null?'':s).trim();if(!t)return '';
  t=t.replace(/[T ]\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?\s*(AM|PM|Z)?$/i,'');   // Excel/export time suffix
  var y,mo,d,m=t.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/);
  if(m){y=+m[1];mo=+m[2];d=+m[3];}
  else if((m=t.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/))){y=+m[3];mo=+m[1];d=+m[2];}
  else return null;
  if(y<1900||y>2099)return null;
  var dt=new Date(Date.UTC(y,mo-1,d));
  if(dt.getUTCFullYear()!==y||dt.getUTCMonth()!==mo-1||dt.getUTCDate()!==d)return null;
  return y+'-'+String(mo).padStart(2,'0')+'-'+String(d).padStart(2,'0');
}
// A leading US country code (1) is dropped, not the last digit.
function _phoneDigits(v){var d=String(v||'').replace(/\D/g,'');return d.length===11&&d.charAt(0)==='1'?d.slice(1):d;}
// An extension is kept apart, so "+1 313 555 0101 ext 22" doesn't become a wrong 10-digit number.
function _splitPhoneExt(s){return String(s||'').match(/^(.*?)\s*(?:,|;)?\s*(?:ext\.?|extension|x)\s*(\d{1,6})\s*$/i);}
function formatPhoneStr(s){
  var m=_splitPhoneExt(s);
  var main=m?m[1]:s,d=_phoneDigits(main);
  if(d.length!==10)return s;
  return '('+d.slice(0,3)+') '+d.slice(3,6)+'-'+d.slice(6)+(m?' ext '+m[2]:'');
}

function importDiscoveryPaste(){
  var text=document.getElementById('discoveryPasteInput').value||'';
  if(!text.trim()){closeDiscoveryPasteModal();return;}
  var parsed=parseDiscoveryText(text);
  closeDiscoveryPasteModal();
  // Boot up a new health app (clears form, opens edit view)
  startNewApp('health');
  // Pin the blank record this paste is for: the timer writes into the shared f_* fields, and 80ms is
  // long enough to reach a real patient by Back button.
  var forRef=recordRef();
  // Populate — done in a timeout to let the view + starter rows render first
  setTimeout(function(){
    if(!stillOnRef(forRef)){
      toast('Opened a different record before the paste finished — nothing was imported. Try again.','error');
      return;
    }
    Object.keys(parsed.data).forEach(function(k){
      var el=document.getElementById(k);if(!el)return;
      if(el.type==='checkbox')el.checked=!!parsed.data[k];else el.value=parsed.data[k];
    });
    // Members: reset container (startNewApp doesn't add a starter member row)
    var memC=document.getElementById('membersContainer');if(memC)memC.innerHTML='';
    parsed.members.forEach(function(m){addMemberRow(m);});
    // Doctors / meds: startNewApp added one empty starter row each — wipe first
    var docC=document.getElementById('doctorsContainer');if(docC)docC.innerHTML='';
    parsed.doctors.forEach(function(d){addDoctorRow(d);});
    if(!parsed.doctors.length)addDoctorRow(); // keep an empty starter
    var medC=document.getElementById('medsContainer');if(medC)medC.innerHTML='';
    parsed.meds.forEach(function(m){addMedRow(m);});
    if(!parsed.meds.length)addMedRow();
    // Extras (like inquiry time) → append to notes
    if(parsed.notesExtras.length){
      var n=document.getElementById('f_notes');if(n)n.value=(n.value?n.value+'\n\n':'')+parsed.notesExtras.join('\n');
    }
    // Trigger age recalc + zip lookup so derived fields fill in
    if(parsed.data.f_dob){try{calcAge();}catch(e){}}
    if(parsed.data.f_resZip){try{lookupZip(document.getElementById('f_resZip'),'res',forRef);}catch(e){}}
    markFormDirty();
    updateMemberCount();
    var chk=parsed.meds.filter(function(m){return m.check;}).length+parsed.notesExtras.filter(function(n){return /^Tobacco, check/.test(n);}).length;
    toast('Imported '+parsed.members.length+' member'+(parsed.members.length===1?'':'s')+' + '+parsed.meds.length+' med'+(parsed.meds.length===1?'':'s')+' + '+parsed.doctors.length+' doctor'+(parsed.doctors.length===1?'':'s')+
      (chk?'. '+chk+' answer'+(chk===1?'':'s')+' need checking: medications marked in orange, tobacco answers in the notes.':''),chk?'info':'success',chk?12000:4000);
  },80);
}

function startNewApp(){
  _lockFormWhileLoading(false);
  try{clearForm();}catch(e){console.log('clearForm error:',e);}
  editingId=null;
  _recordGen++;
  _rowVersion=null;
  _fullRecordFailed=false;
  _fullRecordLoading=false;
  try{addDoctorRow();}catch(e){}
  try{addMedRow();}catch(e){}
  // Shows who each plan covers from the start, so it is decided before the first save.
  try{_attachRecords({health:null,others:[],past:[],members:[],isNew:true});}catch(e){}
  document.getElementById('formTitle').textContent='New Health Application';
  showView('form_edit');
}
function fmtToday(){var d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');}

// ── Client-table sort / pagination / resize state (mirrors Home Care CRM pattern) ──
var _clientSort={key:'name',dir:'asc'};
var _clientColumnWidths=null;
var _clientPage=1;
var _clientPageSize=25;
(function loadClientPrefs(){
  try{
    var w=localStorage.getItem('lch_client_col_widths');if(w)_clientColumnWidths=JSON.parse(w);
    var ps=localStorage.getItem('lch_client_page_size');
    if(ps==='all')_clientPageSize=Infinity;else if(ps){var n=parseInt(ps);if(n>0)_clientPageSize=n;}
  }catch(e){}
})();
// Filtered-results cache — sort + pagination re-render from this without re-filtering.
var _clientFilteredCache=[];
function sortClientBy(key){if(_clientSort.key===key)_clientSort.dir=_clientSort.dir==='asc'?'desc':'asc';else{_clientSort.key=key;_clientSort.dir='asc';}renderClientTable(_clientFilteredCache.slice());}
function _clientSortCompare(a,b){
  var key=_clientSort.key,dir=_clientSort.dir==='asc'?1:-1;
  function val(k,c){
    if(k==='name')return ((c.f_firstName||'')+' '+(c.f_lastName||'')).toLowerCase();
    if(k==='dob'){if(!c.f_dob)return 0;var d=new Date(c.f_dob);return isNaN(d)?0:d.getTime();}
    if(k==='phone')return (c.f_phone||'').toLowerCase();
    if(k==='email')return (c.f_email||'').toLowerCase();
    if(k==='planType')return (c.f_planType||'').toLowerCase();
    if(k==='planName')return (c.f_planName||'').toLowerCase();
    if(k==='premium')return moneyNum(c.f_premium);
    if(k==='agent')return (c.f_agent||'').toLowerCase();
    if(k==='planYear')return +c.f_planYear||0;
    if(k==='homeCare')return (c.homecare_client_id||c.f_homecareClientId)?1:0;
    return 0;
  }
  var va=val(key,a),vb=val(key,b);
  if(typeof va==='string')return va.localeCompare(vb)*dir;
  return (va<vb?-1:va>vb?1:0)*dir;
}
// The room each column needs, in pixels, and the order they give way in when the screen is too narrow
// for all of them. Name and phone always stay.
var _COL_NEEDS={name:136,dob:88,phone:114,email:80,planType:96,planName:98,premium:78,agent:80,planYear:84,status:96};
var _COL_NAMES={email:'email',planType:'plan type',premium:'premium',agent:'agent',dob:'date of birth',planName:'plan name',planYear:'plan year'};
var _COL_ORDER=['email','planType','premium','agent','dob','planName','*','planYear','status'];   // * = columns added from the Columns button
var _showAllCols=false;
function clientColsThatFit(keys,room){
  var need=function(l){return l.reduce(function(n,k){return n+(_COL_NEEDS[k]||96);},30);},left=keys.slice();
  _COL_ORDER.forEach(function(k){
    (k==='*'?keys.filter(function(x){return !_COL_NEEDS[x];}).reverse():[k]).forEach(function(x){
      if(left.indexOf(x)>=0&&need(left)>room)left.splice(left.indexOf(x),1);
    });
  });
  return {show:left,need:need(left)};
}
function applyClientColWidths(){
  var tbl=document.getElementById('clientTable'),box=tbl&&tbl.closest('.client-list');if(!box)return;
  var ths=Array.from(tbl.querySelectorAll('thead th[data-col]')),keys=ths.map(function(th){return th.dataset.col;});
  var css=getComputedStyle(box),room=box.clientWidth-(parseFloat(css.paddingLeft)||0)-(parseFloat(css.paddingRight)||0);
  if(room<=0)room=Infinity;   // not on screen yet
  var fit=clientColsThatFit(keys,_showAllCols?Infinity:room),off=keys.filter(function(k){return fit.show.indexOf(k)<0;});
  var want=function(k){return _clientColumnWidths&&_clientColumnWidths[k]?_clientColumnWidths[k]*10:_COL_NEEDS[k]||96;};
  var sum=fit.show.reduce(function(n,k){return n+want(k);},0);
  tbl.style.minWidth=_showAllCols?fit.need+'px':'';
  var at=ths.map(function(th){return th.cellIndex;});
  ths.forEach(function(th){th.style.width=want(th.dataset.col)/sum*100+'%';});
  tbl.querySelectorAll('tr').forEach(function(tr){at.forEach(function(x,n){if(tr.cells[x])tr.cells[x].hidden=off.indexOf(keys[n])>=0;});});
  var note=document.getElementById('clientColsNote');if(!note)return;
  var names=off.map(function(k){return _COL_NAMES[k]||((CLIENT_EXTRA_COLS.filter(function(x){return x.key===k;})[0]||{}).label||k).toLowerCase();});
  var all=!off.length&&_showAllCols&&clientColsThatFit(keys,room).show.length<keys.length;
  note.innerHTML=off.length?'Hidden to fit: '+escHtml(names.join(', '))+'. <button type="button" class="link-btn" onclick="showAllClientCols(true)">Show all</button>':
    all?'<button type="button" class="link-btn" onclick="showAllClientCols(false)">Fit the screen</button>':'';
}
function showAllClientCols(on){_showAllCols=on;applyClientColWidths();}
if(window.ResizeObserver)document.addEventListener('DOMContentLoaded',function(){
  var box=document.querySelector('#viewClients .client-list'),was=0;if(!box)return;
  new ResizeObserver(function(){if(box.clientWidth&&box.clientWidth!==was){was=box.clientWidth;applyClientColWidths();}}).observe(box);
});
function startColResize(e,col){
  e.preventDefault();e.stopPropagation();
  var th=e.target.closest('th');if(!th)return;
  var startX=e.pageX,startWidth=th.offsetWidth,tableWidth=th.closest('table').offsetWidth;
  document.body.style.cursor='col-resize';document.body.style.userSelect='none';
  function onMove(ev){var d=ev.pageX-startX;var nx=Math.max(60,startWidth+d);var pct=(nx/tableWidth)*100;th.style.width=pct+'%';if(!_clientColumnWidths)_clientColumnWidths={};_clientColumnWidths[col]=pct;}
  function onUp(){document.removeEventListener('mousemove',onMove);document.removeEventListener('mouseup',onUp);document.body.style.cursor='';document.body.style.userSelect='';try{localStorage.setItem('lch_client_col_widths',JSON.stringify(_clientColumnWidths||{}));}catch(e){}}
  document.addEventListener('mousemove',onMove);document.addEventListener('mouseup',onUp);
}
function clientPageSizeChange(){var s=document.getElementById('clientPageSize');var v=s.value;if(v==='all')_clientPageSize=Infinity;else _clientPageSize=parseInt(v)||25;_clientPage=1;try{localStorage.setItem('lch_client_page_size',v);}catch(e){}renderClientTable(_clientFilteredCache.slice());}
function goToClientPage(n){_clientPage=n;renderClientTable(_clientFilteredCache.slice());}
function toggleKebab(e,id){
  e.stopPropagation();
  var m=document.getElementById(id||'clientKebabMenu'),open=m&&!m.classList.contains('open');
  closeKebab();
  if(!open)return;
  m.classList.add('open');
  var b=m.parentNode.querySelector('[aria-expanded]');if(b)b.setAttribute('aria-expanded','true');
}
function closeKebab(){
  document.querySelectorAll('.kebab-menu.open').forEach(function(m){
    m.classList.remove('open');
    var b=m.parentNode.querySelector('[aria-expanded]');if(b)b.setAttribute('aria-expanded','false');
  });
}
document.addEventListener('click',function(e){if(!e.target.closest||!e.target.closest('.kebab-wrap'))closeKebab();});
document.addEventListener('keydown',function(e){if(e.key==='Escape')closeKebab();});
// Phone drawer, separate from the persisted desktop collapse (toggleSidebar). Never stored: a drawer
// left open would cover the app on the next visit.
function toggleMobileSidebar(force){
  var sb=document.getElementById('sidebar');if(!sb)return;
  var open=(force===undefined)?!sb.classList.contains('mobile-open'):!!force;
  sb.classList.toggle('mobile-open',open);
  var bd=document.getElementById('sbBackdrop');
  if(open&&!bd){
    bd=document.createElement('div');
    bd.className='sb-backdrop';bd.id='sbBackdrop';
    bd.addEventListener('click',function(){toggleMobileSidebar(false);});
    document.body.appendChild(bd);
  }else if(!open&&bd){ bd.remove(); }
  var btn=document.getElementById('sbMobileToggle');
  if(btn)btn.setAttribute('aria-expanded',open?'true':'false');
}
// Tapping a nav item should navigate AND close the drawer — leaving it open over the view the
// user just asked for is the classic mobile-nav mistake.
document.addEventListener('click',function(e){
  var btn=e.target&&e.target.closest?e.target.closest('.nav-btn'):null;
  if(btn)toggleMobileSidebar(false);
},true);
// Escape closes it, and a resize back to desktop must not leave a stranded backdrop.
document.addEventListener('keydown',function(e){
  if(e.key==='Escape'&&document.getElementById('sbBackdrop'))toggleMobileSidebar(false);
});
window.addEventListener('resize',function(){
  if(window.innerWidth>720&&document.getElementById('sbBackdrop'))toggleMobileSidebar(false);
});

function toggleSidebar(){
  var sb=document.getElementById('sidebar');if(!sb)return;
  sb.classList.toggle('collapsed');
  try{localStorage.setItem('lch_sidebar_collapsed',sb.classList.contains('collapsed')?'1':'0');}catch(e){}
}
(function restoreSidebar(){try{if(localStorage.getItem('lch_sidebar_collapsed')==='1'){var s=document.getElementById('sidebar');if(s)s.classList.add('collapsed');}}catch(e){}})();

/* Reminder banner — surfaces client renewal + age-milestone actions.
   Called after every loadClients() so numbers stay fresh. */
// Until the server sends household birthdays and the bank flag, the dashboard would count wrongly,
// so the clients page keeps its older banner and the dashboard stays hidden.
function _legacyReminderBanner(){
  var el=document.getElementById('reminderBanner');if(!el)return;
  if(!clients||!clients.length){el.style.display='none';return;}
  var yr=new Date().getFullYear();
  var now=new Date();
  var in60=new Date();in60.setDate(in60.getDate()+60);
  var renewingSoon=0,turning65=0,turning26=0;
  clients.forEach(function(c){
    if(_renewState(c)==='todo')renewingSoon++;
    if(!c.ownClientId&&turnsThisYear(c.f_dob,65))turning65++;
    if(turnsThisYear(c.f_dob,26))turning26++;
  });
  var items=[];
  if(renewingSoon)items.push('<span class="rb-item"><a onclick="quickFilterYear(\'todo\')">'+renewingSoon+' client'+(renewingSoon===1?'':'s')+' still to renew for '+_renewYear()+'</a></span>');
  if(turning65)items.push('<span class="rb-item"><a onclick="quickFilterSpecial(\'turning65\')">'+turning65+' turning 65 this year</a></span>');
  if(turning26)items.push('<span class="rb-item"><a onclick="quickFilterSpecial(\'turning26\')">'+turning26+' turning 26 this year</a></span>');
  if(items.length){
    el.className='reminder-banner active';
    el.innerHTML='<span class="rb-label">Attention:</span> '+items.join(' ');
  } else {
    el.className='reminder-banner calm';
    el.innerHTML='<span class="rb-label">All caught up.</span> No renewals or age milestones need attention.';
  }
  el.style.display='flex';
}

function renderReminderBanner(){
  if(!_dashSupported)return _legacyReminderBanner();
  var el=document.getElementById('reminderBanner');if(!el)return;
  if(!clients||!clients.length){el.style.display='none';return;}
  // The same lists as the dashboard, so a number here is the number there.
  var items=dashboardGroups().filter(function(g){return ['renew','turn26','turn65'].indexOf(g.key)>=0&&g.items.length;}).map(function(g){
    return '<span class="rb-item"><a onclick="openDashboardGroup(\''+g.key+'\')">'+g.items.length+' · '+escHtml(g.label.toLowerCase())+'</a></span>';
  });
  if(items.length){
    el.className='reminder-banner active';
    el.innerHTML='<span class="rb-label">Attention:</span> '+items.join(' ');
  } else {
    el.innerHTML='';el.style.display='none';return;
  }
  el.style.display='';
}
function quickFilterYear(v){var s=document.getElementById('filterYear');if(s){s.value=v;filterClients();}}
function quickFilterSpecial(v){var s=document.getElementById('filterSpecial');if(s){s.value=v;filterClients();}}

/* SWR-style revalidation — refetch clients when user returns to Clients view
   if data is older than 30s. Silent — no spinner unless empty. */
var _lastClientsFetch=0;
function maybeRevalidateClients(){
  var age=Date.now()-_lastClientsFetch;
  // Was `spToken`, which is declared nowhere and assigned nowhere — permanently undefined,
  // so this whole SWR-on-tab-return path was dead and the list never refreshed.
  if(age>30000&&_apiToken){loadClients();}
}
// Pages built from the shared client and task lists re-read them when opened or returned to, so the
// other agent's changes show up. Not the edit form: a refresh there could disturb typing.
var _SHARED_VIEWS={clients:'viewClients',dashboard:'viewDashboard',reports:'viewReports',todo:'viewTodo'};
var _lastTasksFetch=0;
function _refreshShared(v){
  maybeRevalidateClients();
  if(_listsState==='failed')loadLists();
  if((v==='todo'||v==='dashboard')&&_apiToken&&Date.now()-_lastTasksFetch>30000)loadTasksAPI();
}
document.addEventListener('visibilitychange',function(){
  if(document.visibilityState!=='visible')return;
  Object.keys(_SHARED_VIEWS).forEach(function(v){
    var el=document.getElementById(_SHARED_VIEWS[v]);
    if(el&&el.style.display==='block')_refreshShared(v);
  });
});

// ── Clients list (Phase 4, slice 2) ──────────────────────────────────────────────────────────────
// A typed birthday in the usual forms (03/04/2001, 3/4/2001, 2001-03-04) as YYYY-MM-DD, else ''.
function _searchDate(q){
  var t=String(q||'').trim(),m;
  if((m=t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)))return m[3]+'-'+m[1].padStart(2,'0')+'-'+m[2].padStart(2,'0');
  if((m=t.match(/^(\d{4})-(\d{2})-(\d{2})$/)))return t;
  return '';
}
function _dobIso(v){var p=dobParts(v);return p?p.y+'-'+String(p.m).padStart(2,'0')+'-'+String(p.d).padStart(2,'0'):'';}
// The household member a search finds (by name or birthday), shown as "Household: …" under the client.
function memberMatch(c,q){
  q=String(q||'').trim().toLowerCase();if(!q)return null;
  var day=_searchDate(q);
  var hit=(c.household||[]).filter(function(m){
    var nm=((m.first_name||'')+' '+(m.last_name||'')).trim().toLowerCase();
    return day?_dobIso(m.dob)===day:(nm&&nm.indexOf(q)!==-1);
  })[0];
  if(!hit)return null;
  return {name:((hit.first_name||'')+' '+(hit.last_name||'')).trim()||'A household member',relation:hit.relation||''};
}
// Told apart from the household when both carry the same name.
function _ownNote(c){
  var h=(clients||[]).filter(function(x){return String(x._id)===String(c.householdId);})[0];
  return 'Medicare client'+(h?', household of '+(((h.f_firstName||'')+' '+(h.f_lastName||'')).trim()||'client '+h._id):'');
}
function _memberNote(c,q){var m=memberMatch(c,q);return m?'Household: '+m.name+(m.relation?' ('+m.relation+')':''):'';}
// Optional columns on the clients list, remembered on this computer.
var CLIENT_EXTRA_COLS=[
  {key:'status',label:'Status',dflt:true,val:function(c){return clientStatus(c);}},
  {key:'carrier',label:'Carrier',val:function(c){return c.f_planCarrier||'';}},
  {key:'leadSource',label:'Lead Source',val:function(c){return c.f_leadSource||'';}},
  {key:'leadDate',label:'Lead Date',val:function(c){return c.f_leadDate?_rvDate(String(c.f_leadDate).slice(0,10)):'';}},
  {key:'city',label:'City',val:function(c){return c.f_resCity||'';}},
  {key:'effective',label:'Health Effective',val:function(c){return c.f_healthEffective?_rvDate(String(c.f_healthEffective).slice(0,10)):'';}}
];
function clientExtraCols(){
  var saved=null;try{saved=JSON.parse(localStorage.getItem('lch_client_cols')||'null');}catch(e){}
  return CLIENT_EXTRA_COLS.filter(function(x){return Array.isArray(saved)?saved.indexOf(x.key)>=0:!!x.dflt;});
}
function toggleClientCol(key,on){
  var keys=clientExtraCols().map(function(x){return x.key;}).filter(function(k){return k!==key;});
  if(on)keys.push(key);
  try{localStorage.setItem('lch_client_cols',JSON.stringify(keys));}catch(e){}
  renderClientTable(_clientFilteredCache||clients.slice());
}
function renderClientColMenu(){
  var m=document.getElementById('clientColMenu');if(!m)return;
  var on=clientExtraCols().map(function(x){return x.key;});
  m.innerHTML=CLIENT_EXTRA_COLS.map(function(x){
    return '<label><input type="checkbox" data-col-toggle="'+x.key+'"'+(on.indexOf(x.key)>=0?' checked':'')+'> '+escHtml(x.label)+'</label>';
  }).join('');
}
document.addEventListener('change',function(e){
  var t=e.target;if(!t||!t.getAttribute||!t.hasAttribute('data-col-toggle'))return;
  toggleClientCol(t.getAttribute('data-col-toggle'),t.checked);
});
function renderClientTable(data){
  var tbody=document.getElementById('clientTableBody');tbody.innerHTML='';

  // Sort the incoming filtered data using the current column-sort state
  data.sort(_clientSortCompare);

  // Reflect sort arrows on the headers
  var headers=document.querySelectorAll('#clientTable thead th.sortable');
  headers.forEach(function(h){h.classList.remove('sort-asc','sort-desc');if(h.dataset.sortkey===_clientSort.key)h.classList.add(_clientSort.dir==='asc'?'sort-asc':'sort-desc');});
  var extra=clientExtraCols();
  var headRow=document.querySelector('#clientTable thead tr');
  if(headRow){
    headRow.querySelectorAll('th.extra-col').forEach(function(th){th.remove();});
    extra.forEach(function(x){var th=document.createElement('th');th.className='extra-col';th.dataset.col=x.key;th.textContent=x.label;headRow.appendChild(th);});
  }
  applyClientColWidths();
  var q=((document.getElementById('searchInput')||{}).value||'');

  // Pagination — slice to current page
  var totalMatched=data.length;
  var totalPages=Math.max(1,Math.ceil(totalMatched/_clientPageSize));
  if(_clientPage>totalPages)_clientPage=totalPages;
  // Infinity ("All") would make (1-1)*Infinity = NaN and an empty slice.
  var startIdx=_clientPageSize===Infinity?0:(_clientPage-1)*_clientPageSize;
  var endIdx=_clientPageSize===Infinity?totalMatched:Math.min(startIdx+_clientPageSize,totalMatched);
  var visible=data.slice(startIdx,endIdx);

  // Count + page controls in the footer
  var countEl=document.getElementById('clientCount');
  if(countEl){
    if(!totalMatched)countEl.textContent='';
    else if(_clientPageSize===Infinity||totalMatched<=_clientPageSize)countEl.textContent=totalMatched+' client'+(totalMatched===1?'':'s');
    else countEl.textContent='Showing '+(startIdx+1)+'–'+endIdx+' of '+totalMatched;
  }
  var pageControls=document.getElementById('clientPageControls');
  if(pageControls){
    if(totalPages<=1)pageControls.innerHTML='';
    else {
      var html='<button class="pg-btn" onclick="goToClientPage('+(_clientPage-1)+')"'+(_clientPage===1?' disabled':'')+'>‹</button>';
      var startPg=Math.max(1,_clientPage-2),endPg=Math.min(totalPages,startPg+4);
      if(endPg-startPg<4)startPg=Math.max(1,endPg-4);
      for(var p=startPg;p<=endPg;p++)html+='<button class="pg-btn'+(p===_clientPage?' active':'')+'" onclick="goToClientPage('+p+')">'+p+'</button>';
      html+='<button class="pg-btn" onclick="goToClientPage('+(_clientPage+1)+')"'+(_clientPage===totalPages?' disabled':'')+'>›</button>';
      pageControls.innerHTML=html;
    }
  }

  if(!totalMatched){
    var es=document.getElementById('emptyState'),nr=_clientsNotReady(),ps=es.querySelectorAll('p');
    if(ps[0])ps[0].textContent=nr||'No clients found';
    if(ps[1])ps[1].style.display=nr?'none':'';
    // Looking only at one agent's clients: say so, and offer the rest.
    var one=(document.getElementById('filterAgent')||{}).value||'',all=document.getElementById('emptyEveryone');
    if(all){all.hidden=!!nr||!one;all.textContent=one?'Only '+one+'\u2019s clients were searched. Search everyone\u2019s':'';}
    es.style.display='block';return;
  }
  document.getElementById('emptyState').style.display='none';
  visible.forEach(function(c){
    var tr=document.createElement('tr');
    var badge=c.f_planType?'<span class="badge badge-blue">'+escHtml(c.f_planType)+'</span>':'';
    var phone=c.f_phone||'';var email=c.f_email||'';
    var renews=_renewState(c);
    var yearCell=c.f_planYear?'<span class="status-inline"'+(renews==='todo'?' title="Still to renew for '+_renewYear()+'"':'')+'><span class="status-dot '+(renews==='done'?'renewed':renews==='todo'?'warning':'')+'"></span>'+escHtml(c.f_planYear)+'</span>':'';
    tr.innerHTML='<td><input type="checkbox" class="row-cb" data-id="'+escHtml(c._id)+'" onchange="updateBulkBtn()"></td>'+
      '<td><span class="client-name-link link-plain" onclick="editClient(\''+escJsAttr(c._id)+'\')">'+escHtml(((c.f_firstName||'')+' '+(c.f_lastName||'')).trim())+'</span>'+
        (c.householdId?'<div class="member-hit">'+escHtml(_ownNote(c))+'</div>':'')+
        (_memberNote(c,q)?'<div class="member-hit">'+escHtml(_memberNote(c,q))+'</div>':'')+'</td>'+
      '<td>'+escHtml(_rvDate(c.f_dob))+'</td>'+
      '<td>'+escHtml(phone)+(phone?'<a href="tel:'+escHtml(phone)+'" class="icon-btn" title="Call">'+SVG_PHONE+'</a><button class="icon-btn" onclick="copyText(\''+escJsAttr(phone)+'\',this)" title="Copy">'+SVG_COPY+'</button>':'')+'</td>'+
      '<td>'+escHtml(email)+(email?'<a href="mailto:'+escHtml(email)+'" class="icon-btn" title="Email">'+SVG_MAIL+'</a><button class="icon-btn" onclick="copyText(\''+escJsAttr(email)+'\',this)" title="Copy">'+SVG_COPY+'</button>':'')+'</td>'+
      '<td>'+badge+'</td>'+
      '<td>'+escHtml(c.f_planName)+'</td>'+
      '<td>'+escHtml(moneyShow(c.f_premium))+'</td>'+
      '<td>'+escHtml(c.f_agent)+'</td>'+
      '<td>'+yearCell+'</td>'+
      extra.map(function(x){var v=escHtml(x.val(c));return '<td class="extra-col">'+(x.key==='status'?'<span class="pill pill-'+v.toLowerCase()+'">'+v+'</span>':v)+'</td>';}).join('')+
'';
    tbody.appendChild(tr);
  });
  applyClientColWidths();

  // Sync the page-size selector with saved value
  var sel=document.getElementById('clientPageSize');
  if(sel){var savedPs=_clientPageSize===Infinity?'all':String(_clientPageSize);if(sel.value!==savedPs)sel.value=savedPs;}
}
function filterClients(){
  _markMoreFilters();
  var q=document.getElementById('searchInput').value.toLowerCase();
  var ssn4=document.getElementById('searchSSN4').value;
  var agent=document.getElementById('filterAgent').value;
  var plan=document.getElementById('filterPlan').value;
  var special=document.getElementById('filterSpecial').value;
  var renews=document.getElementById('filterYear').value;
  var leadSource=document.getElementById('filterLeadSource').value;
  var status=(document.getElementById('filterStatus')||{}).value||'';
  var yr=new Date().getFullYear();
  var day=_searchDate(q);
  var filtered=clients.filter(function(c){
    if(q){
      var nm=((c.f_firstName||'')+' '+(c.f_lastName||'')).toLowerCase();var em=(c.f_email||'').toLowerCase();
      var own=day?_dobIso(c.f_dob)===day:(nm.includes(q)||phoneMatches(c,q)||em.includes(q));
      if(!own&&!memberMatch(c,q))return false;
    }
    if(status&&clientStatus(c)!==status)return false;
    if(ssn4){var l4=(c.f_ssnLast4||c.f_ssn||'').replace(/\D/g,'').slice(-4);if(l4!==ssn4)return false;}
    var norm=function(v){return (v||'').toString().trim().toLowerCase();};
    if(agent&&norm(c.f_agent)!==norm(agent))return false;
    if(plan&&norm(c.f_planType)!==norm(plan))return false;
    if(renews&&_renewState(c)!==renews)return false;
    if(leadSource){
      // 'Referral' filter matches both plain 'Referral' and packed 'Referral: <name>'
      var cls=norm(c.f_leadSource),fls=norm(leadSource);
      var match=cls===fls||(fls==='referral'&&cls.indexOf('referral')===0);
      if(!match)return false;
    }
    if(special){
      var n={turning65:65,turning64:64,turning26:26}[special];
      if(n&&(c.ownClientId||!turnsThisYear(c.f_dob,n)))return false;
    }
    return true;
  });
  // Cache the filtered set so sort/pagination don't have to re-run all filter predicates
  _clientFilteredCache=filtered;
  // Any filter change resets to page 1 — user asked for narrower results, show from the top
  _clientPage=1;
  renderClientTable(filtered);
}
// Filters, the same on Clients and Reports: one button with a count, a panel under it, and a tag for each
// filter that is on. A tag's x takes that one off.
var SVG_FILTER='<svg viewBox="0 0 24 24"><polygon points="22 3 2 3 10 12.5 10 19 14 21 14 12.5"/></svg>';
function toggleFilterPanel(id){
  var p=document.getElementById(id),open=p&&p.hidden;closeFilterPanels();
  if(!open)return;
  p.hidden=false;p.parentNode.querySelector('.filter-btn').setAttribute('aria-expanded','true');
  _placePanel(p);
}
// Keeps an open panel on the screen: moved left if it would run off the right, and its fields scroll if it is too tall.
function _placePanel(p){
  if(!p||p.hidden)return;
  p.style.left='';
  var over=p.getBoundingClientRect().right-(document.documentElement.clientWidth-16),b=p.querySelector('.filter-body');
  if(over>0&&getComputedStyle(p).position==='absolute')p.style.left=-over+'px';
  if(b)b.style.maxHeight=Math.max(220,window.innerHeight-b.getBoundingClientRect().top-80)+'px';
}
window.addEventListener('resize',function(){_placePanel(document.querySelector('.filter-panel:not([hidden])'));});
function closeFilterPanels(){
  document.querySelectorAll('.filter-panel:not([hidden])').forEach(function(p){p.hidden=true;p.parentNode.querySelector('.filter-btn').setAttribute('aria-expanded','false');});
}
document.addEventListener('click',function(e){
  var x=e.target.closest&&e.target.closest('[data-chip]');
  if(x){(x.closest('#clientChips')?clearClientFilter:clearReportFilter)(x.getAttribute('data-chip'));return;}
  if(!e.target.closest||!e.target.closest('.filter-wrap'))closeFilterPanels();
});
document.addEventListener('keydown',function(e){
  if(e.key!=='Escape')return;
  var p=document.querySelector('.filter-panel:not([hidden])');if(!p)return;
  closeFilterPanels();p.parentNode.querySelector('.filter-btn').focus();
});
// chips: [key, words]. any: something else is on too, so Clear all still has a job.
function showFilterChips(btnId,hostId,chips,any,clearAll){
  var b=document.getElementById(btnId),host=document.getElementById(hostId);
  if(b){b.innerHTML=SVG_FILTER+'Filters'+(chips.length?'<span class="filter-n">'+chips.length+'</span>':'');b.classList.toggle('on',chips.length>0);}
  if(!host)return;
  host.hidden=!chips.length&&!any;
  host.innerHTML=chips.map(function(c){
    return '<span class="fchip">'+escHtml(c[1])+'<button type="button" data-chip="'+escHtml(c[0])+'" aria-label="Remove '+escHtml(c[1])+'" title="Remove">'+SVG_X+'</button></span>';
  }).join('')+'<button type="button" class="link-btn" onclick="'+clearAll+'()">Clear all</button>';
}
function _pickedText(el){var o=el&&el.options&&el.options[el.selectedIndex];return o?o.textContent:(el?el.value:'');}
var _MORE_FILTERS=[['filterPlan','Plan type: '],['filterYear',''],['filterLeadSource','Lead source: '],['filterSpecial',''],['searchSSN4','SSN ends in ']];
function _markMoreFilters(){
  var val=function(id){return (document.getElementById(id)||{}).value;};
  showFilterChips('moreFiltersBtn','clientChips',_MORE_FILTERS.filter(function(f){return val(f[0]);}).map(function(f){return [f[0],f[1]+_pickedText(document.getElementById(f[0]))];}),
    !!(val('searchInput')||val('filterStatus')),'clearFilters');
}
function clearClientFilter(id){var el=document.getElementById(id);if(el)el.value='';filterClients();}
function searchEveryone(){document.getElementById('filterAgent').value='';filterClients();}
function clearFilters(){
  document.getElementById('searchInput').value='';document.getElementById('searchSSN4').value='';
  ['filterAgent','filterPlan','filterSpecial','filterYear','filterLeadSource','filterStatus'].forEach(function(id){var el=document.getElementById(id);if(el)el.value='';});
  _markMoreFilters();
  _clientFilteredCache=clients.slice();
  _clientPage=1;
  renderClientTable(_clientFilteredCache);
}

var FIELDS=['firstName','mi','lastName','relation','marital','gender','tobacco','height','weight','insured','ssn','dob','age',
  'hasMedicare','medicareNum','medicareA','medicareB','hasMedicaid','medicaid','medicaidEff','mothersMaiden','homecareClientId',
  'planName','planType','planCarrier','deductible','comoop','type','level','totalPremium','subsidy','premium','appFee',
  'waiveDental','totalMonthly',
  'resAddress','resZip','resCity','resSt','resCounty',
  'billAddress','billZip','billCity','billSt','billCounty',
  'phone','phoneExt','altPhone','altPhoneExt','email','email2',
  'emergencyName','emergencyRelation','emergencyPhone','language',
  // No 'cvv' field or input: PCI-DSS prohibits storing the card verification value, and the tests pin
  // its absence. Do not add it back.
  'bankName','accountType','routing','account','accountName','cardType','cardNumber','cardExp','paysSelf',
  'healthPayDate','healthEffective','ancilPayDate','ancilEffective','dentalPayDate','dentalEffective','totalFirstMonth',
  'primaryEmployer','primaryIncome','spouseEmployer','spouseIncome',
  'otherIncome1','otherIncomeAmt1','otherIncome2','otherIncomeAmt2','otherIncome3','otherIncomeAmt3','totalIncome',
  'agent','submittedBy','date','leadSource','leadDate','notes','appState'];

// A stored value missing from a dropdown (an old plan type, "Male", a former agent, a status like
// "Lapsed") used to display blank and be saved blank. Add it as a marked option so it survives.
function _setSelectValue(el,v){
  v=v==null?'':String(v);
  if(v&&!Array.prototype.some.call(el.options,function(o){return o.value===v;})){
    var o=document.createElement('option');o.value=v;o.textContent=v+' (not on list)';o.setAttribute('data-offlist','1');el.appendChild(o);
  }
  el.value=v;
}
function _clearOffListOptions(){
  document.querySelectorAll('select[id^="f_"] option[data-offlist]').forEach(function(o){o.parentNode.removeChild(o);});
}
function clearForm(){
  var sp=document.getElementById('f_ssn');if(sp)sp.placeholder='XXX-XX-XXXX';
  _loadedSecrets={};
  _pdfCarry=null;
  _syncContactFields();
  clearFormDirty();
  try{_attachRecords(null);}catch(e){}
  _recordsStale=false;
  _createOpId=null;
  _moveFrom=null;try{_showMoveNote();}catch(e){}
  _clearOffListOptions();
  // Documents, access history and tasks belong to the record that was open; a new application must
  // never inherit them (an upload there would be filed under the previous patient).
  _dropRecordSections();
  document.querySelectorAll('[id="clientTodoSection"]').forEach(function(el){el.remove();});
  document.querySelectorAll('[data-autofilled]').forEach(function(el){delete el.dataset.autofilled;});
  FIELDS.forEach(function(f){
    var el=document.getElementById('f_'+f);if(!el)return;
    if(el.type==='checkbox')el.checked=false;else el.value='';
  });
  _formNotesReset();
  syncExtVisibility(); // fields are now empty, so this re-hides both Ext boxes
  try{_renderAppTrack(null);}catch(e){}
  ['membersContainer','doctorsContainer','medsContainer','ancilContainer','otherIncomeContainer'].forEach(function(id){
    var el=document.getElementById(id);if(el)el.innerHTML='';
  });
  updateOtherIncomeAddBtn();
  var ag=document.getElementById('f_agent');if(ag)ag.value=_myClientAgent();
  var sa=document.getElementById('f_diffMailing');if(sa)sa.checked=false;
  var ms=document.getElementById('mailingAddressSection');if(ms)ms.style.display='none';
  var at=document.getElementById('f_addressType');if(at){at.value='Mailing';updateMailingTitle();}
  var rb=document.getElementById('f_referredBy');if(rb){rb.value='';rb.style.borderColor='';rb.title='';}_referrerPicked=false;
  var st=document.getElementById('f_status');if(st)st.value='Active';
  var rbf=document.getElementById('referredByField');if(rbf)rbf.style.display='none';
  var mf=document.getElementById('medicareFields');if(mf)mf.style.display='none';
  var mcd=document.getElementById('medicaidFields');if(mcd)mcd.style.display='none';
  var wd=document.getElementById('waiveDentalField');if(wd)wd.style.display='none';
  var mc=document.getElementById('memberCount');if(mc)mc.textContent='1';
  var td=document.getElementById('totalMonthlyDisplay');if(td)td.textContent='$0.00';
  var ts=document.getElementById('f_totalMonthlyShow');if(ts)ts.value='';
  var rc=document.getElementById('f_resCounty');if(rc)rc.innerHTML='<option value=""></option>';
  var bc=document.getElementById('f_billCounty');if(bc)bc.innerHTML='<option value=""></option>';
}
// Status is packed into notes as a leading "[STATUS:X]" marker (see getFormData); strip it for every
// reader, exports included. Only a LEADING marker is structural; one mid-note is the client's text.
var _STATUS_PREFIX=/^\[STATUS:([^\]]+)\]\n?/i;
function _referredByOf(ls){var m=String(ls||'').match(/^referral\s*:\s*(.+)$/i);return m?m[1].trim():'';}
function clientNotesText(c){return String((c&&c.f_notes)||'').replace(_STATUS_PREFIX,'');}
var CLIENT_STATUSES=[['Pending','Working on it, not covered yet'],['Active','Has coverage with me'],
  ['Terminated','Cancelled with me'],['Lost','Cancelled, but not with me']];
var _OLD_STATUSES=/^(inactive|cancell?ed|deceased)$/i;   // off the list since 2026-12: all read as Terminated
function clientStatus(c){
  var m=String((c&&c.f_notes)||'').match(_STATUS_PREFIX),s=m?m[1].trim():'Active'; // records predating the marker are Active
  return _OLD_STATUSES.test(s)?'Terminated':s;
}
function getFormData(){
  var data={};
  FIELDS.forEach(function(f){var el=document.getElementById('f_'+f);if(!el)return;if(el.type==='checkbox')data['f_'+f]=el.checked;else data['f_'+f]=el.value;});
  data.members=[];
  document.querySelectorAll('.member-row-data').forEach(function(row){
    var m={};var hasData=false;
    row.querySelectorAll('[data-field]').forEach(function(el){m[el.dataset.field]=el.value;if(el.value)hasData=true;});
    if(hasData)data.members.push(m);
  });
  data.doctors=[];document.querySelectorAll('.doctor-row-data').forEach(function(row){var d={};row.querySelectorAll('[data-field]').forEach(function(el){d[el.dataset.field]=el.value;});data.doctors.push(d);});
  data.meds=[];document.querySelectorAll('.med-row-data').forEach(function(row){var m={};row.querySelectorAll('[data-field]').forEach(function(el){m[el.dataset.field]=el.value;});data.meds.push(m);});
  data.ancilPlans=[];document.querySelectorAll('.ancil-row-wrap').forEach(function(row){var a={};row.querySelectorAll('[data-field]').forEach(function(el){a[el.dataset.field]=el.type==='checkbox'?el.checked:el.value;});data.ancilPlans.push(a);});
  // Dynamic other-income rows → pack into the 3 legacy DB columns (max 3 enforced in UI)
  var oiRows=document.querySelectorAll('#otherIncomeContainer .oi-row');
  for(var i=0;i<3;i++){
    var row=oiRows[i];
    data['f_otherIncome'+(i+1)]=row?row.querySelector('.oi-src').value:'';
    data['f_otherIncomeAmt'+(i+1)]=row?row.querySelector('.oi-amt').value:'';
  }
  // Referral packing: if lead source is a referral variant and a name is given,
  // save as "Referral: <name>" in the existing lead_source column (no schema change).
  var refByEl=document.getElementById('f_referredBy');
  var refBy=refByEl?refByEl.value.trim():'';
  var ls=canonicalLeadSource(data.f_leadSource);
  data.f_leadSource=ls;
  if(/^referral$/i.test(ls)&&refBy){
    // Canonicalize spelling so "sarah smith" saves as "Sarah Smith" if that
    // matches an existing entry — dedupes typos across clients.
    var canon=canonicalReferrerName(refBy);
    data.f_leadSource='Referral: '+(canon||refBy);
  }
  // Status packing: strip any existing [STATUS:X] prefix from notes, then
  // prepend the current status. Kept invisible in the UI (extracted on load).
  var stEl=document.getElementById('f_status');
  var status=stEl?(stEl.value||'Active'):'Active';
  data.f_notes='[STATUS:'+status+']\n'+clientNotesText(data);
  // The checkbox is the switch: unchecked means no separate mailing/billing address.
  var diffEl=document.getElementById('f_diffMailing');
  if(diffEl){
    data.f_sameAddress=!diffEl.checked;
    if(!diffEl.checked)['billAddress','billZip','billCity','billSt','billCounty'].forEach(function(f){data['f_'+f]='';});
  }
  // Prefix bill_address with [BILL] or [BOTH] when the extra address is billing or both; mailing gets
  // no prefix. Only when an address is present.
  var atEl=document.getElementById('f_addressType');
  var at=atEl?atEl.value:'Mailing';
  var hasSecond=!!(String(data.f_billAddress||'').replace(/^\[[A-Z]+\]\s*/i,'').trim()||String(data.f_billCity||'').trim()||String(data.f_billZip||'').trim());
  data.f_addressPurpose=hasSecond?(at||'Mailing'):'';
  if(data.f_billAddress&&data.f_billAddress.trim()&&at&&at!=='Mailing'){
    // The tag is [BILL] or [BOTH]; "[BILLING]" (written by mistake before) is read the same.
    data.f_billAddress='['+(at==='Both'?'BOTH':'BILL')+'] '+data.f_billAddress.replace(/^\[(BILL(?:ING)?|BOTH|MAIL(?:ING)?)\]\s*/i,'');
  } else if(data.f_billAddress){
    // Strip any stale prefix so switching back to Mailing removes it
    data.f_billAddress=data.f_billAddress.replace(/^\[(BILL(?:ING)?|BOTH|MAIL(?:ING)?)\]\s*/i,'');
  }
  return data;
}
// "Application complete" tracker, apart from status: needs_completion (imports start here) or complete.
// Who marked it complete, and whether a PDF is attached, are set by the server. A PDF is optional: the
// record here is the application, so one is mentioned only when it is there.
var _appTrackSupported=false;
var APP_STATES={needs_completion:'Needs completion',complete:'Complete'};
function _renderAppTrack(c){
  var f=document.getElementById('appStateField');if(f)f.style.display=_appTrackSupported?'':'none';
  var n=document.getElementById('appTrackNote');if(!n)return;
  if(!_appTrackSupported||!c||c._id==null&&!c.f_appState){n.textContent='';return;}
  var parts=[];
  if(c.f_appState==='complete'&&c.f_appReviewedBy)parts.push('Marked complete by '+c.f_appReviewedBy+(c.f_appReviewedAt?' on '+_rvDate(String(c.f_appReviewedAt).slice(0,10)):''));
  if(c.f_appPdfAt)parts.push('PDF attached');
  n.textContent=parts.join(' · ');
}
function setFormData(data){
  FIELDS.forEach(function(f){var el=document.getElementById('f_'+f);if(!el||data['f_'+f]===undefined)return;if(el.type==='checkbox')el.checked=data['f_'+f]===true||data['f_'+f]==='true';else if(el.tagName==='SELECT'&&f!=='resCounty'&&f!=='billCounty')_setSelectValue(el,data['f_'+f]);else if(el.type==='date')el.value=_isoDate(data['f_'+f])||data['f_'+f]||'';else el.value=data['f_'+f]||'';});
  syncExtVisibility(); // reveal the Ext box only when this client actually has one
  _formNotesReset();
  try{_renderAppTrack(data);}catch(e){}
  _syncContactFields();
  hideSecret();
  _loadedSecrets={};
  Object.keys(_COPY_FIELDS).forEach(function(k){var v=data[k];if(v!==undefined&&v!==null)_loadedSecrets[k]=String(v);});
  document.getElementById('membersContainer').innerHTML='';
  if(data.members&&data.members.length)data.members.forEach(function(m){addMemberRow(m);});
  document.getElementById('doctorsContainer').innerHTML='';
  if(data.doctors&&data.doctors.length)data.doctors.forEach(function(d){addDoctorRow(d);});else addDoctorRow();
  document.getElementById('medsContainer').innerHTML='';
  if(data.meds&&data.meds.length)data.meds.forEach(function(m){addMedRow(m);});else addMedRow();
  document.getElementById('ancilContainer').innerHTML='';
  if(data.ancilPlans&&data.ancilPlans.length)data.ancilPlans.forEach(function(a){addAncilRow(a);});
  var oiC=document.getElementById('otherIncomeContainer');
  if(oiC){oiC.innerHTML='';for(var i=1;i<=3;i++){var s=data['f_otherIncome'+i],a=data['f_otherIncomeAmt'+i];if(s||a)addOtherIncomeRow({source:s||'',amount:a||''},true);}updateOtherIncomeAddBtn();}
  // Kept as saved when there is a total; worked out when there is none (an import with incomes but no total).
  var ti=document.getElementById('f_totalIncome');
  if(ti&&!String(ti.value||'').trim())calcTotalIncome();
  // A number on file ticks the box, so it can't sit hidden and be reported as "No".
  var mcChecked=data.f_hasMedicare===true||data.f_hasMedicare==='true'||data.f_hasMedicare==='1'||!!String(data.f_medicareNum||'').trim();
  var mcdChecked=data.f_hasMedicaid===true||data.f_hasMedicaid==='true'||data.f_hasMedicaid==='1'||!!String(data.f_medicaid||'').trim();
  document.getElementById('f_hasMedicare').checked=mcChecked;
  document.getElementById('f_hasMedicaid').checked=mcdChecked;
  document.getElementById('medicareFields').style.display=mcChecked?'block':'none';
  document.getElementById('medicaidFields').style.display=mcdChecked?'block':'none';
  // Auto-reveal mailing address section if the client actually has one saved
  var hasBill=!!(data.f_billAddress||data.f_billZip||data.f_billCity);
  var diffCb=document.getElementById('f_diffMailing');
  if(diffCb){diffCb.checked=hasBill;document.getElementById('mailingAddressSection').style.display=hasBill?'block':'none';}
  // Unpack address type prefix: '[BILL] 123 Main' → type='Billing', address='123 Main'
  var atEl=document.getElementById('f_addressType'),billInput=document.getElementById('f_billAddress');
  if(atEl){
    var raw=data.f_billAddress||'',m=raw.match(/^\[(BILL(?:ING)?|BOTH|MAIL(?:ING)?)\]\s*(.*)$/i);
    if(m){
      var tag=m[1].toUpperCase();
      atEl.value=tag.indexOf('BILL')===0?'Billing':(tag==='BOTH'?'Both':'Mailing');
      if(billInput)billInput.value=m[2];
    } else {
      atEl.value='Mailing';
    }
    // The purpose field, where the server keeps one, wins over the tag.
    if(['Mailing','Billing','Both'].indexOf(data.f_addressPurpose)>=0)atEl.value=data.f_addressPurpose;
    updateMailingTitle();
  }
  // Unpack packed status prefix in notes and drive the Status dropdown.
  // Old clients without a prefix default to Active.
  var stEl=document.getElementById('f_status');
  if(stEl){
    _setSelectValue(stEl,clientStatus(data));
    // Keep the marker out of the visible notes field.
    var notesInput=document.getElementById('f_notes');
    if(notesInput)notesInput.value=clientNotesText(data);
  }
  // Unpack packed referral: "Referral: John Smith" → leadSource="Referral", referredBy="John Smith"
  var lsEl=document.getElementById('f_leadSource'),rbEl=document.getElementById('f_referredBy');
  if(lsEl&&rbEl){
    var packed=(data.f_leadSource||'').match(/^referral\s*:\s*(.+)$/i);
    if(packed){lsEl.value='Referral';rbEl.value=packed[1].trim();_referrerPicked=true;rbEl.style.borderColor='';}
    else{rbEl.value='';_referrerPicked=false;rbEl.style.borderColor='';}
    toggleReferredBy();
  }
  // Show the saved county even when its ZIP can't be looked up, or the next save blanks it.
  ['res','bill'].forEach(function(p){
    var cs=document.getElementById('f_'+p+'County'),cv=data['f_'+p+'County'];
    if(cs&&cv)_setSelectValue(cs,cv);
  });
  if(data.f_resZip)restoreCounty(data.f_resZip,'res',data.f_resCounty,recordRef());
  if(data.f_billZip)restoreCounty(data.f_billZip,'bill',data.f_billCounty,recordRef());
  updateMemberCount();checkWaiveDental();
  // A stored total (e.g. imported) stands until a premium is edited; recompute only when there is none.
  if(String(data.f_totalMonthly||'').trim())_showTotalMonthly(moneyNum(data.f_totalMonthly),true);
  else calcTotalMonthly();
  // Age goes stale after each birthday; recompute it from the DOB on every open. With no DOB the
  // stored age (an import, say) stays: blanking it here would erase it on the next save.
  if(String(data.f_dob||'').trim()){try{calcAge();}catch(e){}}
  if(editingId)renderClientTodos(editingId);
}
// Every way of opening a record comes through here (search bars, Recent, task links, Back/Forward),
// so the unsaved-changes check lives here rather than at each caller.
function editClient(id){
  _applicantConfirmed=null;
  var fromId=editingId;
  guardUnsavedChanges(function(){openRecordView(id);},function(){
    // Back/Forward has already changed the URL; put it back without firing hashchange.
    try{history.replaceState(null,'',fromId?'#/client/'+encodeURIComponent(fromId):location.pathname+location.search);}catch(e){}
  });
}
// Disable the form's fields while a record loads. Only fields this disabled are re-enabled.
function _lockFormWhileLoading(on){
  var card=document.querySelector('#viewForm .form-card');if(!card)return;
  if(on){
    card.querySelectorAll('input,select,textarea').forEach(function(el){
      if(!el.disabled){el.disabled=true;el.setAttribute('data-load-lock','1');}
    });
  } else {
    card.querySelectorAll('[data-load-lock]').forEach(function(el){el.disabled=false;el.removeAttribute('data-load-lock');});
  }
}
// opts.row: the full record, already fetched (and its access already logged) by openRecordView.
// The form opens masked, so stored SSN, card and bank values never reach the page; a masked value saves
// as "unchanged". A record that comes back unmasked is refused: there is no full-values mode any more.
function _fetchFormRow(id){
  return fetch(API_BASE+'/health-clients/'+encodeURIComponent(id)+'?masked=1',{headers:apiHeaders()})
    .then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json();})
    .then(function(row){if(row.masked!==true)throw new Error('unmasked record');return row;});
}
function _openClient(id,opts){
  opts=opts||{};
  var c=clients.find(function(x){return String(x._id)===String(id);});
  if(!c){toast('Could not find client record. Please refresh and try again.','error');return;}
  if(!opts.row){
    aiTrack('ClientRecordOpened',{clientId:id}); // no PHI in telemetry — id only
    // The detail fetch below returns the DECRYPTED ssn, card, routing and account number, so
    // opening a record IS an ePHI access and has to be recorded as one.
    addAuditEntry(_auditName(c),'Client record opened',id);
    trackRecentRecord(id,c);
  }
  // Deep-link URL so bookmarking / copy-link opens this client next time
  try{if(('#/client/'+id)!==window.location.hash)window.location.hash='/client/'+id;}catch(e){}
  editingId=id;
  _recordGen++;
  _fullRecordFailed=false;
  _fullRecordLoading=true;   // cleared by whichever branch of the fetch below lands
  _rowVersion=null; // cleared until the full record arrives with the real token
  try{clearForm();}catch(e){console.log('clearForm err:',e);}
  // Fill from the list row so the form isn't blank, then overwrite with the full record. The list
  // omits SSN/card/bank, so the real values must load before any save.
  try{setFormData(c);}catch(e){console.log('setFormData err:',e);}
  clearFormDirty();
  // Typing before the full record lands would be overwritten by it, so the form is locked until then.
  _lockFormWhileLoading(true);
  var openRef=recordRef(); // id alone can't tell this open from a later re-open of the same client
  (opts.row?Promise.resolve(opts.row):_fetchFormRow(id))
    .then(function(row){
      if(!stillOnRef(openRef))return;
      _fullRecordLoading=false;
      _lockFormWhileLoading(false);
      _rowVersion=row.row_version_hex||null;
      var full=dbRowToClient(row);
      if(row.records_v2!==undefined)_serverRecords=true;
      var rec=_recordsFromRow(row);
      if(rec){full.members=rec.formMembers;full.ancilPlans=rec.formAncil;}
      if(Array.isArray(row.unreadable_fields)&&row.unreadable_fields.length){
        // Blank on screen but NOT empty on file. Saving keeps the stored value (blanks never overwrite).
        toast('The '+row.unreadable_fields.map(function(f){return SENSITIVE_NAMES[f]||f;}).join(', ')+' on file for this client could not be read, so it shows blank. It is still stored — do not assume it is missing.','error',20000);
      }
      try{setFormData(full);_attachRecords(rec);clearFormDirty();if(rec)_focusPlanLine();}
      catch(e){console.log('setFormData(full) err:',e);full._unreadable=(full._unreadable||[]).concat(['form']);}
      // Kept as records but unreadable: the old way of saving would be refused, so don't offer it.
      if(row.records_error&&row.records_v2)full._unreadable=(full._unreadable||[]).concat(['plans and household']);
      if(full._unreadable&&full._unreadable.length){
        // A half-filled form saved back would erase what didn't display.
        _fullRecordFailed=true;
        toast('Part of this record could not be read ('+full._unreadable.join(', ')+'). Saving is turned off for this client so nothing gets erased.','error',15000);
      }
    })
    .catch(function(){
      if(!stillOnRef(openRef))return;
      // The load failed: block saving rather than write blanks over real SSN/card/bank values, and stop the
      // loading flag claiming a fetch is still in flight.
      _fullRecordLoading=false;
      _lockFormWhileLoading(false);
      _fullRecordFailed=true;
      toast('Could not load the full record. Sensitive fields are hidden — saving is disabled until you reload.','error');
    });
  document.getElementById('formTitle').textContent=(c.f_firstName||'')+' '+(c.f_lastName||'');
  showView('form_edit');
  // Inject document upload section
  var formCard=document.querySelector('#viewForm .form-card');
  _dropRecordSections();
  var docSec=document.createElement('div');
  docSec.className='form-section';
  docSec.id='clientDocsSection';
  var actions=formCard.querySelector('.form-actions');
  formCard.insertBefore(docSec,actions);
  loadClientDocs(id);

  var audSec=document.createElement('div');
  audSec.className='form-section';
  audSec.id='clientAuditSection';
  formCard.insertBefore(audSec,actions);
  loadClientAudit(_auditName(c),id);
}

// Files and History exist once, in whichever view is showing. getElementById finds only the first copy,
// so a copy left in the hidden view could be the one that got filled.
function _dropRecordSections(){
  ['clientDocsSection','clientAuditSection'].forEach(function(id){
    document.querySelectorAll('[id="'+id+'"]').forEach(function(el){el.remove();});
  });
}
// ── Coverage as plan records (Phase 3, slice 2) ──────────────────────────────
// When the server sends plans[] and members[] (Phase 2), each plan line and household row on the form
// is tied to its record, and Save sends them as records: an edit keeps the old version in History,
// a removed plan goes to Past plans. Without them the form saves the old way.
// The Health server keeps plans and households as records (all of them, since Round A), so a new client is
// always sent that way, even before the client list has loaded.
var _serverRecords=true;
function _noteRecordsServer(r){try{if(r&&r.headers&&r.headers.get('X-Health-Records')==='1')_serverRecords=true;}catch(e){}}
var _formRecords=null;   // {health, others, past, members} from the full record, or null
var _recordsStale=false; // saved as records: new IDs exist, so reopen before saving again
var _memberRefSeq=0;
var _PLAN_MONEY=['deductible','moop','total_premium','subsidy','premium'];
var _MONEY_LABEL={deductible:'Deductible',moop:'MOOP',total_premium:'Total premium',subsidy:'Subsidy',premium:'Premium'};
var _HEALTH_MAP=[['carrier','planCarrier'],['plan_name','planName'],['coverage_type','planType'],['plan_type','type'],['metal_level','level'],
  ['deductible','deductible'],['moop','comoop'],['total_premium','totalPremium'],['subsidy','subsidy'],['premium','premium'],
  ['pay_date','healthPayDate'],['effective_date','healthEffective']];
var _ANCIL_MAP=[['carrier','carrier'],['plan_name','planName'],['premium','premium'],['pay_date','payDate'],['effective_date','effective'],
  ['prev_carrier','prevCarrier'],['prev_member_num','prevMemberNum']];
var _PLAN_KEEP=['carrier','plan_name','coverage_type','plan_type','metal_level','prev_carrier','prev_member_num',
  'deductible','moop','total_premium','subsidy','premium','pay_date','effective_date','plan_year','waive_dental'];
// Each health plan has a plan year, and that is the only record of a renewal. From October 15 the year being
// sold is next year's; a client on an earlier year is still to renew.
function _renewYear(day){day=String(day||fmtToday());return +day.slice(0,4)+(day.slice(5)>='10-15'?1:0);}
// The plan that is renewed: the health plan. Medigap has no yearly renewal, so beside one it is the drug plan, if any.
function _isMedigap(p){return !!p&&p.plan_type==='Med Supp';}
function _renewPlan(c){
  var h=_currentHealth(c);
  return _isMedigap(h)?reportPlans(c).filter(function(p){return !p.removed_at&&p.line==='Part D';})[0]||null:h;
}
// 'done', 'todo', or '' when renewing doesn't apply: nothing to renew, no year on it, or no longer a client.
function _renewState(c,today){
  if(_NEEDS_STATUSES.indexOf(clientStatus(c))<0||!+c.f_planYear||!_renewPlan(c))return '';
  return +c.f_planYear>=_renewYear(today)?'done':'todo';
}
function _renewChoices(){var y=_renewYear();return [['todo','Still to renew for '+y],['done','On a '+y+' plan']];}
function _fillYearFilters(){
  [['filterYear','Any'],['as_planYear','All']].forEach(function(x){
    var el=document.getElementById(x[0]);if(!el||el.tagName!=='SELECT')return;
    var was=el.value;el.innerHTML=_reportOptions(_renewChoices(),x[1],was);
  });
}
// The Plan year box. `auto`: nobody has chosen it, so it follows the start date.
function _setPlanYear(v,auto){
  var el=document.getElementById('f_planYear');if(!el)return;
  var now=new Date().getFullYear(),years=[now-1,now,now+1];v=+v||0;
  if(v&&years.indexOf(v)<0)years.push(v);
  el.innerHTML='<option value=""></option>'+years.sort().map(function(y){return '<option'+(y===v?' selected':'')+'>'+y+'</option>';}).join('');
  el.dataset.auto=auto?'1':'';el.dataset.start=_startYear()||'';
}
function _startYear(){var y=+_isoDay((document.getElementById('f_healthEffective')||{}).value).slice(0,4);return y>1900?y:0;}
function planYearPicked(el){el.dataset.auto='';}
// A new start date moves the year along, except back to a year already over: that client started long ago
// and is on this year's plan.
function planYearFollow(){
  var el=document.getElementById('f_planYear'),y=_startYear();if(!el||!y)return;
  var b=+el.value||0,follows=el.dataset.auto==='1'||String(b)===el.dataset.start;
  if(b<y||(follows&&y>=new Date().getFullYear()))_setPlanYear(y,el.dataset.auto==='1');
  el.dataset.start=y;
}
// Same rule as the server: blank = null, a number = the amount, anything else = undefined (refused).
function _moneyVal(v){
  if(v==null||String(v).trim()==='')return null;
  var s=String(v).trim().replace(/[$,\s]/g,'');
  return /^-?\d+(\.\d+)?$/.test(s)?Math.round(parseFloat(s)*100)/100:undefined;
}
function _moneyText(n){return n==null||n===''?'':'$'+Number(n).toFixed(2);}
function _typedVal(p,k){var u=p&&p.unreadable_values;return u&&typeof u==='object'&&u[k]!=null?String(u[k]):'';}

function _recordsFromRow(row){
  if(!row||!Array.isArray(row.plans)||!Array.isArray(row.members)||row.records_error)return null;
  // Same split as the server's old columns: the first Health line is the health plan, the rest are rows.
  var health=null,others=[];
  row.plans.forEach(function(p){if(!health&&p.line==='Health')health=p;else others.push(p);});
  return {health:health,others:others,past:Array.isArray(row.past_plans)?row.past_plans:[],members:row.members,ownClients:row.own_clients||[],householdOf:row.household_of||null,
    formMembers:row.members.map(function(m){return {firstName:m.first_name||'',mi:m.middle_initial||'',lastName:m.last_name||'',
      relation:m.relation||'',married:m.married||'',gender:m.gender||'',tobacco:m.tobacco||'',height:m.height||'',weight:m.weight||'',
      dob:_isoDay(m.dob),ssn:m.ssn||'',insured:m.insured||'',hasMedicare:!!m.has_medicare,medicareNum:m.medicare_num||'',
      medicareA:_isoDay(m.medicare_a_eff),medicareB:_isoDay(m.medicare_b_eff),medicareUnreadable:!!m.medicare_unreadable,ownClient:_ownClientOf(row,m.member_id)};}),
    formAncil:others.map(function(p){return {type:p.line||'Other',carrier:p.carrier||_typedVal(p,'carrier'),planName:p.plan_name||_typedVal(p,'plan_name'),
      premium:p.premium!=null?_moneyText(p.premium):_typedVal(p,'premium'),payDate:_isoDay(p.pay_date),effective:_isoDay(p.effective_date),
      waiveDental:!!p.waive_dental,prevCarrier:p.prev_carrier||'',prevMemberNum:p.prev_member_num||'',planYear:p.plan_year||''};})};
}
function _memberRows(){return Array.prototype.slice.call(document.querySelectorAll('#membersContainer .member-row-data'));}
function _rowFirst(row){var f=row.querySelector('[data-field="firstName"]'),l=row.querySelector('[data-field="lastName"]');return (f&&f.value.trim())||(l&&l.value.trim())||'(no name)';}
// A plan with no saved or picked coverage: the health plan follows the Insured answers (live, until the agent
// picks), other plans start with nobody. Never "everyone": a person is only on a plan when marked or picked.
// A Medicare drug plan is always one person's, the client's.
function _defaultCovers(el){
  if(el&&el.querySelector('.partd-extras'))return {applicant:true,keys:[]};
  return (!el||el.id==='healthPlanRec')?_insuredCovers():{applicant:false,keys:[]};
}
function _insuredCovers(){
  var ins=document.getElementById('f_insured'),keys=[];
  _memberRows().forEach(function(r){
    var f=r.querySelector('[data-field="insured"]');
    if(f&&String(f.value||'').trim().toLowerCase()==='yes'){if(!r.dataset.mkey)r.dataset.mkey='ref:new'+(++_memberRefSeq);keys.push(r.dataset.mkey);}
  });
  return {applicant:!/^(no|chip|chips)$/i.test(String((ins&&ins.value)||'').trim()),keys:keys};
}
function _coversOf(el){try{return el&&el.dataset.covers?JSON.parse(el.dataset.covers):_defaultCovers(el);}catch(e){return _defaultCovers(el);}}
function _coversLabel(cv){
  var names=[];
  if(cv.applicant){var fn=document.getElementById('f_firstName');names.push((fn&&fn.value.trim())||'Applicant');}
  _memberRows().forEach(function(r){if(cv.keys.indexOf(r.dataset.mkey)!==-1)names.push(_rowFirst(r));});
  return names.length?'Covers: '+names.join(', '):'Covers: not recorded yet';
}
function _planLineHost(el){
  if(el.id==='healthPlanRec')return el;
  var h=el.querySelector('.plan-rec-line');
  if(!h){h=document.createElement('div');h.className='plan-rec-line';el.appendChild(h);}
  return h;
}
function _renderPlanLine(el){
  if(!el||!_formRecords)return;
  var host=_planLineHost(el),isHealth=el.id==='healthPlanRec',p=el._plan||null;
  var html='<span class="plan-covers"><button type="button" class="link-btn" data-covers-toggle>'+escHtml(_coversLabel(_coversOf(el)))+'</button><span class="covers-pop" hidden></span></span>'+(isHealth?'<span class="covers-warn" data-covers-warn></span>':'');
  if(isHealth&&p&&el.dataset.removed!=='1')html+='<button type="button" class="link-btn plan-remove" data-plan-remove>Remove plan</button>';
  if(isHealth&&el.dataset.removed==='1')html+='<span class="plan-note">This plan moves to Past plans when you save.</span><button type="button" class="link-btn" data-plan-undo>Undo</button>';
  var typed=p&&p.unreadable_values&&typeof p.unreadable_values==='object'?Object.keys(p.unreadable_values):[];
  if(typed.length&&el.dataset.removed!=='1')html+='<span class="plan-note">Kept as typed: '+escHtml(typed.map(function(k){return k.replace(/_/g,' ')+' "'+p.unreadable_values[k]+'"';}).join('; '))+'</span>';
  host.innerHTML=html;
  if(isHealth)_showCoversGap();
}
// Where the health plan's saved or picked coverage and the Insured answers disagree. A blank answer is no disagreement.
function _coversGap(){
  var el=document.getElementById('healthPlanRec'),gap={add:[],off:[]};
  if(!_formRecords||!el||!el.dataset.covers||el.dataset.removed==='1')return gap;
  var cv=_coversOf(el),fn=document.getElementById('f_firstName'),ins=document.getElementById('f_insured');
  var look=function(key,name,on,answer){
    var a=String(answer||'').trim().toLowerCase();
    if(a==='yes'&&!on)gap.add.push({key:key,name:name});
    if(/^(no|chips?)$/.test(a)&&on)gap.off.push({key:key,name:name});
  };
  look('applicant',(fn&&fn.value.trim())||'Applicant',cv.applicant,ins&&ins.value);
  _memberRows().forEach(function(r){
    var f=r.querySelector('[data-field="insured"]');
    if(r.dataset.mkey)look(r.dataset.mkey,_rowFirst(r),cv.keys.indexOf(r.dataset.mkey)!==-1,f&&f.value);
  });
  return gap;
}
function _showCoversGap(){
  var w=document.querySelector('#healthPlanRec [data-covers-warn]');if(!w)return;
  var g=_coversGap(),names=function(l){return escHtml(l.map(function(x){return x.name;}).join(', '));};
  w.innerHTML=(g.add.length?'<span>Marked Insured but not on this plan: '+names(g.add)+'. <button type="button" class="link-btn" data-covers-fix="add">Add to plan</button></span>':'')+
    (g.off.length?'<span>On this plan but not marked Insured: '+names(g.off)+'. <button type="button" class="link-btn" data-covers-fix="off">Take off plan</button></span>':'');
}
function _fixCoversGap(which){
  var el=document.getElementById('healthPlanRec'),g=_coversGap()[which]||[];
  if(!g.length)return;
  var cv=_coversOf(el);
  g.forEach(function(x){
    if(x.key==='applicant')cv.applicant=which==='add';
    else if(which==='add')cv.keys.push(x.key);
    else cv.keys=cv.keys.filter(function(k){return k!==x.key;});
  });
  el.dataset.covers=JSON.stringify(cv);
  markFormDirty();_refreshCoversLabels();
}
// The "Covers:" lines follow Insured answers and names as they are typed.
document.addEventListener('change',function(e){
  var t=e.target;if(!t)return;
  var f=t.dataset&&t.dataset.field;
  if(t.id==='f_insured'||t.id==='f_firstName'||f==='insured'||f==='firstName')_refreshCoversLabels();
});
function _refreshCoversLabels(){
  if(!_formRecords)return;
  var els=[document.getElementById('healthPlanRec')].concat(Array.prototype.slice.call(document.querySelectorAll('#ancilContainer .ancil-row-wrap')));
  els.forEach(function(el){var b=el&&el.querySelector('[data-covers-toggle]');if(b)b.textContent=_coversLabel(_coversOf(el));});
  _showCoversGap();
}
function _attachRecords(rec){
  _formRecords=rec;
  var from=rec&&rec.health,info=_planInfoOf(from);
  _planPick=info?{id:from.gov_plan_id||'',info:info}:null;
  _showPlanPick();showAppointmentNote();
  var hl=document.getElementById('healthPlanRec'),pp=document.getElementById('pastPlansForm');
  _showOwnMedicareMain(rec);
  if(hl){hl.innerHTML='';hl._plan=null;delete hl.dataset.covers;delete hl.dataset.removed;delete hl.dataset.renewNew;}
  if(from)_setPlanYear(from.plan_year);else{_setPlanYear(_renewYear(),true);if(rec)planYearFollow();}
  if(pp)pp.innerHTML='';
  if(!rec)return;
  _memberRows().forEach(function(row,i){
    var m=rec.members[i];if(!m)return;
    if(m.member_id){row.dataset.memberId=m.member_id;row.dataset.mkey='id:'+m.member_id;}
    else{var ix=m.index!=null?m.index:i;row.dataset.memberIndex=ix;row.dataset.mkey='ref:idx'+ix;}
    row.dataset.ssnLoaded=m.ssn||'';
    var oc=_ownClientOf({own_clients:rec.ownClients},m.member_id);if(oc)row.dataset.ownClient=oc;
    if(m.medicare_unreadable){
      row.dataset.medicareUnreadable='1';
      var mn=row.querySelector('[data-field="medicareNum"]');if(mn)mn.placeholder='On file, could not be read';
    }
    // A date box can't show a DOB kept as typed ("TBD"); Save sends it back unchanged while the box is blank.
    if(m.dob&&!_isoDay(m.dob)){row.dataset.dobText=m.dob;var d=row.querySelector('[data-field="dob"]');if(d)d.title='Kept as typed: '+m.dob;}
  });
  document.querySelectorAll('#ancilContainer .ancil-row-wrap').forEach(function(wrap,i){
    var p=rec.others[i];if(!p)return;
    wrap._plan=p;_showPartD(wrap);
    wrap.dataset.covers=JSON.stringify({applicant:!!(p.covers&&p.covers.applicant),keys:((p.covers&&p.covers.member_ids)||[]).map(function(id){return 'id:'+id;})});
    _renderPlanLine(wrap);
  });
  if(hl){
    hl._plan=rec.health;
    if(rec.health)hl.dataset.covers=JSON.stringify({applicant:!!(rec.health.covers&&rec.health.covers.applicant),keys:((rec.health.covers&&rec.health.covers.member_ids)||[]).map(function(id){return 'id:'+id;})});
    _renderPlanLine(hl);
  }
  if(pp&&rec.past.length){
    pp.innerHTML='<details class="rv-past form-past"><summary>Past plans ('+rec.past.length+')</summary>'+rec.past.map(function(p){
      return '<div class="rv-past-plan"><div class="rv-past-when">Removed '+escHtml(_rvStamp(p.removed_at))+'</div>'+_rvPlan(p,p.line==='Health',{past:true})+'</div>';
    }).join('')+'</details>';
  }
}
function ancilRemoveText(btn){
  var w=btn.closest('.ancil-row-wrap');
  return w&&w._plan?'Move this plan to Past plans? It is kept, with today\'s date, when you save. Nothing is erased.':'Remove this ancillary plan?';
}
function removeHealthPlan(){
  var ref=recordRef();
  showConfirm('Move this health plan to Past plans? It is kept, with today\'s date, when you save. Nothing is erased.',function(){
    if(!stillOnRef(ref))return;
    var hl=document.getElementById('healthPlanRec');if(!hl)return;
    hl._undo=_HEALTH_MAP.map(function(x){var e=document.getElementById('f_'+x[1]);return e?e.value:'';});
    hl._undoCovers=hl.dataset.covers==null?null:hl.dataset.covers;hl._undoYear=(document.getElementById('f_planYear')||{}).value;
    _HEALTH_MAP.forEach(function(x){var e=document.getElementById('f_'+x[1]);if(e)e.value='';});
    hl.dataset.removed='1';delete hl.dataset.renewNew;_premiumReset();_setPlanYear(_renewYear(),true);
    markFormDirty();try{calcTotalMonthly();}catch(e){}
    _renderPlanLine(hl);
  },{title:'Remove plan',okText:'Move to Past plans',danger:false});
}
function undoRemoveHealthPlan(){
  var hl=document.getElementById('healthPlanRec');if(!hl||!hl._undo)return;
  _HEALTH_MAP.forEach(function(x,i){var e=document.getElementById('f_'+x[1]);if(!e)return;if(e.tagName==='SELECT')_setSelectValue(e,hl._undo[i]);else e.value=hl._undo[i];});
  delete hl.dataset.removed;hl._undo=null;_setPlanYear(hl._undoYear);
  if(hl._undoCovers==null)delete hl.dataset.covers;else hl.dataset.covers=hl._undoCovers;hl._undoCovers=null;_premiumReset();
  markFormDirty();try{calcTotalMonthly();}catch(e){}
  _renderPlanLine(hl);
}
function _openCovers(btn){
  var el=btn.closest('#healthPlanRec')||btn.closest('.ancil-row-wrap');if(!el)return;
  var pop=btn.parentNode.querySelector('.covers-pop');
  if(!pop.hidden){pop.hidden=true;return;}
  var cv=_coversOf(el),fn=document.getElementById('f_firstName');
  var items=[['applicant',((fn&&fn.value.trim())||'Applicant')+' (applicant)',cv.applicant]];
  _memberRows().forEach(function(r){if(r.dataset.mkey)items.push([r.dataset.mkey,_rowFirst(r),cv.keys.indexOf(r.dataset.mkey)!==-1]);});
  pop.innerHTML=items.map(function(it){return '<label><input type="checkbox" data-cover="'+escHtml(it[0])+'"'+(it[2]?' checked':'')+'> '+escHtml(it[1])+'</label>';}).join('');
  pop.hidden=false;
}
document.addEventListener('click',function(e){
  var t=e.target;if(!t||!t.closest)return;
  if(!t.closest('.plan-covers'))document.querySelectorAll('.covers-pop').forEach(function(p){p.hidden=true;});
  var b=t.closest('[data-covers-toggle]');if(b){e.preventDefault();_openCovers(b);return;}
  var fx=t.closest('[data-covers-fix]');if(fx){e.preventDefault();_fixCoversGap(fx.getAttribute('data-covers-fix'));return;}
  if(t.closest('[data-plan-remove]')){e.preventDefault();removeHealthPlan();return;}
  if(t.closest('[data-plan-undo]')){e.preventDefault();undoRemoveHealthPlan();}
});
document.addEventListener('change',function(e){
  var cb=e.target;if(!cb||!cb.matches||!cb.matches('[data-cover]'))return;
  var el=cb.closest('#healthPlanRec')||cb.closest('.ancil-row-wrap');if(!el)return;
  var cv={applicant:false,keys:[]};
  cb.closest('.covers-pop').querySelectorAll('[data-cover]').forEach(function(x){
    if(!x.checked)return;if(x.getAttribute('data-cover')==='applicant')cv.applicant=true;else cv.keys.push(x.getAttribute('data-cover'));
  });
  el.dataset.covers=JSON.stringify(cv);
  var btn=el.querySelector('[data-covers-toggle]');if(btn)btn.textContent=_coversLabel(cv);
  _showCoversGap();
  markFormDirty();
});
document.addEventListener('input',function(e){
  if(e.target&&e.target.closest&&(e.target.closest('#membersContainer')||e.target.id==='f_firstName'))_refreshCoversLabels();
});

// One plan for the save: the record as loaded (so fields the form doesn't show are kept), with the
// form's values on top. A value kept as typed ("TBD") that is still on screen unchanged stays kept.
function _planPayload(base,line,vals,label,errs){
  var p={},raw=base&&base.unreadable_values&&typeof base.unreadable_values==='object'?base.unreadable_values:{};
  if(base){
    _PLAN_KEEP.forEach(function(k){if(base[k]!==undefined)p[k]=base[k];});
    if(base.plan_id)p.plan_id=base.plan_id;else if(base.index!=null)p.index=base.index;
  }
  p.line=line;
  var keep={};Object.keys(raw).forEach(function(k){keep[k]=raw[k];});
  Object.keys(vals).forEach(function(k){
    var v=vals[k],isMoney=_PLAN_MONEY.indexOf(k)!==-1,isDate=k==='pay_date'||k==='effective_date';
    if(Object.prototype.hasOwnProperty.call(raw,k)){
      var notValid=isMoney?_moneyVal(v)===undefined:isDate?!_isoDay(v):false;
      if(v===String(raw[k])&&notValid){p[k]=null;return;}
      if(isDate&&!v){p[k]=null;return;}
      delete keep[k];
    }
    if(isMoney){
      var n=_moneyVal(v);
      if(n===undefined){errs.push(label+': '+_MONEY_LABEL[k]+' "'+v+'" is not an amount.');return;}
      p[k]=n;
    } else p[k]=v===''?null:v;
  });
  p.unreadable_values=keep;
  return p;
}
function _coversPayload(cv,sent){
  var out={applicant:!!cv.applicant,member_ids:[],member_refs:[]};
  (cv.keys||[]).forEach(function(k){
    if(!sent[k])return;   // that person was removed from the household
    if(k.indexOf('id:')===0)out.member_ids.push(+k.slice(3));else out.member_refs.push(k.slice(4));
  });
  return out;
}
function _collectRecords(){
  var rec=_formRecords||{},members=[],sent={},errs=[];
  _memberRows().forEach(function(row){
    var m={},has=false;
    row.querySelectorAll('[data-field]').forEach(function(el){if(el.dataset.field==='age')return;m[el.dataset.field]=el.value;if(el.value)has=true;});
    if(!has)return;
    var o={first_name:m.firstName||'',middle_initial:m.mi||'',last_name:m.lastName||'',relation:m.relation||'',married:m.married||'',
      gender:m.gender||'',tobacco:m.tobacco||'',height:m.height||'',weight:m.weight||'',insured:m.insured||''};
    o.dob=m.dob||row.dataset.dobText||'';
    var med=row.querySelector('[data-medicare-toggle]');
    if(med){
      o.has_medicare=med.checked;o.medicare_a_eff=m.medicareA||'';o.medicare_b_eff=m.medicareB||'';
      // A number the server couldn't read shows blank: leaving it blank must not erase it.
      if(m.medicareNum||row.dataset.medicareUnreadable!=='1'||!med.checked)o.medicare_num=m.medicareNum||'';
    }
    // An SSN left as loaded is sent blank, which keeps the stored one (and isn't logged as an edit).
    var typed=String(m.ssn||'');
    o.ssn=typed.replace(/\D/g,'')===String(row.dataset.ssnLoaded||'').replace(/\D/g,'')?'':typed;
    if(!row.dataset.mkey)row.dataset.mkey='ref:new'+(++_memberRefSeq);
    var key=row.dataset.mkey;
    if(row.dataset.memberId)o.member_id=+row.dataset.memberId;
    if(row.dataset.idConfirmed){try{o.identity_confirmed=JSON.parse(row.dataset.idConfirmed);}catch(e){}}
    if(!row.dataset.memberId){if(row.dataset.memberIndex!=null&&row.dataset.memberIndex!=='')o.index=+row.dataset.memberIndex;o.ref=key.slice(4);}
    sent[key]=true;
    members.push(o);
  });
  var plans=[],hl=document.getElementById('healthPlanRec');
  // A field with no box on the form (Subsidy, today) keeps the value on the record.
  var hv={};_HEALTH_MAP.forEach(function(x){var e=document.getElementById('f_'+x[1]);if(e)hv[x[0]]=String(e.value||'').trim();
    else if(!editingId&&_pdfCarry&&_pdfCarry['f_'+x[1]]!=null)hv[x[0]]=String(_pdfCarry['f_'+x[1]]).trim();});
  if(hl&&hl.dataset.renewNew&&!hv.plan_name&&!hv.carrier)errs.push('Fill in the '+hl.dataset.renewNew+' health plan, or press Cancel to keep the plan they have.');
  if(Object.keys(hv).some(function(k){return hv[k];})){
    var removed=hl&&hl.dataset.removed==='1';
    var hp=_planPayload(removed?null:rec.health,'Health',hv,'Health plan',errs),yb=document.getElementById('f_planYear');
    if(yb){
      hp.plan_year=+yb.value||null;
      if(hp.plan_year&&hp.plan_year<_startYear())errs.push('Health plan: the plan year is '+hp.plan_year+', but it starts in '+_startYear()+'.');
    }
    // Exactly what the Covers line shows, also for a replacement plan.
    hp.covers=_coversPayload(_coversOf(hl),sent);
    var pick=_planPickNow();
    if(pick){hp.gov_plan_id=pick.id;hp.plan_info=JSON.stringify(pick.info);}
    plans.push(hp);
  }
  document.querySelectorAll('#ancilContainer .ancil-row-wrap').forEach(function(wrap){
    var v={};_ANCIL_MAP.forEach(function(x){var e=wrap.querySelector('[data-field="'+x[1]+'"]');if(e)v[x[0]]=String(e.value||'').trim();});
    var t=wrap.querySelector('[data-field="type"]'),line=(t&&t.value)||'Other';
    var p=_planPayload(wrap._plan||null,line,v,line+' plan',errs);
    var wd=wrap.querySelector('[data-field="waiveDental"]');if(wd)p.waive_dental=wd.checked;
    if(line==='Part D'){
      p.plan_year=+wrap.querySelector('[data-field="planYear"]').value||null;
      if(_rowPick(wrap)&&wrap._pick){p.gov_plan_id=wrap._pick.id;p.plan_info=JSON.stringify(wrap._pick.info);}
    }
    p.covers=_coversPayload(_coversOf(wrap),sent);
    plans.push(p);
  });
  if(errs.length)return {error:'Not saved. '+errs.join(' ')};
  return {plans:plans,members:members};
}

// Plan name → carrier: other clients on the same plan name say which carrier it is.
function _knownPlanNames(){
  var seen={};
  (clients||[]).forEach(function(c){var n=String(c.f_planName||'').trim();if(n)seen[n.toLowerCase()]=n;});
  return Object.keys(seen).sort().map(function(x){return seen[x];});
}
// Offers the year's plans for the client's county while typing, then names other clients have.
// A pasted name is already whole, so nothing pops up over the form.
function planNameAC(el,ev){
  var list=document.getElementById('planNameACList');if(!list)return;
  _hidePlanList();_showPlanPick();
  var q=(el.value||'').toLowerCase().trim(),v=function(id){return String((document.getElementById(id)||{}).value||'').trim();};
  var type=v('f_planType'),med=_isMedicare(type)||(!type&&(document.getElementById('f_hasMedicare')||{}).checked);
  // Medigap plans are the same letters at every company, so the letter is enough.
  if(med&&v('f_type')==='Med Supp'){
    if(!q||(ev&&/^insertFrom(Paste|Drop)/.test(ev.inputType||'')))return;
    _drawPlanFinds(list,MEDIGAP_PLANS.filter(function(n){var x=n.toLowerCase();return x!==q&&(q.length===1?x.split(' ').pop()===q:x.indexOf(q)!==-1);}),[],'',{plain:true});
    return;
  }
  if(q.length<2||(ev&&/^insertFrom(Paste|Drop)/.test(ev.inputType||'')))return;
  var own=_knownPlanNames().filter(function(n){var x=String(n).toLowerCase();return x!==q&&x.indexOf(q)!==-1;}).slice(0,10);
  var car=_carrierByName(v('f_planCarrier'));
  _findPlans(el,list,own,{text:q,year:_planLookupYear(),carrier:car?car.name:'',market:med?'medicare':type?'aca':''});
}
// The year's plans where the client lives, under the box being typed in.
function _findPlans(el,list,own,ask,o){
  var v=function(id){return String((document.getElementById(id)||{}).value||'').trim();};
  if(!_apiToken){_drawPlanFinds(list,own,[],'',o);return;}
  if(!/^[A-Za-z]{2}$/.test(v('f_resSt'))){_drawPlanFinds(list,own,[],'Fill in the client\'s ZIP below to see the plans sold there.',o);return;}
  // Nothing to pick until the answer is in, so no row moves under the mouse.
  _drawPlanFinds(list,[],[],'Looking up plans…',o);
  var seq=_planFindSeq;
  _planFindTimer=setTimeout(function(){
    _carPost('/health-plan-catalog-search',Object.assign({state:v('f_resSt'),county:v('f_resCounty')},ask)).then(function(d){
      if(seq===_planFindSeq&&document.activeElement===el)_drawPlanFinds(list,own,d.plans||[],d.more?'More plans match. Keep typing to narrow the list.':'',o);
    }).catch(function(){
      if(seq===_planFindSeq&&document.activeElement===el)_drawPlanFinds(list,own,[],'The plan list could not be reached. You can still type the name.',o);
    });
  },200);
}
// ── Medicare on the form ──
var MEDIGAP_PLANS=['A','B','C','D','F','G','High Deductible F','High Deductible G','K','L','M','N'].map(function(x){return 'Medicare Supplement Plan '+x;});
function _isMedicare(v){return /medicare/i.test(String(v||''));}
// Medicare has no metal level or subsidy, so those boxes go away unless something is still in them.
function _medicareForm(){
  var med=_isMedicare((document.getElementById('f_planType')||{}).value),type=document.getElementById('f_type'),label=type&&type.closest('.field')&&type.closest('.field').querySelector('label');
  if(label)label.textContent=med?'Medicare type':'Network';
  ['f_level','f_subsidy'].forEach(function(id){
    var el=document.getElementById(id),box=el&&el.closest('.field');
    if(box)box.style.display=med&&!String(el.value||'').trim()?'none':'';
  });
}
document.addEventListener('change',function(e){
  if(!e.target||e.target.id!=='f_planType')return;
  // The main person's number and dates are asked for, unless they are on their own Medicare client.
  var tick=document.getElementById('f_hasMedicare'),own=_formRecords&&_ownClientOf({own_clients:_formRecords.ownClients},null);
  if(_isMedicare(e.target.value)&&tick&&!tick.checked&&!own){tick.checked=true;toggleMedicare();}
  _medicareForm();showAppointmentNote();_showPlanPick();
});
// The drug plan beside a Medigap plan has its own line, looked up like the health plan.
function _rowPick(wrap){
  var nm=wrap.querySelector('[data-field="planName"]').value,p=wrap._pick||(_planInfoOf(wrap._plan)?{id:wrap._plan.gov_plan_id||'',info:_planInfoOf(wrap._plan)}:null);
  return p&&_rlo(p.info.name)===_rlo(nm)?p:null;
}
function _showPartD(wrap){
  var el=wrap.querySelector('.partd-picked');if(!el)return;
  var p=_rowPick(wrap);el.innerHTML=p?_planInfoLine(p.info,p.id):'';
}
function partDAC(el,ev){
  var wrap=el.closest('.ancil-row-wrap'),list=wrap&&wrap.querySelector('[data-partd-list]');if(!list)return;
  _hidePlanList();_showPartD(wrap);
  var q=(el.value||'').toLowerCase().trim(),get=function(f){return wrap.querySelector('[data-field="'+f+'"]');};
  if(q.length<2||(ev&&/^insertFrom(Paste|Drop)/.test(ev.inputType||'')))return;
  var car=_carrierByName(get('carrier').value);
  _findPlans(el,list,[],{text:q,year:+get('planYear').value||_renewYear(),carrier:car?car.name:'',market:'medicare',kind:'PDP'},{pick:function(p){
    el.value=p.plan_name;get('carrier').value=p.carrier;
    if(p.premium!=null)get('premium').value=_moneyText(p.premium);
    wrap._pick={id:p.gov_plan_id||'',info:_planInfoFrom(p)};
    markFormDirty();calcTotalMonthly();_showPartD(wrap);
  }});
}
// Copied names often carry stray spaces, which would make one plan look like two.
function planNameDone(el){el.value=String(el.value||'').replace(/\s+/g,' ').trim();planCarrierMemory();_showPlanPick();}
function planCarrierMemory(){
  var nm=document.getElementById('f_planName'),ca=document.getElementById('f_planCarrier');
  if(!nm||!ca||ca.value.trim())return;
  var key=nm.value.trim().toLowerCase();if(!key)return;
  var tally={};
  (clients||[]).forEach(function(c){
    if(String(c.f_planName||'').trim().toLowerCase()!==key)return;
    var cr=String(c.f_planCarrier||'').trim();if(cr)tally[cr]=(tally[cr]||0)+1;
  });
  var best=Object.keys(tally).sort(function(a,b){return tally[b]-tally[a];})[0];
  if(!best)return;
  ca.value=best;markFormDirty();
  toast('Carrier filled in from other clients on this plan: '+best+'.','info',4000);
}

// Paste plan summary: "Label: value" lines from a quote fill the health plan fields.
function openPlanPasteModal(){var m=document.getElementById('planPasteModal');if(m){document.getElementById('planPasteInput').value='';m.style.display='flex';setTimeout(function(){document.getElementById('planPasteInput').focus();},50);}}
function closePlanPasteModal(){var m=document.getElementById('planPasteModal');if(m)m.style.display='none';}
function parsePlanSummary(text){
  var out={};
  var amt=function(s){var m=String(s).match(/\$\s*([\d,]+(?:\.\d{1,2})?)|([\d,]+\.\d{2})|\b(\d[\d,]*)\b/);if(!m)return '';var n=parseFloat((m[1]||m[2]||m[3]).replace(/,/g,''));return isNaN(n)?'':_moneyText(n);};
  var txt=function(s){return String(s).trim();};
  var lvl=function(s){var m=String(s).match(/\b(Bronze|Silver|Gold|Platinum|Catastrophic)\b/i);return m?m[1].charAt(0).toUpperCase()+m[1].slice(1).toLowerCase():'';};
  var net=function(s){var m=String(s).match(/\b(PPO|HMO|EPO|POS)\b/i);return m?m[1].toUpperCase():'';};
  var dt=function(s){
    var m=String(s).match(/(\d{4})-(\d{1,2})-(\d{1,2})/);if(m)return m[1]+'-'+('0'+m[2]).slice(-2)+'-'+('0'+m[3]).slice(-2);
    m=String(s).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);if(m)return m[3]+'-'+('0'+m[1]).slice(-2)+'-'+('0'+m[2]).slice(-2);
    var d=new Date(String(s).trim());return isNaN(d.getTime())?'':d.getFullYear()+'-'+('0'+(d.getMonth()+1)).slice(-2)+'-'+('0'+d.getDate()).slice(-2);
  };
  // Order matters: the first rule whose label matches a line wins.
  var rules=[
    [/out[\s-]*of[\s-]*pocket|\bmoop\b|\boop\b|max(imum)? out/i,'comoop',amt],
    [/deductible/i,'deductible',amt],
    [/premium.*(after|net)|(after|net).*premium|you pay/i,'premium',amt],
    [/total premium|full premium|premium before|full price|gross premium/i,'totalPremium',amt],
    // Before "your premium": "Your premium tax credit" is the subsidy.
    [/tax credit|subsidy|\baptc\b|savings/i,'subsidy',amt],
    [/premium/i,'premium',amt],
    [/carrier|issuer|insurance company|insurer/i,'planCarrier',txt],
    [/plan name|^\s*plan\s*$/i,'planName',txt],
    [/metal|level|tier/i,'level',lvl],
    [/network|plan type/i,'type',net],
    [/effective|start date|coverage start/i,'healthEffective',dt],
  ];
  String(text||'').split(/\r?\n/).forEach(function(line){
    var m=line.match(/^\s*([^:\t]+?)\s*(?::|\t|\s{2,})\s*(.+)$/);if(!m)return;
    var label=m[1],value=m[2];
    for(var i=0;i<rules.length;i++){
      if(!rules[i][0].test(label))continue;
      if(out[rules[i][1]]===undefined){var v=rules[i][2](value);if(v)out[rules[i][1]]=v;}
      break;
    }
  });
  if(out.level===undefined){var l=lvl(text);if(l)out.level=l;}
  if(out.type===undefined){var n=net(text);if(n)out.type=n;}
  return out;
}
var _PLAN_FIELD_NAMES={planCarrier:'carrier',planName:'plan name',level:'level',type:'network',deductible:'deductible',comoop:'MOOP',
  totalPremium:'total premium',subsidy:'subsidy',premium:'premium',healthEffective:'effective date'};
function importPlanSummary(){
  var ta=document.getElementById('planPasteInput');
  var got=parsePlanSummary(ta?ta.value:'');
  var names=[];
  // A renewal (another plan or effective date) that doesn't mention the subsidy leaves the old one in place.
  var sub=document.getElementById('f_subsidy'),pn=document.getElementById('f_planName'),ef=document.getElementById('f_healthEffective');
  var renewal=(got.planName&&pn&&pn.value&&_rlo(got.planName)!==_rlo(pn.value))||(got.healthEffective&&ef&&ef.value&&got.healthEffective!==ef.value);
  var oldSubsidy=renewal&&got.subsidy===undefined&&sub&&String(sub.value||'').trim()?sub.value:'';
  premiumReady();
  Object.keys(got).forEach(function(f){
    var el=document.getElementById('f_'+f);if(!el)return;
    if(el.tagName==='SELECT')_setSelectValue(el,got[f]);else el.value=got[f];
    names.push(_PLAN_FIELD_NAMES[f]||f);
  });
  planYearFollow();
  // Not from the previous plan's subsidy: that one is flagged below instead.
  if(got.premium===undefined&&!oldSubsidy)premiumFill();else _premiumNote();
  closePlanPasteModal();
  if(!names.length){toast('Nothing in that text was recognised. Fill in the plan by hand.','info',6000);return;}
  markFormDirty();try{calcTotalMonthly();}catch(e){}
  toast('Filled in '+names.join(', ')+'. Check them before saving.'+
    (oldSubsidy?'\n\nThe subsidy ('+oldSubsidy+') is still the previous plan\'s: the pasted text did not include one. Check it.':''),oldSubsidy?'error':'success',oldSubsidy?15000:6000);
}

// ── Household (Phase 3, slice 3) ─────────────────────────────────────────────
// Each household row has one small "⋯" menu: Move to own application, Remove (owner: no clutter).
// Moving opens a new application filled in from the person and the household; saving it tells the
// server to take them off the household and copy their SSN over (never through the page).
// One id per new application, kept across retries: if the first answer is lost, Save again gets back
// the client already made instead of a second copy. A fresh form gets a fresh id.
var _createOpId=null;
function _newOpId(){
  if(window.crypto&&typeof crypto.randomUUID==='function')return crypto.randomUUID();
  var b=new Uint8Array(16);crypto.getRandomValues(b);b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;
  var h=Array.prototype.map.call(b,function(x){return (x+256).toString(16).slice(1);}).join('');
  return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);
}
var _moveFrom=null;   // {client_id, member_id, expected_version, name, household} while that new form is open
function _identityOf(d){return {first_name:String(d.f_firstName||'').trim(),last_name:String(d.f_lastName||'').trim(),dob:String(d.f_dob||'').trim()};}
function _rowIdentity(row){
  var v=function(f){var e=row.querySelector('[data-field="'+f+'"]');return e?String(e.value||'').trim():'';};
  return {first_name:v('firstName'),last_name:v('lastName'),dob:v('dob')||row.dataset.dobText||''};
}
// A different person in this row's place: the old member leaves the household (kept in its history) and a
// new, empty row takes the spot, so nothing of the old person (SSN, plans, history) carries over.
function replaceMemberRow(row){
  showConfirm('Replace this household member with a different person? The current person is removed from the household (their history is kept), and an empty row is added for the new person.',function(){
    var fresh=addMemberRow();
    if(fresh&&row.parentNode)row.parentNode.insertBefore(fresh,row);
    row.remove();
    markFormDirty();updateMemberCount();
  },{title:'Replace member',okText:'Replace',danger:false});
}
function _memberMenuHtml(){
  return '<span class="row-menu"><button type="button" class="icon-btn" data-row-menu title="More" aria-label="More">&#8943;</button>'+
    '<span class="row-menu-pop" hidden><button type="button" data-own-medicare>Give them their own Medicare client</button><button type="button" data-member-move>Move to own application</button>'+
    '<button type="button" data-member-replace>Replace member</button>'+
    '<button type="button" data-member-remove>Remove</button></span></span>';
}
function _openMemberMenu(btn){
  var pop=btn.parentNode.querySelector('.row-menu-pop');
  var open=!pop.hidden;
  document.querySelectorAll('.row-menu-pop').forEach(function(p){p.hidden=true;});
  if(open)return;
  var row=btn.closest('.member-row-data'),mv=pop.querySelector('[data-member-move]');
  // Only someone saved as a household record can move; on an older server there are no records at all.
  var own=pop.querySelector('[data-own-medicare]'),has=!!(row&&row.dataset.ownClient);
  mv.hidden=!_formRecords||has;own.hidden=!_formRecords||has;
  own.disabled=mv.disabled=!(row&&row.dataset.memberId);
  own.title=mv.title=mv.disabled?'Save this client first, then you can do this.':'';
  pop.hidden=false;
}
function _memberFullName(row){
  var g=function(f){var e=row.querySelector('[data-field="'+f+'"]');return e?e.value.trim():'';};
  return [g('firstName'),g('lastName')].filter(Boolean).join(' ')||'this person';
}
var _MOVE_KEEP=['resAddress','resZip','resCity','resSt','resCounty','billAddress','billZip','billCity','billSt','billCounty',
  'phone','phoneExt','altPhone','altPhoneExt','email','email2','agent','leadSource','leadDate'];
function moveMemberToOwn(row){
  var nm=_memberFullName(row);
  if(!row.dataset.memberId){toast('Save this client first, then you can move '+nm+' to their own application.','info',8000);return;}
  if(_formDirty){toast('Save your changes first, then move '+nm+' to their own application.','info',8000);return;}
  if(!editingId||!_rowVersion||_fullRecordFailed||_fullRecordLoading||_recordsStale){toast('Reopen this client, then try again.','info',8000);return;}
  var ref=recordRef(),srcId=editingId,srcVersion=_rowVersion;
  showConfirm('Start a new application for '+nm+'? It is filled in from this household, and you can change anything before saving. '+
    'When you save it, '+nm+' leaves this household and their SSN is copied over. Plans are not moved.',function(){
    if(!stillOnRef(ref))return;
    var g=function(f){var e=row.querySelector('[data-field="'+f+'"]');return e?e.value:'';};
    var person={firstName:g('firstName'),mi:g('mi'),lastName:g('lastName'),gender:g('gender'),tobacco:g('tobacco'),marital:g('married'),
      height:g('height'),weight:g('weight'),dob:g('dob'),insured:g('insured'),medicareNum:g('medicareNum'),medicareA:g('medicareA'),medicareB:g('medicareB')};
    var medBox=row.querySelector('[data-medicare-toggle]'),hasMed=!!(medBox&&medBox.checked);
    var kept={};_MOVE_KEEP.forEach(function(f){var e=document.getElementById('f_'+f);kept[f]=e?e.value:'';});
    var diff=document.getElementById('f_diffMailing'),at=document.getElementById('f_addressType'),rb=document.getElementById('f_referredBy');
    var extra={diff:diff?diff.checked:false,at:at?at.value:'',rb:rb?rb.value:''};
    var fn=document.getElementById('f_firstName'),ln=document.getElementById('f_lastName');
    var from={client_id:+srcId,member_id:+row.dataset.memberId,expected_version:srcVersion,name:nm,
      household:[(fn&&fn.value.trim())||'',(ln&&ln.value.trim())||''].filter(Boolean).join(' ')||'the household'};
    startNewApp('health');
    try{history.replaceState(null,'','#');}catch(e){}
    Object.keys(person).forEach(function(k){var e=document.getElementById('f_'+k);if(!e)return;if(e.tagName==='SELECT')_setSelectValue(e,person[k]);else e.value=person[k]||'';});
    var mc=document.getElementById('f_hasMedicare');if(mc&&hasMed){mc.checked=true;toggleMedicare();}
    _MOVE_KEEP.forEach(function(f){
      var e=document.getElementById('f_'+f);if(!e||!kept[f])return;
      if(e.tagName==='SELECT'){
        if(!Array.prototype.some.call(e.options,function(o){return o.value===kept[f];})){var o=document.createElement('option');o.value=kept[f];o.textContent=kept[f];e.appendChild(o);}
        e.value=kept[f];
      } else e.value=kept[f];
    });
    if(diff){diff.checked=extra.diff;var ms=document.getElementById('mailingAddressSection');if(ms)ms.style.display=extra.diff?'block':'none';}
    if(at&&extra.at)at.value=extra.at;
    if(rb&&extra.rb){rb.value=extra.rb;var rbf=document.getElementById('referredByField');if(rbf)rbf.style.display='';}
    try{calcAge();}catch(e){}
    try{syncExtVisibility();}catch(e){}
    var ssn=document.getElementById('f_ssn');if(ssn)ssn.placeholder='Copied from the household when you save';
    _moveFrom=from;
    _refreshCoversLabels();   // the Covers line follows the Insured answer just filled in
    _showMoveNote();
    var t=document.getElementById('formTitle');if(t)t.textContent='New application: '+nm;
    markFormDirty();
  },{title:'Move to own application',okText:'Start application',danger:false});
}
// ── Their own Medicare client, still in the household ──
// Unlike a move, nobody leaves: the family keeps its household, and the Medicare details live on the
// person's own client. memberId null = the household's main person.
function _ownClientOf(row,memberId){
  var o=((row&&row.own_clients)||[]).filter(function(x){return (x.member_id==null?null:+x.member_id)===(memberId==null?null:+memberId);})[0];
  return o?o.client_id:null;
}
function _stayText(m){return m.member_id==null?'the main person of their household':'in the household of '+m.household;}
function _ownClientLink(id){return '<span class="own-client">On Medicare · <a href="#" data-open-client="'+escHtml(id)+'">Open their Medicare client</a></span>';}
// The main person's Medicare box on the form: the tick and number, or the link once they have their own client.
function _showOwnMedicareMain(rec){
  var box=document.getElementById('ownMedicareMain');if(!box)return;
  var own=rec?_ownClientOf({own_clients:rec.ownClients},null):null,others=!!(rec&&rec.members&&rec.members.length);
  var tick=document.getElementById('f_hasMedicare');if(tick)tick.parentNode.style.display=own?'none':'';
  box.innerHTML=own?_ownClientLink(own):(rec&&!rec.isNew&&others&&!rec.householdOf?
    '<button type="button" class="link-btn" data-own-medicare>Give the main person their own Medicare client</button>':'');
}
function startOwnMedicare(memberId){
  if(_formDirty){toast('Save your changes first, then try again.','info',8000);return;}
  if(!editingId||_fullRecordLoading||_saveInFlight){toast('Still loading. Try again in a moment.','info');return;}
  var ref=recordRef(),srcId=editingId,edits=_formEditSeq;
  var same=function(){return stillOnRef(ref)&&_formEditSeq===edits;};
  // Read fresh, with the SSN hidden: the server copies it, so it never comes to the page.
  fetch(API_BASE+'/health-clients/'+encodeURIComponent(srcId)+'?masked=1',{headers:apiHeaders()}).then(_apiOk).then(function(r){return r.json();}).then(function(row){
    if(!same())return;
    var p=memberId==null?row:(row.members||[]).filter(function(m){return +m.member_id===+memberId;})[0];
    if(!p||!row.row_version_hex||!row.records_v2){toast('Reopen this client and save it once, then try again.','info',8000);return;}
    if(_ownClientOf(row,memberId)){toast('They already have their own Medicare client. Reopen this client to see it.','info',8000);return;}
    _askOwnMedicare(row,p,memberId,function(docs,meds){if(same())_fillOwnMedicare(row,p,memberId,docs,meds);});
  }).catch(function(e){if(stillOnRef(ref))toast('Could not start: '+((e&&e.message)||'check your connection')+'.','error');});
}
function _askOwnMedicare(row,p,memberId,go){
  var old=document.getElementById('ownMedicareModal');if(old)old.remove();
  var c=dbRowToClient(row),nm=_personName(p)||'this person';
  var docs=(c.doctors||[]).filter(function(d){return _rvText(d.name);}),meds=(c.meds||[]).filter(function(m){return _rvText(m.name);});
  var list=function(title,kind,items,text){return items.length?'<div class="own-pick"><b>'+title+'</b>'+items.map(function(it,i){
    return '<label class="tick"><input type="checkbox" data-pick="'+kind+'" value="'+i+'"> '+escHtml(text(it))+'</label>';}).join('')+'</div>':'';};
  var d=document.createElement('div');d.id='ownMedicareModal';d.className='modal-backdrop';
  d.innerHTML='<div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="ownMedTitle"><div class="modal-title" id="ownMedTitle">Own Medicare client for '+escHtml(nm)+'</div>'+
    '<div class="modal-hint">'+escHtml(nm)+' gets their own client page, filled in from here, and stays in this household'+(memberId==null?' as its main person':'')+
    '. Their Medicare number and dates will be kept on their own page.</div>'+
    (docs.length||meds.length?'<div class="modal-hint">Tick the doctors and medications that are theirs.</div>':'')+
    list('Doctors','doc',docs,function(x){return [x.name,x.specialty].map(_rvText).filter(Boolean).join(' · ');})+
    list('Medications','med',meds,function(x){return [x.name,x.mg,x.frequency].map(_rvText).filter(Boolean).join(' · ');})+
    '<div class="modal-actions"><button type="button" class="btn" data-own-cancel>Cancel</button><button type="button" class="btn btn-blue" data-own-start>Start their page</button></div></div>';
  var picked=function(kind,items){return Array.prototype.map.call(d.querySelectorAll('[data-pick="'+kind+'"]:checked'),function(b){return items[+b.value];});};
  d.addEventListener('click',function(e){
    if(e.target===d||e.target.closest('[data-own-cancel]'))d.remove();
    else if(e.target.closest('[data-own-start]')){var a=picked('doc',docs),b=picked('med',meds);d.remove();go(a,b);}
  });
  d.addEventListener('keydown',function(e){if(e.key==='Escape')d.remove();});
  document.body.appendChild(d);
  d.querySelector('[data-own-start]').focus();
}
function _fillOwnMedicare(row,p,memberId,docs,meds){
  var src=dbRowToClient(row),main=memberId==null,own={f_agent:src.f_agent};
  _MOVE_KEEP.concat(['addressPurpose','language']).forEach(function(k){if(src['f_'+k])own['f_'+k]=src['f_'+k];});
  Object.assign(own,{f_firstName:p.first_name||'',f_mi:p.middle_initial||'',f_lastName:p.last_name||'',f_dob:_isoDay(p.dob),f_gender:p.gender||'',
    f_tobacco:p.tobacco||'',f_marital:(main?p.marital_status:p.married)||'',f_height:p.height||'',f_weight:p.weight||'',f_insured:'Yes',f_planType:'Medicare',
    f_hasMedicare:true,f_medicareNum:p.medicare_num||'',f_medicareA:_isoDay(p.medicare_a_eff),f_medicareB:_isoDay(p.medicare_b_eff),doctors:docs,meds:meds});
  startNewApp();
  try{history.replaceState(null,'','#');}catch(e){}
  setFormData(own);
  var ssn=document.getElementById('f_ssn');if(ssn)ssn.placeholder='Copied from the household when you save';
  _moveFrom={client_id:+row.id,member_id:main?null:+memberId,expected_version:row.row_version_hex,name:_personName(p)||'this person',
    household:_personName(row)||'the household',stays:true};
  _refreshCoversLabels();
  _showMoveNote();
  var t=document.getElementById('formTitle');if(t)t.textContent='New Medicare client: '+_moveFrom.name;
  markFormDirty();
}
function _showMoveNote(){
  var old=document.getElementById('moveFromNote');if(old)old.remove();
  if(!_moveFrom)return;
  var card=document.querySelector('#viewForm .form-card');if(!card)return;
  var d=document.createElement('div');d.id='moveFromNote';d.className='move-note';
  if(_moveFrom.stays){
    d.textContent='A Medicare client of their own for '+_moveFrom.name+'. They stay '+_stayText(_moveFrom)+', and the two pages link to each other. Leave SSN blank to copy it from the household.';
    card.insertBefore(d,card.firstChild);
    return;
  }
  d.textContent='Moving '+_moveFrom.name+' out of the household of '+_moveFrom.household+'. When you save, '+_moveFrom.name+
    ' leaves that household and their SSN is copied over (leave SSN blank to use it). Plans are not moved.';
  if(!_insuredCovers().applicant)d.textContent+=' Insured was "'+document.getElementById('f_insured').value+'" in that household: change it if a health plan here should cover '+_moveFrom.name+'.';
  card.insertBefore(d,card.firstChild);
}
document.addEventListener('click',function(e){
  var t=e.target;if(!t||!t.closest)return;
  if(!t.closest('.row-menu'))document.querySelectorAll('.row-menu-pop').forEach(function(p){p.hidden=true;});
  var b=t.closest('[data-row-menu]');if(b){e.preventDefault();_openMemberMenu(b);return;}
  var row=t.closest('.member-row-data'),om=t.closest('[data-own-medicare]');
  if(om){
    e.preventDefault();var pop=t.closest('.row-menu-pop');if(pop)pop.hidden=true;
    if(row&&!row.dataset.memberId){toast('Save this client first, then you can give '+_memberFullName(row)+' their own Medicare client.','info',8000);return;}
    startOwnMedicare(row?+row.dataset.memberId:om.dataset.ownMedicare?+om.dataset.ownMedicare:null);
    return;
  }
  if(!row)return;
  if(t.closest('[data-member-move]')){e.preventDefault();t.closest('.row-menu-pop').hidden=true;moveMemberToOwn(row);return;}
  if(t.closest('[data-member-replace]')){e.preventDefault();t.closest('.row-menu-pop').hidden=true;replaceMemberRow(row);return;}
  if(t.closest('[data-member-remove]')){e.preventDefault();t.closest('.row-menu-pop').hidden=true;confirmRemoveRow(t,'Remove this household member?',updateMemberCount);}
});
// The household's own history (who moved out, and where to) and where this client came from.
function _rvHouseholdLinks(row){
  var out='';
  if(row.household_of&&row.household_of.client_id){
    out+='<p class="rv-came-from">Medicare client. Also in the household of <a href="#" data-open-client="'+escHtml(row.household_of.client_id)+'">'+
      escHtml(row.household_of.name||('client '+row.household_of.client_id))+'</a>.</p>';
  }
  if(row.came_from&&row.came_from.client_id){
    out+='<p class="rv-came-from">Came from the household of <a href="#" data-open-client="'+escHtml(row.came_from.client_id)+'">'+
      escHtml(row.came_from.name||('client '+row.came_from.client_id))+'</a>'+
      (row.came_from.moved_at?' on '+escHtml(_rvStamp(row.came_from.moved_at)):'')+'.</p>';
  }
  var mv=Array.isArray(row.moved_members)?row.moved_members:[];
  if(mv.length){
    out+='<details class="rv-history rv-hh-history"><summary>Household history ('+mv.length+')</summary><ul>'+mv.map(function(m){
      return '<li><b>'+escHtml(_rvStamp(m.moved_at))+'</b> · '+escHtml(m.name||'A household member')+
        ' moved to their own application: <a href="#" data-open-client="'+escHtml(m.to_client_id)+'">open it</a></li>';
    }).join('')+'</ul></details>';
  }
  return out;
}

// ── Notes, contact log, tasks, plan history (Phase 3, slice 6) ─────────────────────────────────
// Plan history: each version says what changed from it to the next one (the newest to the plan now).
var _RV_PLAN_LABELS=[['plan_name','Plan'],['carrier','Carrier'],['coverage_type','Coverage'],['plan_type','Type'],['metal_level','Level'],
  ['deductible','Deductible','money'],['moop','MOOP','money'],['total_premium','Total premium','money'],['subsidy','Subsidy','money'],
  ['premium','Premium','money'],['effective_date','Effective','date'],['pay_date','Pay date','date'],['plan_year','Plan year'],
  ['waive_dental','Dental waived','bool'],['prev_carrier','Previous carrier'],['prev_member_num','Previous member #']];
function _rvShow(v,kind){
  if(kind==='money')return _rvMoney(v);
  if(kind==='date')return _rvDate(String(v==null?'':v).slice(0,10));
  if(kind==='bool')return v?'Yes':'No';
  return _rvText(v);
}
function _rvCoversText(cv,names){
  if(!cv)return '';
  var who=[];if(cv.applicant)who.push('Applicant');
  (cv.member_ids||[]).forEach(function(id){who.push(names[id]||'a former household member');});
  return who.join(', ')||'Nobody';
}
function _rvChanges(before,after,names){
  before=before||{};after=after||{};
  var out=[];
  _RV_PLAN_LABELS.forEach(function(l){
    var b=_rvShow(before[l[0]],l[2]),a=_rvShow(after[l[0]],l[2]);
    if(l[2]==='bool'&&!before[l[0]]&&!after[l[0]])return;
    if(b!==a)out.push(l[1]+': '+(b||'blank')+' → '+(a||'blank'));
  });
  var bc=before.covers?_rvCoversText(before.covers,names):null,ac=after.covers?_rvCoversText(after.covers,names):null;
  if(bc!=null&&ac!=null&&bc!==ac)out.push('Covers: '+bc+' → '+ac);
  return out;
}
function _rvHistory(p,names){
  var hist=Array.isArray(p.history)?p.history:[];
  if(!hist.length)return '';
  // The last version of each earlier plan year, with its own numbers.
  var seen={},years=p.line!=='Health'?'':hist.map(function(x){
    var v=x.previous||{},y=+v.plan_year;if(!y||y>=+p.plan_year||seen[y])return '';seen[y]=1;
    return '<details class="rv-history"><summary>'+y+' plan</summary>'+_rvPlan(Object.assign({},v,{line:'Health',history:null}),true,{past:true,names:names})+'</details>';
  }).join('');
  return years+'<details class="rv-history"><summary>History ('+hist.length+')</summary><ul>'+hist.map(function(x,i){
    var after=i===0?p:(hist[i-1].previous||{});
    var ch=_rvChanges(x.previous,after,names),yr=p.line==='Health'&&x.previous&&+x.previous.plan_year&&+after.plan_year>+x.previous.plan_year;
    if(yr)ch=ch.filter(function(s){return s.indexOf('Plan year:')!==0;});
    return '<li><b>'+escHtml(_rvStamp(x.changed_at))+'</b>'+(x.changed_by?' · '+escHtml(x.changed_by):'')+': '+(yr?'Renewed for '+escHtml(after.plan_year)+'. ':'')+
      (ch.length?escHtml(ch.join('; ')):'saved with no visible change')+'</li>';
  }).join('')+'</ul></details>';
}

// Renew and Change plan both open the form at that plan. Save keeps the version it replaces in History.
var _focusPlanAfterLoad=null;   // {client, plan, line, renew} until that client's records are in the form
function recordPlanChange(planId,line,renew){
  if(editingId==null)return;
  _focusPlanAfterLoad={client:String(editingId),plan:planId!=null&&planId!==''?String(planId):null,line:line||'',renew:renew||null};
  editRecord();
}
// Same plan or a new one; nothing changes until the form is saved.
function askRenew(planId){
  var row=_recordViewRow,p=row&&(row.plans||[]).filter(function(x){return String(x.plan_id)===String(planId);})[0];
  if(!p||String(row.id)!==String(editingId))return;
  var year=_renewYear(),gone=_notOffered(p),old=document.getElementById('renewModal');if(old)old.remove();
  var d=document.createElement('div');d.id='renewModal';d.className='modal-backdrop';
  var opt=function(how,title,text,first){return '<button type="button" class="renew-pick'+(first?' first':'')+'" data-renew-how="'+how+'"><b>'+title+'</b><span>'+text+'</span></button>';};
  d.innerHTML='<div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="renewTitle"><div class="modal-title" id="renewTitle">Renew for '+year+'</div>'+
    '<div class="modal-hint">On file for '+escHtml(p.plan_year)+': '+escHtml([p.plan_name,p.carrier].filter(Boolean).join(', ')||'no plan name')+'</div>'+
    (gone?'<div class="rv-warn">'+escHtml(gone)+'</div>':'')+
    opt('same','Same plan','Opens with everything filled in. Change what is different this year.',!gone)+
    opt('new','New plan','Opens with the plan fields empty.',!!gone)+
    '<div class="modal-actions"><button type="button" class="btn" data-renew-how="">Cancel</button></div></div>';
  d.addEventListener('click',function(e){
    var b=e.target.closest('[data-renew-how]');if(!b&&e.target!==d)return;
    var how=b&&b.getAttribute('data-renew-how');d.remove();
    if(how)recordPlanChange(planId,'Health',{how:how,year:year});
  });
  d.addEventListener('keydown',function(e){if(e.key==='Escape')d.remove();});
  document.body.appendChild(d);
  d.querySelector('.renew-pick.first').focus();
}
function _notOffered(p){var n=p&&p.next_plan;return n&&!n.offered?'Plan not offered for '+n.year:'';}
// Fills the form for a renewal and says what to check. The covered people and the kind of plan carry over either way.
function _startRenewal(hl,r){
  var p=hl._plan,was='The '+(p.plan_year||'old')+' plan goes to History.',next=p.next_plan&&p.next_plan.offered&&p.next_plan.year===r.year?p.next_plan.plan:null;
  if(r.how==='new'){
    _HEALTH_MAP.forEach(function(x){var e=document.getElementById('f_'+x[1]);if(e&&x[0]!=='coverage_type')e.value='';});
    hl.dataset.renewNew=r.year;_planPick=null;
  }else if(next)pickPlan(next,(_planInfoOf(p)||{}).silver);
  var priced=next&&next.premium!=null;
  _premiumReset();_setPlanYear(r.year);
  _showPlanPick();showAppointmentNote();markFormDirty();try{calcTotalMonthly();}catch(e){}
  return 'Renewing for '+r.year+'. '+(r.how==='new'?'Fill in the new plan, then Save. '
    :priced?'The premium and MOOP are from the '+r.year+' plan list. Check them, then Save. '
    :next?'The deductible and MOOP are from the '+r.year+' plan list. The premium and subsidy are still from '+p.plan_year+': check them, then Save. '
    :'These are the '+p.plan_year+' amounts. Check the premium, subsidy, deductible and MOOP, then Save. ')+was;
}
function _focusPlanLine(){
  var f=_focusPlanAfterLoad;
  if(!f||String(editingId)!==f.client)return;
  _focusPlanAfterLoad=null;
  var hl=document.getElementById('healthPlanRec'),target=null;
  if(f.plan){
    if(hl&&hl._plan&&String(hl._plan.plan_id)===f.plan)target=hl.closest('.form-section')||hl;
    document.querySelectorAll('#ancilContainer .ancil-row-wrap').forEach(function(w){if(!target&&w._plan&&String(w._plan.plan_id)===f.plan)target=w;});
  }
  var renews=f.renew&&target&&hl._plan&&String(hl._plan.plan_id)===f.plan;
  if(!target&&f.line==='Health'&&hl)target=hl.closest('.form-section')||hl;
  if(!target)target=document.getElementById('ancilContainer');
  if(!target)return;
  var old=document.getElementById('planChangeNote');if(old)old.remove();
  var n=document.createElement('div');n.id='planChangeNote';n.className='move-note';
  n.textContent=renews?_startRenewal(hl,f.renew):'Change what is new and Save. The version it replaces is kept in History.';
  target.insertBefore(n,target.firstChild);
  setTimeout(function(){try{n.scrollIntoView({behavior:'smooth',block:'center'});}catch(e){}},0);
}

// Contact log, in the Notes section of the read view. Shown only when the server has one.
var CL_KINDS=['Call','Email','Text','Other'];
function _todayLocal(){var d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');}
function _clItem(x){
  var dir=x.direction==='In'?' (incoming)':x.direction==='Out'?' (outgoing)':'';
  return '<li><b>'+escHtml(_rvStamp(x.contacted_at))+'</b> · '+escHtml(x.kind||'')+escHtml(dir)+
    (x.result?' · '+escHtml(_callResult(x.result)):'')+(_calledWho(x.called,x.called_name)?' · With '+escHtml(_calledWho(x.called,x.called_name)):'')+
    (x.created_by?' · '+escHtml(x.created_by):'')+(x.about?'<div class="cl-about">About: '+escHtml(x.about)+'</div>':'')+(x.note?'<div class="cl-note">'+escHtml(x.note)+'</div>':'')+
    '<button type="button" class="link-btn cl-remove" data-cl-remove="'+escHtml(x.contact_id)+'">Remove</button></li>';
}
function _rvContactLog(row){
  if(row.contacts_error)return '<h4 class="rv-sub-title">Contact log</h4><p class="rv-none">'+escHtml(row.contacts_error)+'</p>';
  if(!Array.isArray(row.contacts))return '';
  var today=_todayLocal();
  return '<h4 class="rv-sub-title">Contact log</h4>'+
    '<form class="cl-add" data-cl-add>'+
      '<select name="kind" aria-label="How">'+CL_KINDS.map(function(k){return '<option>'+k+'</option>';}).join('')+'</select>'+
      '<select name="direction" aria-label="Direction"><option value="Out">Outgoing</option><option value="In">Incoming</option><option value="">—</option></select>'+
      '<input type="date" name="contacted_at" value="'+today+'" max="'+today+'" aria-label="Date">'+
      '<input name="note" maxlength="2000" placeholder="What was it about?" aria-label="Note">'+
      '<button type="submit" class="btn btn-blue">Add</button></form>'+
    '<ul class="rv-list cl-list">'+row.contacts.map(_clItem).join('')+'</ul>'+
    (row.contacts.length?'':'<p class="rv-none cl-empty">Nothing logged yet.</p>');
}
function _callResult(v){return v==='Spoke'?'Spoke with them':v||'';}
// Who a call was with, when it wasn't the client.
function _calledWho(called,name){return called==='Carrier'?name||'the carrier':called==='Marketplace'?'the Marketplace':called==='Someone else'?'someone else':'';}
// A call logged from a task shows at once if that client's page is the one open.
function _showCallInLog(clientId,contact){
  if(!_recordViewRow||!Array.isArray(_recordViewRow.contacts)||String(editingId)!==String(clientId))return;
  if(_recordViewRow.contacts.some(function(x){return x.contact_id===contact.contact_id;}))return;
  _recordViewRow.contacts.unshift(contact);
  _clRefresh();
}
function _clRefresh(){
  var row=_recordViewRow,sec=document.getElementById('rv-contact-log');
  if(!row||!sec)return;
  // Only the list is redrawn: a note being typed (or saved) in the form above it stays.
  var list=sec.querySelector('.cl-list'),tmp=document.createElement('div');
  tmp.innerHTML=_rvContactLog(row);
  if(!list||!tmp.querySelector('.cl-list')){sec.innerHTML=tmp.innerHTML;return;}
  var none=sec.querySelector('.cl-empty');if(none)none.remove();
  var none2=tmp.querySelector('.cl-empty');
  list.innerHTML=tmp.querySelector('.cl-list').innerHTML;
  if(none2)list.parentNode.insertBefore(none2,list.nextSibling);
}
function addContactLog(form){
  if(editingId==null||!_recordViewRow||form.dataset.busy)return;
  var id=editingId,ref=recordRef(),row=_recordViewRow;
  var el=function(n){return form.querySelector('[name="'+n+'"]');};
  var body={kind:el('kind').value,direction:el('direction').value||null,contacted_at:el('contacted_at').value,note:el('note').value.trim()};
  if(!body.note){toast('Say what it was about first.','info');el('note').focus();return;}
  form.dataset.busy='1';
  // Locked while saving: the section is redrawn when it's done, and anything typed meanwhile would be lost.
  var lock=function(on){Array.prototype.forEach.call(form.querySelectorAll('input,select,textarea,button'),function(x){x.disabled=on;});};
  lock(true);
  fetch(API_BASE+'/health-clients/'+encodeURIComponent(id)+'/contacts',{method:'POST',headers:apiHeaders(),body:JSON.stringify(body)})
    .then(function(r){return r.json().catch(function(){return {};}).then(function(b){if(!r.ok)throw new Error(b.error||('HTTP '+r.status));return b;});})
    .then(function(b){
      delete form.dataset.busy;lock(false);
      if(!stillOnRef(ref)||_recordViewRow!==row)return;
      row.contacts.unshift({contact_id:b.contact_id,kind:body.kind,direction:body.direction,contacted_at:body.contacted_at,note:body.note,created_by:currentUserEmail()});
      row.contacts.sort(function(a,c){return String(c.contacted_at).slice(0,10)<String(a.contacted_at).slice(0,10)?-1:String(c.contacted_at).slice(0,10)>String(a.contacted_at).slice(0,10)?1:(c.contact_id||0)-(a.contact_id||0);});
      form.reset();
      _clRefresh();
      toast('Added to the contact log.','success',2000);
    })
    .catch(function(err){delete form.dataset.busy;lock(false);toast('Not added: '+((err&&err.message)||'try again'),'error');});
}
function removeContactLog(contactId){
  if(editingId==null||!_recordViewRow)return;
  var id=editingId,ref=recordRef(),row=_recordViewRow;
  showConfirm('Remove this entry from the contact log? It is kept in the record history.',function(){
    if(!stillOnRef(ref)||_recordViewRow!==row)return;
    fetch(API_BASE+'/health-clients/'+encodeURIComponent(id)+'/contacts/'+encodeURIComponent(contactId)+'/remove',{method:'POST',headers:apiHeaders()})
      .then(function(r){return r.json().catch(function(){return {};}).then(function(b){if(!r.ok&&r.status!==404)throw new Error(b.error||('HTTP '+r.status));return b;});})
      .then(function(){
        if(!stillOnRef(ref)||_recordViewRow!==row)return;
        row.contacts=row.contacts.filter(function(x){return String(x.contact_id)!==String(contactId);});
        _clRefresh();
      })
      .catch(function(err){toast('Not removed: '+((err&&err.message)||'try again'),'error');});
  },{title:'Remove entry',okText:'Remove'});
}
document.addEventListener('submit',function(e){
  var f=e.target&&e.target.closest&&e.target.closest('[data-cl-add]');
  if(f){e.preventDefault();addContactLog(f);}
});
document.addEventListener('click',function(e){
  var t=e.target;if(!t||!t.closest)return;
  var rm=t.closest('[data-cl-remove]');
  if(rm){e.preventDefault();removeContactLog(rm.getAttribute('data-cl-remove'));return;}
  var pc=t.closest('[data-plan-change]');
  if(pc&&pc.hasAttribute('data-renew')){e.preventDefault();askRenew(pc.getAttribute('data-plan-change'));}
  else if(pc){e.preventDefault();recordPlanChange(pc.getAttribute('data-plan-change'),pc.getAttribute('data-plan-line'));}
});

// ── Consent (Round O): where each signed consent is kept. HealthSherpa holds the signed copy. ──────
var CONSENT_KINDS={Marketplace:'Marketplace consent',Medicare:'Medicare Scope of Appointment'};
var CONSENT_PLACES=['HealthSherpa','HealthSherpa Medicare','Client files','Other'];
function _personName(m){return [m.first_name,m.last_name].map(_rvText).filter(Boolean).join(' ');}
function _rvConsents(row){
  if(row.consents_error)return '<p class="rv-none">'+escHtml(row.consents_error)+'</p>';
  var today=_todayLocal(),self=_personName(row)||'Client';
  var people=[['',self]].concat((row.members||[]).filter(function(m){return m.member_id;}).map(function(m){return [m.member_id,_personName(m)||'Household member'];}));
  var onMed=_onMedicare(dbRowToClient(row),_ownClientOf(row,null));
  var noSoa=(onMed?[['',self]]:[]).concat((row.members||[]).filter(function(m){return m.member_id&&(m.has_medicare||m.medicare_num)&&!_ownClientOf(row,m.member_id);})
    .map(function(m){return [m.member_id,_personName(m)||'Household member'];}))
    .filter(function(p){return !row.consents.some(function(x){return x.kind==='Medicare'&&String(x.member_id||'')===String(p[0]);});}).map(function(p){return p[1];});
  var opts=function(list,on){return list.map(function(x){return '<option value="'+escHtml(x[0])+'"'+(x[0]===on?' selected':'')+'>'+escHtml(x[1])+'</option>';}).join('');};
  return (noSoa.length?'<div class="rv-warn">On Medicare with no signed Scope of Appointment on file: '+escHtml(noSoa.join(', '))+'.</div>':'')+'<form class="cl-add" data-consent-add>'+
      '<select name="member_id" aria-label="Who">'+opts(people)+'</select>'+
      '<select name="kind" aria-label="Type">'+opts(Object.keys(CONSENT_KINDS).map(function(k){return [k,CONSENT_KINDS[k]];}),onMed?'Medicare':'')+'</select>'+
      '<input type="date" name="consent_date" max="'+today+'" aria-label="Date signed" title="Date signed">'+
      '<select name="stored_in" aria-label="Where it is kept">'+opts(CONSENT_PLACES.map(function(p){return [p,'Kept in: '+p];}),onMed?'HealthSherpa Medicare':'')+'</select>'+
      '<input name="note" maxlength="500" placeholder="Note (optional)" aria-label="Note">'+
      '<button type="submit" class="btn btn-blue">Add</button></form>'+
    '<ul class="rv-list cl-list">'+row.consents.map(function(x){
      return '<li><b>'+escHtml(CONSENT_KINDS[x.kind]||x.kind)+'</b> · signed '+escHtml(_rvDate(x.consent_date))+' · '+escHtml(x.member_id?(_rvText(x.member_name)||'Household member'):self)+
        ' · kept in '+escHtml(x.stored_in)+(x.note?'<div class="cl-note">'+escHtml(x.note)+'</div>':'')+
        '<button type="button" class="link-btn cl-remove" data-consent-remove="'+escHtml(x.consent_id)+'">Remove</button></li>';
    }).join('')+'</ul>'+(row.consents.length?'':'<p class="rv-none">No consent on file.</p>');
}
// After an add or remove: the section again, and the counts the dashboard uses.
function _consentsChanged(row,id,by,x){
  var sec=document.getElementById('rv-consents');if(sec)sec.innerHTML=_rvConsents(row);
  _consentCount(id,by,x);
}
function _consentCount(id,by,x){
  (clients||[]).forEach(function(c){
    if(String(c._id)!==String(id))return;
    if(c.f_consentCount!==undefined)c.f_consentCount=Math.max(0,c.f_consentCount+by);
    if(x.kind!=='Medicare')return;
    if(!x.member_id&&c.f_soaCount!==undefined)c.f_soaCount=Math.max(0,c.f_soaCount+by);
    // One added settles that person; one removed is looked at again when the list next loads.
    if(x.member_id&&by>0&&c.f_soaMembers)c.f_soaMembers=c.f_soaMembers.filter(function(m){return String(m.member_id)!==String(x.member_id);});
  });
}
// Someone on Medicare needs a signed Scope of Appointment, whatever else is on file. With their own Medicare
// client, it belongs there.
function _onMedicare(c,own){var h=_currentHealth(c);return !own&&(hasMedicare(c)||(!!h&&_isMedicare(h.coverage_type)));}
function _consentPost(id,path,body){
  return fetch(API_BASE+'/health-clients/'+encodeURIComponent(id)+'/consents'+path,{method:'POST',headers:apiHeaders(),body:body?JSON.stringify(body):undefined})
    .then(function(r){return r.json().catch(function(){return {};}).then(function(b){if(!r.ok)throw new Error(b.error||('HTTP '+r.status));return b;});});
}
function addConsent(form){
  if(editingId==null||!_recordViewRow||form.dataset.busy)return;
  var id=editingId,ref=recordRef(),row=_recordViewRow;
  var v=function(n){return form.querySelector('[name="'+n+'"]').value.trim();};
  var body={kind:v('kind'),consent_date:v('consent_date'),stored_in:v('stored_in'),note:v('note')||null,member_id:v('member_id')?+v('member_id'):null};
  if(!body.consent_date){toast('Enter the date it was signed.','info');form.querySelector('[name="consent_date"]').focus();return;}
  if(body.stored_in==='Other'&&!body.note){toast('Say where it is kept in the note.','info');form.querySelector('[name="note"]').focus();return;}
  form.dataset.busy='1';
  var lock=function(on){Array.prototype.forEach.call(form.querySelectorAll('input,select,button'),function(x){x.disabled=on;});};
  lock(true);
  _consentPost(id,'',body).then(function(b){
    delete form.dataset.busy;lock(false);
    var who=(row.members||[]).filter(function(m){return m.member_id===body.member_id;})[0];
    row.consents.push(Object.assign({consent_id:b.consent_id,member_name:who?_personName(who):''},body));
    row.consents.sort(function(a,c){return a.consent_date<c.consent_date?1:a.consent_date>c.consent_date?-1:c.consent_id-a.consent_id;});
    // Saved even if another client was opened meanwhile: the dashboard count still changes, this page doesn't.
    if(stillOnRef(ref)&&_recordViewRow===row){_consentsChanged(row,id,1,body);toast('Consent recorded.','success',2000);}
    else _consentCount(id,1,body);
  }).catch(function(err){delete form.dataset.busy;lock(false);toast('Not added: '+((err&&err.message)||'try again'),'error');});
}
function removeConsent(consentId){
  if(editingId==null||!_recordViewRow)return;
  var id=editingId,ref=recordRef(),row=_recordViewRow;
  showConfirm('Remove this consent from the record? The signed copy is not touched, and the removal is kept in the history.',function(){
    if(!stillOnRef(ref)||_recordViewRow!==row)return;
    _consentPost(id,'/'+encodeURIComponent(consentId)+'/remove').then(function(){
      var gone=row.consents.filter(function(x){return String(x.consent_id)===String(consentId);})[0]||{};
      row.consents=row.consents.filter(function(x){return x!==gone;});
      if(stillOnRef(ref)&&_recordViewRow===row)_consentsChanged(row,id,-1,gone);else _consentCount(id,-1,gone);
    }).catch(function(err){toast('Not removed: '+((err&&err.message)||'try again'),'error');});
  },{title:'Remove consent',okText:'Remove'});
}
document.addEventListener('submit',function(e){
  var f=e.target&&e.target.closest&&e.target.closest('[data-consent-add]');
  if(f){e.preventDefault();addConsent(f);}
});
// The usual place for each type, until another one is picked.
document.addEventListener('change',function(e){
  var t=e.target,f=t&&t.name==='kind'&&t.closest&&t.closest('[data-consent-add]');if(!f)return;
  var place=f.querySelector('[name="stored_in"]');
  if(/^HealthSherpa/.test(place.value))place.value=t.value==='Medicare'?'HealthSherpa Medicare':'HealthSherpa';
});
document.addEventListener('click',function(e){
  var rm=e.target&&e.target.closest&&e.target.closest('[data-consent-remove]');
  if(rm){e.preventDefault();removeConsent(rm.getAttribute('data-consent-remove'));}
});

// ── Dashboard (Phase 4, slice 1) ──────────────────────────────────────────────────────────────────
// Every count is the length of the list it opens: both come from dashboardGroups, so they can't disagree.
var _DASH_CLIENT_STATUSES=['Active','Pending'];
function _dashName(c){return ((c.f_firstName||'')+' '+(c.f_lastName||'')).trim()||'Client';}
function _dashDays(from,today){
  var a=dobParts(from),b=dobParts(today);if(!a||!b)return null;
  return Math.round((Date.UTC(b.y,b.m-1,b.d)-Date.UTC(a.y,a.m-1,a.d))/86400000);
}
var _BDAY_MONTHS=6;   // Medicare can be set up 3 months before 65, so this leaves time to plan
function _monthsAhead(iso,n){var p=iso.split('-'),d=new Date(Date.UTC(+p[0],+p[1]-1+n,1)),last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
  d.setUTCDate(Math.min(+p[2],last));return d.toISOString().slice(0,10);}
function dashboardGroups(today){
  today=today||fmtToday();
  var byId={};(clients||[]).forEach(function(c){byId[String(c._id)]=c;});
  var who=_taskWho();
  var current=(clients||[]).filter(function(c){return _DASH_CLIENT_STATUSES.indexOf(clientStatus(c))>=0&&_isWhose(c.f_agent,who);});
  var taskItem=function(t){
    var c=byId[String(t.clientId)];
    return {clientId:c?c._id:null,taskId:t.dbId||t.id,name:t.task||'(no text)',detail:(c?_dashName(c)+' · ':'')+'due '+_rvDate(t.due)+(t.time?' at '+_taskTime(t.time):'')};
  };
  var open=(_todos||[]).filter(function(t){return !t.done&&t.due&&_taskShown(t,who);});
  // Only birthdays still ahead (today through the next 6 months, across New Year), soonest first.
  var until=_monthsAhead(today,_BDAY_MONTHS);
  var milestone=function(age){
    var out=[];
    current.forEach(function(c){
      var people=[{first:c.f_firstName,last:c.f_lastName,rel:'Applicant',dob:c.f_dob,own:!!c.ownClientId}].concat((c.household||[]).map(function(m){
        return {first:m.first_name,last:m.last_name,rel:m.relation||'Household member',dob:m.dob,own:!!m.own_client_id};
      }));
      people.forEach(function(p){
        var d=dobParts(p.dob);
        if(p.own||!d)return;   // someone with their own client is counted there
        var on=(d.y+age)+'-'+String(d.m).padStart(2,'0')+'-'+String(d.d).padStart(2,'0');
        if(on<today||on>until)return;
        var who=[_rvText(p.first),_rvText(p.last)].filter(Boolean).join(' ')||'A household member';
        out.push({clientId:c._id,name:_dashName(c),detail:who+' ('+p.rel+') turns '+age+' on '+_rvDate(on),sort:on});
      });
    });
    return out.sort(function(a,b){return a.sort<b.sort?-1:a.sort>b.sort?1:0;});
  };
  // A plan next year's list no longer has comes first: that client needs a new one.
  var renewing=function(want){
    return current.filter(function(c){return _renewState(c,today)===want;}).map(function(c){
      var h=_renewPlan(c),gone=h.not_offered?'plan not offered for '+h.not_offered:'';
      return {clientId:c._id,name:_dashName(c),detail:[_rvText(h.carrier),_rvText(h.plan_name),want==='todo'?'on a '+c.f_planYear+' plan':'',gone].filter(Boolean).join(' · '),sort:gone?0:1};
    }).sort(function(a,b){return a.sort-b.sort;});
  };
  var pending=current.filter(function(c){return clientStatus(c)==='Pending';}).map(function(c){
    var since=_rvText(c.f_leadDate)||String(c.f_created||'').slice(0,10),days=since?_dashDays(since,today):null;
    return {clientId:c._id,name:_dashName(c),detail:days==null?'no lead date':(days<=0?'came in today':'waiting '+days+' day'+(days===1?'':'s')),sort:days==null?-1:days};
  }).sort(function(a,b){return b.sort-a.sort;});
  var needs=current.map(function(c){
    var n=_needsFrom(_needsFactsList(c));
    return n.length?{clientId:c._id,name:_dashName(c),detail:n.map(function(x){return x.label;}).join(', ')}:null;
  }).filter(Boolean);
  return [
    {key:'overdue',label:'Overdue tasks',tone:'bad',items:open.filter(function(t){return t.due<today;}).sort(_taskSoonest).map(taskItem)},
    {key:'today',label:'Due today',tone:'warn',items:open.filter(function(t){return t.due===today;}).sort(_taskSoonest).map(taskItem)},
    {key:'pending',label:'Pending leads',tone:'info',items:pending},
    {key:'needs',label:'Needs information',tone:'warn',items:needs},
    _appTrackSupported?{key:'appfinish',label:'Applications to finish',tone:'warn',items:current.filter(function(c){return c.f_appState==='needs_completion';}).map(function(c){
      return {clientId:c._id,name:_dashName(c),detail:_needsFrom(_needsFactsList(c)).map(function(x){return x.label;}).join(', ')||'nothing missing, ready to mark complete'};})}:null,
    // Only where the server sends the count.
    (clients||[]).some(function(c){return c.f_consentCount!==undefined;})?{key:'consent',label:'Consent missing',tone:'warn',items:current.map(function(c){
      var who=(c.f_soaCount===0&&_onMedicare(c,c.ownClientId)?['']:[]).concat((c.f_soaMembers||[]).map(function(m){return _personName(m)||'household member';}));
      return who.length||c.f_consentCount===0?{clientId:c._id,name:_dashName(c),detail:who.length?(who.filter(Boolean).length?who.map(function(n){return n||_dashName(c);}).join(', ')+': ':'')+'on Medicare, no Scope of Appointment recorded':'no Marketplace consent or Scope of Appointment recorded'}:null;}).filter(Boolean)}:null,
    {key:'renew',label:'Still to renew for '+_renewYear(today),tone:'warn',items:renewing('todo')},
    {key:'renewed',label:'On a '+_renewYear(today)+' plan',tone:'info',items:renewing('done')},
    {key:'turn26',label:'Turning 26 soon',tone:'info',items:milestone(26)},
    {key:'turn65',label:'Turning 65 soon',tone:'info',items:milestone(65)}
  ].filter(Boolean);
}
var _dashOpen=null;
var _dashSupported=false;
// The page opens on the dashboard; an older server sends the clients page instead, and hides the link.
function _setDashSupported(on){
  _dashSupported=!!on;
  var nav=document.getElementById('navDashboard');if(nav)nav.style.display=on?'':'none';
  var v=document.getElementById('viewDashboard');
  if(!on&&v&&v.style.display!=='none')showView('clients');
}
// The boxes in three groups; the order inside follows dashboardGroups.
var _DASH_SECTIONS=[
  {title:'Today',keys:['overdue','today','pending']},
  {title:'Needs attention',keys:['needs','appfinish','consent']},
  {title:'Renewals and birthdays',keys:['renew','renewed','turn26','turn65']}
];
function renderDashboard(){
  var host=document.getElementById('dashCards');if(!host)return;
  _fillWho('dashWho');
  var wait=_clientsNotReady();
  if(wait){host.innerHTML='';var wl=document.getElementById('dashList');if(wl)wl.innerHTML='<p class="dash-hint">'+escHtml(wait)+'</p>';return;}
  var groups=dashboardGroups();
  var box=function(g){
    return '<button type="button" class="dash-card dash-'+g.tone+(g.key===_dashOpen?' open':'')+(g.items.length?'':' zero')+'" data-dash="'+g.key+'" aria-expanded="'+(g.key===_dashOpen)+'">'+
      '<span class="dash-num">'+g.items.length+'</span><span class="dash-label">'+escHtml(g.label)+'</span></button>';
  };
  host.innerHTML=_DASH_SECTIONS.map(function(s,i){
    var html=groups.filter(function(g){return s.keys.indexOf(g.key)>=0;}).map(box).join('');
    return '<section class="'+(i?'dash-panel':'dash-top')+'"><h3>'+s.title+'</h3><div class="'+(i?'dash-rows':'dash-cards')+'">'+html+'</div></section>';
  }).join('');
  var list=document.getElementById('dashList');if(!list)return;
  var g=groups.filter(function(x){return x.key===_dashOpen;})[0];
  if(!g){list.innerHTML='<p class="dash-hint">Select an item to see who is in it. Counts include Active and Pending clients.</p>';return;}
  list.innerHTML='<h3>'+escHtml(g.label)+' <span class="dash-count">'+g.items.length+'</span></h3>'+(g.items.length?'<ul class="dash-items">'+g.items.map(function(it){
    var attr=it.taskId!=null?' data-task-open="'+escHtml(String(it.taskId))+'"':' data-client="'+escHtml(String(it.clientId))+'"';
    return '<li><a href="#"'+attr+'><b>'+escHtml(it.name)+'</b></a> <span>'+escHtml(it.detail)+'</span></li>';
  }).join('')+'</ul>':'<p class="dash-hint">Nothing here.</p>');
}
function openDashboardGroup(key){_dashOpen=key;showView('dashboard');renderDashboard();}
document.addEventListener('click',function(e){
  var card=e.target.closest&&e.target.closest('[data-dash]');
  if(card){_dashOpen=card.getAttribute('data-dash')===_dashOpen?null:card.getAttribute('data-dash');renderDashboard();return;}
  var a=e.target.closest&&e.target.closest('#dashList a');
  if(!a)return;
  e.preventDefault();
  if(a.hasAttribute('data-client'))editClient(a.getAttribute('data-client'));
});
function _dashRefresh(){var v=document.getElementById('viewDashboard');if(v&&v.style.display!=='none')renderDashboard();}

// ── Needs information, Print / Save PDF, quick lead (Phase 3, slice 7) ──────────────────────────
// What an application still lacks, as a hint on the read view. It never blocks saving (owner brief).
var _NEEDS_STATUSES=['Active','Pending'];
// One rule for the client page hint and the dashboard (owner brief: they must agree). It works on plain
// facts, which _needsFactsFull (an opened client) and _needsFactsList (a client-list row) build.
// A pending lead with no health plan yet only needs a birthday and a way to reach them.
function _needsFrom(f){
  if(_NEEDS_STATUSES.indexOf(f.status)<0)return [];   // a lost or cancelled client needs nothing
  var need=[],add=function(label,jump){need.push({label:label,jump:jump});};
  if(!f.dob)add('Date of birth','household');
  var quickLead=f.status==='Pending'&&!f.health;
  if(!quickLead&&!f.hasSsn)add('SSN','household');
  if(!quickLead)(f.members||[]).forEach(function(m){if(!m.dob)add('Date of birth for '+(m.name||'a household member'),'household');});
  if(!f.contact)add('Phone or email','contact');
  if(quickLead)return need;
  if(!f.address)add('Residential address','contact');
  if(!f.health)add('Health plan','coverage');
  else{
    if(!f.health.effective)add('Health plan effective date','coverage');
    if(!f.health.year)add('Plan year','coverage');
  }
  if(!f.hasPayment&&!f.paysSelf&&!f.nothingToPay)add('Payment method','payment');
  if(!f.agent)add('Agent','dates');
  if(!f.leadSource)add('Lead source','lead');
  return need;
}
function _needsMember(first,last,dob){return {name:[first,last].map(_rvText).filter(Boolean).join(' '),dob:_rvText(dob)};}
// Every current plan costs the client $0. A plan with no premium on file is not known to be free; a line with
// neither a plan nor a carrier is only "dental waived".
function _nothingToPay(plans){
  var now=(plans||[]).filter(function(p){return !p.removed_at&&(_rvText(p.plan_name)||_rvText(p.carrier));});
  return now.length>0&&now.every(function(p){return _rvText(p.premium)!==''&&Number(p.premium)===0;});
}
function _needsCommon(c){
  return {paysSelf:!!c.f_paysSelf,status:clientStatus(c),dob:_rvText(c.f_dob),contact:!!(_rvText(c.f_phone)||_rvText(c.f_email)),
    address:!!(_rvText(c.f_resAddress)&&_rvText(c.f_resZip)),agent:_rvText(c.f_agent),leadSource:_rvText(c.f_leadSource)};
}
function _needsFactsFull(row,c){
  var f=_needsCommon(c);
  f.hasSsn=!!_rvText(row.ssn);
  f.members=(row.members||[]).map(function(m){return _needsMember(m.first_name,m.last_name,m.dob);});
  if(Array.isArray(row.plans)){
    var h=row.plans.filter(function(p){return p.line==='Health';})[0];
    f.health=h?{effective:_rvText(h.effective_date),year:h.plan_year}:null;
  }else f.health=(_rvText(c.f_planName)||_rvText(c.f_planCarrier))?{effective:_rvText(c.f_healthEffective),year:c.f_planYear||!Array.isArray(c.plans)}:null;
  f.hasPayment=!!(_rvText(row.account_num)||_rvText(row.card_number));
  f.nothingToPay=_nothingToPay(row.plans);
  return f;
}
function _needsFactsList(c){
  var f=_needsCommon(c);
  f.hasSsn=!!_rvText(c.f_ssnLast4);
  f.members=(c.household||[]).map(function(m){return _needsMember(m.first_name,m.last_name,m.dob);});
  f.health=(_rvText(c.f_planName)||_rvText(c.f_planCarrier))?{effective:_rvText(c.f_healthEffective),year:c.f_planYear||!Array.isArray(c.plans)}:null;
  f.hasPayment=!!(c.f_hasBank||_rvText(c.f_cardLast4));
  f.nothingToPay=_nothingToPay(c.plans);
  return f;
}
function _needsInfo(row,c){return _needsFrom(_needsFactsFull(row,c));}
function _rvNeedsHtml(row,c){
  var n=_needsInfo(row,c);
  if(!n.length)return '';
  return '<div class="rv-needs" role="note"><b>Needs information:</b> '+n.map(function(x){
    return '<a href="#" data-jump="'+escHtml(x.jump)+'">'+escHtml(x.label)+'</a>';
  }).join(', ')+'</div>';
}

// Print / Save PDF: the application's order on two pages, without SSNs or payment details (owner brief).
// Built from the read view's record, which only ever holds masked values; those are left out too.
function _prRow(label,value){var v=_rvText(value);return '<tr><th>'+escHtml(label)+'</th><td>'+(v?escHtml(v):'')+'</td></tr>';}
function _prTable(rows){return '<table class="pr-grid">'+rows.join('')+'</table>';}
function _prSection(title,inner){return '<section class="pr-sec"><h3>'+escHtml(title)+'</h3>'+inner+'</section>';}
function buildPrintHtml(row){
  var c=dbRowToClient(row);
  var name=((c.f_firstName||'')+' '+(c.f_lastName||'')).trim()||'Client';
  var plans=Array.isArray(row.plans)?row.plans:[];
  var health=plans.filter(function(p){return p.line==='Health';})[0]||{};
  var others=plans.filter(function(p){return p.line!=='Health';});
  var p1=[],p2=[];
  p1.push('<header class="pr-head"><h2>'+escHtml(name)+'</h2><div>'+escHtml(clientStatus(c))+' · Printed '+escHtml(_rvDate(fmtToday()))+'</div></header>');
  p1.push(_prSection('Lead',_prTable([_prRow('Lead source',c.f_leadSource),_prRow('Lead date',_rvDate(c.f_leadDate))])));
  p1.push(_prSection('Health plan',_prTable([_prRow('Plan',health.plan_name),_prRow('Carrier',health.carrier),_prRow('Type',health.plan_type),
    _prRow('Level',health.metal_level),_prRow('Deductible',_rvMoney(health.deductible)),_prRow('Out-of-pocket max',_rvMoney(health.moop)),
    _prRow('Total premium',_rvMoney(health.total_premium)),_prRow('Subsidy',_rvMoney(health.subsidy)),_prRow('Premium (client)',_rvMoney(health.premium))])));
  if(c.f_medicareNum||c.f_medicaid)p1.push(_prSection('Medicare / Medicaid',_prTable([_prRow('Medicare #',c.f_medicareNum),
    _prRow('Part A',_rvDate(c.f_medicareA)),_prRow('Part B',_rvDate(c.f_medicareB)),_prRow('Medicaid #',c.f_medicaid)])));
  var onMedicare=(row.members||[]).filter(function(m){return m.has_medicare;});
  if(onMedicare.length)p1.push(_prSection('Household Medicare','<table class="pr-list"><tr><th>Name</th><th>Medicare #</th><th>Part A</th><th>Part B</th></tr>'+onMedicare.map(function(m){
    return '<tr>'+[_personName(m),m.medicare_num,_rvDate(m.medicare_a_eff),_rvDate(m.medicare_b_eff)].map(function(v){return '<td>'+escHtml(_rvText(v))+'</td>';}).join('')+'</tr>';
  }).join('')+'</table>'));
  p1.push(_prSection('Other plans',others.length?'<table class="pr-list"><tr><th>Plan</th><th>Carrier</th><th>Name</th><th>Premium</th></tr>'+others.map(function(p){
    return '<tr><td>'+escHtml(_rvText(p.line))+'</td><td>'+escHtml(_rvText(p.carrier))+'</td><td>'+escHtml(_rvText(p.plan_name))+'</td><td>'+escHtml(_rvMoney(p.premium))+'</td></tr>';
  }).join('')+'</table>':'<p>None.</p>'));
  var people=[{first_name:c.f_firstName,last_name:c.f_lastName,relation:'Applicant',dob:c.f_dob,gender:c.f_gender,married:c.f_marital,tobacco:c.f_tobacco,height:c.f_height,weight:c.f_weight,insured:c.f_insured}]
    .concat(row.members||[]);
  p1.push(_prSection('Household ('+people.length+')','<table class="pr-list"><tr><th>Name</th><th>Relation</th><th>DOB</th><th>Age</th><th>Gender</th><th>Married</th><th>Tobacco</th><th>Height</th><th>Weight</th><th>Insured</th></tr>'+
    people.map(function(p){var a=ageFromDob(p.dob);return '<tr>'+[[p.first_name,p.last_name].map(_rvText).filter(Boolean).join(' '),p.relation,_rvDate(p.dob),a!=null?a:'',p.gender,p.married,p.tobacco,p.height,p.weight,p.insured]
      .map(function(v){return '<td>'+escHtml(_rvText(v))+'</td>';}).join('')+'</tr>';}).join('')+'</table>'));
  var bill=_rvText(c.f_billAddress).replace(/^\[[A-Z]+\]\s*/i,'');
  var addr=function(a,city,st,zip){return [_rvText(a),[_rvText(city),[_rvText(st),_rvText(zip)].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ');};
  p1.push(_prSection('Address & contact',_prTable([_prRow('Residential address',addr(c.f_resAddress,c.f_resCity,c.f_resSt,c.f_resZip)),_prRow('County',c.f_resCounty),
    _prRow('Second address',bill||c.f_billCity?addr(bill,c.f_billCity,c.f_billSt,c.f_billZip):''),_prRow('Phone',c.f_phone),_prRow('Alt phone',c.f_altPhone),
    _prRow('Email',c.f_email),_prRow('Emergency contact',[_rvText(c.f_emergencyName),_rvText(c.f_emergencyPhone)].filter(Boolean).join(' · '))])));
  p1.push(_prSection('Agent',_prTable([_prRow('Agent',c.f_agent),_prRow('Submitted by',c.f_submittedBy),_prRow('Application date',_rvDate(c.f_date))])));
  p1.push('<p class="pr-omit">SSNs and bank and card details are not printed.</p>');

  p2.push(_prSection('Dates & totals',_prTable([_prRow('Health pay date',_rvDate(health.pay_date||c.f_healthPayDate)),
    _prRow('Health effective',_rvDate(health.effective_date||c.f_healthEffective)),_prRow('Plan year',health.plan_year),_prRow('Total monthly',c.f_totalMonthly),_prRow('Dental',_dentalWaivedOnly(c,others)?'Waived':'')])));
  var inc=[_prRow('Primary occupation / employer',c.f_primaryEmployer),_prRow('Primary income',c.f_primaryIncome),
    _prRow('Spouse occupation / employer',c.f_spouseEmployer),_prRow('Spouse income',c.f_spouseIncome)];
  [1,2,3].forEach(function(i){if(c['f_otherIncome'+i]||c['f_otherIncomeAmt'+i])inc.push(_prRow('Other income: '+_rvText(c['f_otherIncome'+i]),c['f_otherIncomeAmt'+i]));});
  inc.push(_prRow('Total income',c.f_totalIncome));
  p2.push(_prSection('Income',_prTable(inc)));
  var docs=(c.doctors||[]).map(function(d){return [d.name,d.specialty].map(_rvText).filter(Boolean).join(' · ');}).filter(Boolean);
  var meds=(c.meds||[]).map(function(m){return [m.name,m.mg,m.frequency].map(_rvText).filter(Boolean).join(' · ')+(m.check?' (check: '+_rvText(m.check)+')':'');}).filter(Boolean);
  p2.push(_prSection('Doctors',docs.length?'<ul>'+docs.map(function(x){return '<li>'+escHtml(x)+'</li>';}).join('')+'</ul>':'<p>None.</p>'));
  p2.push(_prSection('Medications',meds.length?'<ul>'+meds.map(function(x){return '<li>'+escHtml(x)+'</li>';}).join('')+'</ul>':'<p>None.</p>'));
  var notes=clientNotesText(c);
  p2.push(_prSection('Notes',notes.trim()?'<div class="pr-notes">'+escHtml(notes)+'</div>':'<p>None.</p>'));
  return '<div class="pr-page">'+p1.join('')+'</div><div class="pr-page pr-page2">'+p2.join('')+'</div>';
}
function printRecord(){
  var row=_recordViewRow;
  if(!row||editingId==null)return;
  var area=document.getElementById('printArea');
  if(!area){area=document.createElement('div');area.id='printArea';document.body.appendChild(area);}
  var c=dbRowToClient(row),ref=recordRef();
  return _postAuditRecord({event_type:'audit',client_name:_auditName(c),action:'Printed / saved the application as PDF (no SSN or payment details)',client_id:editingId},'Not printed.')
    .then(function(ok){
      if(!ok||!stillOnRef(ref))return;
      area.innerHTML=buildPrintHtml(row);
      document.body.classList.add('printing');
      var done=function(){document.body.classList.remove('printing');area.innerHTML='';window.removeEventListener('afterprint',done);};
      window.addEventListener('afterprint',done);
      try{window.print();}catch(e){done();}
    });
}

// Quick lead: a name and a way to reach them, saved as a Pending client through the normal Save.
function openQuickLead(){
  var m=document.getElementById('quickLeadModal');if(!m)return;
  m.querySelectorAll('input,textarea').forEach(function(el){el.value='';});
  var ag=document.getElementById('ql_agent'),fa=document.getElementById('f_agent');
  if(ag&&fa){ag.innerHTML=fa.innerHTML;ag.value=_myClientAgent();}
  m.style.display='flex';
  var f=document.getElementById('ql_first');if(f)f.focus();
}
function closeQuickLead(){var m=document.getElementById('quickLeadModal');if(m)m.style.display='none';}
function saveQuickLead(){
  var v=function(id){var e=document.getElementById(id);return e?e.value.trim():'';};
  var first=v('ql_first'),last=v('ql_last');
  if(!first&&!last){toast('Add a name first.','info');return;}
  var vals={f_firstName:first,f_lastName:last,f_phone:v('ql_phone'),f_email:v('ql_email'),f_leadSource:v('ql_source'),f_agent:v('ql_agent'),f_notes:v('ql_note')};
  closeQuickLead();
  startNewApp('health');
  Object.keys(vals).forEach(function(id){
    var el=document.getElementById(id);if(!el||!vals[id])return;
    if(el.tagName==='SELECT')_setSelectValue(el,vals[id]);else el.value=vals[id];
  });
  try{formatPhone(document.getElementById('f_phone'));}catch(e){}
  var st=document.getElementById('f_status');if(st)st.value='Pending';
  var ld=document.getElementById('f_leadDate');if(ld&&!ld.value)ld.value=fmtToday();
  try{toggleReferredBy();}catch(e){}
  markFormDirty();
  saveClient();
}

// ── Read view (Phase 3, slice 1) ─────────────────────────────────────────────
// Opening a client shows the application read-only, in the order of the paper application, with
// click-to-copy. Sensitive values arrive masked (GET ?masked=1) and are copied one at a time through
// /reveal, which logs each copy. "Edit application" opens the form as before.
// A server without Phase 2 ignores ?masked=1 and sends full values: then the form opens instead.
var _recordViewRow=null;
function openRecordView(id,justCreated){
  var c=clients.find(function(x){return String(x._id)===String(id);});
  // A client saved a moment ago may not be in the reloaded list yet; the server sends the rest.
  if(!c&&justCreated)c=justCreated;
  if(!c){toast('Could not find client record. Please refresh and try again.','error');return;}
  var view=document.getElementById('viewRecord');
  if(!view){_openClient(id);return;}
  aiTrack('ClientRecordOpened',{clientId:id});
  addAuditEntry(_auditName(c),'Client record opened',id);
  trackRecentRecord(id,c);
  try{if(('#/client/'+id)!==window.location.hash)window.location.hash='/client/'+id;}catch(e){}
  editingId=id;
  _recordGen++;
  _recordViewRow=null;
  // Nothing may be saved for this client until a full record is in the form (see saveClient).
  _fullRecordLoading=true;
  _fullRecordFailed=false;
  clearFormDirty();
  var ref=recordRef();
  view.innerHTML='<div class="rv-head"><div class="rv-title"><h2>'+escHtml(((c.f_firstName||'')+' '+(c.f_lastName||'')).trim()||'Client')+'</h2></div></div><p class="rv-loading">Loading…</p>';
  showView('record');
  fetch(API_BASE+'/health-clients/'+encodeURIComponent(id)+'?masked=1',{headers:apiHeaders()})
    .then(_apiOk).then(function(r){return r.json();})
    .then(function(row){
      if(!stillOnRef(ref))return;
      // Never fall back to a full-values read: an unmasked answer is an error, and unreadable plans are
      // shown as such (the read view never saves).
      if(row.masked!==true)throw new Error('unmasked record');
      if(!Array.isArray(row.plans))row.plans=[];
      if(!Array.isArray(row.members))row.members=[];
      _fullRecordLoading=false;
      _fullRecordFailed=true;   // the read view holds masked values only: never a source for a save
      _recordViewRow=row;
      renderRecordView(row);
    })
    .catch(function(err){
      if(!stillOnRef(ref))return;
      _fullRecordLoading=false;
      _fullRecordFailed=true;
      var st=err&&err.status;
      view.querySelector('.rv-loading').textContent=st===401?'Your sign-in has expired. Sign out and sign in again, then reopen this client.'
        :st===404?'This client no longer exists. It may have been deleted.'
        :'Could not load this client. Check your connection and try again.';
    });
}
function editRecord(){
  if(editingId==null)return;
  _openClient(editingId);
}
// Cancel on the form: back to the read view of the same client, or to the list for a new one.
function cancelEdit(){
  if(editingId!=null){
    var id=editingId;
    guardUnsavedChanges(function(){clearFormDirty();openRecordView(id);});
  } else showView('clients');
}

var RV_DASH='<span class="rv-empty">—</span>';
function _rvText(v){return v==null?'':String(v).trim();}
// When something happened (a save, a move, a removal), on the local calendar: a stamp from the server is
// UTC, so an evening change would otherwise show as tomorrow. Plain dates (effective, DOB) use _rvDate.
function _rvStamp(v){
  if(v==null||v==='')return '';
  if(/^\d{4}-\d{2}-\d{2}$/.test(String(v)))return _rvDate(String(v));
  var d=new Date(v);
  if(isNaN(d.getTime()))return _rvDate(String(v).slice(0,10));
  return _rvDate(d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'));
}
function _rvMoney(v){
  if(v==null||v==='')return '';
  if(typeof v==='number')return '$'+v.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  return String(v);
}
function _rvDate(v){
  var s=_rvText(v);var m=s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m?(m[2]+'/'+m[3]+'/'+m[1]):s;
}
// One labelled value. Plain values copy on click; empty ones show a dash.
function _rvField(label,value,opts){
  opts=opts||{};
  var v=_rvText(value);
  var body=v?'<span class="rv-val" data-copy="'+escHtml(opts.copy!=null?opts.copy:v)+'" title="Click to copy">'+escHtml(v)+'</span>':RV_DASH;
  return '<div class="rv-field'+(opts.wide?' rv-wide':'')+'"><div class="rv-label">'+escHtml(label)+'</div><div class="rv-value">'+body+'</div></div>';
}
function _rvShowBtn(field,extra){
  return ' <button type="button" class="secret-show" data-field="'+escHtml(field)+'"'+(extra||'')+' title="Shows the full value for 30 seconds. Each time is logged.">Show</button>';
}
// A sensitive value: masked, copied or shown only through the server, which logs it.
function _rvSecret(label,masked,field,extra){
  var v=_rvText(masked);
  var btn=v?' <button type="button" class="rv-secure" data-field="'+escHtml(field)+'"'+(extra||'')+' title="Copies the full value. Each copy is logged.">Copy securely</button>'+_rvShowBtn(field,extra):'';
  return '<div class="rv-field"><div class="rv-label">'+escHtml(label)+'</div><div class="rv-value">'+(v?'<span class="rv-masked">'+escHtml(v)+'</span>':RV_DASH)+btn+'</div></div>';
}
function _rvSection(id,title,inner){
  return '<section class="rv-section" id="rv-'+id+'"><h3 class="rv-section-title">'+escHtml(title)+'</h3>'+inner+'</section>';
}
function _rvGrid(fields){return '<div class="rv-grid">'+fields.join('')+'</div>';}

var RV_SECTIONS=[['lead','Lead'],['coverage','Coverage'],['household','Household'],['contact','Address & contact'],
  ['payment','Payment'],['dates','Agent & dates'],['income','Income'],['doctors','Doctors & medications'],['notes','Notes'],['consent','Consent'],['tasks','Tasks'],['files','Documents']];

function _dentalWaivedOnly(c,plans){return !!c.f_waiveDental&&!plans.some(function(p){return p.line==='Dental';});}
function renderRecordView(row){
  var c=dbRowToClient(row);
  var name=((c.f_firstName||'')+' '+(c.f_lastName||'')).trim()||'Client';
  var status=clientStatus(c);
  var age=ageFromDob(c.f_dob);
  var head='<div class="rv-head">'+
    '<div class="rv-title"><h2>'+escHtml(name)+'</h2>'+
      '<span class="kebab-wrap"><button type="button" class="rv-status rv-status-'+escHtml(status.toLowerCase())+'" aria-haspopup="true" aria-expanded="false" title="Change status" onclick="toggleKebab(event,\'rvStatusMenu\')">'+escHtml(status)+'</button>'+
        '<div class="kebab-menu rv-status-menu" id="rvStatusMenu">'+CLIENT_STATUSES.map(function(s){
          return '<button type="button" data-set-status="'+s[0]+'"'+(s[0]===status?' aria-current="true"':'')+'><b>'+s[0]+'</b><small>'+s[1]+'</small></button>';}).join('')+'</div></span>'+
      (_appTrackSupported&&APP_STATES[c.f_appState]?'<span class="rv-app rv-app-'+escHtml(c.f_appState)+'">Application: '+escHtml(APP_STATES[c.f_appState])+(c.f_appPdfAt?' · PDF attached':'')+'</span>':'')+
      (_appTrackSupported&&c.f_appState==='needs_completion'&&!_needsInfo(row,c).length?'<button type="button" class="link-btn" data-app-complete>Mark complete</button>':'')+
      '<span class="rv-sub">'+[age!=null?('Age '+age):'',_rvText(c.f_phone),_rvText(c.f_agent)?('Agent: '+c.f_agent):''].filter(Boolean).map(escHtml).join(' · ')+'</span></div>'+
    '<div class="rv-actions"><button class="btn btn-blue" onclick="editRecord()">Edit application</button>'+
      '<button class="btn" onclick="printRecord()" title="Prints without SSNs or bank and card details">Print / Save PDF</button>'+
      '<button class="btn" onclick="showView(\'clients\')">Back to clients</button>'+
      '<div class="kebab-wrap"><button class="btn kebab-btn" aria-label="More actions" title="More actions" aria-expanded="false" onclick="toggleKebab(event,\'rvMoreMenu\')">&#8942;</button>'+
        '<div class="kebab-menu" id="rvMoreMenu"><button type="button" onclick="closeKebab();deleteClient()">Delete client</button></div></div></div>'+
    '<nav class="rv-jump">'+RV_SECTIONS.map(function(s){return '<a href="#" data-jump="'+s[0]+'">'+escHtml(s[1])+'</a>';}).join('')+'</nav>'+
    _rvNeedsHtml(row,c)+
  '</div>';
  var out=[head,'<div class="rv-body">'];
  if(row.records_error)out.push('<div class="rv-warn">'+escHtml(row.records_error)+'</div>');
  if(Array.isArray(row.unreadable_fields)&&row.unreadable_fields.length)
    out.push('<div class="rv-warn">Some sensitive values on file could not be read: '+escHtml(row.unreadable_fields.map(function(f){return SENSITIVE_NAMES[f]||f;}).join(', '))+'. They are still stored.</div>');

  // Lead
  var ls=_rvText(c.f_leadSource),ref=ls.match(/^referral\s*:\s*(.+)$/i);
  out.push(_rvSection('lead','Lead',_rvGrid([
    _rvField('Lead source',ref?'Referral':ls),_rvField('Referred by',ref?ref[1]:''),_rvField('Lead date',_rvDate(c.f_leadDate))])));

  // Coverage: the health plan line, Medicare/Medicaid, then the other lines, as on the application.
  var health=row.plans.filter(function(p){return p.line==='Health';})[0];
  var others=row.plans.filter(function(p){return p!==health;});
  var names={};(row.members||[]).forEach(function(m){if(m.member_id!=null)names[m.member_id]=[m.first_name,m.last_name].map(_rvText).filter(Boolean).join(' ')||'a household member';});
  // Someone who moved to their own application is still named in older versions.
  (row.moved_members||[]).forEach(function(m){if(m.member_id!=null&&!names[m.member_id])names[m.member_id]=_rvText(m.name)||'a former household member';});
  (row.former_members||[]).forEach(function(m){if(m.member_id!=null&&!names[m.member_id])names[m.member_id]=[m.first_name,m.last_name].map(_rvText).filter(Boolean).join(' ')||'a former household member';});
  var po={names:names,canChange:true,canRenew:_NEEDS_STATUSES.indexOf(clientStatus(c))>=0};
  var cov=[];
  cov.push('<h4 class="rv-sub-title">Health plan</h4>');
  cov.push(health?_rvPlan(health,true,po):'<p class="rv-none">No health plan on file.</p>');
  // Kept on the family's plan until Medicare starts, so this is a reminder, not an error.
  var both=health&&health.covers?(row.own_clients||[]).filter(function(o){return o.member_id==null?health.covers.applicant:(health.covers.member_ids||[]).indexOf(o.member_id)>=0;})
    .map(function(o){return o.member_id==null?name:names[o.member_id];}).filter(Boolean):[];
  if(both.length)cov.push('<p class="rv-own-note">Still on this health plan and also on Medicare: '+escHtml(both.join(', '))+'. Once their Medicare starts, take them off this plan (Edit application, Covers).</p>');
  if(c.f_hasMedicare||c.f_medicareNum||c.f_hasMedicaid||c.f_medicaid){
    cov.push('<h4 class="rv-sub-title">Medicare / Medicaid</h4>'+_rvGrid([
      _rvField('Medicare #',c.f_medicareNum),_rvField('Part A effective',_rvDate(c.f_medicareA)),_rvField('Part B effective',_rvDate(c.f_medicareB)),
      _rvField('Medicaid #',c.f_medicaid),_rvField('Medicaid effective',_rvDate(c.f_medicaidEff))]));
  }
  (row.members||[]).filter(function(m){return m.has_medicare;}).forEach(function(m){
    cov.push('<h4 class="rv-sub-title">Medicare: '+escHtml(_personName(m)||'household member')+'</h4>'+
      (m.medicare_unreadable?'<div class="rv-warn">This Medicare number is on file but could not be read. It is still stored.</div>':'')+
      _rvGrid([_rvField('Medicare #',m.medicare_num),_rvField('Part A effective',_rvDate(m.medicare_a_eff)),_rvField('Part B effective',_rvDate(m.medicare_b_eff))]));
  });
  cov.push('<h4 class="rv-sub-title">Other plans</h4>');
  cov.push(others.length?others.map(function(p){return _rvPlan(p,false,po);}).join(''):'<p class="rv-none">None.</p>');
  // Waived on the application PDF, with no Dental line to show it on.
  if(_dentalWaivedOnly(c,others))cov.push(_rvGrid([_rvField('Dental','Waived')]));
  if(row.past_plans&&row.past_plans.length){
    cov.push('<details class="rv-past"><summary>Past plans ('+row.past_plans.length+')</summary>'+
      row.past_plans.map(function(p){return '<div class="rv-past-plan"><div class="rv-past-when">Removed '+escHtml(_rvStamp(p.removed_at))+'</div>'+_rvPlan(p,p.line==='Health',{past:true,names:names})+'</div>';}).join('')+'</details>');
  }
  out.push(_rvSection('coverage','Coverage',cov.join('')));

  // Household: the applicant first, then each member, the same fields for everyone.
  var canOwn=row.members.length>0&&!!row.records_v2&&Array.isArray(row.own_clients)&&!row.household_of;
  var people=[{id:null,med:!!(c.f_hasMedicare||c.f_medicareNum),name:[c.f_firstName,c.f_mi,c.f_lastName],relation:c.f_relation||'Applicant',married:c.f_marital,gender:c.f_gender,tobacco:c.f_tobacco,
    dob:c.f_dob,height:c.f_height,weight:c.f_weight,insured:c.f_insured,ssn:row.ssn,secret:' data-who="applicant"'}];
  row.members.forEach(function(m,i){
    people.push({id:m.member_id,med:!!(m.has_medicare||m.medicare_num),name:[m.first_name,m.middle_initial,m.last_name],relation:m.relation,married:m.married,gender:m.gender,tobacco:m.tobacco,
      dob:m.dob,height:m.height,weight:m.weight,insured:m.insured,ssn:m.ssn,
      // Copied by member id only; a member without one (not saved as a record yet) has no copy button.
      secret:m.member_id?' data-member-id="'+escHtml(m.member_id)+'"':null});
  });
  var hh='<div class="rv-table-wrap"><table class="rv-table"><thead><tr><th>Name</th><th>Relation</th><th>DOB</th><th>Age</th><th>Gender</th><th>Married</th><th>Tobacco</th><th>Height</th><th>Weight</th><th>Insured</th><th>SSN</th></tr></thead><tbody>'+
    people.map(function(p){
      var a=ageFromDob(p.dob);
      var cell=function(v){v=_rvText(v);return '<td>'+(v?'<span class="rv-val" data-copy="'+escHtml(v)+'" title="Click to copy">'+escHtml(v)+'</span>':RV_DASH)+'</td>';};
      var ssnCell=_rvText(p.ssn)&&!p.secret?'<span class="rv-masked">'+escHtml(p.ssn)+'</span>':_rvText(p.ssn)?'<span class="rv-masked">'+escHtml(p.ssn)+'</span> <button type="button" class="rv-secure" data-field="'+(p.secret.indexOf('applicant')>=0?'ssn':'member_ssn')+'"'+p.secret+' title="Copies the full SSN. Each copy is logged.">Copy securely</button>'+_rvShowBtn(p.secret.indexOf('applicant')>=0?'ssn':'member_ssn',p.secret):RV_DASH;
      var ownId=p.id===undefined?null:_ownClientOf(row,p.id);
      // Offered to someone on Medicare or close to 65; the menu on the application offers it to anyone.
      var under=ownId?'<div class="rv-own">'+_ownClientLink(ownId)+'</div>':canOwn&&p.id!==undefined&&(p.med||a>=64)?
        '<div class="rv-own"><button type="button" class="link-btn" data-own-medicare="'+(p.id==null?'':escHtml(p.id))+'">Give own Medicare client</button></div>':'';
      return '<tr>'+cell(p.name.filter(function(x){return _rvText(x);}).join(' ')).replace(/<\/td>$/,function(){return under+'</td>';})+cell(p.relation)+cell(_rvDate(p.dob))+'<td>'+(a!=null?a:RV_DASH)+'</td>'+
        cell(p.gender)+cell(p.married)+cell(p.tobacco)+cell(p.height)+cell(p.weight)+cell(p.insured)+'<td class="rv-nowrap">'+ssnCell+'</td></tr>';
    }).join('')+'</tbody></table></div>';
  out.push(_rvSection('household','Household ('+people.length+')',_rvHouseholdLinks(row)+hh+_rvMemberHistory(row.members||[],row.removed_members)+_rvGrid([_rvSecret("Mother's maiden name",row.mothers_maiden,'mothers_maiden')])));

  // Address & contact
  var bill=_rvText(c.f_billAddress),bm=bill.match(/^\[(BILL(?:ING)?|BOTH|MAIL(?:ING)?)\]\s*(.*)$/i);
  var tagged=bm?(bm[1].toUpperCase().indexOf('BILL')===0?'Billing':bm[1].toUpperCase()==='BOTH'?'Both':'Mailing'):'Mailing';
  var purpose={Mailing:'Mailing',Billing:'Billing',Both:'Billing & mailing'}[c.f_addressPurpose||tagged]||'Mailing';
  var addr=function(a,city,st,zip){return [_rvText(a),[_rvText(city),[_rvText(st),_rvText(zip)].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ');};
  var contact=[_rvField('Residential address',addr(c.f_resAddress,c.f_resCity,c.f_resSt,c.f_resZip),{wide:true}),_rvField('County',c.f_resCounty)];
  if(bill||c.f_billCity||c.f_billZip)contact.push(_rvField(purpose+' address',addr(bm?bm[2]:bill,c.f_billCity,c.f_billSt,c.f_billZip),{wide:true}),_rvField('County',c.f_billCounty));
  var ph=function(n,x){n=_rvText(n);return n&&_rvText(x)?n+' ext. '+_rvText(x):n;};
  if(_contactFieldsSupported)contact.push(_rvField('Preferred language',c.f_language));
  contact.push(_rvField('Phone',ph(c.f_phone,c.f_phoneExt)),_rvField('Alt phone',ph(c.f_altPhone,c.f_altPhoneExt)),_rvField('Email',c.f_email),_rvField('Email 2',c.f_email2),
    _rvField('Emergency contact',[_rvText(c.f_emergencyName),_rvText(c.f_emergencyRelation)?'('+_rvText(c.f_emergencyRelation)+')':''].filter(Boolean).join(' ')),_rvField('Emergency phone',c.f_emergencyPhone));
  out.push(_rvSection('contact','Address & contact',_rvGrid(contact)));

  // Payment: every number masked; copies go through the server.
  var pays=c.f_paysSelf?'Client pays the bill on their own':_nothingToPay(row.plans)?'$0 premium, nothing to pay':'';
  out.push(_rvSection('payment','Payment',_rvGrid((pays?[_rvField('How they pay',pays,{wide:true})]:[]).concat([
    _rvField('Bank',c.f_bankName),_rvField('Account type',c.f_accountType),_rvSecret('Routing #',row.routing,'routing'),_rvSecret('Account #',row.account_num,'account_num'),
    _rvField('Name on account',c.f_accountName),_rvField('Card type',c.f_cardType),_rvSecret('Card #',row.card_number,'card_number'),
    _rvSecret('Expires',_rvText(row.card_exp)?'••/••':'','card_exp')]))));

  out.push(_rvSection('dates','Agent & dates',_rvGrid([
    _rvField('Agent',c.f_agent),_rvField('Submitted by',c.f_submittedBy),_rvField('Application date',_rvDate(c.f_date)),
    _rvField('Health pay date',_rvDate(c.f_healthPayDate)),_rvField('Health effective',_rvDate(c.f_healthEffective)),
    _rvField('Total monthly',c.f_totalMonthly)].concat(
    // Older fields the form no longer has; shown only where a client still has a value.
    [['Ancillary pay date',c.f_ancilPayDate,1],['Ancillary effective',c.f_ancilEffective,1],['Dental pay date',c.f_dentalPayDate,1],
     ['Dental effective',c.f_dentalEffective,1],['Total first month',c.f_totalFirstMonth]].filter(function(x){return _rvText(x[1]);})
      .map(function(x){return _rvField(x[0],x[2]?_rvDate(x[1]):x[1]);})))));

  var inc=[_rvField('Primary occupation / employer',c.f_primaryEmployer),_rvField('Primary income',c.f_primaryIncome),
    _rvField('Spouse occupation / employer',c.f_spouseEmployer),_rvField('Spouse income',c.f_spouseIncome)];
  [1,2,3].forEach(function(i){if(c['f_otherIncome'+i]||c['f_otherIncomeAmt'+i])inc.push(_rvField('Other income',c['f_otherIncome'+i]),_rvField('Amount',c['f_otherIncomeAmt'+i]));});
  inc.push(_rvField('Total income',c.f_totalIncome));
  out.push(_rvSection('income','Income',_rvGrid(inc)));

  var docs=(c.doctors||[]).map(function(d){return [d.name,d.specialty,d.phone,d.address].map(_rvText).filter(Boolean).join(' · ');}).filter(Boolean);
  var meds=(c.meds||[]).map(function(m){return [m.name,m.mg||m.dose,m.freq||m.frequency].map(_rvText).filter(Boolean).join(' · ')+(m.check?' (check: '+_rvText(m.check)+')':'');}).filter(Boolean);
  out.push(_rvSection('doctors','Doctors & medications',
    '<h4 class="rv-sub-title">Doctors</h4>'+(docs.length?'<ul class="rv-list">'+docs.map(function(x){return '<li><span class="rv-val" data-copy="'+escHtml(x)+'">'+escHtml(x)+'</span></li>';}).join('')+'</ul>':'<p class="rv-none">None.</p>')+
    '<h4 class="rv-sub-title">Medications</h4>'+(meds.length?'<ul class="rv-list">'+meds.map(function(x){return '<li><span class="rv-val" data-copy="'+escHtml(x)+'">'+escHtml(x)+'</span></li>';}).join('')+'</ul>':'<p class="rv-none">None.</p>')));

  var notes=clientNotesText(c);
  out.push(_rvSection('notes','Notes',(notes.trim()?'<div class="rv-notes">'+escHtml(notes)+'</div>':'<p class="rv-none">No notes.</p>')+
    '<div id="rv-contact-log">'+_rvContactLog(row)+'</div>'));
  if(Array.isArray(row.consents)||row.consents_error)out.push(_rvSection('consent','Consent','<div id="rv-consents">'+_rvConsents(row)+'</div>'));
  out.push(_rvSection('tasks','Tasks','<div id="rv-tasks-list"></div>'));
  out.push('<section class="rv-section" id="rv-files"><div class="form-section" id="clientDocsSection"></div><div class="form-section" id="clientAuditSection"></div></section>');
  out.push('</div>');
  var view=document.getElementById('viewRecord');
  _dropRecordSections();
  view.innerHTML=out.join('');
  loadClientDocs(c._id);
  loadClientAudit(_auditName(c),c._id);
  try{renderClientTodos(c._id);}catch(e){}
}

// One plan line. Health shows the full set; other lines show what the application asks for.
// Each member's earlier values, newest first. The SSN itself is never kept, only that it changed.
var _RV_MEMBER_LABELS={first_name:'First name',middle_initial:'MI',last_name:'Last name',relation:'Relation',dob:'DOB',dob_text:'DOB',gender:'Gender',
  married:'Married',tobacco:'Tobacco',height:'Height',weight:'Weight',insured:'Insured',
  has_medicare:'Medicare',medicare_a_eff:'Medicare Part A',medicare_b_eff:'Medicare Part B'};
// removed: people who left the household (names, when, by whom, their past changes; never an SSN).
function _rvMemberHistory(members,removed){
  var items=[];
  (Array.isArray(removed)?removed:[]).forEach(function(m){
    var nm=[m.first_name,m.last_name].map(_rvText).filter(Boolean).join(' ')||'A household member';
    items.push('<li><b>'+escHtml(_rvStamp(m.removed_at))+'</b>'+(m.removed_by?' · '+escHtml(m.removed_by):'')+' · '+escHtml(nm)+': '+
      escHtml(m.moved_to_client_id?'moved to their own application':'removed from the household')+'</li>');
  });
  members.concat(Array.isArray(removed)?removed:[]).forEach(function(m){
    var nm=[m.first_name,m.last_name].map(_rvText).filter(Boolean).join(' ')||'A household member';
    (Array.isArray(m.history)?m.history:[]).forEach(function(h){
      var pv=h.previous||{},was=[];
      Object.keys(pv).forEach(function(k){
        if(k==='ssn_changed'){if(pv[k])was.push('SSN changed');return;}
        if(k==='medicare_num_changed'){if(pv[k])was.push('Medicare number changed');return;}
        var v=k==='dob'||k==='medicare_a_eff'||k==='medicare_b_eff'?_rvDate(String(pv[k]||'').slice(0,10)):_rvText(pv[k]);
        was.push((_RV_MEMBER_LABELS[k]||k.replace(/_/g,' '))+' was '+(v||'blank'));
      });
      items.push('<li><b>'+escHtml(_rvStamp(h.changed_at))+'</b>'+(h.changed_by?' · '+escHtml(h.changed_by):'')+' · '+escHtml(nm)+': '+escHtml(was.join('; ')||'saved')+'</li>');
    });
  });
  return items.length?'<details class="rv-history"><summary>Household member changes ('+items.length+')</summary><ul>'+items.join('')+'</ul></details>':'';
}
function _rvPlan(p,isHealth,opts){
  opts=opts||{};
  var f=[_rvField(isHealth?'Plan':p.line,p.plan_name),_rvField('Carrier',p.carrier)];
  var med=_isMedicare(p.coverage_type);
  if(isHealth)f.push(_rvField('Plan year',p.plan_year),_rvField('Coverage',p.coverage_type),_rvField('Type',p.plan_type),med&&!p.metal_level?'':_rvField('Level',p.metal_level),
    _rvField('Deductible',_rvMoney(p.deductible)),_rvField('MOOP',_rvMoney(p.moop)),_rvField('Total premium',_rvMoney(p.total_premium)),med&&p.subsidy==null?'':_rvField('Subsidy',_rvMoney(p.subsidy)));
  if(p.line==='Part D')f.push(_rvField('Plan year',p.plan_year));
  f.push(_rvField(isHealth?'Premium (client)':'Premium',_rvMoney(p.premium)),_rvField('Effective',_rvDate(p.effective_date)),_rvField('Pay date',_rvDate(p.pay_date)));
  // Nobody listed means coverage was never recorded (plans from before Round A), so say nothing.
  if(p.covers&&(p.covers.applicant||(p.covers.member_ids||[]).length))f.push(_rvField('Covers',_rvCoversText(p.covers,opts.names||{}),{wide:true}));
  if(!isHealth&&p.waive_dental)f.push(_rvField('Dental','Waived'));
  if(!isHealth&&(p.prev_carrier||p.prev_member_num))f.push(_rvField('Previous carrier',p.prev_carrier),_rvField('Previous member #',p.prev_member_num));
  var typed=p.unreadable_values&&typeof p.unreadable_values==='object'?Object.keys(p.unreadable_values):[];
  if(typed.length)f.push(_rvField('Kept as typed',typed.map(function(k){return k.replace(/_/g,' ')+': '+String(p.unreadable_values[k]);}).join('; '),{wide:true}));
  var from=_planInfoOf(p);
  if(from&&_rlo(from.name)===_rlo(p.plan_name))f.push('<div class="rv-plan-from">'+_planInfoLine(from,p.gov_plan_id)+'</div>');
  var h=_rvHistory(p,opts.names||{});
  var at=' data-plan-change="'+escHtml(p.plan_id!=null?p.plan_id:'')+'" data-plan-line="'+escHtml(p.line||'')+'"',year=_renewYear();
  var btn=!opts.canChange?'':'<div class="rv-plan-acts">'+(isHealth&&!_isMedigap(p)&&opts.canRenew&&p.plan_id!=null&&p.plan_year&&p.plan_year<year?'<button type="button" class="btn btn-blue" data-renew'+at+'>Renew for '+year+'</button>':'')+
    '<button type="button" class="link-btn rv-plan-change"'+at+'>Change plan</button>'+(_notOffered(p)?'<span class="rv-not-offered">'+escHtml(_notOffered(p))+'</span>':'')+'</div>';
  return '<div class="rv-plan'+(isHealth?' rv-plan-health':'')+'">'+_rvGrid(f)+btn+h+'</div>';
}

// Clicks inside the read view: copy, copy securely, jump.
document.addEventListener('click',function(e){
  var view=document.getElementById('viewRecord');
  if(!view||!view.contains(e.target))return;
  var j=e.target.closest('[data-jump]');
  if(j){e.preventDefault();var t=document.getElementById('rv-'+j.getAttribute('data-jump'));if(t)t.scrollIntoView({behavior:'smooth',block:'start'});return;}
  var s=e.target.closest('.rv-secure');
  if(s){e.preventDefault();copySecurely(s);return;}
  var ac=e.target.closest('[data-app-complete]');
  if(ac){markAppComplete(ac);return;}
  var ss=e.target.closest('[data-set-status]');
  if(ss){setClientStatus(ss);return;}
  var oc=e.target.closest('[data-open-client]');
  if(oc){e.preventDefault();editClient(oc.getAttribute('data-open-client'));return;}
  var v=e.target.closest('.rv-val');
  if(v){
    var txt=v.getAttribute('data-copy')||v.textContent;
    try{navigator.clipboard.writeText(txt).then(function(){_rvFlash(v);toast('Copied','success',1200);});}catch(err){}
  }
});
function _rvFlash(el){el.classList.add('rv-copied');setTimeout(function(){el.classList.remove('rv-copied');},900);}
// Only this one field is sent, with the version on screen, so nothing else on the client can change.
function _saveOneField(btn,field,value,done){
  var ref=recordRef(),version=_versionOnScreen();
  if(!ref.id||!version){toast('Reopen this client, then try again.','info');return Promise.resolve();}
  btn.disabled=true;
  return fetch(API_BASE+'/health-clients',{method:'POST',headers:apiHeaders(),body:JSON.stringify(Object.assign({id:ref.id,expected_version:version},_one(field,value)))})
    .then(_apiOk).then(function(){
      toast(done,'success');
      loadClients();
      if(stillOnRef(ref))openRecordView(ref.id);
    }).catch(function(e){btn.disabled=false;toast((e&&e.message)||'Not saved. Try again.','error',8000);});
}
function _one(k,v){var o={};o[k]=v;return o;}
function markAppComplete(btn){return _saveOneField(btn,'app_state','complete','Application marked complete');}
function setClientStatus(btn){
  var to=btn.getAttribute('data-set-status');closeKebab();
  if(btn.getAttribute('aria-current'))return Promise.resolve();
  return _saveOneField(btn,'status',to,'Status changed to '+to);
}
var RV_FIELD_NAMES={ssn:'SSN',member_ssn:'SSN',card_number:'card number',card_exp:'card expiry',routing:'routing number',account_num:'account number',mothers_maiden:"mother's maiden name"};
function _versionOnScreen(){
  var rv=document.getElementById('viewRecord');
  if(rv&&rv.style.display!=='none'&&_recordViewRow)return _recordViewRow.row_version_hex||null;
  return _rowVersion||null;
}
// One stored value from the server, which logs it as copied or shown before sending it.
function _askSecret(btn,purpose){
  var id=editingId;
  var body={field:btn.getAttribute('data-field'),expected_version:_versionOnScreen()};
  if(!body.expected_version){toast('Reopen this client, then try again.','info');return null;}
  if(btn.hasAttribute('data-member-id'))body.member_id=parseInt(btn.getAttribute('data-member-id'),10);
  if(purpose)body.purpose=purpose;
  btn.disabled=true;
  return fetch(API_BASE+'/health-clients/'+encodeURIComponent(id)+'/reveal',{method:'POST',headers:apiHeaders(),body:JSON.stringify(body)})
    .then(function(r){return r.json().catch(function(){return {};}).then(function(b){if(!r.ok)throw new Error(b.error||('HTTP '+r.status));return b;});})
    .then(function(b){btn.disabled=false;return String(b.value||'');},function(e){btn.disabled=false;throw e;});
}
function copySecurely(btn){
  if(editingId==null||btn.disabled)return;
  var ref=recordRef(),view=_viewSeq,field=btn.getAttribute('data-field');
  var ask=_askSecret(btn);if(!ask)return;
  ask.then(function(val){
      if(!stillOnRef(ref))return;
      if(field==='card_number')val=val.replace(/\s+/g,'');
      if(!val){toast('Nothing on file to copy.','info');return;}
      return Promise.resolve().then(function(){return navigator.clipboard.writeText(val);}).then(function(){
        _rvFlash(btn);
        toast('Copied '+(RV_FIELD_NAMES[field]||'value')+'. This copy is logged.','success',2500);
      },function(){
        // The browser refused the clipboard. The value is already logged as given out, so show it instead.
        if(!stillOnRef(ref)||view!==_viewSeq)return;
        _showSecretAt(btn,field,val);
        toast('Your browser blocked the copy, so the number is shown for 30 seconds instead.','info',5000);
      });
    })
    .catch(function(err){toast('Could not copy: '+((err&&err.message)||'try again'),'error');});
}
// ── Show a hidden number ──────────────────────────────────────────────────────────────────────
// One at a time, for 30 seconds, in its own line. Never put in the box itself: the form would save it.
var SECRET_SHOW_MS=30000,_shownSecret=null;
function hideSecret(){
  var s=_shownSecret;_shownSecret=null;
  if(!s)return;
  clearTimeout(s.timer);s.el.textContent='';s.el.remove();
  if(s.btn.classList.contains('secret-show'))s.btn.textContent='Show';
}
function _showSecretAt(btn,field,val){
  hideSecret();
  if(!btn.isConnected)return;
  var el=document.createElement('div');el.className='secret-shown';
  if(field==='card_number')val=val.replace(/\s+/g,'').replace(/(.{4})(?=.)/g,'$1 ');
  el.textContent=val;
  var box=btn.closest('.field'),label=box&&box.querySelector('label');
  if(label)label.insertAdjacentElement('afterend',el);else btn.parentNode.appendChild(el);
  if(btn.classList.contains('secret-show'))btn.textContent='Hide';
  _shownSecret={el:el,btn:btn,timer:setTimeout(hideSecret,SECRET_SHOW_MS)};
}
function showSecret(btn){
  if(btn.disabled)return;
  if(_shownSecret&&_shownSecret.btn===btn){hideSecret();return;}
  var inp=btn.hasAttribute('data-show')?document.getElementById(btn.getAttribute('data-show')):null;
  if(inp){
    if(!inp.value.trim()){toast('Nothing on file.','info');return;}
    var row=inp.closest('.member-row-data'),known=_COPY_FIELDS[inp.id];
    var stored=editingId!=null&&(known?_secretAsLoaded(inp.id):!!(row&&row.dataset.memberId&&row.dataset.ssnLoaded&&inp.value===row.dataset.ssnLoaded));
    if(!stored){
      if(_isMaskedVal(inp.value)){toast('Save first, then show it.','info');return;}
      _showSecretAt(btn,known||'member_ssn',inp.value);return; // typed here and not saved yet
    }
    btn.setAttribute('data-field',known||'member_ssn');
    if(!known)btn.setAttribute('data-member-id',row.dataset.memberId);
  }
  if(editingId==null)return;
  var ref=recordRef(),view=_viewSeq,ask=_askSecret(btn,'show');if(!ask)return;
  ask.then(function(val){
    if(!stillOnRef(ref)||view!==_viewSeq)return;
    if(!val){toast('Nothing on file.','info');return;}
    _showSecretAt(btn,btn.getAttribute('data-field'),val);
  }).catch(function(err){toast('Could not show it: '+((err&&err.message)||'try again'),'error');});
}
document.addEventListener('click',function(e){
  var b=e.target&&e.target.closest&&e.target.closest('.secret-show');
  if(b){e.preventDefault();showSecret(b);}
});

// Per-client access history, read from the same audit table the writes above and documents.js write
// to.
function loadClientAudit(clientName,forId){
  var sec=document.getElementById('clientAuditSection');
  if(!sec)return;
  sec.innerHTML='<div class="form-section-title">Access history</div>'+
    '<p style="font-size:12px;color:var(--text-muted);">Loading…</p>';
  fetch(API_BASE+'/audit/search',{
    method:'POST',headers:apiHeaders(),
    // Both keys: the id finds this patient's rows, the name still finds rows written before ids
    // existed (the server only name-matches rows that have no id of their own).
    body:JSON.stringify({scope:'health',client:clientName,client_id:(forId==null?'':forId),limit:100})
  })
  .then(_apiOk).then(function(r){return r.json();})
  .then(function(rows){
    if(forId!==undefined&&!stillOnRecord(forId))return; // see loadClientDocs
    renderClientAudit(clientName,rows||[]);
  })
  .catch(function(e){
    if(forId!==undefined&&!stillOnRecord(forId))return;
    // Same rule as documents: a failed load must not read as "nothing ever happened".
    sec.innerHTML='<div class="form-section-title">Access history</div>'+
      '<p style="font-size:12px;color:var(--error);">Could not load the access history ('+
      escHtml((e&&e.message)||'error')+'). '+
      '<a href="#" onclick="loadClientAudit('+escJsAttr(JSON.stringify(clientName))+','+escJsAttr(JSON.stringify(forId===undefined?null:forId))+');return false;">Retry</a></p>';
  });
}
function renderClientAudit(clientName,rows){
  var sec=document.getElementById('clientAuditSection');if(!sec)return;
  var h='<div class="form-section-title">Access history '+
        '<span style="font-size:10px;font-weight:normal;color:var(--text-muted);">(who opened, changed or exported this record)</span></div>';
  if(!rows.length){
    h+='<p style="font-size:12px;color:var(--text-muted);">No recorded activity for this client yet.</p>';
    sec.innerHTML=h; return;
  }
  h+='<div style="max-height:260px;overflow:auto;border:1px solid var(--border-light);border-radius:6px;">';
  rows.forEach(function(r){
    var when=r.created_at?new Date(r.created_at).toLocaleString():'';
    var destructive=/DELETED/.test(r.action||'');
    h+='<div style="display:flex;gap:10px;padding:6px 10px;border-bottom:1px solid var(--border-light);font-size:12px;'+
       (destructive?'background:var(--error-bg);':'')+'">'+
       '<span style="flex:1;'+(destructive?'color:var(--error);font-weight:600;':'')+'">'+escHtml(r.action||'')+'</span>'+
       '<span style="color:var(--text-muted);white-space:nowrap;">'+escHtml(r.who||'')+'</span>'+
       '<span style="color:var(--text-muted);white-space:nowrap;">'+escHtml(when)+'</span>'+
       '</div>';
  });
  h+='</div>';
  if(rows.length>=100)h+='<p style="font-size:12px;color:var(--text-muted);margin-top:4px;">Showing the 100 most recent entries.</p>';
  sec.innerHTML=h;
}
function saveClient(onSuccess,allowDuplicate){
  var data=getFormData();
  if(!editingId&&_pdfCarry)Object.keys(_pdfCarry).forEach(function(k){if(data[k]==null||String(data[k]).trim()==='')data[k]=_pdfCarry[k];});
  // The read view is not a form: there is nothing on it to save.
  var rvEl=document.getElementById('viewRecord');
  if(rvEl&&rvEl.style.display!=='none'){toast('Click "Edit application" to make changes.','info');return;}
  if(!data.f_firstName&&!data.f_lastName){toast('Please enter at least a first or last name.','error');return;}
  // If the full record never loaded, the sensitive fields on screen are blank rather
  // than real. Saving would write those blanks over the stored SSN / card / bank values.
  if(_fullRecordFailed){toast('This record did not fully load. Reload the page before saving to avoid overwriting sensitive fields.','error');return;}
  if(_fullRecordLoading){toast('Still loading this record — give it a moment before saving.','info');return;}
  if(_saveInFlight){toast('Still saving — one moment.','info');return;}
  var isNew=!editingId;
  var moving=isNew?_moveFrom:null;
  if(_recordsStale){toast('This client was just saved. Reopen it to make more changes.','info',8000);return;}
  // A new client goes in as records too, so who each plan covers is kept from the start.
  if(isNew?_serverRecords:_formRecords){
    var recs=_collectRecords();
    if(recs.error){toast(recs.error,'error',12000);return;}
    data._records=recs;
  }
  var numProblems=_formNumberProblems(data);
  if(numProblems){toast('Not saved: '+numProblems+'.','error',15000);return;}
  if(isNew){if(!_createOpId)_createOpId=_newOpId();data._opId=_createOpId;}
  // Pin the record this save is for: editingId can change while the request is in flight.
  var savedId=editingId, savedRef=recordRef(), savedEdits=_formEditSeq;
  _saveInFlight=true;
  // Locked while saving, so nothing typed meanwhile is left out of the save.
  _lockFormWhileLoading(true);
  saveClientAPI(data,savedId,allowDuplicate).then(function(res){
    _saveInFlight=false;
    _lockFormWhileLoading(false);
    _applicantConfirmed=null;
    if(isNew)_createOpId=null;
    if(res&&res.repeated)toast('This client had already been saved (the first answer was lost on the way back). Check it, and make any later changes again.','info',15000);
    var still=stillOnRef(savedRef);
    // Edits made after Save was clicked weren't in this request: keep them on screen and dirty.
    var editedSince=still&&_formEditSeq!==savedEdits;
    // Keep the token current for a second save, but only while this is still the open record; otherwise
    // it becomes another patient's expected_version and their save gets a 409.
    if(res&&res.row_version&&still)_rowVersion=res.row_version;
    // New plans and household members now have IDs this form doesn't know: saving again would add them twice.
    if(data._records&&still)_recordsStale=true;
    // The move is done once the new client exists, even if the form stays open for more edits.
    if(moving&&_moveFrom===moving){_moveFrom=null;try{_showMoveNote();}catch(e){}}
    aiTrack(isNew?'ClientCreated':'ClientUpdated',{clientId:savedId||'new'}); // no PHI in telemetry
    // A create has no id until the server answers with one, so take it from the response.
    addAuditEntry(_auditName(data),isNew?'Client record created':'Profile information updated',savedId||(res&&res.id));
    try{_rememberLeadSource(data.f_leadSource);}catch(e){}
    // _formDirty is global: clearing it after the operator moved to another patient would drop that
    // patient's unsaved-changes warning.
    if(editedSince){
      // A new client now has an id; without it the next Save would create a second copy.
      if(isNew&&res&&res.id!=null){editingId=res.id;try{history.replaceState(null,'','#/client/'+encodeURIComponent(res.id));}catch(e){}}
      loadClients();
      toast(data._records?'Saved — but you changed something while it was saving. Reopen this client and make that change again.'
        :'Saved — but you changed something while it was saving. Click Save again to keep those changes.','info',15000);
      return;
    }
    if(still)clearFormDirty();
    loadClients();
    // Navigating is also a write of sorts: yanking the operator off a record they have since
    // opened, mid-edit, is its own kind of data loss.
    if(still){
      if(typeof onSuccess==='function')onSuccess();
      // Back to the read view of what was just saved, where the server supports it.
      else if((savedId||(res&&res.id!=null)))openRecordView(savedId||res.id,isNew?{_id:res.id,f_firstName:data.f_firstName,f_lastName:data.f_lastName}:null);
      else showView('clients');
    }
    // The report of what happened is never suppressed, only named — by now the operator may be
    // looking at somebody else, and "Client saved!" would be about the wrong person.
    if(moving){
      var lnc=res&&res.last_name_changed;
      if(moving.stays)toast('Saved. '+moving.name+' now has their own Medicare client and is still '+_stayText(moving)+'.','success',8000);
      else toast('Saved. '+moving.name+' now has their own application and has left the household of '+moving.household+'.'+
        (lnc?' Note: the last name was '+(lnc.was||'different')+' in the household and is now '+(data.f_lastName||'')+'.':''),'success',lnc?12000:8000);
      return;
    }
    toast(still?'Client saved!':('Saved '+(_auditName(data)||'that client')+'.'),'success');
  }).catch(function(e){
    _saveInFlight=false;
    _lockFormWhileLoading(false);
    if(e&&e.status===409&&e.duplicateOf){
      // Same name and DOB can be two people, so the operator decides. The form is left as it is.
      if(!stillOnRef(savedRef)){toast('Not saved: '+e.message,'error',15000);return;}
      var dupId=e.duplicateOf;
      showConfirm(e.message+'\n\nIf this is a different person, save anyway. If it is the same person, open the existing record instead.',
        function(){saveClient(onSuccess,true);},
        {title:'Possible duplicate patient',danger:false,okText:'Save anyway',
         extraText:'Open existing record',extraClass:'btn-blue',onExtra:function(){editClient(dupId);}});
      return;
    }
    if(e&&e.status===409&&e.clientIdentity&&stillOnRef(savedRef)){
      // The applicant's first name or birthday changed: the SSN, bank and card on file would stay with them.
      var said=_identityOf(data);
      showConfirm(e.message+'\n\nIf it is the same person (a corrected name or birthday), save. If it is a different person, cancel '+
        'and add them as a new client: they must not keep this person\'s SSN, bank or card details.',
        function(){_applicantConfirmed=said;saveClient(onSuccess,allowDuplicate);},
        {title:'Same person?',danger:false,okText:'Yes, same person'});
      return;
    }
    if(e&&e.status===409&&e.memberIdentity&&stillOnRef(savedRef)){
      // A household member with an SSN on file now has another first name or birthday.
      var asks=e.memberIdentity;
      showConfirm(e.message+'\n\nIf it is the same person (a corrected name or birthday), save. If it is a different person, cancel, '+
        'then use Replace member (\u22ef menu on that row): the new person starts with no SSN, plans or history of the old one.',
        function(){
          var rows=_memberRows(),missed=0;
          asks.forEach(function(a){
            var row=rows.filter(function(r){return String(r.dataset.memberId)===String(a.member_id);})[0]||
              (Number.isInteger(a.index)&&rows[a.index]&&!rows[a.index].dataset.memberId?rows[a.index]:null);
            if(row)row.dataset.idConfirmed=JSON.stringify(_rowIdentity(row));else missed++;
          });
          if(missed){toast('Not saved: reload the client and try again.','error',15000);return;}
          saveClient(onSuccess,allowDuplicate);
        },{title:'Same person?',danger:false,okText:'Yes, same person'});
      return;
    }
    if(e&&e.status===409&&e.identityMismatch&&moving&&_moveFrom===moving&&stillOnRef(savedRef)){
      // The SSN moves with the person: a form retyped as someone else needs a yes first.
      showConfirm(e.message+'\n\nIf it is the same person (a corrected name or birthday), save. If not, cancel and start a separate new client instead.',
        function(){moving.identity_confirmed=_identityOf(data);saveClient(onSuccess,allowDuplicate);},
        {title:'Same person?',danger:false,okText:'Yes, same person'});
      return;
    }
    if(e&&e.status===409){
      // Someone else saved first. Do NOT clear the dirty flag, reload or navigate: the user's edit is still
      // on screen. Long toast because this needs a decision.
      toast(e.message,'error',15000);
      return;
    }
    if(e&&e.status===404){
      toast(e.message&&/deleted/i.test(e.message)?e.message+' Your changes were NOT saved.':'This client no longer exists — it was deleted elsewhere. Your changes were NOT saved.','error',15000);
      return;
    }
    if(_lostAnswer(e)){
      // The save may have gone in. A new client keeps its save id, so saving again can't make a copy.
      toast(isNew?'We could not confirm the save (no answer came back). Your entries are still on screen: click Save again. It is safe, it won\'t make a second copy.'
        :'We could not confirm the save (no answer came back). Your changes are still on screen: click Save again. If the first save did go in, you\'ll be told the record changed; reopen it to check.','error',20000);
      return;
    }
    toast('Could not save: '+((e&&e.message)||e),'error',10000);
  });
}
// ── Deleted clients (on the Clients page) ──────────────────────────────────
// Everyone sees the list; only an agent gets Restore and Delete permanently (the server checks too).
function showDeletedClients(){
  if(!_serverRecords){toast('Deleted clients could not be opened. Refresh the page and try again.','error',8000);return;}
  document.getElementById('viewClients').classList.add('deleted');
  document.querySelector('.main').scrollTop=0;
  document.getElementById('deletedBack').focus();
  return loadDeletedClients();
}
function hideDeletedClients(){var v=document.getElementById('viewClients');if(v)v.classList.remove('deleted');}
function loadDeletedClients(){
  var host=document.getElementById('deletedClientsList');if(!host)return Promise.resolve();
  var sec=document.getElementById('deletedClientsSection');
  if(sec)sec.style.display=_serverRecords?'':'none';
  if(!_serverRecords)return Promise.resolve();
  host.textContent='Loading…';
  return fetch(API_BASE+'/health-clients-deleted',{headers:apiHeaders()})
    .then(_apiOk).then(function(r){return r.json();})
    .then(function(res){_renderDeletedClients(res&&res.clients||[],!!(res&&res.can_restore));})
    .catch(function(e){host.textContent='Could not load deleted clients: '+((e&&e.message)||e);});
}
function _renderDeletedClients(list,canRestore){
  var host=document.getElementById('deletedClientsList');if(!host)return;
  if(!list.length){host.innerHTML='<p class="muted-note">No deleted clients.</p>';return;}
  host.innerHTML=list.map(function(c){
    var nm=[c.first_name,c.last_name].filter(Boolean).join(' ')||'(no name)',dob=_rvDate(String(c.dob||'').slice(0,10));
    return '<div class="set-del"><div class="set-del-who"><b>'+escHtml(nm)+'</b>'+(dob?'<div>Born '+escHtml(dob)+'</div>':'')+'<div>Deleted '+escHtml(_rvStamp(c.deleted_at))+(c.deleted_by?' by '+escHtml(c.deleted_by):'')+'</div></div>'+
      (canRestore?'<div class="deleted-actions"><button type="button" class="btn btn-blue" data-restore="'+escHtml(c.id)+'" data-version="'+escHtml(c.row_version||'')+'">Restore</button> '+
        '<button type="button" class="btn btn-red" data-purge="'+escHtml(c.id)+'" data-name="'+escHtml(nm)+'" data-version="'+escHtml(c.row_version||'')+'">Delete permanently</button></div>':'')+'</div>';
  }).join('');
}
// version: as shown in the list; the server refuses if the client changed since.
function restoreDeletedClient(id,version,allowDuplicate){
  return fetch(API_BASE+'/health-clients/'+encodeURIComponent(id)+'/restore',{method:'POST',headers:apiHeaders(),body:JSON.stringify(Object.assign({expected_version:version||''},allowDuplicate?{allow_duplicate:true}:{}))})
    .then(_apiOk).then(function(){toast('Restored. The client is back in the list.','success');loadClients();return loadDeletedClients();})
    .catch(function(e){
      if(e&&e.status===409&&e.duplicateOf&&!allowDuplicate){
        showConfirm(e.message+'\n\nIf these are two different people, restore anyway. If it is the same person, cancel and keep the one already in the list.',
          function(){restoreDeletedClient(id,version,true);},{title:'Possible duplicate client',danger:false,okText:'Restore anyway'});
        return;
      }
      toast('Not restored: '+((e&&e.message)||e),'error',12000);
    });
}
// The button stays off until the name is typed exactly as shown.
function openPurgeDialog(id,name,version){
  var m=document.getElementById('purgeModal');if(!m)return;
  var inp=document.getElementById('purgeName'),ok=document.getElementById('purgeOkBtn');
  document.getElementById('purgeWho').textContent=name;
  inp.value='';ok.disabled=true;
  var norm=function(v){return String(v||'').trim().replace(/\s+/g,' ').toLowerCase();};
  inp.oninput=function(){ok.disabled=norm(inp.value)!==norm(name);};
  document.getElementById('purgeCancelBtn').onclick=function(){m.style.display='none';};
  ok.onclick=function(){
    ok.disabled=true;
    fetch(API_BASE+'/health-clients/'+encodeURIComponent(id)+'/purge',{method:'DELETE',headers:apiHeaders(),body:JSON.stringify({confirm_name:inp.value.trim(),expected_version:version||''})})
      .then(_apiOk).then(function(){m.style.display='none';toast('Deleted permanently.','success');loadDeletedClients();})
      .catch(function(e){ok.disabled=false;toast('Not deleted: '+((e&&e.message)||e),'error',12000);});
  };
  m.style.display='flex';
  try{inp.focus();}catch(e){}
}
document.addEventListener('click',function(e){
  var t=e.target;if(!t||!t.closest)return;
  var r=t.closest('[data-restore]');if(r){restoreDeletedClient(r.getAttribute('data-restore'),r.getAttribute('data-version'));return;}
  var p=t.closest('[data-purge]');if(p)openPurgeDialog(p.getAttribute('data-purge'),p.getAttribute('data-name'),p.getAttribute('data-version'));
});
function deleteClient(){
  if(!editingId)return;
  // Pin the target before the dialog: Back reassigns editingId behind an open confirm, so reading it in
  // the callback could delete a different client.
  var id=editingId;
  var c=clients.find(function(x){return String(x._id)===String(id);});
  var name=c?((c.f_firstName||'')+' '+(c.f_lastName||'')).trim():'this client';
  // The version on screen now, before the dialog: anything saved since makes the delete a 409.
  var ver=_versionOnScreen()||(c&&c.f_rowVersion);
  // Only a server with Round B keeps deleted clients; the older one still removes them for good.
  var msg=_serverRecords?'Delete '+(name||'this client')+'?\n\nIf this client just left, change their status instead. Delete is for duplicates and mistakes.\n\nYou can restore them: on the Clients page, open the three dots and pick Deleted clients.'
    :'Delete '+(name||'this client')+'? This cannot be undone.';
  showConfirm(msg,function(){
    // The name was resolved above, while the record still exists; logged only once the delete succeeds.
    deleteClientAPI(id,ver).then(function(){
      addAuditEntry(name,'CLIENT RECORD DELETED by '+currentUserEmail(),id);
      aiTrack('ClientDeleted',{clientId:id}); // no PHI in telemetry
      loadClients();showView('clients');
    }).catch(function(e){
      // Previously uncaught: a failed delete still navigated away as if it had worked.
      toast('Could not delete: '+(e&&e.message||e),'error');
    });
  },{title:'Delete Client',okText:'Delete',extraText:document.getElementById('rvStatusMenu')?'Change status':'',extraClass:'btn-blue',
    // After this click finishes, which would close the menu again.
    onExtra:function(){setTimeout(function(){var m=document.getElementById('rvStatusMenu');if(m&&!m.classList.contains('open'))toggleKebab({stopPropagation:function(){}},'rvStatusMenu');},0);}});
}

// One leading minus (an income loss) and one decimal point; anything else is typed out.
function _moneyChars(t){
  var neg=/^\s*-/.test(t),v=String(t||'').replace(/[^0-9.]/g,''),i=v.indexOf('.');
  if(i!==-1)v=v.slice(0,i+1)+v.slice(i+1).replace(/\./g,'');
  return (neg?'-':'')+v;
}
function fmtMoney(el){var t=String(el.value||''),neg=/^\s*-/.test(t);el.value=(neg?'-':'')+t.replace(/[^0-9.]/g,'');}
function fmtMoneyBlur(el){
  var t=String(el.value||'').trim();
  if(!t){el.value='';return;}
  // "1.2.3" is not an amount: left as typed and marked, so it is noticed rather than saved as $1.20.
  if((t.replace(/[^.]/g,'')).length>1){el.classList.add('needs-check');el.title='Not a valid amount';return;}
  el.classList.remove('needs-check');el.removeAttribute('title');
  var v=parseFloat(_moneyChars(t));
  el.value=isNaN(v)?'':(v<0?'-$':'$')+Math.abs(v).toFixed(2);
}
// Phone extension: collapsed on load, the toggle shows any stored value. Its own column rather than
// packed into the phone string, so formatPhone, tel: links and search keep working.
function extLabel(w){
  var inp=document.getElementById('f_'+w+'Ext');
  var btn=document.getElementById('extToggle_'+w);
  if(!btn)return;
  // Always a bare "+" — no label text, no value shown.
  btn.textContent='+';
  btn.classList.toggle('active', !!(inp&&inp.style.display!=='none'));
}
function toggleExt(which){
  var inp=document.getElementById('f_'+which+'Ext');
  if(!inp)return;
  var showing=inp.style.display!=='none';
  inp.style.display=showing?'none':'';   // collapses even when it holds a value
  extLabel(which);
  if(!showing)inp.focus();
}
/* Called after the form is populated or cleared: keep both Ext inputs hidden
   regardless of content, and refresh the toggle labels. */
document.addEventListener('input',function(e){
  if(!e.target||!e.target.id)return;
  if(e.target.id==='f_phoneExt')extLabel('phone');
  else if(e.target.id==='f_altPhoneExt')extLabel('altPhone');
});
function syncExtVisibility(){
  ['phone','altPhone'].forEach(function(w){
    var inp=document.getElementById('f_'+w+'Ext');
    if(!inp)return;
    inp.style.display='none';
    extLabel(w);
  });
}
function formatPhone(el){var v=_phoneDigits(el.value);if(v.length===10)el.value='('+v.substr(0,3)+') '+v.substr(3,3)+'-'+v.substr(6,4);}
function formatDate(el){var v=el.value.replace(/\D/g,'');if(v.length>4)v=v.substr(0,2)+'/'+v.substr(2,2)+'/'+v.substr(4,4);else if(v.length>2)v=v.substr(0,2)+'/'+v.substr(2);el.value=v;}
// These boxes hide the number on leaving them, so a problem has to be said right there, not only on saving.
function _numField(el){
  if(!el)return '';
  for(var i=0;i<_SENSITIVE_FORM.length;i++)if(_SENSITIVE_FORM[i][0]===el.id)return _SENSITIVE_FORM[i][1];
  return el.getAttribute&&el.getAttribute('data-field')==='ssn'?'ssn':'';
}
function numNote(el){
  var field=_numField(el),f=el.closest('.field')||el.parentNode,n=f.querySelector('.num-note');
  var p=_sensitiveProblem(field,el.value);
  if(!p){if(n)n.remove();return;}
  if(!n){n=document.createElement('small');n.className='field-note field-bad num-note';n.setAttribute('role','alert');f.appendChild(n);}
  var full=field==='card_number'?(_cardBrand(el.value)==='Amex'?15:16):field==='ssn'||field==='routing'?9:0;
  var left=full-String(el.value||'').replace(/\D/g,'').length;
  n.textContent=left>0?'Missing '+left+' digit'+(left===1?'':'s')
    :field==='card_number'?'Not a real card number. Check for a wrong or swapped digit.'
    :field==='routing'?'Check the digits'
    :field==='ssn'?'Not a valid SSN':p.charAt(0).toUpperCase()+p.slice(1);
}
document.addEventListener('focusout',function(e){if(_numField(e.target))numNote(e.target);});
document.addEventListener('input',function(e){
  if(_numField(e.target)&&(e.target.closest('.field')||e.target.parentNode).querySelector('.num-note'))numNote(e.target);
});
function formatSSN(el){var v=el.value.replace(/\D/g,'').substr(0,9);if(v.length>5)el.value=v.substr(0,3)+'-'+v.substr(3,2)+'-'+v.substr(5,4);else if(v.length>3)el.value=v.substr(0,3)+'-'+v.substr(3);else el.value=v;}
function formatMedicare(el){var v=el.value.toUpperCase().replace(/[^A-Z0-9]/g,'').substr(0,11);if(v.length>7)el.value=v.substr(0,4)+'-'+v.substr(4,3)+'-'+v.substr(7,4);else if(v.length>4)el.value=v.substr(0,4)+'-'+v.substr(4);else el.value=v;}
function calcAge(){var v=document.getElementById('f_dob').value;if(!v){document.getElementById('f_age').value='';return;}var a=ageFromDob(v);if(a!==null)document.getElementById('f_age').value=a;}
function calcMemberAge(dobEl,ageId){var v=dobEl.value;if(!v){var a0=document.getElementById(ageId);if(a0)a0.value='';return;}var a=ageFromDob(v);var el=document.getElementById(ageId);if(el&&a!==null)el.value=a;}
// Masked with CSS, not type=password: Chrome offered to save the account number as a password.
function toggleReveal(id,btn){btn.textContent=document.getElementById(id).classList.toggle('masked')?'Show':'Hide';}
function focusReveal(el){el.classList.remove('masked');if(_isMaskedVal(el.value))try{el.select();}catch(e){}}
function _isMaskedVal(v){return /•/.test(String(v||''));}
function blurReveal(el){el.classList.add('masked');}
// Card and bank numbers as loaded are copied through the server, which logs each copy (owner decision 4).
// A number typed in this form and not saved yet is the agent's own: copied here. An older server has no
// logged copy, so there the form copies as before.
var SENSITIVE_NAMES={ssn:'SSN',card_number:'card number',routing:'routing number',account_num:'account number',mothers_maiden:"mother's maiden name",medicare_num:'Medicare number',medicaid_num:'Medicaid number'};
var _COPY_FIELDS={f_routing:'routing',f_account:'account_num',f_cardNumber:'card_number',f_cardExp:'card_exp',f_ssn:'ssn',f_mothersMaiden:'mothers_maiden'};
var _loadedSecrets={};
function _secretAsLoaded(id){
  var el=document.getElementById(id),norm=function(v){return String(v||'').replace(/\s+/g,'');};
  return !!(el&&_loadedSecrets[id]!==undefined&&norm(el.value)&&norm(el.value)===norm(_loadedSecrets[id]));
}
function copyField(id,btn){
  if(_COPY_FIELDS[id]&&btn&&editingId!=null&&_secretAsLoaded(id)){
    btn.setAttribute('data-field',_COPY_FIELDS[id]);
    copySecurely(btn);
    return;
  }
  var el=document.getElementById(id);
  if(_isMaskedVal(el.value)){toast('Reopen this client to copy the stored value.','info');return;}
  var t=el.type;el.type='text';
  // Card number / exp: strip formatting spaces + slashes so it pastes cleanly
  // into other forms that expect raw digits.
  var val=el.value;
  if(id==='f_cardNumber')val=val.replace(/\s+/g,'');
  navigator.clipboard.writeText(val);
  el.type=t;
  if(btn){btn.classList.add('copied');var o=btn.innerHTML;btn.innerHTML=SVG_CHECK;setTimeout(function(){btn.classList.remove('copied');btn.innerHTML=o;},1200);}
}
var SVG_PHONE='<svg viewBox="0 0 24 24"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.3 1.8.6 2.6a2 2 0 0 1-.5 2.1L8 9.6a16 16 0 0 0 6 6l1.2-1.2a2 2 0 0 1 2.1-.5c.8.3 1.7.5 2.6.6a2 2 0 0 1 1.7 2z"/></svg>';
var SVG_MAIL='<svg viewBox="0 0 24 24"><rect x="2" y="4" width="20" height="16" rx="2"/><polyline points="22 6 12 13 2 6"/></svg>';
var SVG_COPY='<svg viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
var SVG_X='<svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
var SVG_STAR='<svg viewBox="0 0 24 24"><polygon points="12 2.5 15 8.8 21.8 9.7 16.9 14.5 18.1 21.3 12 18 5.9 21.3 7.1 14.5 2.2 9.7 9 8.8"/></svg>';
var SVG_CHEVRON='<svg viewBox="0 0 24 24"><polyline points="9 6 15 12 9 18"/></svg>';
var SVG_CHECK='<svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>';
function copyText(txt,btn){
  navigator.clipboard.writeText(txt);
  if(btn){var orig=btn.innerHTML;btn.classList.add('copied');btn.innerHTML=SVG_CHECK;setTimeout(function(){btn.classList.remove('copied');btn.innerHTML=orig;},1200);}
}
// A number on file counts as having the program, so unticking with a number still there would tick itself
// again after saving. Unticking asks whether to remove the number too.
function _toggleProgram(box,fields,numId,label){
  var cb=document.getElementById(box),num=document.getElementById(numId);
  var show=function(){document.getElementById(fields).style.display=cb.checked?'block':'none';};
  if(!cb.checked&&num&&String(num.value||'').trim()){
    showConfirm('Remove the '+label+' number too? While it is on file, the client counts as having '+label+'.',function(){
      num.value='';markFormDirty();show();
    },{title:'No '+label+'?',okText:'Remove the number',danger:false,onCancel:function(){cb.checked=true;show();}});
    return;
  }
  show();
}
function toggleMedicare(){_toggleProgram('f_hasMedicare','medicareFields','f_medicareNum','Medicare');}
function toggleMedicaid(){_toggleProgram('f_hasMedicaid','medicaidFields','f_medicaid','Medicaid');}
function toggleMailingAddress(){
  var cb=document.getElementById('f_diffMailing');
  var sec=document.getElementById('mailingAddressSection');
  if(!sec||!cb)return;
  var has=['billAddress','billZip','billCity'].some(function(f){var el=document.getElementById('f_'+f);return el&&el.value.trim();});
  if(!cb.checked&&has){
    // Unchecking now removes the address on save, so ask first.
    cb.checked=true;
    showConfirm('Remove the mailing/billing address? It will be deleted when you save.',function(){
      cb.checked=false;sec.style.display='none';markFormDirty();
    },{title:'Remove address',okText:'Remove'});
    return;
  }
  sec.style.display=cb.checked?'block':'none';
}
function updateMailingTitle(){
  var t=(document.getElementById('f_addressType')||{}).value||'Mailing';
  var el=document.getElementById('mailingAddressTitleText');
  if(el)el.textContent=t==='Both'?'Mailing & Billing Address':t+' Address';
}
function calcTotalIncome(){
  var t=0;
  var any=false,add=function(el){if(!el||!String(el.value||'').trim())return;any=true;t+=parseFloat(_moneyChars(el.value))||0;};
  ['f_primaryIncome','f_spouseIncome'].forEach(function(id){add(document.getElementById(id));});
  document.querySelectorAll('#otherIncomeContainer .oi-amt').forEach(add);
  // A loss counts against the total; nothing typed leaves it blank.
  var out=document.getElementById('f_totalIncome');if(out)out.value=any?(t<0?'-$':'$')+Math.abs(t).toLocaleString():'';
}
var OTHER_INCOME_MAX=3;
function addOtherIncomeRow(data,fromLoad){
  var c=document.getElementById('otherIncomeContainer');if(!c)return;
  var rows=c.querySelectorAll('.oi-row');
  if(rows.length>=OTHER_INCOME_MAX){toast('Maximum '+OTHER_INCOME_MAX+' other income sources','info');return;}
  data=data||{};
  var row=document.createElement('div');
  row.className='oi-row fg';
  row.style.cssText='grid-template-columns:2fr 0.8fr 30px;gap:8px;margin-bottom:8px;align-items:end;';
  row.innerHTML='<div class="field"><label>Other Income Source</label><input class="oi-src" value="'+escHtml(data.source||'')+'"></div>'+
    '<div class="field"><label>Income</label><input class="oi-amt" placeholder="$" value="'+escHtml(data.amount||'')+'" oninput="fmtMoney(this);calcTotalIncome()" onblur="fmtMoneyBlur(this);calcTotalIncome()"></div>'+
    '<button type="button" class="icon-btn" onclick="removeOtherIncomeRow(this)" title="Remove"><svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>';
  c.appendChild(row);
  updateOtherIncomeAddBtn();
  // Opening a client shows the total as saved (an imported household total can differ from the parts).
  if(!fromLoad)calcTotalIncome();
}
function removeOtherIncomeRow(btn){
  var row=btn.closest('.oi-row');if(row)row.remove();
  markFormDirty();
  updateOtherIncomeAddBtn();
  calcTotalIncome();
}
/* In-app confirm modal — replaces browser confirm() dialogs.
   Usage: showConfirm('Delete this?', function(){...}, {title:'Delete', okText:'Delete'}) */
function showConfirm(message,onOk,opts){
  opts=opts||{};
  var modal=document.getElementById('confirmModal');if(!modal)return;
  document.getElementById('confirmTitle').textContent=opts.title||'Confirm';
  document.getElementById('confirmMessage').textContent=message||'Are you sure?';
  var okBtn=document.getElementById('confirmOkBtn'),cancelBtn=document.getElementById('confirmCancelBtn'),extraBtn=document.getElementById('confirmExtraBtn');
  okBtn.textContent=opts.okText||'Confirm';
  cancelBtn.textContent=opts.cancelText||'Cancel';
  okBtn.className='btn '+(opts.danger===false?'btn-blue':'btn-red');
  if(opts.extraText){
    extraBtn.style.display='';
    extraBtn.textContent=opts.extraText;
    extraBtn.className='btn '+(opts.extraClass||'btn-green');
  } else {
    extraBtn.style.display='none';
  }
  // Replace handlers freshly each open so old callbacks don't stack
  var newOk=okBtn.cloneNode(true),newCancel=cancelBtn.cloneNode(true),newExtra=extraBtn.cloneNode(true);
  okBtn.parentNode.replaceChild(newOk,okBtn);
  cancelBtn.parentNode.replaceChild(newCancel,cancelBtn);
  extraBtn.parentNode.replaceChild(newExtra,extraBtn);
  var close=function(){modal.style.display='none';};
  newOk.addEventListener('click',function(){close();if(typeof onOk==='function')onOk();});
  newCancel.addEventListener('click',function(){close();if(typeof opts.onCancel==='function')opts.onCancel();});
  newExtra.addEventListener('click',function(){close();if(typeof opts.onExtra==='function')opts.onExtra();});
  modal.style.display='flex';
}
/* Unsaved-changes tracking on the client edit form.
   Set dirty on any input inside #viewForm; cleared by clearForm/setFormData/saveClient. */
var _formDirty=false;
// _formEditSeq counts edits, so a save can tell whether anything changed after it was sent.
var _formEditSeq=0, _saveInFlight=false;
function markFormDirty(){_formDirty=true;_formEditSeq++;}
function clearFormDirty(){_formDirty=false;}
// The client's tasks sit on the form but save by themselves.
function _formTyped(e){if(!(e.target&&e.target.closest&&e.target.closest('#clientTodoSection')))markFormDirty();}
document.addEventListener('DOMContentLoaded',function(){
  var f=document.getElementById('viewForm');if(!f)return;
  f.addEventListener('input',_formTyped,true);
  f.addEventListener('change',_formTyped,true);
});
/* Called by showView() and Cancel button before actually navigating away from viewForm.
   Returns true if we should proceed immediately; otherwise shows a modal and calls proceed() later. */
function guardUnsavedChanges(proceed,onStay){
  var cur=document.getElementById('viewForm');
  if(!cur||cur.style.display==='none'||!_formDirty){proceed();return;}
  showConfirm('You have unsaved changes. Save them before leaving?',
    function(){_formDirty=false;proceed();},
    {
      title:'Unsaved Changes',
      okText:'Discard & Leave',
      cancelText:'Stay',
      onCancel:onStay,
      extraText:'Save & Leave',
      onExtra:function(){
        try{saveClient(function(){proceed();});}catch(e){_formDirty=false;proceed();}
      }
    });
}
/* Warn on tab-close only when the form is dirty */
window.addEventListener('beforeunload',function(e){
  if(_formDirty||_taskPanelDirty()||_taskSaving||_todos.some(function(t){return t._unsaved;})){e.preventDefault();e.returnValue='';}
});
// HIPAA: closing the tab is the usual way out, so clear stored data on real unloads too. Skipped for
// bfcache, which may restore the page; everything is re-fetched on the next visit.
window.addEventListener('pagehide',function(e){
  if(e&&e.persisted)return;
  try{clearCRMStorage();}catch(_){}
});
/* Row-removal helper used by generated rows so onclick attributes stay short */
function confirmRemoveRow(el,message,after){
  showConfirm(message||'Remove this row?',function(){
    var row=el.closest('.member-row-data')||el.closest('.doctor-row-data')||el.closest('.med-row-data')||el.closest('.ancil-row-wrap')||el.parentNode;
    if(row&&row.remove)row.remove();
    markFormDirty();
    _refreshCoversLabels();
    if(typeof after==='function')after();
  },{title:'Remove',okText:'Remove'});
}
function openMedsPasteModal(){var m=document.getElementById('medsPasteModal');if(m){document.getElementById('medsPasteInput').value='';m.style.display='flex';setTimeout(function(){document.getElementById('medsPasteInput').focus();},50);}}
function closeMedsPasteModal(){var m=document.getElementById('medsPasteModal');if(m)m.style.display='none';}
// Parse one line into {name, mg, frequency}: "Metformin 500mg BID", "Lisinopril 10 mg once daily",
// "Atorvastatin - 20mg - at bedtime", or a bare name.
// Strip a list marker ("1.", "2)", "-", "•", "*") only when text follows; a number counts only before
// . ) or ], so "5-HTP 100mg" and "10mg Lipitor" keep their digits.
function _stripListMarker(s){
  return s.replace(/^\s*(?:\d+\s*[.)\]]|[-•*\u2022])\s+/,'').trim();
}
// Split a line holding more than one medication: "Metformin 500mg, Lisinopril 10mg" is two, but
// "Metformin 500mg, twice daily" is one. Split only when every later part carries its own dose.
// A number as written on a label: 500, 0.5, .5, 1,000 (the comma is part of the number, not a list).
var _MED_NUM='(?:\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?|\\.\\d+)';
var _MED_UNIT='(?:mg|mcg|g|units?|iu|ml|%)';
// A strength: a number (or combination such as 20/10) with its unit, optionally per amount ("50 mg/5 mL").
var _MED_STRENGTH=new RegExp('(^|[^\\w.])('+_MED_NUM+'(?:\\s*/\\s*'+_MED_NUM+')*)\\s*('+_MED_UNIT+')(?:\\s*/\\s*('+_MED_NUM+')?\\s*(ml|l|tab|tablet|dose|actuation))?(?![\\w])','i');
function _medNum(n){return String(n).replace(/\s+/g,'').replace(/(^|\/)\./g,'$10.');}
function _splitMedLine(line){
  // Split on ";" or on a comma that isn't inside a number (1,000).
  var parts=String(line||'').split(/\s*;\s*|,(?!\d{3}(?!\d))\s*/).filter(function(p){return p.trim();});
  if(parts.length<2)return [String(line||'')];
  return parts.slice(1).every(function(p){return _MED_STRENGTH.test(p);}) ? parts : [String(line||'')];
}
// Reads "name strength directions". The line is kept as typed (original) and anything uncertain is flagged
// (check) for the agent; a unit is never invented, except the long-standing "Metformin 30" = 30 mg, flagged.
function parseMedLine(line){
  var raw=String(line||'').trim();
  var s=_stripListMarker(raw.replace(/[–—]/g,'-').replace(/\s+/g,' ').trim());
  if(!s)return null;
  var out=function(name,mg,freq,check){var o={name:name,mg:mg,frequency:freq};if(check){o.original=raw;o.check=check;}return o;};
  var m=s.match(_MED_STRENGTH);
  if(m){
    var at=m.index+m[1].length;
    var mg=_medNum(m[2])+m[3].toLowerCase()+(m[5]?'/'+(m[4]?_medNum(m[4]):'')+m[5].toLowerCase():'');
    var head=s.slice(0,at),after=s.slice(m.index+m[0].length).trim().replace(/^[-,]+/,'').trim();
    // "0.5-1 mg" / "1 to 2 mg": a range, kept whole and flagged, never read as the top number alone.
    var rg=head.match(new RegExp('('+_MED_NUM+')\\s*(?:-|to)\\s*$','i'));
    if(rg){head=head.slice(0,rg.index);mg=_medNum(rg[1])+'-'+mg;}
    var before=head.trim().replace(/[-,]+$/,'').trim();
    if(!before)return out(s,'','','No medication name before the strength');
    if(rg)return out(before,mg,after,'A dose range: check which strength');
    // A loose fraction or decimal left before the strength ("1/2", "0.5") means the line was not read cleanly.
    if(/(^|\s)(\d*\.\d+|\d\/\d)$/.test(before))return out(before,mg,after,'Check the strength (another number is in the name)');
    return out(before,mg,after,'');
  }
  // No unit anywhere. A count of tablets, puffs etc. is a direction, not a strength.
  var bare=s.match(new RegExp('(^|[^\\w.])('+_MED_NUM+')(?![\\w.,/])\\s*(\\S+)?'));
  if(!bare)return out(s.replace(/^-+|-+$/g,'').trim(),'','','');
  var at2=bare.index+bare[1].length,name=s.slice(0,at2).trim().replace(/[-,]+$/,'').trim();
  if(!name)return out(s,'','','No medication name');
  if(/\/$|(^|\s)(\d*\.\d+|\d\/\d)$/.test(name))return out(s,'','','Check the strength (a fraction or range with no unit)');
  var form=/^(tabs?|tablets?|caps?|capsules?|pills?|puffs?|drops?|sprays?|patch(es)?|inhalations?|times?|x)\b/i.test(bare[3]||'');
  if(form)return out(name,'',s.slice(at2).trim(),'No strength given');
  return out(name,_medNum(bare[2])+'mg',s.slice(at2+bare[2].length).trim(),'Strength had no unit: mg assumed');
}
function importPastedMeds(){
  var txt=document.getElementById('medsPasteInput').value||'';
  var lines=txt.split(/\r?\n/).map(function(l){return l.trim();}).filter(Boolean);
  if(!lines.length){closeMedsPasteModal();return;}
  // Wipe out any empty starter row before importing
  var c=document.getElementById('medsContainer');
  if(c){Array.from(c.querySelectorAll('.med-row-data')).forEach(function(row){
    var vals=Array.from(row.querySelectorAll('[data-field]')).map(function(el){return el.value.trim();}).join('');
    if(!vals)row.remove();
  });}
  var added=0;
  lines.forEach(function(line){
    _splitMedLine(line).forEach(function(part){
      var m=parseMedLine(part);
      if(m&&(m.name||m.mg)){addMedRow(m);added++;}
    });
  });
  closeMedsPasteModal();
  if(added)markFormDirty();
  var toCheck=document.querySelectorAll('#medsContainer .needs-check').length;
  toast('Imported '+added+' medication'+(added===1?'':'s')+(toCheck?'. '+toCheck+' marked in orange need checking (hover to see why).':''),toCheck?'info':'success',toCheck?10000:4000);
}
function openDocsPasteModal(){var m=document.getElementById('docsPasteModal');if(m){document.getElementById('docsPasteInput').value='';m.style.display='flex';setTimeout(function(){document.getElementById('docsPasteInput').focus();},50);}}
function closeDocsPasteModal(){var m=document.getElementById('docsPasteModal');if(m)m.style.display='none';}
/* Parse one line into {name, specialty}. First token before a dash/comma/pipe/tab is name; rest joined is specialty. */
function parseDoctorLine(line){
  var s=_stripListMarker(String(line||'').replace(/[–—]/g,'-').replace(/\s+/g,' ').trim());
  if(!s)return null;
  var m=s.match(/^(.+?)\s*(?:[-,|\t])\s*(.+)$/);
  if(!m)return{name:s,specialty:''};
  return{name:m[1].trim(),specialty:m[2].trim()};
}
function importPastedDoctors(){
  var txt=document.getElementById('docsPasteInput').value||'';
  var lines=txt.split(/\r?\n/).map(function(l){return l.trim();}).filter(Boolean);
  if(!lines.length){closeDocsPasteModal();return;}
  var c=document.getElementById('doctorsContainer');
  if(c){Array.from(c.querySelectorAll('.doctor-row-data')).forEach(function(row){
    var vals=Array.from(row.querySelectorAll('[data-field]')).map(function(el){return el.value.trim();}).join('');
    if(!vals)row.remove();
  });}
  var added=0;
  lines.forEach(function(line){var d=parseDoctorLine(line);if(d&&d.name){addDoctorRow(d);added++;}});
  closeDocsPasteModal();
  if(added)markFormDirty();
  toast('Imported '+added+' doctor'+(added===1?'':'s'),'success');
}
function copyAllDoctors(btn){
  var rows=document.querySelectorAll('#doctorsContainer .doctor-row-data');
  var lines=[];
  rows.forEach(function(row){
    var name=(row.querySelector('[data-field="name"]')||{}).value||'';
    var spec=(row.querySelector('[data-field="specialty"]')||{}).value||'';
    var parts=[name,spec].filter(function(p){return p&&p.trim();});
    if(parts.length)lines.push(parts.join(' - '));
  });
  if(!lines.length){toast('No doctors to copy','info');return;}
  navigator.clipboard.writeText(lines.join('\n'));
  if(btn){var o=btn.textContent;btn.textContent='Copied '+lines.length+'!';setTimeout(function(){btn.textContent=o;},1400);}
}
function copyAllMeds(btn){
  var rows=document.querySelectorAll('#medsContainer .med-row-data');
  var lines=[];
  rows.forEach(function(row){
    var name=(row.querySelector('[data-field="name"]')||{}).value||'';
    var mg=(row.querySelector('[data-field="mg"]')||{}).value||'';
    var freq=(row.querySelector('[data-field="frequency"]')||{}).value||'';
    var parts=[name,mg,freq].filter(function(p){return p&&p.trim();});
    if(parts.length)lines.push(parts.join(' '));
  });
  if(!lines.length){toast('No medications to copy','info');return;}
  navigator.clipboard.writeText(lines.join('\n'));
  if(btn){var o=btn.textContent;btn.textContent='Copied '+lines.length+'!';setTimeout(function(){btn.textContent=o;},1400);}
}
function updateOtherIncomeAddBtn(){
  var c=document.getElementById('otherIncomeContainer');var b=document.getElementById('addOtherIncomeBtn');
  if(!c||!b)return;
  b.style.display=c.querySelectorAll('.oi-row').length>=OTHER_INCOME_MAX?'none':'';
}
// Premium fills in as Total Premium minus Subsidy once both are typed. A premium typed by hand is kept;
// emptying the box hands it back. Whether it may be filled is decided on entering Total or Subsidy.
function _premiumMath(){
  var v=['f_totalPremium','f_subsidy'].map(function(id){
    var t=String((document.getElementById(id)||{}).value||'').trim();
    return !/\d/.test(t)||(t.match(/\./g)||[]).length>1?null:moneyNum(t);
  });
  return v[0]===null||v[1]===null?null:Math.max(0,Math.round((v[0]-v[1])*100)/100);
}
function premiumReady(){
  var p=document.getElementById('f_premium');if(!p)return;
  var m=_premiumMath();
  p._auto=!p.dataset.own&&(!p.value.trim()||(m!==null&&moneyNum(p.value)===m));
}
function premiumFill(){
  var p=document.getElementById('f_premium');if(!p)return;
  if(p._auto){var m=_premiumMath();p.value=m===null?'':_moneyText(m);calcTotalMonthly();}
  _premiumNote();
}
function premiumTyped(p){if(p.value.trim())p.dataset.own='1';else delete p.dataset.own;_premiumNote();}
function premiumLeft(p){if(!p.value.trim()){premiumReady();premiumFill();}else _premiumNote();}
function _premiumNote(){
  var p=document.getElementById('f_premium'),n=document.getElementById('premiumNote');if(!p||!n)return;
  var m=_premiumMath(),off=m!==null&&!!p.value.trim()&&moneyNum(p.value)!==m;
  n.textContent=off?'Total minus subsidy is '+_moneyText(m):'';
}
function _formNotesReset(){
  _premiumReset();
  _showCardBrand();
  document.querySelectorAll('.num-note').forEach(function(n){n.remove();});}
function _premiumReset(){var p=document.getElementById('f_premium');if(p){delete p.dataset.own;p._auto=false;}_premiumNote();}
function calcTotalMonthly(){
  var pEl=document.getElementById('f_premium');
  var any=!!(pEl&&String(pEl.value||'').trim());
  var h=pEl?parseFloat((pEl.value||'').replace(/[^0-9.]/g,''))||0:0;
  var a=0;document.querySelectorAll('.ancil-row-data').forEach(function(row){var p=row.querySelector('[data-field="premium"]');if(p&&String(p.value||'').trim())any=true;a+=parseFloat((p&&p.value||'').replace(/[^0-9.]/g,''))||0;});
  _showTotalMonthly(h+a,any);
}
// A typed $0 premium is a real $0.00 total, not a blank one.
function _showTotalMonthly(totalMonthly,anyTyped){
  var disp=document.getElementById('totalMonthlyDisplay');if(disp)disp.textContent='$'+totalMonthly.toFixed(2);
  var hid=document.getElementById('f_totalMonthly');if(hid)hid.value=(totalMonthly>0||anyTyped)?'$'+totalMonthly.toFixed(2):'';
}
function checkWaiveDental(){/* no-op — waive dental is now inline in the Dental ancillary row */}
function useApplicantName(){
  var nm=['f_firstName','f_lastName'].map(function(id){return String((document.getElementById(id)||{}).value||'').trim();}).filter(Boolean).join(' ');
  if(!nm){toast('Type the applicant\'s name first.','info');return;}
  document.getElementById('f_accountName').value=nm;markFormDirty();
}
/* Credit card formatting: Amex (starts with 3) → 4-6-5; everything else → 4-4-4-4 */
function formatCardNumber(el){
  var v=(el.value||'').replace(/\D/g,'');
  var isAmex=v.charAt(0)==='3';
  if(isAmex){v=v.slice(0,15);var m=v.match(/^(\d{0,4})(\d{0,6})(\d{0,5})$/);el.value=m?[m[1],m[2],m[3]].filter(Boolean).join(' '):v;}
  // Up to 19 digits, as the server accepts (some cards are longer than 16).
  else{v=v.slice(0,19);el.value=(v.match(/\d{1,4}/g)||[]).join(' ');}
}
function formatCardExp(el){
  // MM/YY; a four-digit year (12/2030) becomes 12/30, never 12/20.
  var v=(el.value||'').replace(/\D/g,'').slice(0,6);
  if(v.length===6)v=v.slice(0,2)+v.slice(4);
  else if(v.length===5)return;   // still typing a four-digit year
  if(v.length>=3)v=v.slice(0,2)+'/'+v.slice(2);
  el.value=v;
}
// Card brand from the first digit (3 Amex, 4 Visa, 5 Mastercard, 6 Discover), only while Card Type is
// blank. Auto-fills overwrite only values we set ourselves (data-autofilled), never typed ones.
function _isSafeToAutofill(el){return el&&(!el.value||el.dataset.autofilled==='1');}
function _setAutofilled(el,value){if(!el)return;el.value=value;el.dataset.autofilled='1';markFormDirty();}
/* When the user manually edits an auto-filled field, drop the autofilled flag
   so future auto-fills won't overwrite their edit. */
document.addEventListener('input',function(e){var t=e.target;if(t&&t.dataset&&t.dataset.autofilled==='1'&&t.id!=='f_routing'&&t.id!=='f_cardNumber')delete t.dataset.autofilled;});
document.addEventListener('change',function(e){var t=e.target;if(t&&t.dataset&&t.dataset.autofilled==='1'&&t.id!=='f_routing'&&t.id!=='f_cardNumber')delete t.dataset.autofilled;});

// The card's first digits say which kind it is, so nobody picks it from a list.
var _CARD_BRANDS=['Visa','Mastercard','Amex','Discover'];
function _cardBrand(num){
  if(/•/.test(String(num||'')))return '';
  var d=String(num||'').replace(/\D/g,'');
  return /^4/.test(d)?'Visa':/^[25]/.test(d)?'Mastercard':/^3($|[47])/.test(d)?'Amex':/^6/.test(d)?'Discover':'';
}
function autoDetectCardType(el){
  var sel=document.getElementById('f_cardType');if(!sel)return;
  sel.value=_cardBrand(el.value);
  _showCardBrand();
}
function _showCardBrand(){
  var box=document.getElementById('cardBrands'),sel=document.getElementById('f_cardType');if(!box||!sel)return;
  var on=sel.value,names=_CARD_BRANDS.concat(on&&_CARD_BRANDS.indexOf(on)<0?[on]:[]);
  box.innerHTML=names.map(function(n){return '<span class="card-brand'+(n===on?' on':'')+'"'+(n===on?'':' aria-hidden="true"')+'>'+escHtml(n)+'</span>';}).join('');
}
// ROUTING_LOOKUP comes from routing-lookup.js (the FedACH directory, via github.com/moov-io/fed).
// Fill the bank name from the routing number, replacing only a previous auto-fill, never a typed name.
function lookupBankFromRouting(rn){
  var digits=(rn||'').replace(/\D/g,'');
  var bankInput=document.getElementById('f_bankName');
  if(!bankInput)return;
  // Routing cleared or partial → clear our previous auto-fill (if the user
  // hadn't manually replaced it).
  if(digits.length<9){if(bankInput.dataset.autofilled==='1'){bankInput.value='';delete bankInput.dataset.autofilled;}return;}
  var name=ROUTING_LOOKUP[digits];if(!name)return;
  if(_isSafeToAutofill(bankInput)){
    _setAutofilled(bankInput,name);
  }
}
/* While typing, only a 5th year digit is trimmed (browsers accept six). The year passes through 0002, 0020
   and 0200 on its way to 2000, so the range is checked when leaving the box, not on each key. */
function trimDateYear(el){
  var m=String(el.value||'').match(/^(\d{4})\d+(-\d{2}-\d{2})$/);
  if(m)el.value=m[1]+m[2];
  el._dateTyped=true;
}
function checkDateYear(el){
  if(!el._dateTyped)return;   // a date already on file is left alone
  el._dateTyped=false;
  var y=parseInt(el.value,10);
  if(!el.value||(y>=1900&&y<=2099))return;
  el.value='';
  el.dispatchEvent(new Event('change',{bubbles:true}));
  toast('That year doesn\'t look right, so the date was cleared. Type all four digits, like 2000.','error',7000);
}
/* Carrier autocomplete — filters `carriers` array by prefix + substring match.
   Populates the dropdown under the carrier input; click fills the field. */
function carrierAC(el){
  var q=(el.value||'').toLowerCase().trim();
  var list=document.getElementById('carrierACList');if(!list)return;
  if(!q){list.style.display='none';return;}
  var matches=carriers.filter(function(c){return carrierActive(c)&&[c.name].concat(c.old_names||[]).some(function(n){return String(n||'').toLowerCase().indexOf(q)!==-1;});}).slice(0,10);
  if(!matches.length){list.style.display='none';return;}
  // Rank: exact prefix first, then substring
  matches.sort(function(a,b){
    var ap=a.name.toLowerCase().indexOf(q)===0?0:1,bp=b.name.toLowerCase().indexOf(q)===0?0:1;
    return ap-bp;
  });
  list.innerHTML=matches.map(function(c){
    // Carrier names are operator-editable free text: escape the text with escHtml and the onclick
    // argument with escJsAttr (entities decode before the JS runs, so escHtml alone is not enough).
    return '<div onmousedown="document.getElementById(\'f_planCarrier\').value=\''+escJsAttr(c.name||'')+'\';document.getElementById(\'carrierACList\').style.display=\'none\';markFormDirty();showAppointmentNote();">'+escHtml(c.name||'')+'</div>';
  }).join('');
  list.style.display='block';
}
/* Add hover-only copy button to every text/email/tel/password input. Runs after
   any dynamic content is inserted. Skips: no id, existing copyables, hidden inputs. */
// SSNs, the maiden name, card and bank numbers: a stored value is copied through the server, which
// logs it. Never copies a masked value.
function _copySensitive(inp,btn){
  if(_COPY_FIELDS[inp.id]){copyField(inp.id,btn);return true;}
  var row=inp.dataset.field==='ssn'&&inp.closest('.member-row-data');
  if(!row)return false;
  var asLoaded=String(row.dataset.ssnLoaded||'')!==''&&inp.value===row.dataset.ssnLoaded;
  if(asLoaded&&row.dataset.memberId&&editingId!=null){
    btn.setAttribute('data-field','member_ssn');btn.setAttribute('data-member-id',row.dataset.memberId);
    copySecurely(btn);return true;
  }
  if(_isMaskedVal(inp.value)){toast('Save first, then copy this SSN from the client page.','info');return true;}
  return false;
}
function wireCopyableFields(){
  document.querySelectorAll('#viewForm input:not([type="checkbox"]):not([type="date"]):not([type="hidden"]):not([data-copyable])').forEach(function(inp){
    if(!inp.id)return;
    // These boxes are only a few letters wide: the copy button would cover the value.
    if(/^f_(mi|age|height|weight)$/.test(inp.id))return;
    // Skip inputs that already sit inside a reveal-wrap (they have their own copy button)
    if(inp.parentNode&&inp.parentNode.classList&&inp.parentNode.classList.contains('reveal-wrap'))return;
    inp.setAttribute('data-copyable','1');
    var field=inp.closest('.field');if(!field)return;
    field.classList.add('field-copyable');
    var btn=document.createElement('button');
    btn.type='button';btn.className='copy-hover-btn';btn.title='Copy';
    btn.tabIndex=-1;   // Tab goes straight to the next box
    btn.innerHTML='<svg viewBox="0 0 24 24" width="12" height="12" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
    btn.addEventListener('click',function(e){e.preventDefault();e.stopPropagation();if(!inp.value)return;if(_copySensitive(inp,btn))return;navigator.clipboard.writeText(inp.value);btn.classList.add('copied');btn.innerHTML='<svg viewBox="0 0 24 24" width="12" height="12" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';setTimeout(function(){btn.classList.remove('copied');btn.innerHTML='<svg viewBox="0 0 24 24" width="12" height="12" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';},1200);});
    field.appendChild(btn);
  });
}
document.addEventListener('input',function(e){if(e.target&&e.target.type==='date')trimDateYear(e.target);});
document.addEventListener('focusout',function(e){if(e.target&&e.target.type==='date')checkDateYear(e.target);});
/* Show Referred By field only when the lead source contains 'referral' */
function toggleReferredBy(){
  var v=(document.getElementById('f_leadSource')||{}).value||'';
  var field=document.getElementById('referredByField');
  if(field)field.style.display=/referral/i.test(v)?'':'none';
}
// Backwards-compat stub for an old call site; referrerAC() builds the list on demand.
function refreshReferrerDatalist(){}
/* Build a case-insensitive index of existing canonical referrer names + counts
   from the current clients array. Canonical spelling is the most common one. */
function buildReferrerIndex(){
  var buckets={}; // lowerName -> {name, count, spellings:{spelling:count}}
  (clients||[]).forEach(function(c){
    var m=(c.f_leadSource||'').match(/^referral\s*:\s*(.+)$/i);
    var raw=m?m[1].trim():'';
    if(!raw)return;
    var key=raw.toLowerCase();
    if(!buckets[key])buckets[key]={name:raw,count:0,spellings:{}};
    buckets[key].count++;
    buckets[key].spellings[raw]=(buckets[key].spellings[raw]||0)+1;
    // Canonical = most-used exact spelling
    var top=Object.keys(buckets[key].spellings).sort(function(a,b){return buckets[key].spellings[b]-buckets[key].spellings[a];})[0];
    buckets[key].name=top;
  });
  return buckets;
}
/* Look up canonical spelling for a typed name (case-insensitive). Returns null
   if no existing referrer matches — caller can decide to prompt "+ Add new". */
function canonicalReferrerName(typed){
  var t=(typed||'').trim().toLowerCase();
  if(!t)return null;
  var idx=buildReferrerIndex();
  return idx[t]?idx[t].name:null;
}
// Referred By autocomplete: existing referrers with counts, plus "+ Add new" unless the text exactly
// matches one.
var _referrerPicked=false; // did the user explicitly pick or add this session?
function referrerAC(el){
  var list=document.getElementById('referrerPicker');if(!list)return;
  var q=(el.value||'').trim();var qLow=q.toLowerCase();
  var idx=buildReferrerIndex();
  var entries=Object.keys(idx).map(function(k){return idx[k];})
    .sort(function(a,b){return b.count-a.count;});
  var matches=q?entries.filter(function(e){return e.name.toLowerCase().indexOf(qLow)!==-1;}):entries;
  var exact=idx[qLow];
  var html='';
  matches.slice(0,8).forEach(function(e){
    html+='<div onmousedown="pickReferrer(\''+escJsAttr(e.name)+'\')" style="display:flex;justify-content:space-between;">'+
      '<span>'+escHtml(e.name)+'</span>'+
      '<span style="color:var(--text-muted);font-size:11px;">'+e.count+' referral'+(e.count===1?'':'s')+'</span></div>';
  });
  if(q&&!exact){
    html+='<div onmousedown="addReferrer(\''+escJsAttr(q)+'\')" style="border-top:1px solid var(--border);color:var(--accent);font-weight:600;">'+
      '+ Add new referrer: "'+escHtml(q)+'"</div>';
  } else if(!q&&!entries.length){
    html='<div style="color:var(--text-muted);cursor:default;">Type a name to add your first referrer</div>';
  }
  list.innerHTML=html;
  list.style.display=html?'block':'none';
  updateReferrerFieldState(el,!!exact||!q);
}
function updateReferrerFieldState(el,valid){
  // Amber outline when the name is new and wasn't explicitly picked or added, to avoid phantom
  // referrers.
  if(!el)return;
  if(valid||_referrerPicked){el.style.borderColor='';el.title='';}
  else{el.style.borderColor='var(--dot-warning)';el.title='This is a new name — click "+ Add new referrer" in the dropdown to add them, or pick an existing one.';}
}
function pickReferrer(name){
  var el=document.getElementById('f_referredBy');if(!el)return;
  el.value=name;_referrerPicked=true;markFormDirty();
  document.getElementById('referrerPicker').style.display='none';
  updateReferrerFieldState(el,true);
}
function addReferrer(name){
  // Explicit add — user confirmed this is a genuinely new person, not a typo
  var el=document.getElementById('f_referredBy');if(!el)return;
  el.value=name.trim();_referrerPicked=true;markFormDirty();
  document.getElementById('referrerPicker').style.display='none';
  updateReferrerFieldState(el,true);
  toast('New referrer added: '+name.trim(),'success');
}
function referrerBlur(){
  var list=document.getElementById('referrerPicker');if(list)list.style.display='none';
  var el=document.getElementById('f_referredBy');if(!el)return;
  var typed=(el.value||'').trim();if(!typed){updateReferrerFieldState(el,true);return;}
  // Auto-canonicalize on blur — if the typed name matches an existing entry
  // case-insensitively, snap to that canonical spelling.
  var canonical=canonicalReferrerName(typed);
  if(canonical&&canonical!==typed){el.value=canonical;_referrerPicked=true;markFormDirty();}
  updateReferrerFieldState(el,!!canonical||_referrerPicked);
}
/* Count how many times each referrer appears — used by the top-referrers report card */
function updateMemberCount(){var c=document.getElementById('memberCount');if(c)c.textContent=document.querySelectorAll('.member-row-data').length+1;try{_refreshCoversLabels();}catch(e){}}
function populateCountySel(sel,counties,savedVal){
  sel.innerHTML='';
  if(!counties||!counties.length){var o=document.createElement('option');o.value='';o.textContent='';sel.appendChild(o);if(savedVal)_setSelectValue(sel,savedVal);return;}
  if(counties.length>1){var b=document.createElement('option');b.value='';b.textContent='';sel.appendChild(b);}
  counties.forEach(function(cn){var o=document.createElement('option');o.value=cn;o.textContent=cn;if(savedVal&&cn===savedVal)o.selected=true;sel.appendChild(o);});
  if(savedVal&&counties.indexOf(savedVal)===-1)_setSelectValue(sel,savedVal); // never drop a saved county
  if(counties.length===1&&!savedVal)sel.options[0].selected=true;
}
// ZIP to county list: the bundled ZIP_COUNTIES dataset first, FCC lat/lon lookup for zips it lacks.
function bundledCounties(zip){
  if(typeof ZIP_COUNTIES==='undefined')return null;
  var v=ZIP_COUNTIES[zip];if(!v)return null;
  return v.split('|').map(function(s){return s.trim();}).filter(Boolean);
}
// ZIP or ZIP+4, shown as 12345-6789 while typing.
function formatZip(el){
  var d=String(el.value||'').replace(/\D/g,'').slice(0,9);
  var v=d.length>5?d.slice(0,5)+'-'+d.slice(5):d;
  if(v!==el.value)el.value=v;
}
function _zip5(v){var d=String(v||'').replace(/\D/g,'');return (d.length===5||d.length===9)?d.slice(0,5):'';}
function lookupZip(el,prefix,forRef){
  var zip=_zip5(el.value);if(!zip)return;
  // Anything the agent types or picks while the answer is on its way is kept.
  var box=function(f){return document.getElementById('f_'+prefix+f);},was={};
  ['City','St','County'].forEach(function(f){was[f]=box(f)?box(f).value:'';});
  var untouched=function(f){return !!box(f)&&box(f).value===was[f];};
  fetch('https://api.zippopotam.us/us/'+zip).then(function(r){return r.json();}).then(function(data){
    if(!data.places||!data.places.length)return;
    // The ZIP may have been changed again while this was in flight; the older answer must not win.
    if(_zip5(el.value)!==zip)return;
    // The address fields are shared by every patient and saved by getFormData, so a lookup landing after
    // the operator moved on would save one patient's address onto another.
    if(!stillOnRef(forRef))return;
    if(untouched('City'))box('City').value=data.places[0]['place name']||'';
    if(untouched('St'))box('St').value=data.places[0]['state abbreviation']||'';
    showAppointmentNote();
    var sel=document.getElementById('f_'+prefix+'County');
    var bundled=bundledCounties(zip);
    if(bundled&&bundled.length&&sel){populateCountySel(sel,bundled,untouched('County')?null:sel.value);}
    else{fetchCountiesForPlaces(data.places,prefix,null,forRef,zip);}
  }).catch(function(){});
}
function restoreCounty(zip,prefix,saved,forRef){
  var z=_zip5(zip);if(!z)return;
  var sel=document.getElementById('f_'+prefix+'County');
  var bundled=bundledCounties(z);
  // The bundled path is synchronous — no gap, so no guard needed and none added.
  if(bundled&&bundled.length&&sel){populateCountySel(sel,bundled,saved);return;}
  fetch('https://api.zippopotam.us/us/'+z).then(function(r){return r.json();}).then(function(data){
    if(!data.places||!data.places.length)return;
    // No guard here: fetchCountiesForPlaces guards the only write that reaches the DOM.
    fetchCountiesForPlaces(data.places,prefix,saved,forRef,z);
  }).catch(function(){});
}
// Query FCC for every place in the zip (a zip can span counties) and dedupe. One county is selected;
// several give a dropdown.
// zip: the ZIP this answer is for; if the field holds another one by now, the answer is dropped.
function fetchCountiesForPlaces(places,prefix,saved,forRef,zip){
  var sel=document.getElementById('f_'+prefix+'County');if(!sel)return;
  Promise.all(places.map(function(p){
    if(!p.latitude||!p.longitude)return Promise.resolve([]);
    return fetch('https://geo.fcc.gov/api/census/area?lat='+p.latitude+'&lon='+p.longitude+'&format=json')
      .then(function(r){return r.json();})
      .then(function(d){var out=[];if(d&&d.results){d.results.forEach(function(r){if(r.county_name)out.push(r.county_name);});}return out;})
      .catch(function(){return [];});
  })).then(function(arrs){
    var seen={},counties=[];
    arrs.forEach(function(a){a.forEach(function(c){if(!seen[c]){seen[c]=true;counties.push(c);}});});
    counties.sort();
    // Capturing `sel` above is no protection: the county field is one static element shared by
    // every patient, so the node that was captured IS the node now on screen. The id is the guard.
    if(!stillOnRef(forRef))return;
    var zf=document.getElementById('f_'+prefix+'Zip');
    var cur=zf&&_zip5(zf.value);
    if(zip&&cur&&cur!==zip)return;
    // Nothing found (lookup down): the saved county stays selected, never blanked.
    populateCountySel(sel,counties,saved||sel.value);
  });
}

// Medicare for a household member, on its own line under the row: a tick box, and the details once ticked.
// The number and dates live on the person's own Medicare client; the boxes show here only while a household
// still holds some from before.
function _memberMedicareHtml(d){
  d=d||{};
  if(d.ownClient)return '<div class="member-medicare">'+_ownClientLink(d.ownClient)+'</div>';
  var stored=!!(d.medicareNum||d.medicareA||d.medicareB||d.medicareUnreadable),on=!!d.hasMedicare||stored;
  return '<div class="member-medicare"><label class="member-medicare-tick"><input type="checkbox" data-medicare-toggle'+(on?' checked':'')+'> Medicare</label>'+
    '<div class="member-medicare-fields'+(stored?'':' member-medicare-note')+'"'+(on?'':' hidden')+'>'+(stored?
    '<div class="field"><label>Medicare #</label><input data-field="medicareNum" value="'+escHtml(d.medicareNum||'')+'" oninput="formatMedicare(this)" maxlength="13" placeholder="1EG4-TE5-MK72"></div>'+
    '<div class="field"><label>Part A Effective</label><input type="date" data-field="medicareA" value="'+escHtml(d.medicareA||'')+'"></div>'+
    '<div class="field"><label>Part B Effective</label><input type="date" data-field="medicareB" value="'+escHtml(d.medicareB||'')+'"></div>'
    :'Their number and dates go on their own Medicare client. <button type="button" class="link-btn" data-own-medicare>Give them one</button>')+'</div></div>';
}
function _toggleMemberMedicare(cb){
  var row=cb.closest('.member-row-data'),box=row.querySelector('.member-medicare-fields');
  var ins=Array.prototype.slice.call(box.querySelectorAll('input'));
  if(!ins.length){box.hidden=!cb.checked;return;}
  if(!cb.checked&&(ins.some(function(i){return i.value;})||row.dataset.medicareUnreadable==='1')){
    showConfirm('Remove the Medicare details for '+_memberFullName(row)+' too?',function(){
      ins.forEach(function(i){i.value='';});box.hidden=true;markFormDirty();
    },{title:'No Medicare?',okText:'Remove the details',danger:false,onCancel:function(){cb.checked=true;}});
    return;
  }
  box.hidden=!cb.checked;
}
document.addEventListener('change',function(e){
  if(e.target&&e.target.hasAttribute&&e.target.hasAttribute('data-medicare-toggle'))_toggleMemberMedicare(e.target);
});
function addMemberRow(data){
  var uid='m'+Date.now()+Math.floor(Math.random()*1000);
  var div=document.createElement('div');div.className='member-row-data member-row-compact';
  div.style.cssText='display:grid;gap:5px;align-items:end;margin-bottom:6px;';
  div.innerHTML=
    mk('First Name','firstName',data)+mkS('MI','mi',data)+mk('Last Name','lastName',data)+
    mkSel('Relation','relation',['','Spouse','Child','Mother','Father','Other'],data)+
    mkSel('Married','married',['','Yes','No'],data)+
    mkSel('Gender','gender',['','M','F'],data)+
    mkSel('Tobacco','tobacco',['','Yes','No'],data)+
    '<div class="field"><label>Height</label><input data-field="height" value="'+escHtml(data&&data.height||'')+'" placeholder="5\'10&quot;" oninput="fmtHeight(this)"></div>'+
    '<div class="field"><label>Weight</label><input data-field="weight" value="'+escHtml(data&&data.weight||'')+'" placeholder="lbs"></div>'+
    '<div class="field"><label>DOB</label><input type="date" data-field="dob" id="'+uid+'_dob" value="'+escHtml(data&&data.dob||'')+'" onchange="calcMemberAge(this,\''+uid+'_age\')"></div>'+
    '<div class="field"><label>Age</label><input data-field="age" id="'+uid+'_age" readonly style="background:var(--surface-alt);" value="'+escHtml(data&&(ageFromDob(data.dob)!==null?ageFromDob(data.dob):data.age)||'')+'"></div>'+
    '<div class="field"><label>SSN <button type="button" class="secret-show" data-show="'+uid+'_ssn">Show</button></label><input data-field="ssn" id="'+uid+'_ssn" type="text" class="masked" autocomplete="off" spellcheck="false" placeholder="XXX-XX-XXXX" value="'+escHtml(data&&data.ssn||'')+'" oninput="formatSSN(this)" onfocus="focusReveal(this)" onblur="blurReveal(this)" maxlength="11"></div>'+
    mkSel('Insured','insured',['','Yes','No','CHIP'],data)+
    _memberMenuHtml()+_memberMedicareHtml(data);
  if(_formRecords)div.dataset.mkey='ref:new'+(++_memberRefSeq);
  document.getElementById('membersContainer').appendChild(div);
  updateMemberCount();
  _refreshCoversLabels();
  return div;
}
function mk(lbl,field,data){return '<div class="field"><label>'+lbl+'</label><input data-field="'+field+'" value="'+escHtml(data&&data[field]||'')+'"></div>';}
function mkS(lbl,field,data){return '<div class="field"><label>'+lbl+'</label><input data-field="'+field+'" value="'+escHtml(data&&data[field]||'')+'" maxlength="1"></div>';}
function mkSmall(lbl,field,data){
  var extra='';
  if(field==='height')extra=' oninput="fmtHeight(this)"';
  return '<div class="field"><label>'+lbl+'</label><input data-field="'+field+'" value="'+escHtml(data&&data[field]||'')+'"'+extra+'></div>';
}
function mkC(lbl,field,data){return '<div class="field"><label>'+lbl+'</label><input data-field="'+field+'" value="'+escHtml(data&&data[field]||'')+'"></div>';}
function mkSelC(lbl,field,opts,data){var val=data&&data[field]||'';if(val&&opts.indexOf(val)===-1)opts=opts.concat([val]);var options=opts.map(function(o){return '<option value="'+escHtml(o)+'"'+(o===val?' selected':'')+'>'+escHtml(o)+'</option>';}).join('');return '<div class="field"><label>'+lbl+'</label><select data-field="'+field+'">'+options+'</select></div>';}
function mkSel(lbl,field,opts,data){
  var val=data&&data[field]||'';
  if(val&&opts.indexOf(val)===-1)opts=opts.concat([val]);   // keep values from imports or older lists
  var options=opts.map(function(o){return '<option value="'+escHtml(o)+'"'+(o===val?' selected':'')+'>'+escHtml(o)+'</option>';}).join('');
  return '<div class="field"><label>'+lbl+'</label><select data-field="'+field+'">'+options+'</select></div>';
}
function addDoctorRow(data){
  var div=document.createElement('div');div.className='doctor-row-data';
  div.style.cssText='display:grid;grid-template-columns:2fr 1fr 30px;gap:6px;align-items:end;margin-bottom:6px;';
  div.innerHTML='<div class="field"><label>Doctor Name</label><input data-field="name" value="'+escHtml(data&&data.name||'')+'"></div>'+
    '<div class="field"><label>Specialty / Phone</label><input data-field="specialty" value="'+escHtml(data&&data.specialty||'')+'"></div>'+
    '<button type="button" class="icon-btn" onclick="confirmRemoveRow(this,\'Remove this doctor?\')" title="Remove"><svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>';
  document.getElementById('doctorsContainer').appendChild(div);
}

function _medKnown(name){var n=_rlo(name);return MED_LIST.some(function(m){return _rlo(m)===n;})||_customMeds.some(function(m){return _rlo(m)===n;});}

var MED_LIST=['Abilify','Acarbose','Accolate','Accupril','Aciphex','Actonel','Actos','Adderall','Adderall XR','Advair','Advair Diskus','Aggrenox','Aldactone','Alendronate','Albuterol','Aleve','Allopurinol','Alprazolam','Altace','Ambien','Ambien CR','Amlodipine','Amoxicillin','Amoxicillin-Clavulanate','Amphetamine','Anastrozole','Androgel','Apixaban','Aripiprazole','Aspirin','Atenolol','Atomoxetine','Atorvastatin','Ativan','Augmentin','Azithromycin','Baclofen','Basaglar','Benadryl','Benazepril','Benicar','Benzonatate','Bisoprolol','Brilinta','Breo','Budesonide','Buprenorphine','Bupropion','Buspirone','Byetta','Bydureon','Caduet','Calcitriol','Carbamazepine','Carbidopa-Levodopa','Carvedilol','Celebrex','Celexa','Cephalexin','Cetirizine','Chantix','Cialis','Ciprofloxacin','Citalopram','Clindamycin','Clobetasol','Clonazepam','Clonidine','Clopidogrel','Colchicine','Colcrys','Combivent','Concerta','Coreg','Coreg CR','Coumadin','Cozaar','Crestor','Cyclobenzaprine','Cymbalta','Dapagliflozin','Dexamethasone','Dexilant','Dextroamphetamine','Diazepam','Diclofenac','Digoxin','Diltiazem','Diphenhydramine','Donepezil','Doxazosin','Doxycycline','Dulaglutide','Duloxetine','Dupixent','Effexor','Effexor XR','Eliquis','Empagliflozin','Enalapril','Entresto','Epidiolex','Escitalopram','Esomeprazole','Estradiol','Evista','Ezetimibe','Famotidine','Farxiga','Fentanyl','Ferrous Sulfate','Fexofenadine','Finasteride','Flagyl','Flexeril','Flomax','Flovent','Fluconazole','Fluoxetine','Fluticasone','Fluticasone-Salmeterol','Folic Acid','Fosamax','Furosemide','Gabapentin','Glimepiride','Glipizide','Glucophage','Glucotrol','Glyburide','Humalog','Humulin','Humulin N','Humulin R','Hydrochlorothiazide','Hydrocodone','Hydrocodone-Acetaminophen','Hydrocortisone','Hydroxychloroquine','Hydroxyzine','Ibuprofen','Invega','Invokamet','Invokana','Ipratropium','Irbesartan','Isosorbide','Janumet','Januvia','Jardiance','Juvisync','Ketamine','Klonopin','Lamictal','Lamotrigine','Lansoprazole','Lantus','Lantus SoloStar','Latuda','Levemir','Levofloxacin','Levothyroxine','Lexapro','Linagliptin','Linzess','Liraglutide','Lisinopril','Lisinopril-HCTZ','Lithium','Lopressor','Loratadine','Lorazepam','Losartan','Lovastatin','Lozol','Lyrica','Mavyret','Medroxyprogesterone','Meloxicam','Metformin','Metformin ER','Methocarbamol','Methylphenidate','Methylprednisolone','Metoprolol','Metoprolol Succinate','Metoprolol Tartrate','Metronidazole','Mirtazapine','Monjaro','Montelukast','Morphine','Mounjaro','Mucinex','Naproxen','Neurontin','Nexium','Nifedipine','Nitrofurantoin','Nitroglycerin','Norco','Nortriptyline','Novolin','Novolog','Novolog FlexPen','Nuvaring','Olmesartan','Omeprazole','Ondansetron','Oseltamivir','Ozempic','Oxycodone','Oxycodone-Acetaminophen','Oxycontin','Pantoprazole','Paroxetine','Paxil','Penicillin','Percocet','Phenergan','Phentermine','Plavix','Potassium Chloride','Pradaxa','Pravastatin','Prednisone','Pregabalin','Premarin','Prilosec','Pristiq','Proair','Prolia','Promethazine','Propranolol','Protonix','Provigil','Prozac','Quetiapine','Ramipril','Ranexa','Ranitidine','Reclipsen','Renvela','Repaglinide','Restasis','Rexulti','Risperidone','Ritalin','Rivaroxaban','Rosiglitazone','Rosuvastatin','Rybelsus','Saxenda','Semaglutide','Senna','Seroquel','Sertraline','Simvastatin','Singulair','Sitagliptin','Skyrizi','Solifenacin','Spironolactone','Strattera','Sulfamethoxazole','Sumatriptan','Symbicort','Synthroid','Tacrolimus','Tamsulosin','Temazepam','Testosterone','Tiotropium','Tizanidine','Topamax','Topiramate','Torsemide','Toujeo','Tramadol','Tradjenta','Trazodone','Tresiba','Trulicity','Valacyclovir','Valium','Valsartan','Venlafaxine','Ventolin','Vesicare','Viberzi','Victoza','Viibryd','Vimpat','Vitamin B12','Vitamin D','Voltaren','Vraylar','Warfarin','Wegovy','Wellbutrin','Xanax','Xarelto','Xifaxan','Xolair','Zestril','Zetia','Ziprasidone','Zofran','Zoloft','Zolpidem','Zopiclone','Zyprexa','Zyrtec'];
function getAllMeds(){return MED_LIST.concat(_customMeds).sort(function(a,b){return a.toLowerCase()<b.toLowerCase()?-1:1;});}
function addMedRow(data){
  var div=document.createElement('div');div.className='med-row-data';
  div.style.cssText='display:grid;grid-template-columns:2fr 80px 1fr auto 30px;gap:6px;align-items:end;margin-bottom:6px;position:relative;';
  div.innerHTML='<div class="field autocomplete-wrap"><label>Medication Name</label><input data-field="name" placeholder="Start typing..." value="'+escHtml(data&&data.name||'')+'" oninput="medAC(this)" onblur="medBlur(this)" autocomplete="off"><div class="autocomplete-list"></div></div>'+
    '<div class="field"><label>Strength / Dose</label><input data-field="mg" value="'+escHtml(data&&data.mg||'')+'"'+(data&&data.check?' class="needs-check" title="'+escHtml('Check: '+data.check+(data.original?' (typed: '+data.original+')':''))+'"':'')+'></div>'+
    // Kept with the medication through every save: what was pasted, and what needs checking.
    '<input type="hidden" data-field="original" value="'+escHtml(data&&data.original||'')+'"><input type="hidden" data-field="check" value="'+escHtml(data&&data.check||'')+'">'+
    '<div class="field"><label>Frequency</label><input data-field="frequency" value="'+escHtml(data&&data.frequency||'')+'"></div>'+
    '<button type="button" class="icon-btn" onclick="saveMedFromRow(this)" title="Save this medication to your library"><svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg></button>'+
    '<button type="button" class="icon-btn" onclick="confirmRemoveRow(this,\'Remove this medication?\')" title="Remove"><svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>';
  document.getElementById('medsContainer').appendChild(div);
}
function saveMedFromRow(btn){
  var row=btn.closest('.med-row-data');
  var nameEl=row.querySelector('[data-field="name"]');
  var name=(nameEl&&nameEl.value||'').trim();
  if(!name){toast('Please enter a medication name first.','error');return;}
  if(_medKnown(name)){toast('"'+name+'" is already in your library','info');return;}
  return _listQuiet('medication',name).then(function(e){return e.hidden?_listSave(e,{hidden:false}):e;}).then(function(){_medSaved(btn,name);},function(e){toast(_carErr(e),'error');});
}
function _medSaved(btn,name){
  toast('"'+name+'" saved to your library','success');
  var orig=btn.innerHTML;
  btn.classList.add('copied');
  // Filled bookmark = saved state
  btn.innerHTML='<svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="1.8" fill="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>';
  setTimeout(function(){btn.classList.remove('copied');btn.innerHTML=orig;},1600);
}
function medAC(el){
  var v=el.value.toLowerCase();var list=el.parentNode.querySelector('.autocomplete-list');
  if(!v||v.length<2){list.style.display='none';return;}
  var allMeds=getAllMeds();
  var m=allMeds.filter(function(x){return x.toLowerCase().startsWith(v);}).slice(0,8);
  if(!m.length){list.style.display='none';return;}
  list.innerHTML='';m.forEach(function(med){var d=document.createElement('div');d.textContent=med;var isCustom=_customMeds.indexOf(med)!==-1;if(isCustom)d.style.cssText='color:var(--ok);font-style:italic;';d.addEventListener('mousedown',function(e){e.preventDefault();el.value=med;list.style.display='none';});list.appendChild(d);});
  list.style.display='block';
}
function medBlur(el){setTimeout(function(){var list=el.parentNode.querySelector('.autocomplete-list');if(list)list.style.display='none';},200);}
document.addEventListener('click',function(e){if(!e.target.closest('.autocomplete-wrap'))document.querySelectorAll('.autocomplete-list').forEach(function(l){l.style.display='none';});});
var EMAIL_DOMAINS=['gmail.com','yahoo.com','icloud.com','outlook.com','hotmail.com','aol.com','comcast.net','att.net','verizon.net','me.com','msn.com','live.com'];
function emailAC(el){
  var v=el.value;var list=el.parentNode.querySelector('.autocomplete-list');
  var atIdx=v.lastIndexOf('@');
  if(atIdx<0){list.style.display='none';return;}
  var local=v.substring(0,atIdx+1);var typed=v.substring(atIdx+1).toLowerCase();
  var matches=EMAIL_DOMAINS.filter(function(d){return d.startsWith(typed);}).slice(0,6);
  if(!matches.length){list.style.display='none';return;}
  list.innerHTML='';
  matches.forEach(function(d){var div=document.createElement('div');div.textContent=local+d;div.addEventListener('mousedown',function(e){e.preventDefault();el.value=local+d;list.style.display='none';});list.appendChild(div);});
  list.style.display='block';
}

function addAncilRow(data){
  var byUser=!data;
  var type=data?data.type:document.getElementById('ancilTypeSelect').value;
  if(!type){toast('Please select a plan type first.','error');return;}
  document.getElementById('ancilTypeSelect').value='';
  data=data||{};
  var wrap=document.createElement('div');wrap.className='ancil-row-wrap';
  wrap.style.cssText='padding:8px 10px;border:1px solid var(--border);border-radius:6px;background:var(--surface-alt);margin-bottom:8px;';
  var main=document.createElement('div');main.className='ancil-row-data';
  main.style.cssText='display:grid;grid-template-columns:0.7fr 1fr 1.3fr 0.7fr 1fr 1fr 30px;gap:6px;align-items:end;';
  main.innerHTML='<div class="field"><label>Type</label><input data-field="type" value="'+escHtml(type)+'" readonly style="background:var(--surface);"></div>'+
    '<div class="field"><label>Carrier</label><input data-field="carrier" value="'+escHtml(data.carrier||'')+'"></div>'+
    (type==='Part D'?'<div class="field autocomplete-wrap"><label>Plan Name</label><input data-field="planName" value="'+escHtml(data.planName||'')+'" autocomplete="off" placeholder="Type to search..." oninput="partDAC(this,event)" onchange="_showPartD(this.closest(\'.ancil-row-wrap\'))" onblur="_planBlur()"><div class="autocomplete-list" data-partd-list></div></div>'
      :'<div class="field"><label>Plan Name</label><input data-field="planName" value="'+escHtml(data.planName||'')+'"></div>')+
    '<div class="field"><label>Premium</label><input data-field="premium" placeholder="$" value="'+escHtml(data.premium||'')+'" oninput="fmtMoney(this);calcTotalMonthly()" onblur="fmtMoneyBlur(this);calcTotalMonthly()"></div>'+
    '<div class="field"><label>Pay Date</label><input type="date" data-field="payDate" value="'+escHtml(data.payDate||'')+'"></div>'+
    '<div class="field"><label>Effective</label><input type="date" data-field="effective" value="'+escHtml(data.effective||'')+'"></div>'+
    '<button type="button" class="icon-btn" onclick="confirmRemoveRow(this,ancilRemoveText(this),calcTotalMonthly)" title="Remove"><svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>';
  wrap.appendChild(main);
  if(type==='Part D'){
    var now=_renewYear(),years=[now-1,now,now+1],y=+data.planYear||(byUser?now:0);if(y&&years.indexOf(y)<0)years.push(y);
    var pd=document.createElement('div');pd.className='partd-extras';
    pd.innerHTML='<label>Plan year <select data-field="planYear"><option value=""></option>'+years.sort().map(function(n){return '<option'+(n===y?' selected':'')+'>'+n+'</option>';}).join('')+'</select></label><span class="partd-picked plan-picked"></span>';
    wrap.appendChild(pd);
  }
  // Dental-only extras: Waive Dental checkbox + previous-carrier fields
  if(type==='Dental'){
    var extras=document.createElement('div');
    extras.className='ancil-dental-extras';
    extras.style.cssText='margin-top:8px;padding-top:8px;border-top:1px dashed var(--border);';
    var waived=data.waiveDental?'checked':'';
    var prevDisp=data.waiveDental?'':'none';
    extras.innerHTML='<label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--text);cursor:pointer;">'+
      '<input type="checkbox" data-field="waiveDental" '+waived+' onchange="toggleWaiveDentalFields(this)"> Waive Dental (client has existing dental coverage)</label>'+
      '<div class="dental-prev-fields fg g2" style="gap:8px;margin-top:8px;display:'+(data.waiveDental?'grid':'none')+';">'+
        '<div class="field"><label>Previous Dental Carrier</label><input data-field="prevCarrier" value="'+escHtml(data.prevCarrier||'')+'"></div>'+
        '<div class="field"><label>Previous Member #</label><input data-field="prevMemberNum" value="'+escHtml(data.prevMemberNum||'')+'"></div>'+
      '</div>';
    wrap.appendChild(extras);
  }
  document.getElementById('ancilContainer').appendChild(wrap);
  // A plan added while records are on covers the whole household until the agent says otherwise.
  if(_formRecords){wrap.dataset.covers=JSON.stringify(_defaultCovers(wrap));_renderPlanLine(wrap);}
  calcTotalMonthly();
  if(byUser)markFormDirty();
}
function toggleWaiveDentalFields(cb){
  var extras=cb.closest('.ancil-dental-extras');if(!extras)return;
  var fields=extras.querySelector('.dental-prev-fields');if(fields)fields.style.display=cb.checked?'grid':'none';
}

function toggleSelectAll(cb){document.querySelectorAll('.row-cb').forEach(function(c){c.checked=cb.checked;});updateBulkBtn();}
function updateBulkBtn(){var n=document.querySelectorAll('.row-cb:checked').length;var btn=document.getElementById('bulkDeleteBtn');btn.style.display=n>0?'inline-block':'none';btn.textContent='Delete Selected ('+n+')';}
function bulkDelete(){
  var ids=Array.from(document.querySelectorAll('.row-cb:checked')).map(function(cb){return cb.dataset.id;});
  if(!ids.length)return;
  // Names and versions as they were when Delete was clicked: a list refresh while the dialog is open must
  // not hand over a newer version, or a record someone just changed would be deleted anyway.
  var names={},versions={};ids.forEach(function(id){var c=clients.find(function(x){return String(x._id)===String(id);});names[id]=_auditName(c);versions[id]=c&&c.f_rowVersion;});
  showConfirm('Delete '+ids.length+' client'+(ids.length===1?'':'s')+'?'+(_serverRecords?'\n\nIf they just left, change their status instead. Delete is for duplicates and mistakes.\n\nYou can restore them later: open the three dots and pick Deleted clients.':' This cannot be undone.'),function(){
    Promise.allSettled(ids.map(function(id){return deleteClientAPI(id,versions[id]);})).then(function(results){
      var done=0,failed=0;
      results.forEach(function(r,i){
        if(r.status==='fulfilled'){done++;addAuditEntry(names[ids[i]],'CLIENT RECORD DELETED by '+currentUserEmail()+' (bulk action)',ids[i]);}
        else failed++;
      });
      if(done)logActivity('delete',done+' client records deleted in one bulk action by '+currentUserEmail());
      loadClients();
      var b=document.getElementById('bulkDeleteBtn');if(b)b.style.display='none';
      var why=results.filter(function(r){return r.status==='rejected';}).map(function(r){return r.reason&&r.reason.status===409?'changed by someone else':'error';});
      var reason=why.indexOf('changed by someone else')>=0?' Some were changed by someone else since the list loaded — check them first.':'';
      if(failed)toast('Deleted '+done+' of '+ids.length+'. '+failed+' could NOT be deleted — they are still in the list.'+reason,'error',15000);
      else toast('Deleted '+done+' client'+(done===1?'':'s')+'.','success');
    });
  },{title:'Delete Clients',okText:'Delete '+ids.length});
}

// ── Reports (Phase 4, slice 4) ──────────────────────────────────────────────────────────────────
// One spec drives the screen, the export and saved reports. Plan filters must all hold for the SAME plan.
var REPORT_TEMPLATES=[['all','All clients'],['active','Active clients'],['pending','Pending applications'],['renewals','Still to renew'],
  ['turn65','Turning 65 this year'],['turn26','Turning 26 this year'],['aca','ACA book of business'],['medicare','Medicare book of business'],['missing','Missing contact or active plan']];
var REPORT_COLUMNS=[
  ['name','Name'],['dob','DOB'],['phone','Phone'],['email','Email'],['planType','Plan type'],['planName','Plan name'],['carrier','Carrier'],
  ['ancillary','Other plans'],['premium','Premium'],['subsidy','Subsidy'],['agent','Agent'],['status','Status'],['planYear','Plan year'],
  ['effective','Effective date'],['city','City'],['state','State'],['county','County'],['zip','ZIP'],['language','Preferred language'],
  ['leadSource','Lead source'],['referredBy','Referred by'],['application','Application'],['milestones','Age milestones'],['matching','Matching plans'],['sourceId','AgencyBloc ID']];
var REPORT_DEFAULT_COLUMNS=['name','phone','planType','carrier','agent','status','planYear'];
var _PLAN_FILTERS=['planType','carrier','planName','policyStatus','from','to'];

// One rule for comparing names everywhere (reports, carrier counts): trimmed, inner spaces collapsed, any case.
function _rlo(v){return String(v==null?'':v).trim().replace(/\s+/g,' ').toLowerCase();}
// Plans as the server sends them; a client the server sent none for falls back to its single health plan.
function reportPlans(c){
  // Every client is on plan records once the server has them; the old fields only matter on an older server.
  if(Array.isArray(c.plans))return c.plans;
  if(!c.f_planName&&!c.f_planCarrier&&!c.f_planType)return [];
  return [{line:'Health',carrier:c.f_planCarrier||'',plan_name:c.f_planName||'',coverage_type:c.f_planType||'',plan_type:c.f_type||'',
    premium:moneyNum(c.f_premium)||null,subsidy:moneyNum(c.f_subsidy)||null,effective_date:_isoDay(c.f_healthEffective),removed_at:'',covered:['Applicant']}];
}
function _isoDay(v){var p=dobParts(v);return p?p.y+'-'+String(p.m).padStart(2,'0')+'-'+String(p.d).padStart(2,'0'):'';}
function _currentHealth(c){return reportPlans(c).filter(function(p){return !p.removed_at&&p.line==='Health';})[0]||null;}
function _reportPeople(c){
  return [{name:((c.f_firstName||'')+' '+(c.f_lastName||'')).trim(),rel:'Applicant',dob:c.f_dob,own:!!c.ownClientId}].concat((c.household||[]).map(function(m){
    return {name:((m.first_name||'')+' '+(m.last_name||'')).trim()||'A household member',rel:m.relation||'Household member',dob:m.dob,own:!!m.own_client_id};
  }));
}
function _milestones(c,today){
  var yr=+String(today).slice(0,4),out=[];
  _reportPeople(c).forEach(function(p){
    if(p.own)return;   // counted on their own client
    var d=dobParts(p.dob);if(!d)return;
    [26,65].forEach(function(n){if(yr-d.y===n)out.push({age:n,text:p.name+' ('+p.rel+') turns '+n+' on '+_rvDate(yr+'-'+String(d.m).padStart(2,'0')+'-'+String(d.d).padStart(2,'0'))});});
  });
  return out;
}
function _planMatches(p,f){
  if(f.policyStatus==='Current'&&p.removed_at)return false;
  if(f.policyStatus==='Removed'&&!p.removed_at)return false;
  // A removed date only exists on past plans, so filtering by it looks at them.
  if(!f.policyStatus&&f.scope!=='history'&&p.removed_at&&!(f.dateType==='end'&&(f.from||f.to)))return false;
  if(f.planType){var t=_rlo(f.planType);if([p.coverage_type,p.line,p.plan_type].map(_rlo).indexOf(t)<0)return false;}
  if(f.carrier&&_rlo(p.carrier)!==_rlo(f.carrier))return false;
  if(f.planName&&_rlo(p.plan_name).indexOf(_rlo(f.planName))<0)return false;
  if(f.from||f.to){
    var d=f.dateType==='end'?p.removed_at:p.effective_date;
    if(!d)return false;
    if(f.from&&d<f.from)return false;
    if(f.to&&d>f.to)return false;
  }
  return true;
}
function _templateOk(t,c,today){
  var st=clientStatus(c),h=_currentHealth(c),ct=h?_rlo(h.coverage_type):'';
  switch(t){
    case 'active':return st==='Active';
    case 'pending':return st==='Pending';
    case 'renewals':return _renewState(c,today)==='todo';
    case 'turn65':return _milestones(c,today).some(function(m){return m.age===65;});
    case 'turn26':return _milestones(c,today).some(function(m){return m.age===26;});
    case 'aca':return st==='Active'&&ct==='aca/marketplace';
    case 'medicare':return st==='Active'&&ct==='medicare';
    case 'missing':return (st==='Active'||st==='Pending')&&(!(c.f_phone||c.f_email)||(st==='Active'&&!h));
    default:return true;
  }
}
function _ageOk(c,f,today){
  if(f.minAge===''&&f.maxAge==='')return true;
  var t=new Date(today+'T12:00:00');
  return _reportPeople(c).some(function(p){
    var a=ageFromDob(p.dob,t);if(a==null)return false;
    return (f.minAge===''||a>=+f.minAge)&&(f.maxAge===''||a<=+f.maxAge);
  });
}
function _appFilterOk(c,want){
  if(want==='none')return !c.f_appState;
  if(want==='nopdf')return true;   // an old saved report; the choice is gone and shows as Any
  return c.f_appState===want;
}
function reportSpecDefaults(){
  return {template:'all',agent:'',planType:'',carrier:'',state:'',name:'',planName:'',policyStatus:'',scope:'current',dateType:'effective',
    from:'',to:'',language:'',county:'',zip:'',minAge:'',maxAge:'',renewed:'',leadSource:'',referrer:'',application:'',columns:REPORT_DEFAULT_COLUMNS.slice()};
}
function runReportSpec(spec,today){
  var f=Object.assign(reportSpecDefaults(),spec||{});
  today=today||fmtToday();
  // Reports saved before plan years: the old Renewed answers and column.
  if(f.renewed==='Not Renewed')f.renewed='todo';else if(f.renewed!=='todo'&&f.renewed!=='done')f.renewed='';
  if(f.columns)f.columns=f.columns.map(function(k){return k==='renewal'?'planYear':k;});
  var planFilter=_PLAN_FILTERS.some(function(k){return f[k]!==''&&f[k]!=null;})&&f.policyStatus!=='None';
  var rows=[];
  (clients||[]).forEach(function(c){
    if(!_templateOk(f.template,c,today))return;
    if(f.agent==='-'?!!_rlo(c.f_agent):(f.agent&&_rlo(c.f_agent)!==_rlo(f.agent)))return;
    if(f.state&&_rlo(c.f_resSt)!==_rlo(f.state))return;
    if(f.name&&!_reportPeople(c).some(function(p){return _rlo(p.name).indexOf(_rlo(f.name))>=0;}))return;
    if(f.language==='-'?!!_rlo(c.f_language):(f.language&&_rlo(c.f_language)!==_rlo(f.language)))return;
    if(f.county&&_rlo(c.f_resCounty).indexOf(_rlo(f.county))<0)return;
    if(f.zip&&String(c.f_resZip||'').replace(/\D/g,'').indexOf(String(f.zip).replace(/\D/g,''))!==0)return;
    if(f.renewed&&_renewState(c,today)!==f.renewed)return;
    if(f.leadSource&&_rlo(canonicalLeadSource(/^referral\s*:/i.test(c.f_leadSource||'')?'Referral':c.f_leadSource))!==_rlo(f.leadSource))return;
    if(f.referrer&&(_rlo(c.f_leadSource)+' '+_rlo(_referredByOf(c.f_leadSource))).indexOf(_rlo(f.referrer))<0)return;
    if(!_ageOk(c,f,today))return;
    if(f.application&&!_appFilterOk(c,f.application))return;
    var plans=reportPlans(c),matching=[];
    if(f.policyStatus==='None'){if(plans.length)return;}
    else if(planFilter){matching=plans.filter(function(p){return _planMatches(p,f);});if(!matching.length)return;}
    else if(f.scope==='history')matching=plans;
    rows.push({client:c,matching:matching,byPlan:!!planFilter,milestones:_milestones(c,today)});
  });
  var cols=f.columns&&f.columns.length?f.columns.slice():REPORT_DEFAULT_COLUMNS.slice();
  if((f.template==='turn26'||f.template==='turn65')&&cols.indexOf('milestones')<0)cols.push('milestones');
  if((planFilter||f.scope==='history')&&cols.indexOf('matching')<0)cols.push('matching');
  return {spec:f,rows:rows,columns:cols};
}
function _planText(p){
  var bits=[p.line!=='Health'?p.line:'',p.carrier,p.plan_name,p.coverage_type&&p.line==='Health'?p.coverage_type:''].filter(Boolean).join(' · ');
  var when=p.removed_at?'removed '+_rvDate(p.removed_at):(p.effective_date?'from '+_rvDate(p.effective_date):'');
  return bits+(when?' ('+when+')':'');
}
function reportCell(key,r){
  // Filtered by plan: the plan columns describe the plan that matched (a dental plan's carrier and premium),
  // not the health plan beside it.
  var c=r.client,h=r.byPlan&&r.matching&&r.matching.length?r.matching[0]:_currentHealth(c);
  // Several plans matched: each one's value, in the same order in every column.
  if(r.byPlan&&r.matching&&r.matching.length>1&&['planType','planName','carrier','premium','subsidy','effective','planYear'].indexOf(key)>=0){
    var each=r.matching.map(function(p){return reportCell(key,{client:c,byPlan:true,matching:[p],milestones:r.milestones});});
    return each.some(Boolean)?each.map(function(v){return v||'\u2014';}).join('; '):'';
  }
  switch(key){
    case 'name':return ((c.f_firstName||'')+' '+(c.f_lastName||'')).trim();
    case 'dob':return c.f_dob?_rvDate(_isoDay(c.f_dob)||c.f_dob):'';
    case 'phone':return c.f_phone||'';
    case 'email':return c.f_email||'';
    case 'planType':return h?(h.coverage_type||(r.byPlan&&h.line!=='Health'?h.line:'')||''):'';
    case 'planName':return h?(h.plan_name||''):'';
    case 'carrier':return h?(h.carrier||''):'';
    case 'ancillary':return reportPlans(c).filter(function(p){return !p.removed_at&&p.line!=='Health';}).map(function(p){return p.line+(p.carrier?': '+p.carrier:'');}).join('; ');
    case 'premium':return h&&h.premium!=null?moneyShow(h.premium):'';
    case 'subsidy':return h&&h.subsidy!=null?moneyShow(h.subsidy):'';
    case 'agent':return c.f_agent||'';
    case 'status':return clientStatus(c);
    case 'application':return (APP_STATES[c.f_appState]||'')+(c.f_appState&&c.f_appPdfAt?' (PDF attached)':'');
    case 'planYear':return h&&h.plan_year?String(h.plan_year):'';
    case 'effective':return h&&h.effective_date?_rvDate(h.effective_date):'';
    case 'city':return c.f_resCity||'';
    case 'state':return c.f_resSt||'';
    case 'county':return c.f_resCounty||'';
    case 'zip':return c.f_resZip||'';
    case 'language':return c.f_language||'';
    case 'leadSource':return /^referral\s*:/i.test(c.f_leadSource||'')?'Referral':(c.f_leadSource||'');
    case 'referredBy':return _referredByOf(c.f_leadSource);
    case 'milestones':return r.milestones.map(function(m){return m.text;}).join('; ');
    case 'matching':return r.matching.map(_planText).join('; ');
    case 'sourceId':return c.f_sourceId||'';
  }
  return '';
}
function _colLabel(k){var x=REPORT_COLUMNS.filter(function(c){return c[0]===k;})[0];return x?x[1]:k;}

// ── The page ──
var _reportSpec=null,_reportLast=null,_savedReports=[];
var _REPORT_FIELDS=['template','agent','planType','carrier','state','name','planName','policyStatus','scope','dateType','from','to','language','county','zip','minAge','maxAge','renewed','leadSource','referrer','application'];
function _reportOptions(list,blank,sel){
  return (blank!=null?'<option value="">'+escHtml(blank)+'</option>':'')+list.map(function(o){
    var v=Array.isArray(o)?o[0]:o,l=Array.isArray(o)?o[1]:o;
    return '<option value="'+escHtml(v)+'"'+(String(v)===String(sel)?' selected':'')+'>'+escHtml(l)+'</option>';
  }).join('');
}
function _uniqSorted(a){var s={};a.forEach(function(v){v=String(v||'').trim();if(v)s[v.toLowerCase()]=s[v.toLowerCase()]||v;});return Object.keys(s).map(function(k){return s[k];}).sort(function(x,y){return x.localeCompare(y);});}
function _reportChoices(){
  var plans=[];(clients||[]).forEach(function(c){plans=plans.concat(reportPlans(c));});
  return {
    agents:_filterNames('agent'),leadSources:_filterNames('leadSource'),
    planTypes:_uniqSorted((_settingsPlanTypes||[]).concat(plans.map(function(p){return p.coverage_type;}),plans.filter(function(p){return p.line!=='Health';}).map(function(p){return p.line;}))),
    carriers:_uniqSorted(((typeof carriers!=='undefined'&&carriers)||[]).map(function(x){return x&&(x.name||x);}).concat(plans.map(function(p){return p.carrier;}))),
    states:_uniqSorted((clients||[]).map(function(c){return c.f_resSt;})),
    languages:_uniqSorted((clients||[]).map(function(c){return c.f_language;}))
  };
}
function renderReportCards(){
  var host=document.getElementById('reportFilters');if(!host)return;
  var f=_reportSpec||(_reportSpec=reportSpecDefaults());
  var ch=_reportChoices();
  var sel=function(id,label,opts){return '<label class="rp-f"><span>'+label+'</span><select data-rp="'+id+'">'+opts+'</select></label>';};
  var inp=function(id,label,type){return '<label class="rp-f"><span>'+label+'</span><input data-rp="'+id+'" type="'+(type||'text')+'" value="'+escHtml(f[id]||'')+'"></label>';};
  var top=function(id,label,opts){return '<select data-rp="'+id+'" aria-label="'+label+'">'+opts+'</select>';};
  var group=function(name,fields){return '<h4>'+name+'</h4><div class="filter-grid">'+fields.join('')+'</div>';};
  var was=document.getElementById('reportFilterPanel'),open=!!was&&!was.hidden;
  host.innerHTML=
    '<div class="search-bar"><input data-rp="name" class="rp-name" value="'+escHtml(f.name||'')+'" placeholder="Search client or household member" aria-label="Client or household member">'+
      top('template','Report',_reportOptions(REPORT_TEMPLATES,null,f.template))+
      top('agent','Agent',_reportOptions(ch.agents.concat([['-','Not assigned']]),'All agents',f.agent))+
      '<div class="filter-wrap"><button type="button" class="btn filter-btn" id="reportFilterBtn" aria-expanded="'+open+'" aria-controls="reportFilterPanel" onclick="toggleFilterPanel(\'reportFilterPanel\')">Filters</button>'+
      '<div id="reportFilterPanel" class="filter-panel wide" role="group" aria-label="Filters"'+(open?'':' hidden')+'><div class="filter-body">'+
      group('Plan',[
        sel('planType','Plan type',_reportOptions(ch.planTypes,'Any',f.planType)),
        sel('carrier','Carrier',_reportOptions(ch.carriers,'Any',f.carrier)),
        inp('planName','Plan name contains'),
        sel('renewed','Plan year',_reportOptions(_renewChoices(),'Any',f.renewed)),
        sel('policyStatus','Plan status',_reportOptions([['Current','Current'],['Removed','Removed (past plans)'],['None','No plan recorded']],'Any',f.policyStatus)),
        sel('scope','Which plans',_reportOptions([['current','Current plans'],['history','Include past plans']],null,f.scope))])+
      group('Dates',[
        sel('dateType','Date',_reportOptions([['effective','Effective date'],['end','Removed date']],null,f.dateType)),
        inp('from','From','date'),inp('to','To','date')])+
      group('Client',[
        sel('state','State',_reportOptions(ch.states,'Any',f.state)),
        inp('county','County contains'),inp('zip','ZIP starts with'),
        sel('language','Preferred language',_reportOptions([['-','Not specified']].concat(ch.languages),'Any',f.language)),
        inp('minAge','Any member aged from','number'),inp('maxAge','Aged up to','number')])+
      group('Lead and application',[
        sel('leadSource','Lead source',_reportOptions(ch.leadSources,'Any',f.leadSource)),
        inp('referrer','Referrer contains'),
        _appTrackSupported?sel('application','Application',_reportOptions([['needs_completion','Needs completion'],['complete','Complete'],['none','Not tracked']],'Any',f.application)):''])+
      '</div><div class="filter-foot"><button type="button" class="btn" onclick="clearReport()">Clear all</button><button type="button" class="btn btn-blue" onclick="closeFilterPanels()">Done</button></div></div></div>'+
    '</div><div id="reportChips" class="filter-chips" hidden></div>';
  _renderSavedReportsBar();
  runReportScreen();
  _placePanel(document.getElementById('reportFilterPanel'));
}
// The panel's filters and how each one reads on its tag.
var _RP_CHIPS=[['planType','Plan type: '],['carrier','Carrier: '],['planName','Plan name: '],['renewed',''],['policyStatus','Plan status: '],['scope',''],['from','from '],['to','to '],
  ['state','State: '],['county','County: '],['zip','ZIP: '],['language','Language: '],['minAge','Aged from '],['maxAge','Aged up to '],['leadSource','Lead source: '],['referrer','Referrer: '],['application','Application: ']];
function _markReportFilters(){
  var f=_reportSpec,dflt=reportSpecDefaults(),day=f.dateType==='end'?'Removed ':'Effective ';
  var chips=_RP_CHIPS.filter(function(c){return f[c[0]]&&f[c[0]]!==dflt[c[0]];}).map(function(c){
    var k=c[0],el=document.querySelector('#reportFilters select[data-rp="'+k+'"]');
    return [k,k==='from'||k==='to'?day+c[1]+_rvDate(f[k]):c[1]+(el&&el.selectedIndex>=0?_pickedText(el):f[k])];
  });
  showFilterChips('reportFilterBtn','reportChips',chips,f.template!==dflt.template||!!f.agent||!!f.name,'clearReport');
}
function clearReportFilter(k){_reportSpec[k]=reportSpecDefaults()[k];renderReportCards();}
function runReportScreen(){
  if(!document.getElementById('reportTableBody'))return;
  if(!_reportSpec)_reportSpec=reportSpecDefaults();
  var res=runReportSpec(_reportSpec);
  _reportLast=res;
  _markReportFilters();
  var all=clients||[];
  var tiles=[['Total',all.length],['Active',all.filter(function(c){return clientStatus(c)==='Active';}).length],['Pending',all.filter(function(c){return clientStatus(c)==='Pending';}).length]];
  var tEl=document.getElementById('reportTiles');
  if(tEl)tEl.innerHTML=tiles.map(function(t){return '<div class="report-card"><div class="num">'+t[1]+'</div><div class="lbl">'+t[0]+'</div></div>';}).join('');
  document.getElementById('reportTitle').textContent='Results · '+res.rows.length+' household'+(res.rows.length===1?'':'s');
  document.getElementById('reportTableHead').innerHTML='<tr>'+res.columns.map(function(k){return '<th>'+escHtml(_colLabel(k))+'</th>';}).join('')+'</tr>';
  document.getElementById('reportTableBody').innerHTML=res.rows.map(function(r){
    return '<tr>'+res.columns.map(function(k){
      var v=escHtml(reportCell(k,r));
      return '<td>'+(k==='name'?'<a href="#" data-rp-open="'+escHtml(r.client._id)+'">'+(v||'Unnamed')+'</a>':v)+'</td>';
    }).join('')+'</tr>';
  }).join('')||'<tr><td colspan="'+res.columns.length+'" class="rp-none">No clients match these filters.</td></tr>';
  var cm=document.getElementById('reportColMenu');
  if(cm)cm.innerHTML=REPORT_COLUMNS.map(function(c){return '<label><input type="checkbox" data-rp-col="'+c[0]+'"'+(_reportSpec.columns.indexOf(c[0])>=0?' checked':'')+'> '+escHtml(c[1])+'</label>';}).join('');
}
function setReportFilter(k,v){
  if(!_reportSpec)_reportSpec=reportSpecDefaults();
  _reportSpec[k]=v;runReportScreen();
}
function setReportColumn(k,on){
  var cols=_reportSpec.columns.filter(function(x){return x!==k;});
  if(on)cols.push(k);
  // Keep the listed order.
  _reportSpec.columns=REPORT_COLUMNS.map(function(c){return c[0];}).filter(function(x){return cols.indexOf(x)>=0;});
  if(!_reportSpec.columns.length)_reportSpec.columns=['name'];
  runReportScreen();
}
function clearReport(){_reportSpec=reportSpecDefaults();renderReportCards();}
// For other pages (e.g. a carrier's "View policies"): open Reports with these filters.
function openReport(filters){
  _reportSpec=Object.assign(reportSpecDefaults(),filters||{});
  showView('reports');
}
document.addEventListener('change',function(e){
  var t=e.target;if(!t||!t.getAttribute)return;
  if(t.hasAttribute('data-rp'))setReportFilter(t.getAttribute('data-rp'),t.value);
  else if(t.hasAttribute('data-rp-col'))setReportColumn(t.getAttribute('data-rp-col'),t.checked);
});
document.addEventListener('input',function(e){
  var t=e.target;if(!t||!t.getAttribute||!t.hasAttribute('data-rp')||t.tagName==='SELECT')return;
  setReportFilter(t.getAttribute('data-rp'),t.value);
});
document.addEventListener('click',function(e){
  var a=e.target&&e.target.closest&&e.target.closest('[data-rp-open]');
  if(a){e.preventDefault();editClient(a.getAttribute('data-rp-open'));}
});
// Typed filters can be a client's or referrer's name: the log says which were used, not what was typed.
var _REPORT_TEXT_FILTERS=['name','planName','county','zip','referrer'];
function _reportSummary(f){
  return _REPORT_FIELDS.filter(function(k){return f[k]&&!(k==='template'&&f[k]==='all')&&!(k==='scope'&&f[k]==='current')&&!(k==='dateType'&&f[k]==='effective');})
    .map(function(k){return _REPORT_TEXT_FILTERS.indexOf(k)>=0?k+' (typed)':k+'='+f[k];}).join(', ')||'no filters';
}
// Exactly the rows and columns on screen. The audit row says what was exported, never who was in it.
function exportReportExcel(){
  var res=_reportLast||runReportSpec(_reportSpec);
  if(!res.rows.length){toast('There is nothing to export.','info');return;}
  var rows=[res.columns.map(_colLabel)].concat(res.rows.map(function(r){return res.columns.map(function(k){return reportCell(k,r);});}));
  return _logThen('export','report export: '+res.rows.length+' households, '+res.columns.length+' columns ('+_reportSummary(res.spec)+') downloaded by '+currentUserEmail(),
    function(){dlXLSX(rows,'report-'+fmtToday()+'.xlsx');});
}

// ── Saved reports (shared, on the server) ──
function loadSavedReports(){
  if(!_apiToken)return Promise.resolve();
  return fetch(API_BASE+'/health-clients-reports',{headers:apiHeaders()}).then(_apiOk).then(function(r){return r.json();})
    .then(function(rows){_savedReports=Array.isArray(rows)?rows:[];_setSavedReportsAvailable(true);_renderSavedReportsBar();})
    .catch(function(e){
      // An older server has no saved reports yet: turn the controls off rather than show an error.
      if(e&&e.status===404){_setSavedReportsAvailable(false);return;}
      toast('Could not load saved reports: '+((e&&e.message)||e),'error',8000);
    });
}
function _setSavedReportsAvailable(on){
  document.querySelectorAll('[data-saved-ctl]').forEach(function(el){el.disabled=!on;el.title=on?'':'Saved reports arrive with the next server update.';});
}
function _renderSavedReportsBar(){
  var s=document.getElementById('savedReportSelect');if(!s)return;
  var cur=s.value;
  s.innerHTML='<option value="">Saved reports…</option>'+_savedReports.map(function(r){return '<option value="'+escHtml(r.report_id)+'">'+escHtml(r.name)+'</option>';}).join('');
  if(cur&&_savedReports.some(function(r){return String(r.report_id)===cur;}))s.value=cur;
}
function loadSavedReport(){
  var id=(document.getElementById('savedReportSelect')||{}).value;
  var r=_savedReports.filter(function(x){return String(x.report_id)===String(id);})[0];
  if(!r){toast('Pick a saved report first.','info');return;}
  var spec=reportSpecDefaults();
  _REPORT_FIELDS.concat(['columns']).forEach(function(k){if(r.spec&&r.spec[k]!==undefined)spec[k]=r.spec[k];});
  if(!Array.isArray(spec.columns)||!spec.columns.length)spec.columns=REPORT_DEFAULT_COLUMNS.slice();
  _reportSpec=spec;renderReportCards();
}
function deleteSavedReport(){
  var id=(document.getElementById('savedReportSelect')||{}).value;
  var r=_savedReports.filter(function(x){return String(x.report_id)===String(id);})[0];
  if(!r){toast('Pick a saved report first.','info');return;}
  showConfirm('Delete the saved report "'+r.name+'" for everyone?',function(){
    fetch(API_BASE+'/health-clients-reports/'+encodeURIComponent(r.report_id),{method:'DELETE',headers:apiHeaders()}).then(_apiOk)
      .then(function(){_savedReports=_savedReports.filter(function(x){return x!==r;});_renderSavedReportsBar();toast('Saved report deleted.','success');})
      .catch(function(e){toast('Could not delete it: '+((e&&e.message)||e),'error',8000);});
  },{title:'Delete saved report',okText:'Delete'});
}
function saveCurrentReport(){
  var name=(prompt('Name this report (everyone in the office will see it):')||'').trim();
  if(!name)return;
  var spec={};_REPORT_FIELDS.concat(['columns']).forEach(function(k){spec[k]=_reportSpec[k];});
  var send=function(replace){
    return fetch(API_BASE+'/health-clients-reports',{method:'POST',headers:apiHeaders(),body:JSON.stringify({name:name,spec:spec,replace:replace})})
      .then(function(r){
        if(r.status===409&&!replace){
          showConfirm('A saved report is already called "'+name+'". Replace it?',function(){send(true);},{title:'Replace saved report',okText:'Replace'});
          return null;
        }
        return Promise.resolve(r).then(_apiOk).then(function(){toast('Report saved.','success');return loadSavedReports();});
      })
      .catch(function(e){toast('Could not save the report: '+((e&&e.message)||e),'error',8000);});
  };
  return send(false);
}
// The whole list, whatever is typed in the search box: says so, with the count, before anything is made.
function askExportAll(){
  var n=clients.length;
  if(!n){toast('There are no clients to export.','info');return;}
  showConfirm('Export all '+n+' client'+(n===1?'':'s')+' to Excel? The search box and filters on this page are not applied. For a filtered list, use Advanced Search or Reports.',
    exportExcel,{title:'Export all clients',danger:false,okText:'Export all '+n});
}
function exportExcel(){
  // §164.528: a bulk export of client records is a disclosure and must leave an audit record.
  var rows=[['First Name','Last Name','DOB','Phone','Email','Plan Type','Plan Name','Premium','Subsidy','Agent','Lead Source','Plan Year']];
  clients.forEach(function(c){rows.push([c.f_firstName||'',c.f_lastName||'',c.f_dob||'',c.f_phone||'',c.f_email||'',c.f_planType||'',c.f_planName||'',c.f_premium||'',c.f_subsidy||'',c.f_agent||'',c.f_leadSource||'',c.f_planYear||'']);});
  return _logThen('export','client list export downloaded by '+currentUserEmail(),function(){dlXLSX(rows,'clients.xlsx');});
}
function dlXLSX(rows,filename){
  var ws=XLSX.utils.aoa_to_sheet(rows);
  var wb=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb,ws,'Data');
  XLSX.writeFile(wb,filename);
}

var CRM_IMPORT_FIELDS=[
  {key:'f_firstName',label:'First Name'},{key:'f_lastName',label:'Last Name'},
  {key:'f_dob',label:'Date of Birth',date:true},{key:'f_gender',label:'Gender'},
  // Maps to the full, encrypted ssn column.
  {key:'f_ssn',label:'SSN',check:'ssn'},
  {key:'f_phone',label:'Phone'},{key:'f_email',label:'Email'},{key:'f_resAddress',label:'Address'},
  {key:'f_resCity',label:'City'},{key:'f_resSt',label:'State'},{key:'f_resZip',label:'Zip'},
  {key:'f_planName',label:'Plan Name'},{key:'f_planCarrier',label:'Carrier'},{key:'f_planType',label:'Plan Type'},{key:'f_premium',label:'Premium'},
  {key:'f_subsidy',label:'Subsidy'},{key:'f_agent',label:'Agent'},{key:'f_leadSource',label:'Lead Source'},
  {key:'f_healthEffective',label:'Health Effective',date:true},{key:'f_planYear',label:'Plan Year'},{key:'f_totalMonthly',label:'Total Monthly'},
  {key:'f_medicareNum',label:'Medicare #'},{key:'f_medicaid',label:'Medicaid #'},{key:'f_notes',label:'Notes'}
];
// The full application, as tools/applications_to_spreadsheet.py writes it. Matched by exact column name
// only, and only in a file with its "Application file" column.
var _FULL_APP_MARK='Application file';
var _FULL_APP_ANCIL=['Dental','Vision','Combo','Accident','Critical Illness'];
var CRM_FULL_APP_FIELDS=(function(){
  var L=[];
  var add=function(key,label,o){L.push(Object.assign({key:key,label:label},o||{}));};
  [['f_mi','Middle Initial'],['f_marital','Married'],['f_tobacco','Tobacco'],['f_height','Height'],['f_weight','Weight'],['f_insured','Insured'],
   ['f_altPhone','Alt Phone'],['f_email2','Email 2'],['f_resCounty','County'],['f_billAddress','Second Address'],['f_billCity','Second City'],
   ['f_billSt','Second State'],['f_billZip','Second Zip'],['f_billCounty','Second County'],['f_addressPurpose','Second Address Is For'],
   ['f_type','Network'],['f_level','Level'],['f_deductible','Deductible'],['f_comoop','Max Out of Pocket'],['f_totalPremium','Total Premium'],
   ['f_appFee','App Fee'],['f_totalFirstMonth','Total First Month'],['f_medicareA','Medicare Part A'],['f_medicareB','Medicare Part B'],
   ['f_primaryEmployer','Primary Employer'],['f_primaryIncome','Primary Income'],['f_spouseEmployer','Spouse Employer'],['f_spouseIncome','Spouse Income'],
   ['f_otherIncome1','Other Income 1'],['f_otherIncomeAmt1','Other Income 1 Amount'],['f_otherIncome2','Other Income 2'],['f_otherIncomeAmt2','Other Income 2 Amount'],
   ['f_otherIncome3','Other Income 3'],['f_otherIncomeAmt3','Other Income 3 Amount'],['f_totalIncome','Total Income'],
   ['f_bankName','Bank Name'],['f_accountType','Account Type'],['f_accountName','Name on Account'],['f_cardType','Card Type'],
   ['f_submittedBy','Submitted By'],['f_mothersMaiden',"Mother's Maiden Name"]].forEach(function(x){add(x[0],x[1]);});
  add('f_routing','Routing Number',{check:'routing'});add('f_account','Account Number',{check:'account_num'});
  add('f_cardNumber','Card Number',{check:'card_number'});add('f_cardExp','Card Expiration',{check:'card_exp'});
  add('f_waiveDental','Waive Dental',{yes:true});
  [['f_healthPayDate','Health Pay Date'],['f_date','Application Date'],['f_ancilPayDate','Ancillary Pay Date'],['f_ancilEffective','Ancillary Effective'],
   ['f_dentalPayDate','Dental Pay Date'],['f_dentalEffective','Dental Effective']].forEach(function(x){add(x[0],x[1],{date:true});});
  _FULL_APP_ANCIL.forEach(function(t){add('a_'+t+'_planName',t+' Plan',{ancil:t,prop:'planName'});add('a_'+t+'_premium',t+' Premium',{ancil:t,prop:'premium'});});
  for(var n=2;n<=8;n++)[['firstName','First Name'],['mi','Middle Initial'],['lastName','Last Name'],['relation','Relation'],['gender','Gender'],
    ['dob','Date of Birth',{date:true}],['ssn','SSN',{check:'ssn'}],['married','Married'],['tobacco','Tobacco'],['height','Height'],
    ['weight','Weight'],['insured','Insured']].forEach(function(x){add('p'+n+'_'+x[0],'Person '+n+' '+x[1],Object.assign({person:n,prop:x[0]},x[2]||{}));});
  for(var d=1;d<=6;d++)add('d'+d,'Doctor '+d,{doctor:d});
  for(var m=1;m<=8;m++){add('m'+m+'_name','Medication '+m,{med:m,prop:'name'});add('m'+m+'_mg','Medication '+m+' Mg',{med:m,prop:'mg'});
    add('m'+m+'_frequency','Medication '+m+' Frequency',{med:m,prop:'frequency'});}
  return L;
})();
// {fieldKey: column} for the full-application columns in this file; {} for any other file.
function _fullAppMapping(headers){
  var m={};
  if((headers||[]).indexOf(_FULL_APP_MARK)<0)return m;
  m._app=_FULL_APP_MARK;
  CRM_FULL_APP_FIELDS.forEach(function(f){if(headers.indexOf(f.label)>=0)m[f.key]=f.label;});
  return m;
}
// Split a CSV into headers + row objects. Handles quoted commas, "" escapes, newlines inside quotes,
// CRLF and Excel's BOM; a plain split(',') shifts every column after a quoted comma.
// Returns {headers, rows, problems}. Each row keeps its file line (_line). A file with problems must
// not be imported: one stray quote can otherwise shift or merge every row after it.
function parseCSV(text){
  text=String(text==null?'':text);
  var recs=[],row=[],field='',inQuotes=false,quoted=false,line=1,recLine=1,quoteLine=0,problems=[];
  var endField=function(){row.push(quoted?field:field.trim());field='';quoted=false;};
  var endRow=function(){endField();recs.push({cells:row,line:recLine});row=[];};
  for(var i=0;i<text.length;i++){
    var ch=text.charAt(i);
    if(inQuotes){
      if(ch==='\n')line++;
      if(ch!=='"'){field+=ch;continue;}          // \r and \n inside quotes are DATA, not structure
      if(text.charAt(i+1)==='"'){field+='"';i++;} // "" is a literal quote
      else{
        inQuotes=false;
        var nx=text.charAt(i+1);
        if(nx&&nx!==','&&nx!=='\n'&&nx!=='\r')problems.push({line:line,msg:'text after a closing quote mark'});
      }
    } else if(ch==='"'&&field.trim()===''&&!quoted){inQuotes=true;quoted=true;field='';quoteLine=line;}
    else if(ch==='"'){problems.push({line:line,msg:'a quote mark in the middle of a cell'});field+=ch;}
    else if(ch===','){endField();}
    else if(ch==='\n'){endRow();line++;recLine=line;}
    else if(ch!=='\r'){field+=ch;}               // bare \r only ever precedes the \n
  }
  if(inQuotes)problems.push({line:quoteLine,msg:'a quote mark that is never closed (everything after it would merge into one cell)'});
  endRow();
  recs.forEach(function(r){r.cells=r.cells.map(function(v){return v.replace(/^\uFEFF/,'');});});
  recs=recs.filter(function(r){return r.cells.some(function(v){return v.trim()!=='';});});
  if(!recs.length)return {headers:[],rows:[],problems:problems};
  var headers=recs[0].cells.map(function(h){return h.trim();});
  var seenH={};
  headers.forEach(function(h){
    var k=h.toLowerCase();
    if(!h)return;
    if(seenH[k])problems.push({line:recs[0].line,msg:'the column name "'+h+'" appears more than once'});
    seenH[k]=true;
  });
  var rows=recs.slice(1).map(function(rec){
    var vals=rec.cells;
    if(vals.length!==headers.length){
      var extra=vals.slice(headers.length).some(function(v){return v.trim()!=='';});
      if(vals.length<headers.length||extra)
        problems.push({line:rec.line,msg:'has '+vals.length+' cells but the header has '+headers.length});
    }
    var obj={};headers.forEach(function(h,k){if(h)obj[h]=vals[k]===undefined?'':vals[k];});
    Object.defineProperty(obj,'_line',{value:rec.line});
    return obj;
  });
  headers.forEach(function(h,k){
    if(h)return;
    if(rows.some(function(o,ri){var v=recs[ri+1].cells[k];return v&&v.trim();}))
      problems.push({line:recs[0].line,msg:'column '+(k+1)+' has data but no column name'});
  });
  problems.sort(function(a,b){return a.line-b.line;});
  return {headers:headers.filter(function(h){return h;}),rows:rows,problems:problems};
}
// Column-mapping table: header names come from an outside file, so build nodes, never markup.
// Header wordings that mean the same CRM field but share no prefix with its label.
var _IMPORT_SYNONYMS={
  f_firstName:['first','fname','givenname'],
  f_lastName:['last','lname','surname','familyname'],
  f_dob:['dob','birthdate','birthday','dateofbirth'],
  f_resAddress:['address','address1','street','streetaddress','mailingaddress'],
  f_resCity:['city','town'],
  f_resSt:['state','st','province'],
  f_resZip:['zip','zipcode','postalcode','postcode'],
  f_phone:['phone','phonenumber','homephone','cellphone','mobile','primaryphone'],
  f_email:['email','emailaddress','e-mail'],
  f_ssn:['ssn','socialsecurity','socialsecuritynumber'],
  f_gender:['gender','sex'],
  f_agent:['servicingagentname','servicingagent','writingagent','agent','producer'],
  f_leadSource:['leadsource','source','referralsource'],
  f_medicareNum:['medicare','medicarenumber','mbi'],
  f_medicaid:['medicaid','medicaidnumber','medicaidid'],
  f_notes:['notes','note','comments','remarks']
};
var _norm=function(v){return String(v==null?'':v).toLowerCase().replace(/[^a-z0-9]/g,'');};
// How well a CSV header matches a CRM field; 0 means "do not guess". The best score wins and ties keep
// the first header, so a DOB column can't be taken from a later "Application Date".
function _mapScore(header,field){
  var h=_norm(header), l=_norm(field.label);
  if(!h||!l)return 0;
  if(h===l)return 100;
  var syn=_IMPORT_SYNONYMS[field.key]||[];
  for(var i=0;i<syn.length;i++){ var sv=_norm(syn[i]); if(h===sv)return 95; }
  // Prefix-match a synonym only when it is long enough to mean something. 'st' would otherwise
  // claim 'Status' for the State field — the same class of over-eager match this rule replaced.
  for(var j=0;j<syn.length;j++){ var sj=_norm(syn[j]); if(sj.length>=4&&h.indexOf(sj)===0)return 80; }
  for(var k=0;k<syn.length;k++){ var sk=_norm(syn[k]); if(sk.length>=3&&h.indexOf(sk)>=0)return 45; }
  if(h.indexOf(l)===0)return 70;                       // header starts with the label
  if(l.indexOf(h)===0&&h.length>=4)return 60;          // label starts with the header
  if(h.indexOf(l)>=0&&l.length>=4)return 50;           // header contains the whole label
  return 0;                                            // too weak — leave it to the operator
}
// Best guess per field, each CSV column given to at most one field: the strongest match keeps it.
// (A "Total Monthly Premium" column fills Total Monthly, not Premium as well.)
function _guessMapping(headers){
  var pairs=[];
  CRM_IMPORT_FIELDS.forEach(function(f,fi){
    (headers||[]).forEach(function(h,hi){var sc=_mapScore(h,f);if(sc>0)pairs.push({f:f.key,h:h,sc:sc,fi:fi,hi:hi});});
  });
  pairs.sort(function(a,b){return b.sc-a.sc||a.hi-b.hi||a.fi-b.fi;});
  var byField={},usedH={};
  pairs.forEach(function(p){if(byField[p.f]||usedH[p.h])return;byField[p.f]=p;usedH[p.h]=true;});
  return byField;
}
function renderCsvMapping(headers){
  var tbody=document.getElementById('mappingBody');if(!tbody)return;
  tbody.innerHTML='';
  var guesses=_guessMapping(headers),full=_fullAppMapping(headers);
  // A full-application file has fixed column names: no guessing.
  if(full._app)Object.keys(guesses).forEach(function(k){if(guesses[k].sc<100)delete guesses[k];});
  CRM_IMPORT_FIELDS.forEach(function(f){
    var tr=document.createElement('tr');
    var labelTd=document.createElement('td');labelTd.textContent=f.label;
    var selTd=document.createElement('td');
    var sel=document.createElement('select');sel.id='map_'+f.key;
    sel.onchange=function(){
      var tag=this.parentNode&&this.parentNode.querySelector('.map-guessed');
      if(tag)tag.parentNode.removeChild(tag);
      renderImportPreview();
    };
    var skip=document.createElement('option');skip.value='';skip.textContent='-- Skip --';
    sel.appendChild(skip);
    (headers||[]).forEach(function(h){
      var o=document.createElement('option');
      o.value=h;o.textContent=h;
      sel.appendChild(o);
    });
    var g=guesses[f.key],best=g?g.h:null,bestScore=g?g.sc:0;
    if(best!==null)sel.value=best;
    selTd.appendChild(sel);
    if(best!==null&&bestScore<100){
      var tag=document.createElement('span');
      tag.className='map-guessed';
      tag.textContent=' guessed';
      tag.style.cssText='color:var(--warn);font-weight:600;font-size:11px;margin-left:6px;';
      selTd.appendChild(tag);
    }
    tr.appendChild(labelTd);tr.appendChild(selTd);
    tbody.appendChild(tr);
  });
  if(full._app){
    var n=Object.keys(full).length-1,tr2=document.createElement('tr'),td=document.createElement('td');
    td.colSpan=2;td.style.cssText='padding-top:8px;font-weight:600;';
    td.textContent='Full application file: '+n+' more column'+(n===1?'':'s')+' (household, other plans, payment, income, doctors, medications) are matched by name.';
    tr2.appendChild(td);tbody.appendChild(tr2);
  }
  renderImportPreview();
}
// The mapping the operator is actually looking at: {fieldKey: csvColumn} for mapped fields only.
function _importMappings(){
  var m={};
  CRM_IMPORT_FIELDS.forEach(function(f){
    var sel=document.getElementById('map_'+f.key);
    if(sel&&sel.value)m[f.key]=sel.value;
  });
  return m;
}
// Build the record for one CSV row exactly as the import will send it, so the preview cannot
// disagree with what gets written.
function _importRowToData(row,mapping){
  var m=mapping||_importMappings(),data={};
  CRM_IMPORT_FIELDS.forEach(function(f){
    var col=m[f.key];
    if(!col||row[col]===undefined)return;
    var iso=f.date?_isoDate(row[col]):null;
    data[f.key]=iso===null?row[col]:iso;
  });
  if(m._app)_fullAppData(row,m,data);
  return data;
}
// The rest of a full application: the applicant's other answers, household, extra plans, doctors, medications.
function _fullAppData(row,m,data){
  var people={},docs={},meds={},anc={};
  CRM_FULL_APP_FIELDS.forEach(function(f){
    var col=m[f.key],v=col?row[col]:undefined;
    if(v===undefined||String(v).trim()==='')return;
    v=String(v).trim();
    if(f.date){var iso=_isoDate(v);if(iso!==null)v=iso;}
    if(f.person)(people[f.person]=people[f.person]||{})[f.prop]=v;
    else if(f.doctor)docs[f.doctor]={name:v,specialty:''};
    else if(f.med)(meds[f.med]=meds[f.med]||{name:'',mg:'',frequency:''})[f.prop]=v;
    else if(f.ancil)(anc[f.ancil]=anc[f.ancil]||{})[f.prop]=v;
    else if(f.yes)data[f.key]=/^(yes|y|true|x|1)$/i.test(v);
    else data[f.key]=v;
  });
  var order=function(o){return Object.keys(o).map(Number).sort(function(a,b){return a-b;}).map(function(k){return o[k];});};
  data.members=order(people);
  data.doctors=order(docs);
  data.meds=order(meds);
  data.ancilPlans=_FULL_APP_ANCIL.filter(function(t){return anc[t];}).map(function(t){
    var dental=t==='Dental';
    return {type:t,carrier:'',planName:anc[t].planName||'',premium:anc[t].premium||'',
      payDate:(dental&&data.f_dentalPayDate)||data.f_ancilPayDate||'',effective:(dental&&data.f_dentalEffective)||data.f_ancilEffective||'',
      waiveDental:false,prevCarrier:'',prevMemberNum:''};
  });
  var second=!!(data.f_billAddress||data.f_billCity||data.f_billZip);
  data.f_sameAddress=!second;
  if(!second)data.f_addressPurpose='';
  else if(['Mailing','Billing','Both'].indexOf(data.f_addressPurpose)<0)data.f_addressPurpose='Mailing';
  data.f_hasMedicare=!!String(data.f_medicareNum||'').trim();
  data.f_hasMedicaid=!!String(data.f_medicaid||'').trim();
  if(data.f_waiveDental===undefined)data.f_waiveDental=false;
  // The form has no carrier box: the PDF button takes it from the start of the plan name. The import leaves
  // it to the server, so a retried file always sends the same rows (same batch id).
  if(m._pdf&&!String(data.f_planCarrier||'').trim()&&data.f_planName){var best=_carrierFromPlanName(data.f_planName);if(best)data.f_planCarrier=best;}
  return data;
}
var _PREVIEW_MASK=(function(){
  var last4=function(v){var d=v.replace(/\D/g,'');return '••••'+(d.length>4?d.slice(-4):'');};
  return {f_ssn:last4,f_routing:last4,f_account:last4,f_cardNumber:last4,f_cardExp:function(){return '••/••';},f_cvv:function(){return '•••';},f_mothersMaiden:function(){return '•••••';}};
})();
function renderImportPreview(){
  var host=document.getElementById('importPreview');if(!host)return;
  host.innerHTML='';
  var m=_importMappings(),keys=Object.keys(m);
  if(!keys.length){host.textContent='No columns mapped yet.';return;}
  if(!csvData.length){host.textContent='No rows to preview.';return;}
  var table=document.createElement('table');table.className='mapping-table';
  var thead=document.createElement('thead'),hr=document.createElement('tr');
  keys.forEach(function(k){
    var th=document.createElement('th');
    var f=CRM_IMPORT_FIELDS.filter(function(x){return x.key===k;})[0];
    th.textContent=(f?f.label:k);
    hr.appendChild(th);
  });
  thead.appendChild(hr);table.appendChild(thead);
  var tb=document.createElement('tbody');
  csvData.slice(0,3).forEach(function(row){
    var data=_importRowToData(row),tr=document.createElement('tr');
    keys.forEach(function(k){
      var td=document.createElement('td');
      var v=data[k]===undefined?'':String(data[k]);
      // Only the last four of an SSN, bank or card number on screen; the mother's maiden name not at all.
      if(_PREVIEW_MASK[k]&&v.trim())v=_PREVIEW_MASK[k](v);
      td.textContent=v;
      tr.appendChild(td);
    });
    tb.appendChild(tr);
  });
  table.appendChild(tb);host.appendChild(table);
}
// An Excel file as {headers, rows, problems}, like parseCSV. First sheet only; each row keeps its sheet
// row number (_line). Cells are read as shown, dates as YYYY-MM-DD.
function parseWorkbook(buf){
  var X=window.XLSX;
  if(!X)return {headers:[],rows:[],problems:[{line:1,msg:'the Excel reader did not load. Reload the page, or save the file as CSV.'}]};
  // .xlsx is a zip (PK), old .xls an OLE file; anything else would be read as plain text.
  var b=buf||[],zip=b[0]===0x50&&b[1]===0x4b,ole=b[0]===0xd0&&b[1]===0xcf&&b[2]===0x11&&b[3]===0xe0;
  if(!zip&&!ole)return {headers:[],rows:[],problems:[{line:1,msg:'this is not an Excel workbook. Open it in Excel and save it as .xlsx, or as CSV.'}]};
  var wb;
  try{wb=X.read(buf,{type:'array',cellNF:true});}
  catch(e){return {headers:[],rows:[],problems:[{line:1,msg:'this file could not be opened as an Excel workbook'}]};}
  var ws=wb.Sheets[wb.SheetNames[0]];
  // A date cell is a day count: written out as YYYY-MM-DD, never as shown ("1/2/80") and never through a time zone.
  if(ws)Object.keys(ws).forEach(function(k){
    var c=ws[k];if(k.charAt(0)==='!'||!c||c.t!=='n'||!c.z||!X.SSF.is_date(c.z))return;
    var p=X.SSF.parse_date_code(c.v);
    if(p)c.w=p.y+'-'+('0'+p.m).slice(-2)+'-'+('0'+p.d).slice(-2);
  });
  var grid=ws?X.utils.sheet_to_json(ws,{header:1,raw:false,defval:'',blankrows:true,dateNF:'yyyy-mm-dd'}):[];
  var problems=[];
  var hi=0;while(hi<grid.length&&!grid[hi].some(function(c){return String(c).trim();}))hi++;
  var headers=(grid[hi]||[]).map(function(h){return String(h).trim();});
  var seen={};
  headers.forEach(function(h,i){
    if(!h&&grid.slice(hi+1).some(function(r){return String(r[i]==null?'':r[i]).trim();}))problems.push({line:hi+1,msg:'column '+(i+1)+' has values but no header'});
    else if(h&&seen[h])problems.push({line:hi+1,msg:'the header "'+h+'" appears twice'});
    seen[h]=true;
  });
  var rows=[];
  for(var r=hi+1;r<grid.length;r++){
    var cells=grid[r]||[];
    if(!cells.some(function(c){return String(c).trim();}))continue;
    var o={};headers.forEach(function(h,i){if(h)o[h]=String(cells[i]==null?'':cells[i]).trim();});
    Object.defineProperty(o,'_line',{value:r+1});
    rows.push(o);
  }
  if(wb.SheetNames.length>1)rows._note='Only the first sheet ("'+wb.SheetNames[0]+'") was read.';
  return {headers:headers.filter(Boolean),rows:rows,problems:problems};
}
// The fixed column list as an empty Excel file. Its headers map themselves exactly.
function downloadImportTemplate(){
  var X=window.XLSX;
  if(!X){toast('The Excel writer did not load. Reload the page and try again.','error');return;}
  var ws=X.utils.aoa_to_sheet([CRM_IMPORT_FIELDS.map(function(f){return f.label;})]);
  ws['!cols']=CRM_IMPORT_FIELDS.map(function(f){return {wch:Math.max(12,f.label.length+2)};});
  var wb=X.utils.book_new();X.utils.book_append_sheet(wb,ws,'Clients');
  X.writeFile(wb,'health-crm-import-template.xlsx');
}
function handleCSV(event){
  var file=event.target.files[0];if(!file)return;
  if(_importRun&&_importRun.busy){try{event.target.value='';}catch(e){}toast('An import is still running. Wait for it to finish before choosing another file.','error',10000);return;}
  // Cleared so choosing the same file again, once fixed, still triggers a read.
  try{event.target.value='';}catch(e){}
  var probBox=document.getElementById('csvFileProblems');
  if(probBox){probBox.style.display='none';probBox.textContent='';}
  var excel=/\.(xlsx|xls)$/i.test(file.name||'');
  var reader=new FileReader();
  reader.onload=function(e){
    var parsed=excel?parseWorkbook(new Uint8Array(e.target.result)):parseCSV(e.target.result);
    _importFailedRows=[];_importFailedMapping=null;_importRun=null;
    var st=document.getElementById('importStatus');
    if(st){st.innerHTML='';st.textContent='';}
    if(parsed.problems.length){
      csvHeaders=[];csvData=[];
      var ms=document.getElementById('mappingSection');if(ms)ms.style.display='none';
      // Shown under the upload box: the import status sits in the mapping section, which stays hidden.
      var list=parsed.problems.slice(0,15).map(function(p){return '\u2022 Line '+p.line+': '+p.msg;}).join('\n');
      var more=parsed.problems.length>15?'\n\u2026 and '+(parsed.problems.length-15)+' more':'';
      var text='This file looks damaged, so nothing was imported from it. Fix these lines in Excel, save it, and choose it again:\n'+list+more;
      if(probBox){probBox.textContent=text;probBox.style.display='block';}
      toast('This file looks damaged. The lines to fix are listed under the upload box.','error',15000);
      return;
    }
    csvHeaders=parsed.headers;csvData=parsed.rows;
    if(!csvHeaders.length){toast('That file had no readable rows.','error');return;}
    if(parsed.rows._note)toast(parsed.rows._note,'info',10000);
    renderCsvMapping(csvHeaders);
    document.getElementById('mappingSection').style.display='block';
  };
  reader.onerror=function(){toast('Could not read that file.','error');};
  if(excel)reader.readAsArrayBuffer(file);else reader.readAsText(file);
}
var IMPORT_BATCH_SIZE=500;      // the server's documented per-batch limit
var _importFailedRows=[];       // rows from batches that rolled back, so they can be retried
var _importFailedMapping=null;  // the mapping those rows were confirmed under
var _importFailedAllowDup=false; // whether they were confirmed with "Import anyway"
// One import run: its rows, mapping, duplicate choice and failed rows stay together, so a later file can
// never lend its mapping to this run's retry. Busy from the whole-file check to the last batch.
var _importRun=null;
// One batch is one server-side transaction through the bulk endpoint, so it lands whole or not at all
// instead of throttled rows being silently skipped.
// The batch's fingerprint is the SHA-256 of exactly what is sent. The server keeps it with the batch,
// so a retry after a lost answer, or the same file sent again after a reload, can't import twice.
function _sha256Hex(text){
  var c=window.crypto&&window.crypto.subtle;
  if(!c||!window.TextEncoder)return Promise.resolve(null);
  return c.digest('SHA-256',new TextEncoder().encode(text)).then(function(buf){
    return Array.prototype.map.call(new Uint8Array(buf),function(b){return ('0'+b.toString(16)).slice(-2);}).join('');
  },function(){return null;});
}
function _importBatch(rows,mapping,allowDuplicates,dryRun){
  // The batch id is a hash of this body, so it must depend on the rows alone: the server sets app_state on imports.
  var payload=rows.map(function(r){var d=_importRowToData(r,mapping),b=clientToDbRow(d);delete b.app_state;b.health_plan_year=String(d.f_planYear||'').trim()||_renewYear();return b;});
  var body=JSON.stringify(payload);
  return _sha256Hex((allowDuplicates?'dup:':'')+body).then(function(id){
    var q=[];if(dryRun)q.push('dry_run=1');if(allowDuplicates)q.push('allow_duplicates=1');if(id)q.push('batch_id='+id);
    return fetch(API_BASE+'/health-clients/bulk'+(q.length?'?'+q.join('&'):''),{method:'POST',headers:apiHeaders(),body:body});
  }).then(_apiOk).then(function(r){return r.json();});
}
// File line of each row (header is line 1), kept on the row itself so skipped duplicates and retries
// still report the lines the operator can find in the file.
function _rowLine(row){return row&&row._line;}
function _lineList(nums){
  var out=[],i=0;
  while(i<nums.length){
    var j=i;while(j+1<nums.length&&nums[j+1]===nums[j]+1)j++;
    out.push(i===j?String(nums[i]):(nums[i]+'\u2013'+nums[j]));
    i=j+1;
  }
  return (nums.length===1?'line ':'lines ')+out.join(', ');
}
// Same first name, last name and date of birth. Punctuation and case don't count.
// Accents are ignored (José = Jose); letters in other alphabets count. Same rule as the server.
function _patientKey(first,last,dob){
  var n=function(v){return String(v==null?'':v).normalize('NFKD').replace(/[\u0300-\u036f]/g,'')
    .toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');};
  if(!n(first)&&!n(last))return null;
  return n(first)+'|'+n(last)+'|'+(_isoDate(dob)||'');
}
function _fetchImportRoster(){
  return fetch(API_BASE+'/health-clients',{headers:apiHeaders()})
    .then(_apiOk).then(function(r){return r.json();})
    .then(function(data){return data.map(dbRowToClient);});
}
function importClients(){
  if(!csvData.length){toast('No rows to import.','error');return;}
  var m=Object.assign(_importMappings(),_fullAppMapping(csvHeaders));
  if(!Object.keys(m).length){toast('Map at least one column before importing.','error');return;}
  var fields=CRM_IMPORT_FIELDS.concat(m._app?CRM_FULL_APP_FIELDS:[]);
  var st=document.getElementById('importStatus');
  var say=function(text){if(st){st.style.color='#B91C1C';st.textContent=text;}toast(text,'error',15000);};
  // Capture the rows and the mapping now, so editing the mapping mid-import can't change what's sent.
  var rows=csvData.slice(), mapping=m, headers=(csvHeaders||[]).slice(), file=csvData;
  // Another file chosen while this one is checked or asked about: this one is never sent.
  var same=function(){if(csvData===file)return true;toast('A different file was chosen. Import that one with Import Clients.','info',10000);return false;};
  rows.forEach(function(r,i){if(r._line===undefined)Object.defineProperty(r,'_line',{value:i+2});});
  var byCol={},twice=[];
  fields.forEach(function(f){var c=mapping[f.key];if(!c)return;(byCol[c]=byCol[c]||[]).push(f.label);});
  Object.keys(byCol).forEach(function(c){if(byCol[c].length>1)twice.push('"'+c+'" is chosen for '+byCol[c].join(' and '));});
  if(twice.length){say('Nothing was imported. One column can fill only one field: '+twice.join('; ')+'. Set the others to Skip or to the right column.');return;}
  // A patient with no name can't be found again or checked for duplicates; the server refuses them too.
  var noName=rows.filter(function(r){var d=_importRowToData(r,mapping);return !String(d.f_firstName||'').trim()&&!String(d.f_lastName||'').trim();});
  if(noName.length){var nn={};noName.forEach(function(r){nn[r._line]=true;});rows=rows.filter(function(r){return !nn[r._line];});}
  if(!rows.length){say('Nothing was imported: no row has a first or last name.');return;}
  // A date the form can't show is saved blank the first time anyone edits that patient, so refuse
  // the file rather than import values that will quietly disappear.
  var bad=[];
  fields.forEach(function(f){
    if(!f.date||!mapping[f.key])return;
    var lines=rows.filter(function(r){return _isoDate(r[mapping[f.key]])===null;});
    if(lines.length)bad.push(f.label+' on '+_lineList(lines.map(_rowLine))+' (e.g. "'+lines[0][mapping[f.key]]+'")');
  });
  if(bad.length){
    say('Nothing was imported. These dates could not be read (use MM/DD/YYYY or YYYY-MM-DD): '+bad.join('; ')+'.');
    return;
  }
  // SSNs Excel turned into numbers (1.23E+08) or stripped of a leading zero. Lines only, never the values.
  var badNum=[];
  fields.forEach(function(f){
    if(!f.check||!mapping[f.key])return;
    var hit=rows.filter(function(r){return _sensitiveProblem(f.check,r[mapping[f.key]]);});
    if(hit.length)badNum.push(f.label+' '+_sensitiveProblem(f.check,hit[0][mapping[f.key]])+' on '+_lineList(hit.map(_rowLine)));
  });
  if(badNum.length){
    say('Nothing was imported. '+badNum.join('; ')+'. In Excel, format the column as Text and retype those values, or use the template.');
    return;
  }
  if(st){st.style.color='';st.textContent='Checking for patients already in the CRM\u2026';}
  _fetchImportRoster().then(function(existing){
    if(csvData!==file)return;
    if(st)st.textContent='';
    var known={},seen={},isNew=[],inCrm=[],repeated=[];
    existing.forEach(function(c){var k=_patientKey(c.f_firstName,c.f_lastName,c.f_dob);if(k)known[k]=true;});
    rows.forEach(function(r){
      var d=_importRowToData(r,mapping),k=_patientKey(d.f_firstName,d.f_lastName,d.f_dob);
      if(k&&known[k])inCrm.push(r);
      else if(k&&seen[k])repeated.push(r);
      else{isNew.push(r);if(k)seen[k]=true;}
    });
    // Show exactly what will be written, field by field: once imported, a wrong column looks like
    // real patient data.
    var lines=['Import '+isNew.length+' of '+rows.length+' record'+(rows.length===1?'':'s')+'.','','Columns being imported:'];
    CRM_IMPORT_FIELDS.forEach(function(f){ if(mapping[f.key])lines.push('   '+f.label+'  \u2190  '+mapping[f.key]); });
    var skipped=CRM_IMPORT_FIELDS.filter(function(f){return !mapping[f.key];}).map(function(f){return f.label;});
    if(skipped.length)lines.push('','Left empty: '+skipped.join(', '));
    var used={};Object.keys(mapping).forEach(function(k){used[mapping[k]]=true;});
    var ignored=headers.filter(function(h){return !used[h];});
    if(ignored.length)lines.push('','Columns in your file that will NOT be imported: '+ignored.join(', '));
    if(inCrm.length)lines.push('','Already in the CRM (same first name, last name and date of birth), skipped: '+_lineList(inCrm.map(_rowLine))+'.');
    if(repeated.length)lines.push('','Repeated earlier in this file, skipped: '+_lineList(repeated.map(_rowLine))+'.');
    if(noName.length)lines.push('','No first or last name, NOT imported: '+_lineList(noName.map(_rowLine))+'.');
    var noAgent=rows.filter(function(r){return !String(_importRowToData(r,mapping).f_agent||'').trim();});
    if(noAgent.length)lines.push('','No agent in the file (imported with the agent left blank): '+_lineList(noAgent.map(_rowLine))+'.');
    lines.push('',(mapping.f_planYear?'Health plans go in under the Plan Year in the file, or ':'Health plans go in as ')+_renewYear()+' plans'+(mapping.f_planYear?' where it is blank':'')+'. A plan that starts later goes in under the year it starts.');
    if(mapping._app)lines.push('',_fullAppSummary(isNew,mapping));
    lines.push('','Importing does not overwrite existing patients \u2014 it adds new ones.');
    var dupes=inCrm.length+repeated.length;
    showConfirm(lines.join('\n'),function(){if(same()&&isNew.length)_doImportClients(isNew,mapping);},{
      title:'Confirm import',danger:false,
      okText:isNew.length?('Import '+isNew.length):'Import nothing',
      extraText:dupes?('Import all '+rows.length+' anyway'):'',
      extraClass:'btn-red',
      onExtra:function(){if(same())_doImportClients(rows,mapping,true);}
    });
  },function(e){
    say('Nothing was imported: could not check for patients already in the CRM ('+((e&&e.message)||'network error')+'). Try again.');
  });
}
// ── New client from one application PDF ───────────────────────────────────────────────────────────
// The fillable application's fields, read the same way as tools/applications_to_spreadsheet.py (keep the
// two in step: tests/app-pdf.test.js holds them to the same answers). Returns a row with the import's
// column names. Never reads the card security code (CVV).
var _APP_PDF_FIX={
  insured:{chips:'CHIP',chip:'CHIP',yes:'Yes',no:'No'},account:{checking:'Checking',savings:'Savings'},
  card:{visa:'Visa',mastercard:'Mastercard',amex:'Amex',discover:'Discover'},gender:{male:'M',female:'F'}
};
function _appPdfRow(f){
  var g=function(k){var v=f[k];if(v==null||v===false)return '';v=String(v);if(v==='/Off'||v==='Off')return '';return v.replace(/\s+/g,' ').trim();};
  var fix=function(kind,v){return v?(_APP_PDF_FIX[kind][v.toLowerCase()]||v):v;};
  // A two-digit year: a birth date is never in the future; any other date (effective, pay, Medicare) is the
  // one nearest today, so 01/01/27 is 2027, not 1927.
  var day=function(v,born){
    var m=String(v||'').match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{2}|\d{4})$/);if(!m)return v;
    var mo=+m[1],d=+m[2],y=+m[3];
    if(y<100){var now=new Date().getFullYear(),c=now-now%100;
      if(born){y+=c;if(Date.UTC(y,mo-1,d)>Date.now())y-=100;}
      else{y+=c;if(y-now>50)y-=100;else if(now-y>50)y+=100;}}
    var dt=new Date(Date.UTC(y,mo-1,d));
    if(dt.getUTCFullYear()!==y||dt.getUTCMonth()!==mo-1||dt.getUTCDate()!==d)return v;
    return y+'-'+('0'+mo).slice(-2)+'-'+('0'+d).slice(-2);
  };
  var money=function(v){return String(v||'').replace(/^\$\s*/,'');};
  var middle=function(i){return g(i===5?'Middle':'Middle'+i);};
  var married=function(i){return g(i===1?'Marital':'Marital'+i);};
  var employer=function(nf,pf){return [g(nf),g(pf)].filter(Boolean).join(' · Ph: ');};
  var r={'First Name':g('First NameRow1'),'Middle Initial':middle(1),'Last Name':g('Last NameRow1'),'Date of Birth':day(g('Date Of BirthRow1'),true),
    'Gender':fix('gender',g('Dropdown20')),'SSN':g('SSNRow1'),'Married':married(1),'Tobacco':g('Tobbaco1'),'Height':g('HeightRow1'),
    'Weight':g('WeightRow1'),'Insured':fix('insured',g('Insured1')),
    'Phone':g('Phone1'),'Alt Phone':g('Phone2'),'Email':g('EMail'),'Email 2':g('EMail2'),'Address':g('Address'),'City':g('City'),
    'State':g('State1'),'Zip':g('Zip'),'County':g('County1')};
  if(g('Address_2')||g('City_2')||g('Zip_2')){
    r['Second Address']=g('Address_2');r['Second City']=g('City_2');r['Second State']=g('State2');r['Second Zip']=g('Zip_2');
    r['Second County']=g('County2');r['Second Address Is For']={billing:'Billing',mailing:'Mailing','billing/mailing':'Both'}[g('Mailing').toLowerCase()]||'Mailing';
  }
  Object.assign(r,{'Plan Name':g('Plan Name'),'Network':g('Type'),'Level':g('Level'),'Deductible':money(g('Deductible')),
    'Max Out of Pocket':money(g('CoMoop')),'Total Premium':money(g('Total Premium')),'Subsidy':money(g('Subsidy')),'Premium':money(g('Premium')),
    'App Fee':money(g('App_Fee')),'Health Effective':day(g('Health Effective Date')),'Health Pay Date':day(g('Health Pay Date')),
    'Total Monthly':money(g('Total Monthly')),'Total First Month':money(g('Total First Month')),
    'Waive Dental':/^\/?(yes|on|true)$/i.test(g('WaiveDental'))?'Yes':'',
    'Medicare #':g('Medicare'),'Medicare Part A':day(g('Part A:')),'Medicare Part B':day(g('Part B:')),'Medicaid #':g('Medicaid'),
    'Primary Employer':employer('Primary Occupation  Employer','Ph Number'),'Primary Income':money(g('Income')),
    'Spouse Employer':employer('Spouse Occupation  Employer','Ph Number_2'),'Spouse Income':money(g('Income_2')),
    'Other Income 1':g('Other Employers'),'Other Income 1 Amount':money(g('Income_3')),'Other Income 2':g('Other Employers 2'),
    'Other Income 2 Amount':money(g('Income_4')),'Other Income 3':g('Other Employers 3'),'Other Income 3 Amount':money(g('Income_5')),
    'Total Income':money(g('Total Income')),'Bank Name':g('Name of Financial Institution'),'Account Type':fix('account',g('Type2')),
    'Routing Number':g('Routing Number'),'Account Number':g('Account Number'),'Name on Account':g('Primary Name on Account'),
    'Card Type':fix('card',g('Type3')),'Card Number':g('Card Number'),'Card Expiration':g('Exp MMYY'),
    'Agent':g('Agent Name'),'Submitted By':g('Submitted By'),'Application Date':day(g('Date')),'Lead Source':g('Leads'),
    "Mother's Maiden Name":g('Maiden'),'Notes':g('Notes'),'Ancillary Pay Date':day(g('Ancil Pay')),'Ancillary Effective':day(g('Ancil Effective')),
    'Dental Pay Date':day(g('Dental Pay')),'Dental Effective':day(g('Dental Effective'))});
  [['Dental','Dental','Dental_Premium'],['Vision','Vision','Vision_Premium'],['Combo','Combo','Combo_Premium'],
   ['Accident','Accident','Accident_Premium'],['Critical Illness','Critical','Critcal_Premium']].forEach(function(a){
    r[a[0]+' Plan']=g(a[1]);r[a[0]+' Premium']=money(g(a[2]));});
  for(var i=2;i<=8;i++){
    var p='Person '+i+' ';
    r[p+'First Name']=g('First NameRow'+i);r[p+'Middle Initial']=middle(i);r[p+'Last Name']=g('Last NameRow'+i);
    r[p+'Gender']=fix('gender',g('Dropdown'+(19+i)));r[p+'Date of Birth']=day(g('Date Of BirthRow'+i),true);r[p+'SSN']=g('SSNRow'+i);
    r[p+'Married']=married(i);r[p+'Tobacco']=g('Tobbaco'+i);r[p+'Height']=g('HeightRow'+i);r[p+'Weight']=g('WeightRow'+i);
    r[p+'Insured']=fix('insured',g('Insured'+i));
  }
  for(var d=1;d<=6;d++)r['Doctor '+d]=g('Doctor'+d);
  for(var n=1;n<=8;n++){r['Medication '+n]=g('Medication'+n);r['Medication '+n+' Mg']=g("Mg's"+n);r['Medication '+n+' Frequency']=g('Frequency'+n);}
  return r;
}
// Every import column, by its exact name (the PDF's row has no other kind).
function _appPdfMapping(){
  var m={_app:_FULL_APP_MARK,_pdf:true};
  CRM_IMPORT_FIELDS.concat(CRM_FULL_APP_FIELDS).forEach(function(f){m[f.key]=f.label;});
  return m;
}
var _pdfJsLoading=null;
function _loadPdfJs(){
  if(window.pdfjsLib)return Promise.resolve(window.pdfjsLib);
  if(_pdfJsLoading)return _pdfJsLoading;
  _pdfJsLoading=new Promise(function(res,rej){
    var s=document.createElement('script');s.src='vendor/pdf-3.11.174.min.js';
    s.onload=function(){if(!window.pdfjsLib){rej(new Error('no reader'));return;}
      window.pdfjsLib.GlobalWorkerOptions.workerSrc='vendor/pdf.worker-3.11.174.min.js';res(window.pdfjsLib);};
    s.onerror=function(){_pdfJsLoading=null;rej(new Error('the PDF reader did not load'));};
    document.head.appendChild(s);
  });
  return _pdfJsLoading;
}
// {field name: value} from a fillable PDF; {} when it has no form (a scan, or a printed-to-PDF copy).
// isEvalSupported:false: this pdf.js version must never run code a PDF carries.
function _appPdfFields(buf){
  return _loadPdfJs().then(function(lib){return lib.getDocument({data:buf,isEvalSupported:false}).promise;}).then(function(doc){
    return Promise.resolve(doc.getFieldObjects()).then(function(objs){
      var out={};
      Object.keys(objs||{}).forEach(function(name){
        (objs[name]||[]).forEach(function(w){
          var v=w&&w.value;
          if(Array.isArray(v))v=v[0];
          if(v!==undefined&&v!==null&&v!==''&&(out[name]===undefined||out[name]===''||out[name]==='Off'))out[name]=v;
        });
      });
      try{doc.destroy();}catch(e){}
      return out;
    });
  });
}
function newClientFromPdf(event){
  var input=event&&event.target,file=input&&input.files&&input.files[0];
  try{if(input)input.value='';}catch(e){}
  if(!file)return;
  if(file.size>25*1024*1024){toast('That file is too large to be an application PDF.','error');return;}
  var gen=_sessionGen,view=_viewSeq;
  var reader=new FileReader();
  reader.onerror=function(){toast('Could not read that file.','error');};
  reader.onload=function(e){
    var buf=new Uint8Array(e.target.result);
    if(!(buf[0]===0x25&&buf[1]===0x50&&buf[2]===0x44&&buf[3]===0x46)){toast('That is not a PDF.','error');return;}
    _appPdfFields(buf).then(function(fields){
      var row=_appPdfRow(fields);
      if(!Object.keys(fields).length||!(row['First Name']||row['Last Name'])){
        toast('No application answers could be read from that PDF. It may be a scan or a flattened copy: type this client in instead.','error',12000);
        return;
      }
      if(gen!==_sessionGen)return;
      // Moved to another screen (maybe another client's form) while it was read: fill nothing.
      if(view!==_viewSeq){toast('Nothing was filled: you moved to another page while the PDF was being read. Pick it again.','error',10000);return;}
      _fillNewClientFromRow(row,file.name);
    },function(err){
      toast('Could not read that PDF ('+((err&&err.message)||'unknown problem')+'). Type this client in instead.','error',12000);
    });
  };
  reader.readAsArrayBuffer(file);
}
// Values read from the PDF that have no box on the form (subsidy, application date, ...): kept and sent with
// the first save, and listed for the agent to check.
var _pdfCarry=null;
var _PDF_CARRY_LABELS={f_subsidy:'Subsidy',f_date:'Application date',f_submittedBy:'Submitted by',f_totalFirstMonth:'Total first month',f_appFee:'App fee',f_waiveDental:'Waives dental'};
function _fillNewClientFromRow(row,fileName){
  var data=_importRowToData(row,_appPdfMapping());
  startNewApp('health');
  setFormData(data);
  // The health plan starts with who the application marks Insured, like the import; other plans aren't on
  // the form. Shown on the form so the agent sees it and can change it.
  // Coverage is left to follow the Insured answers, so correcting one updates it.
  _attachRecords({health:null,others:[],past:[],members:[],isNew:true});
  _memberRows().forEach(function(r){r.dataset.mkey='ref:new'+(++_memberRefSeq);});
  var hl=document.getElementById('healthPlanRec');if(hl)_renderPlanLine(hl);
  document.querySelectorAll('#ancilContainer .ancil-row-wrap').forEach(function(w){_renderPlanLine(w);});
  markFormDirty();
  _pdfCarry={};var kept=[];
  Object.keys(_PDF_CARRY_LABELS).forEach(function(k){
    var v=data[k];if(v==null||v===false||String(v).trim()===''||document.getElementById(k))return;
    _pdfCarry[k]=v;kept.push(_PDF_CARRY_LABELS[k]+(v===true?'':': '+v));
  });
  // A date the form can't hold (not a real date) would be dropped silently by the date box.
  var lostDates=[];
  Object.keys(data).forEach(function(k){
    var el=document.getElementById(k);
    if(el&&el.type==='date'&&String(data[k]==null?'':data[k]).trim()&&!el.value)lostDates.push((el.closest('.field')&&el.closest('.field').querySelector('label')||{}).textContent||k);
  });
  // The same for household members and dental/vision/other plans, row by row.
  [['members',_memberRows(),function(i){return 'household person '+(i+1);}],
   ['ancilPlans',Array.prototype.slice.call(document.querySelectorAll('#ancilContainer .ancil-row-wrap')),function(i,p){return (p.type||'plan')+' '+(i+1);}]].forEach(function(g){
    (data[g[0]]||[]).forEach(function(item,i){
      var row=g[1][i];if(!row||!item)return;
      Object.keys(item).forEach(function(k){
        var el=row.querySelector('[data-field="'+k+'"]');
        if(el&&el.type==='date'&&String(item[k]==null?'':item[k]).trim()&&!el.value)lostDates.push(g[2](i,item)+' '+(((el.closest('.field')||{}).querySelector?el.closest('.field').querySelector('label'):null)||{textContent:k}).textContent);
      });
    });
  });
  try{logActivity('pdf_fill','new client form filled from an application PDF by '+currentUserEmail());}catch(e){}
  toast('Filled from '+fileName+'. Check every section against the application, then Save. The PDF is not kept.'+
    (kept.length?'\n\nAlso saved from the PDF (no box on the form): '+kept.join('; ')+'.':'')+
    (lostDates.length?'\n\nNot a valid date in the PDF, left blank: '+lostDates.join(', ')+'. Type it in.':''),lostDates.length?'error':'success',lostDates.length?20000:15000);
}
// ── Import on/off ───────────────────────────────────────────────────────────────────────────────────
// After the one-time import an agent switches the import off, so an old or wrong file can't be loaded by
// mistake. The server enforces it (no import while off; only an agent may switch); this only shows it.
// null = not known yet (treated as on, as the server does).
var _importEnabled=null,_importSwitchStored=null;   // the stored value as read, for _expected
function _readImportSwitch(){
  if(!_apiToken)return Promise.resolve(_importEnabled);
  return fetch(API_BASE+'/settings?scope=health',{headers:apiHeaders()}).then(_apiOk).then(function(r){return r.json();})
    .then(function(s){var v=s&&Object.prototype.hasOwnProperty.call(s,'import_enabled')?s.import_enabled:null;
      _importSwitchStored=v;_importEnabled=v!==false;_renderImportSwitch();return _importEnabled;},
      function(){_renderImportSwitch();return _importEnabled;});
}
function _renderImportSwitch(){
  var off=_importEnabled===false;
  var st=document.getElementById('importSwitchState'),btn=document.getElementById('importSwitchBtn');
  if(st)st.textContent=_importEnabled===null?'':off?'The import is switched off.':'The import is on. Switch it off once the one-time import is done.';
  if(btn){btn.style.display=_importEnabled===null?'none':'';btn.textContent=off?'Switch import on':'Switch import off';}
  var note=document.getElementById('importLockedNote'),dz=document.getElementById('importDropZone');
  if(note)note.style.display=off?'block':'none';
  if(dz)dz.style.display=off?'none':'';
  if(off){var ms=document.getElementById('mappingSection');if(ms)ms.style.display='none';}
}
function toggleImportSwitch(){
  if(_importEnabled===null)return;
  var turnOn=_importEnabled===false;
  var go=function(){
    // Says what it replaces, so two agents switching at once can't silently undo each other.
    var cur=_importSwitchStored;
    fetch(API_BASE+'/settings',{method:'POST',headers:apiHeaders(),body:JSON.stringify({scope:'health',import_enabled:turnOn,_expected:{import_enabled:cur}})})
      .then(_apiOk).then(function(){
        _importEnabled=turnOn;_importSwitchStored=turnOn;_renderImportSwitch();
        try{logActivity('import_switch','client import switched '+(turnOn?'on':'off')+' by '+currentUserEmail());}catch(e){}
        toast('The client import is now '+(turnOn?'on':'off')+'.','success');
      },function(e){
        if(e&&e.status===409){_importEnabled=null;_readImportSwitch();toast('Someone else changed this just now. Check it and try again.','error');return;}
        toast(e&&e.status===403?'Only an agent can switch the client import on or off.':'Not changed: '+((e&&e.message)||'network error'),'error',10000);
      });
  };
  if(turnOn)showConfirm('Switch the client import back on?\n\nOnly do this to bring in a new set of clients (for example, a book of business you bought). Switch it off again when you are done.',go,{title:'Switch import on',okText:'Switch on'});
  else go();
}
// What a full-application import will add, in counts.
// The longest carrier on file that the plan name starts with (same rule as the server's import).
function _carrierFromPlanName(planName){
  var pn=_carrierKey(planName),best='',len=0;
  (carriers||[]).forEach(function(c){[c.name].concat(c.old_names||[]).forEach(function(n){var k=_carrierKey(n);if(k&&(pn===k||pn.indexOf(k+' ')===0)&&k.length>len){best=c.name;len=k.length;}});});
  return best;
}
function _fullAppSummary(rows,mapping){
  var c={people:0,plans:0,bank:0,card:0,doctors:0,meds:0,carrier:0,covered:0};
  rows.forEach(function(r){
    var d=_importRowToData(r,mapping);
    c.people+=(d.members||[]).length;c.plans+=(d.ancilPlans||[]).length;c.doctors+=(d.doctors||[]).length;c.meds+=(d.meds||[]).length;
    if(d.f_routing||d.f_account)c.bank++;if(d.f_cardNumber)c.card++;if(d.f_planCarrier||(d.f_planName&&_carrierFromPlanName(d.f_planName)))c.carrier++;
    c.covered+=(d.members||[]).filter(function(p){return String(p.insured||'').toLowerCase()==='yes';}).length;
  });
  return 'Full application: '+c.people+' other household member'+(c.people===1?'':'s')+' ('+c.covered+' marked Insured, so on the health plan), '+
    c.plans+' dental/vision/other plan'+(c.plans===1?'':'s')+', '+c.bank+' bank account'+(c.bank===1?'':'s')+', '+c.card+' card'+(c.card===1?'':'s')+
    ', '+c.doctors+' doctor'+(c.doctors===1?'':'s')+', '+c.meds+' medication'+(c.meds===1?'':'s')+'. Carrier known or found from the plan name for '+c.carrier+' of '+rows.length+'.';
}
function retryFailedImportRows(run){
  run=run||_importRun;
  if(!run||run.busy||!run.failed.length)return;
  if(run!==_importRun)return;   // a newer file was chosen since: its retry, not this one
  // Exactly the rows, mapping and duplicate choice that were confirmed, not whatever is on screen now.
  _doImportClients(run.failed.slice(),run.mapping,run.allowDup);
}
// Whether this server checks a file without writing (an older one refuses the empty check, writing nothing).

// Every batch is checked by the server before any is written: problems come back by file line.
function _checkWholeImport(batches,mapping,allowDuplicates){
  var problems=[];
  return batches.reduce(function(chain,b){
    return chain.then(function(){
      return _importBatch(b.rows,mapping,allowDuplicates,true).then(function(res){
        if(res&&res.duplicates&&res.duplicates.length&&!allowDuplicates)
          problems.push('Already in the CRM or repeated in this file: '+_lineList(res.duplicates.map(function(d){return _rowLine(b.rows[d.index])||(b.start+d.index+2);}))+'.');
      },function(e){
        if(e&&e.rowErrors&&e.rowErrors.length)e.rowErrors.forEach(function(x){
          problems.push('Line '+(_rowLine(b.rows[x.index])||(b.start+x.index+2))+': '+(x.field?x.field+' ':'')+x.msg);});
        else throw e;
      });
    });
  },Promise.resolve()).then(function(){return problems;});
}
function _doImportClients(rows,mapping,allowDuplicates){
  var el=document.getElementById('importStatus');
  var total=rows.length;
  if(_importRun&&_importRun.busy){toast('An import is still running.','error');return;}
  var run=_importRun={mapping:mapping,allowDup:!!allowDuplicates,failed:[],busy:true};
  _importFailedRows=run.failed;_importFailedMapping=mapping;_importFailedAllowDup=run.allowDup;
  var batches=[];
  for(var i=0;i<total;i+=IMPORT_BATCH_SIZE)batches.push({start:i,rows:rows.slice(i,i+IMPORT_BATCH_SIZE)});
  var stop=function(text){run.busy=false;if(el){el.innerHTML='';el.style.color='#B91C1C';el.textContent=text;}toast('Nothing was imported.','error',15000);};
  if(el){el.style.color='';el.textContent='Checking all '+total+' rows before importing\u2026';}
  // No whole-file check, no import: a failed check is never read as "this server can't check".
  _checkWholeImport(batches,mapping,allowDuplicates).then(function(problems){
    if(!problems.length)return _writeImport(batches,mapping,allowDuplicates,total,run);
    stop('Nothing was imported. Fix these in the file and choose it again:\n'+problems.slice(0,30).join('\n')+
      (problems.length>30?'\n\u2026 and '+(problems.length-30)+' more':''));
  }).catch(function(e){
    stop('Nothing was imported: the file could not be checked ('+((e&&e.message)||'network error')+'). Try again.');
  });
}
function _writeImport(batches,mapping,allowDuplicates,total,run){
  run=run||{mapping:mapping,allowDup:!!allowDuplicates,failed:[],busy:true};
  var el=document.getElementById('importStatus');
  var imported=0,failures=[],earlier=0,lost=0,goneSince=0;
  // Sequential, not Promise.all: batches share one connection pool, and a failure part-way
  // through should not be racing the batches behind it.
  return batches.reduce(function(chain,b){
    return chain.then(function(){
      if(el)el.textContent='Importing '+(b.start+1)+'\u2013'+(b.start+b.rows.length)+' of '+total+'\u2026';
      return _importBatch(b.rows,mapping,allowDuplicates).then(function(res){
        imported+=(res&&typeof res.inserted==='number')?res.inserted:b.rows.length;
        if(res&&res.already_imported){
          earlier+=(typeof res.inserted==='number'?res.inserted:b.rows.length);
          if(res.since)goneSince+=(res.since.deleted||0)+(res.since.purged||0);
        }
      },function(e){
        // The batch rolled back: report its rows by file line.
        var msg=String((e&&e.message)||e);
        if(e&&e.rowErrors&&e.rowErrors.length)msg+=' '+e.rowErrors.slice(0,10).map(function(x){
          return 'Line '+(_rowLine(b.rows[x.index])||(b.start+x.index+2))+': '+(x.field?x.field+' ':'')+x.msg;}).join('; ')+(e.rowErrors.length>10?'; …':'')+'.';
        if(e&&e.duplicates&&e.duplicates.length)msg+=' Duplicates: '+_lineList(e.duplicates.map(function(d){return _rowLine(b.rows[d.index])||(b.start+d.index+2);}))+
          '. Remove them from the file, or re-import choosing "Import all anyway".';
        // No answer: the batch may have gone in. Sending it again is safe (the server knows its id).
        if(_lostAnswer(e)){lost+=b.rows.length;msg='We could not confirm these went in (no answer came back). Retrying is safe: rows that already went in are recognized and not added twice.';}
        failures.push({lines:b.rows.map(function(r,k){return _rowLine(r)||(b.start+k+2);}),error:msg});
        Array.prototype.push.apply(run.failed,b.rows);
      });
    });
  },Promise.resolve()).then(function(){
    run.busy=false;
    // Signed out meanwhile: nothing is shown or kept for the next person.
    if(_importRun!==run)return;
    // Logged AFTER the run, with the count that actually committed. Logging the attempted total up
    // front recorded "N records imported" even when every batch rolled back and nothing landed.
    // Batches the server already had (an earlier attempt that did go in) count as done, not new.
    var fresh=imported-earlier;
    var earlierNote=earlier?(' '+earlier+' had already gone in on an earlier attempt and were not added again'+(goneSince?(' ('+goneSince+' of them deleted since)'):'')+'.'):'';
    try{logActivity('import',fresh+' of '+total+' client records imported from a file by '+currentUserEmail()+(earlier?(' ('+earlier+' already imported earlier)'):''));}catch(e){}
    if(el){
      el.innerHTML='';
      if(failures.length){
        var ranges=failures.map(function(f){return _lineList(f.lines);}).join('; ');
        el.style.color='#B91C1C';
        el.textContent='Imported '+fresh+' of '+total+'.'+earlierNote+(lost===run.failed.length?' Not confirmed: ':' NOT imported: ')+ranges+' \u2014 '+failures[0].error;
        var btn=document.createElement('button');
        btn.className='btn btn-blue';btn.style.marginLeft='8px';
        btn.textContent='Retry '+run.failed.length+' row'+(run.failed.length===1?'':'s');
        btn.onclick=function(){retryFailedImportRows(run);};
        el.appendChild(btn);
        toast(run.failed.length+' row'+(run.failed.length===1?'':'s')+(lost===run.failed.length?' not confirmed. Retrying is safe.':' did not import.'),'error');
      }else{
        el.style.color='#166534';
        el.textContent='Imported '+fresh+' client'+(fresh===1?'':'s')+'.'+earlierNote;
        toast('Imported '+fresh+' client'+(fresh===1?'':'s')+'.'+earlierNote,'success');
      }
    }
    loadClients();
  });
}

/* Universal quick-search modal (Cmd+K / Ctrl+K). Fuzzy-searches clients by name,
   phone, email, DOB, plan carrier. Keyboard nav + Enter to open. */
var _quickSearchIdx=0;
var _topSearchIdx=0;

// Phone search ignores formatting: "5550101234" finds "(555) 010-1234". Needs 3+ digits and nothing but
// phone punctuation, so a name or date search never turns into a digit search.
function phoneMatches(c,q){
  var raw=String(q||'').trim();
  var qd=raw.replace(/\D/g,'');
  if(qd.length>=3&&/^[\d\s().+\-]+$/.test(raw)){
    return [c.f_phone,c.f_altPhone].some(function(p){var d=String(p||'').replace(/\D/g,'');return d&&(d.indexOf(qd)!==-1||(qd.length===11&&qd[0]==='1'&&d.indexOf(qd.slice(1))!==-1));});
  }
  return String(c.f_phone||'').toLowerCase().indexOf(raw.toLowerCase())!==-1;
}
// Shared matcher for both search surfaces (modal + permanent top bar).
function _searchClients(q){
  q=(q||'').trim().toLowerCase();
  return (clients||[]).filter(function(c){
    if(!q)return true;
    if(phoneMatches(c,q))return true;
    var day=_searchDate(q);
    if(day&&_dobIso(c.f_dob)===day)return true;
    if(memberMatch(c,q))return true;
    var hay=[
      (c.f_firstName||'')+' '+(c.f_lastName||''),
      c.f_phone||'',c.f_email||'',c.f_dob||'',
      c.f_planCarrier||'',c.f_planType||'',c.f_agent||''
    ].join(' ').toLowerCase();
    return hay.indexOf(q)!==-1;
  }).slice(0,10);
}
// Shared result-row markup. hoverJs runs on mouseenter to move the active index.
function _searchRowsHtml(results,activeIdx,hoverFn,pickFn,q){
  return results.map(function(c,i){
    var name=((c.f_firstName||'')+' '+(c.f_lastName||'')).trim()||'Unnamed';
    var note=_memberNote(c,q);
    var sub=[note,c.f_phone,c.f_email,c.f_dob].filter(Boolean).join(' · ');
    var meta=[c.f_planType,c.f_planCarrier,c.f_agent].filter(Boolean).join(' · ');
    return '<div class="qs-row" data-id="'+escHtml(c._id)+'" onmouseenter="'+hoverFn+'('+i+')" onmousedown="'+pickFn+'()" style="padding:9px 14px;cursor:pointer;border-bottom:1px solid var(--border-light);'+(i===activeIdx?'background:var(--accent-tint);':'')+'">'+
      '<div style="font-weight:600;font-size:13px;color:var(--text);">'+escHtml(name)+'</div>'+
      (sub?'<div style="font-size:11px;color:var(--text-muted);margin-top:1px;">'+escHtml(sub)+'</div>':'')+
      (meta?'<div style="font-size:11px;color:var(--text-subtle);margin-top:1px;">'+escHtml(meta)+'</div>':'')+
      '</div>';
  }).join('');
}

/* ---- Modal surface (sidebar Search button + Cmd/Ctrl+K) ---- */
function openQuickSearch(){
  var m=document.getElementById('quickSearchModal');if(!m)return;
  m.style.display='flex';
  var inp=document.getElementById('quickSearchInput');
  inp.value='';_quickSearchIdx=0;
  renderQuickSearch();
  setTimeout(function(){inp.focus();},30);
}
function closeQuickSearch(){var m=document.getElementById('quickSearchModal');if(m)m.style.display='none';}
function _qsHover(i){_quickSearchIdx=i;renderQuickSearch();}
function renderQuickSearch(){
  var q=document.getElementById('quickSearchInput').value||'';
  var box=document.getElementById('quickSearchResults');if(!box)return;
  var results=_searchClients(q);
  if(_quickSearchIdx>=results.length)_quickSearchIdx=Math.max(0,results.length-1);
  if(!results.length){
    box.innerHTML='<div style="padding:24px;text-align:center;color:var(--text-muted);font-size:13px;">'+(q.trim()?'No clients match "'+escHtml(q.trim())+'"':'Start typing to search '+(clients.length||0)+' clients')+'</div>';
    return;
  }
  box.innerHTML=_searchRowsHtml(results,_quickSearchIdx,'_qsHover','pickQuickSearch',q);
}
function pickQuickSearch(){
  var c=_searchClients(document.getElementById('quickSearchInput').value)[_quickSearchIdx];
  if(!c)return;
  closeQuickSearch();
  editClient(c._id);
}

/* ---- Permanent top-bar surface (always visible above every view) ---- */
function closeTopSearch(){
  var box=document.getElementById('topSearchResults');
  if(box)box.style.display='none';
}
function _tsHover(i){_topSearchIdx=i;renderTopSearch();}
function renderTopSearch(){
  var inp=document.getElementById('topSearchInput');
  var box=document.getElementById('topSearchResults');
  if(!inp||!box)return;
  var q=(inp.value||'').trim();
  // Only drop the panel once the user has typed — an empty bar stays quiet.
  if(!q){box.style.display='none';return;}
  var results=_searchClients(q);
  if(_topSearchIdx>=results.length)_topSearchIdx=Math.max(0,results.length-1);
  box.style.display='block';
  box.innerHTML=results.length
    ? _searchRowsHtml(results,_topSearchIdx,'_tsHover','pickTopSearch',q)
    : '<div style="padding:20px;text-align:center;color:var(--text-muted);font-size:13px;">No clients match "'+escHtml(q)+'"</div>';
}
function pickTopSearch(){
  var inp=document.getElementById('topSearchInput');
  var c=_searchClients(inp.value)[_topSearchIdx];
  if(!c)return;
  inp.value='';_topSearchIdx=0;
  closeTopSearch();inp.blur();
  editClient(c._id);
}
function topSearchKey(e){
  var box=document.getElementById('topSearchResults');
  var open=box&&box.style.display!=='none';
  if(e.key==='Escape'){
    e.preventDefault();
    if(open){closeTopSearch();}else{e.target.value='';e.target.blur();}
    return;
  }
  if(!open)return;
  if(e.key==='ArrowDown'){e.preventDefault();_topSearchIdx++;renderTopSearch();}
  else if(e.key==='ArrowUp'){e.preventDefault();_topSearchIdx=Math.max(0,_topSearchIdx-1);renderTopSearch();}
  else if(e.key==='Enter'){e.preventDefault();pickTopSearch();}
}
// Clicking anywhere outside the top-bar search closes its dropdown.
document.addEventListener('mousedown',function(e){
  var wrap=document.querySelector('.app-topbar .ts-wrap');
  if(wrap&&!wrap.contains(e.target))closeTopSearch();
});

// Global keybindings: Cmd/Ctrl+K opens the modal, Esc closes, arrows navigate
document.addEventListener('keydown',function(e){
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'&&_apiToken){
    e.preventDefault();openQuickSearch();return;
  }
  var m=document.getElementById('quickSearchModal');
  if(!m||m.style.display==='none')return;
  if(e.key==='Escape'){e.preventDefault();closeQuickSearch();}
  else if(e.key==='ArrowDown'){e.preventDefault();_quickSearchIdx++;renderQuickSearch();}
  else if(e.key==='ArrowUp'){e.preventDefault();_quickSearchIdx=Math.max(0,_quickSearchIdx-1);renderQuickSearch();}
  else if(e.key==='Enter'){e.preventDefault();pickQuickSearch();}
});
// Click outside the modal-card closes it
document.getElementById('quickSearchModal')&&document.getElementById('quickSearchModal').addEventListener('mousedown',function(e){if(e.target.id==='quickSearchModal')closeQuickSearch();});

/* In-app prompt modal — replaces native prompt() dialogs.
   Usage: showPrompt('Title','Label:','default val',function(val){...}, {okText:'Add'}) */
function showPrompt(title,message,defaultVal,onOk,opts){
  opts=opts||{};
  var modal=document.getElementById('promptModal');if(!modal)return;
  document.getElementById('promptTitle').textContent=title||'Enter value';
  document.getElementById('promptMessage').textContent=message||'';
  var input=document.getElementById('promptInput');
  input.value=defaultVal||'';
  input.placeholder=opts.placeholder||'';
  var okBtn=document.getElementById('promptOkBtn'),cancelBtn=document.getElementById('promptCancelBtn');
  okBtn.textContent=opts.okText||'OK';
  cancelBtn.textContent=opts.cancelText||'Cancel';
  // Replace handlers freshly each open so old callbacks don't stack
  var newOk=okBtn.cloneNode(true),newCancel=cancelBtn.cloneNode(true);
  okBtn.parentNode.replaceChild(newOk,okBtn);
  cancelBtn.parentNode.replaceChild(newCancel,cancelBtn);
  var close=function(){modal.style.display='none';input.onkeydown=null;};
  var submit=function(){var v=input.value;close();if(typeof onOk==='function')onOk(v);};
  newOk.addEventListener('click',submit);
  newCancel.addEventListener('click',function(){close();if(typeof opts.onCancel==='function')opts.onCancel();});
  input.onkeydown=function(e){if(e.key==='Enter'){e.preventDefault();submit();}else if(e.key==='Escape'){close();}};
  modal.style.display='flex';
  setTimeout(function(){input.focus();input.select();},50);
}
// ── Carriers ─────────────────────────────────────────────────────────────────────────────────────
// Each carrier is its own record on the server, with a version. No portal passwords here, ever.
var _carriersState='';            // '' not asked yet, 'loading', 'ready', 'failed'
var _carriersLoose=[];            // carrier names on clients that are not on the list
var _carrierSeq=0;
var _car={id:null,tab:'overview',q:'',sells:'',mk:'',hidden:false,loose:false,plans:null,year:null,st:'',pq:''};
var _CAR_TABS=[['overview','Overview'],['contacts','Contacts'],['appointments','Appointments'],['plans','Plans']];
function _carrierKey(n){return _rlo(n);}
function carrierActive(c){return !!c&&!c.hidden;}
// By its name today or one it used to have.
function _carrierByName(name){
  var k=_carrierKey(name);if(!k)return null;
  var all=carriers||[];
  return all.filter(function(c){return _carrierKey(c.name)===k;})[0]||all.filter(function(c){return (c.old_names||[]).some(function(n){return _carrierKey(n)===k;});})[0]||null;
}
function loadCarriers(){
  if(!_apiToken)return Promise.resolve();
  var gen=_sessionGen,seq=_carrierSeq;
  if(_carriersState!=='ready')_carriersState='loading';
  return fetch(API_BASE+'/health-carriers',{headers:apiHeaders()}).then(_apiOk).then(function(r){return r.json();}).then(function(d){
    if(gen!==_sessionGen)return;
    if(seq!==_carrierSeq)return loadCarriers();   // something was saved meanwhile: this answer is older
    carriers=d.carriers||[];_carriersLoose=d.not_listed||[];_carriersState='ready';
    _carDraw();showAppointmentNote();
  }).catch(function(){
    if(gen!==_sessionGen)return;
    if(_carriersState!=='ready')_carriersState='failed';
    _carDraw();
  });
}
function _carPost(path,body){
  return fetch(API_BASE+path,{method:'POST',headers:apiHeaders(),body:JSON.stringify(body)}).then(_apiOk).then(function(r){return r.json();});
}
function _carPut(c){
  _carrierSeq++;
  carriers=(carriers||[]).filter(function(x){return x.id!==c.id;}).concat([c]).sort(function(a,b){return String(a.name).localeCompare(String(b.name));});
  _carDraw();
  return c;
}
// A new name asks first when something has the old one. send(extra) makes the save; extra carries the yes.
function _askRename(send){
  return send({}).catch(function(e){
    if(!e.rename)throw e;
    return new Promise(function(yes,no){
      var modal=document.getElementById('carrierModal'),was=modal&&modal.style.display;
      if(modal)modal.style.display='none';
      var n=e.rename.clients,on=e.rename.on||n+' client'+(n===1?'':'s');
      showConfirm('This changes "'+e.rename.from+'" to "'+e.rename.to+'" on '+on+'. Past plans and history keep the old name.',
        function(){if(modal)modal.style.display=was;send({clients:n,tasks:e.rename.tasks}).then(yes,no);},
        {title:'Change the name on '+(n?'clients':'tasks')+'?',okText:'Change '+on,danger:false,onCancel:function(){if(modal)modal.style.display=was;no(_carSay('Not changed.'));}});
    });
  });
}
// Saves only what changed.
function _carSave(c,body){
  return _askRename(function(extra){return _carPost('/health-carriers/'+c.id,Object.assign({expected_version:c.version},body,extra));
  }).then(function(now){
    if(now.clients_changed)loadClients();
    return _carPut(now);
  },function(e){
    if(e.current){_carPut(e.current);throw _carSay('Someone else changed this carrier just now. Close this to see their version, then make your change again.');}
    throw e;
  });
}
function _carSay(m){var e=new Error(m);e.say=true;return e;}
function _carErr(e){return e&&(e.status||e.say)?e.message:'Not saved. Check your connection and try again.';}

// ── The one form everything here uses ──
// fields: [key, label, type or list of choices, hint]. save(values) returns a promise, or a message when something is wrong.
// hide: {text, run}, a second button. note: a line under the boxes.
var _carForm=null;
function openCarForm(o){
  _carForm=o;
  var m=document.getElementById('carrierModal');if(!m)return;
  document.getElementById('carrierModalTitle').textContent=o.title;
  document.getElementById('cf_fields').innerHTML=o.fields.map(function(f){
    var v=o.values&&o.values[f[0]]!=null?o.values[f[0]]:'',id='cf_'+f[0],box;
    if(Array.isArray(f[2]))box='<select id="'+id+'">'+f[2].map(function(x){var p=Array.isArray(x)?x:[x,x];return '<option value="'+escHtml(p[0])+'"'+(String(p[0])===String(v)?' selected':'')+'>'+escHtml(p[1])+'</option>';}).join('')+'</select>';
    else if(f[2]==='long')box='<textarea id="'+id+'" rows="4">'+escHtml(v)+'</textarea>';
    else box='<input id="'+id+'" type="'+(f[2]||'text')+'" value="'+escHtml(v)+'" autocomplete="off">';
    return '<label for="'+id+'"><span>'+escHtml(f[1])+'</span>'+box+(f[3]?'<small>'+escHtml(f[3])+'</small>':'')+'</label>';
  }).join('');
  document.getElementById('cf_error').textContent='';
  document.getElementById('cf_note').textContent=o.note||'';
  document.getElementById('cf_save').disabled=false;
  var rm=document.getElementById('cf_remove');rm.style.display=o.remove?'':'none';rm.disabled=false;rm.textContent=o.removeText||'Remove';
  var hd=document.getElementById('cf_hide');hd.style.display=o.hide?'':'none';hd.disabled=false;hd.textContent=o.hide?o.hide.text:'';
  m.style.display='flex';
  setTimeout(function(){var x=m.querySelector('#cf_fields input,#cf_fields select,#cf_fields textarea');if(x)x.focus();},30);
}
function closeCarForm(){var m=document.getElementById('carrierModal');if(m)m.style.display='none';_carForm=null;}
function _carFormRun(work){
  var o=_carForm;if(!o)return;
  var err=document.getElementById('cf_error'),btns=['cf_save','cf_remove','cf_hide'].map(function(id){return document.getElementById(id);});
  var busy=function(b){btns.forEach(function(x){x.disabled=b;});};
  err.textContent='';
  var p=work(o);
  if(typeof p==='string'){err.textContent=p;return;}
  busy(true);
  return p.then(function(){if(_carForm===o)closeCarForm();},function(e){if(_carForm===o){busy(false);err.textContent=_carErr(e);}});
}
function saveCarForm(){
  return _carFormRun(function(o){
    var v={};o.fields.forEach(function(f){v[f[0]]=String(document.getElementById('cf_'+f[0]).value||'').trim();});
    return o.save(v);
  });
}
function removeCarForm(){return _carFormRun(function(o){return o.remove();});}
function hideCarForm(){return _carFormRun(function(o){return o.hide.run();});}
document.addEventListener('keydown',function(e){
  var m=document.getElementById('carrierModal');
  if(!m||m.style.display==='none'||!_carForm)return;
  if(e.key==='Escape')closeCarForm();
  else if(e.key==='Enter'&&e.target.tagName==='INPUT'&&m.contains(e.target)&&!document.getElementById('cf_save').disabled){e.preventDefault();saveCarForm();}
});

// ── The list ──
function addCarrier(){
  var key=_newOpId();
  openCarForm({title:'Add a carrier',fields:[['name','Name'],['support_phone','Agent support phone'],['portal_url','Login page','text','The full address, starting with https://. Never a password.']],values:{},
    save:function(v){
      if(!v.name)return 'Give the carrier a name.';
      return _carPost('/health-carriers',Object.assign({create_key:key},v)).then(function(c){_carPut(c);openCarrier(c.id);});
    }});
}
function openCarrier(id,tab){
  if(_car.id!==id)Object.assign(_car,{plans:null,year:null,st:'',pq:'',mk:''});
  // On a phone the menu comes first, then the part picked from it.
  _car.id=id;_car.tab=tab||(window.matchMedia&&window.matchMedia('(max-width:720px)').matches?'':'overview');
  _carDraw();
  var main=document.querySelector('.main');if(main)main.scrollTop=0;
}
function closeCarrier(){_car.id=null;_carDraw();}
function _carNow(){return (carriers||[]).filter(function(c){return c.id===_car.id;})[0]||null;}
function _carTel(p){var d=String(p||'').replace(/[^\d+]/g,'');return p?'<a href="tel:'+escHtml(d)+'">'+escHtml(p)+'</a>':'';}
function _webLink(u,text){return /^https?:\/\/[^\s"'<>]+$/i.test(String(u||''))?'<a href="'+escHtml(u)+'" target="_blank" rel="noopener noreferrer">'+escHtml(text)+'</a>':'';}
function carrierMatches(c,q){
  q=_rlo(q);if(!q)return true;
  var hay=[c.name,c.support_phone,c.support_email,c.notes].concat(c.old_names||[],
    (c.states||[]).map(function(s){return s.state+' '+(s.local_name||'')+' '+(s.member_phone||'');}),(c.contacts||[]).map(function(p){return p.name+' '+(p.phone||'')+' '+(p.email||'');}));
  return hay.some(function(v){return _rlo(v).indexOf(q)>=0;});
}
// A carrier with no plans loaded and no Medicare appointment counts as Marketplace.
function _carSells(c,what){
  var on=(c.markets||[]).concat((c.appointments||[]).map(function(a){return a.market||'aca';}));
  return !what||(what==='medicare'?on.indexOf('medicare')>=0:!on.length||on.indexOf('aca')>=0);
}
function renderCarriers(){_carDraw();}
function _carDraw(){
  var box=document.getElementById('carrierList');if(!box)return;
  var c=_car.id!=null?_carNow():null;
  if(_car.id!=null&&!c&&_carriersState==='ready')_car.id=null;
  document.getElementById('carrierListBar').style.display=c?'none':'';
  document.getElementById('carrierPage').style.display=c?'':'none';
  document.getElementById('carrierListWrap').style.display=c?'none':'';
  if(c){_carPageDraw(c);return;}
  document.getElementById('carrierPage').innerHTML='';
  if(_carriersState!=='ready'){
    box.innerHTML=_carriersState==='failed'?'<p class="cr-none">The carriers could not be loaded. <button type="button" class="link-btn" data-car-retry>Try again</button></p>':'<p class="cr-none">Loading…</p>';
    document.getElementById('carrierLoose').innerHTML='';
    return;
  }
  var some=(carriers||[]).filter(function(x){return x.hidden;}).length,tick=document.getElementById('carrierShowHiddenWrap');
  tick.style.display=some?'':'none';if(!some)_car.hidden=false;
  var rows=(carriers||[]).filter(function(x){return (_car.hidden||!x.hidden)&&_carSells(x,_car.sells)&&carrierMatches(x,_car.q);});
  _carLooseDraw();
  if(!rows.length){box.innerHTML='<p class="cr-none">'+((carriers||[]).length?'No carriers match.':'No carriers yet.')+'</p>';return;}
  box.innerHTML='<table class="cr-list"><thead><tr><th>Carrier</th><th>Agent support</th><th></th></tr></thead><tbody>'+rows.map(function(x){
    return '<tr data-car="'+x.id+'"><td><button type="button" class="cr-name">'+escHtml(x.name)+'</button>'+(x.hidden?'<span class="cr-tag">Hidden</span>':'')+'</td>'+
      '<td>'+_carTel(x.support_phone)+'</td><td class="cr-login">'+_webLink(x.portal_url,'Log in')+'</td></tr>';
  }).join('')+'</tbody></table>';
}
// Carrier names on clients that match nothing here. A person says which carrier each one is.
function _carLooseDraw(){
  var box=document.getElementById('carrierLoose'),n=_carriersLoose.length;
  if(!n){box.innerHTML='';return;}
  box.innerHTML='<div class="cr-loose"><button type="button" class="link-btn" data-loose-open>'+n+' carrier name'+(n===1?'':'s')+' on clients '+(n===1?'is':'are')+' not on this list</button>'+
    (_car.loose?_carriersLoose.map(function(name,i){
      return '<div class="cr-loose-row"><b>'+escHtml(name)+'</b><select data-loose-same="'+i+'" aria-label="Which carrier is '+escHtml(name)+'"><option value="">Same as…</option>'+
        (carriers||[]).map(function(c){return '<option value="'+c.id+'">'+escHtml(c.name)+'</option>';}).join('')+'</select><button type="button" class="btn" data-loose-add="'+i+'">Add as a new carrier</button></div>';
    }).join(''):'')+'</div>';
}
function _carLooseDone(name){_carriersLoose=_carriersLoose.filter(function(n){return n!==name;});_carDraw();}
function _carLooseSame(name,id){
  var c=(carriers||[]).filter(function(x){return x.id===id;})[0];if(!c)return;
  _carSave(c,{also_called:name}).then(function(){_carLooseDone(name);toast('"'+name+'" is now '+c.name+'.','success');},function(e){_carDraw();if(e.message!=='Not changed.')toast(_carErr(e),'error');});
}
function _carLooseAdd(name){
  _carPost('/health-carriers',{create_key:_newOpId(),name:name}).then(function(c){_carPut(c);_carLooseDone(name);toast(name+' added.','success');},function(e){toast(_carErr(e),'error');});
}

// ── One carrier ──
function _carRow(key,label,value,html){
  return '<button type="button" class="cr-row" data-car-edit="'+key+'"><span class="cr-label">'+escHtml(label)+'</span><span class="cr-value">'+(html||escHtml(value||'Add'))+'</span><span class="cr-arrow" aria-hidden="true">›</span></button>';
}
var _CAR_EDIT={
  name:['Name','text','The old name still works for imports.'],
  support_phone:['Agent support phone'],support_email:['Agent support email','email'],
  portal_url:['Login page','text','The full address, starting with https://. Never a password.'],
  website:['Website','text','The full address, starting with https://'],notes:['Notes','long']
};
function _carPageDraw(c){
  var box=document.getElementById('carrierPage'),keep=document.activeElement&&document.activeElement.id==='carPlanSearch'?document.activeElement.selectionStart:null;
  var tab=_car.tab||'overview';
  box.innerHTML='<div class="topbar cr-top"><button type="button" class="link-btn" data-car-back>All carriers</button><h2>'+escHtml(c.name)+(c.hidden?'<span class="cr-tag">Hidden</span>':'')+'</h2></div>'+
    '<div class="cr-page'+(_car.tab?'':' cr-menu-first')+'"><nav class="cr-menu" aria-label="'+escHtml(c.name)+'">'+_CAR_TABS.map(function(t){
      return '<button type="button" data-car-tab="'+t[0]+'"'+(t[0]===tab?' class="on" aria-current="page"':'')+'>'+t[1]+'</button>';}).join('')+'</nav>'+
    '<div class="cr-body"><button type="button" class="link-btn cr-to-menu" data-car-menu>Back</button>'+({overview:_carOverview,contacts:_carContacts,appointments:_carAppointments,plans:_carPlansHtml}[tab])(c)+'</div></div>';
  if(keep!=null){var s=document.getElementById('carPlanSearch');if(s){s.focus();s.setSelectionRange(keep,keep);}}
  if(_car.tab==='plans'&&!_car.plans)_carLoadPlans(c.id);
}
function _carHead(title,add,label){return '<div class="cr-head"><h3>'+title+'</h3>'+(add?'<button type="button" class="btn" data-car-add="'+add+'">'+label+'</button>':'')+'</div>';}
function _carOverview(c){
  // Rows with something to call or open show it as a link beside the row's edit button.
  var link=function(key,label,html){return '<div class="cr-line">'+_carRow(key,label,'',html?'<i></i>':'')+(html?'<span class="cr-live">'+html+'</span>':'')+'</div>';};
  return '<div class="cr-rows">'+_carRow('name','Name',c.name)+link('support_phone','Agent support phone',_carTel(c.support_phone))+
    link('support_email','Agent support email',c.support_email?'<a href="mailto:'+escHtml(c.support_email)+'">'+escHtml(c.support_email)+'</a>':'')+
    link('portal_url','Login page',_webLink(c.portal_url,'Log in'))+link('website','Website',_webLink(c.website,String(c.website||'').replace(/^https?:\/\//,'').replace(/\/$/,'')))+
    _carRow('notes','Notes',c.notes)+'</div>'+
    ((c.old_names||[]).length?'<p class="cr-note">Also known as '+escHtml(c.old_names.join(', '))+'.</p>':'')+
    _carHead('States','states','Add a state')+
    ((c.states||[]).length?'<table class="cr-table"><thead><tr><th>State</th><th>Member phone</th><th>Name there</th><th></th></tr></thead><tbody>'+c.states.map(function(s,i){
      return '<tr><td>'+escHtml(s.state)+'</td><td>'+(_carTel(s.member_phone)||'<span class="cr-quiet">Not confirmed</span>')+'</td><td>'+escHtml(s.local_name||c.name)+(s.note?'<div class="cr-quiet">'+escHtml(s.note)+'</div>':'')+'</td>'+
        '<td class="cr-end"><button type="button" class="link-btn" data-car-item="states|'+i+'" aria-label="Change '+escHtml(s.state)+'">Change</button></td></tr>';
    }).join('')+'</tbody></table>':'<p class="cr-note">No states yet.</p>')+
    '<div class="cr-foot"><button type="button" class="btn" data-car-hide>'+(c.hidden?'Show this carrier again':'Hide this carrier')+'</button><button type="button" class="btn btn-red" data-car-delete>Delete</button></div>';
}
function _carContacts(c){
  return _carHead('Contacts','contacts','Add a contact')+((c.contacts||[]).length?'<table class="cr-table"><tbody>'+c.contacts.map(function(p,i){
    return '<tr><td><b>'+escHtml(p.name)+'</b><div class="cr-quiet">'+escHtml([p.role,p.states].filter(Boolean).join(', '))+'</div></td><td>'+_carTel(p.phone)+'</td>'+
      '<td>'+(p.email?'<a href="mailto:'+escHtml(p.email)+'">'+escHtml(p.email)+'</a>':'')+(p.note?'<div class="cr-quiet">'+escHtml(p.note)+'</div>':'')+'</td>'+
      '<td class="cr-end"><button type="button" class="link-btn" data-car-item="contacts|'+i+'" aria-label="Change '+escHtml(p.name)+'">Change</button></td></tr>';
  }).join('')+'</tbody></table>':'<p class="cr-note">No contacts yet.</p>');
}
function _carAppointments(c){
  return _carHead('Appointments','appointments','Add an appointment')+((c.appointments||[]).length?'<table class="cr-table"><thead><tr><th>Agent</th><th>For</th><th>State</th><th>Writing number</th><th>Status</th><th></th></tr></thead><tbody>'+c.appointments.map(function(a,i){
    return '<tr><td>'+escHtml(a.agent)+'</td><td>'+_MARKETS[a.market||'aca']+'</td><td>'+escHtml(a.state)+'</td><td>'+escHtml(a.writing_number||'')+'</td><td>'+escHtml(a.status)+'</td>'+
      '<td class="cr-end"><button type="button" class="link-btn" data-car-item="appointments|'+i+'" aria-label="Change '+escHtml(a.agent+' '+a.state)+'">Change</button></td></tr>';
  }).join('')+'</tbody></table>':'<p class="cr-note">None yet. Once there is one, a client\'s page reminds you when the agent has no active appointment in the client\'s state.</p>');
}
var _MARKETS={aca:'Marketplace',medicare:'Medicare'};
// Add or change one line of a carrier's states, contacts or appointments. The list is saved whole.
function _carItem(c,kind,i){
  var list=(c[kind]||[]).slice(),was=i==null?null:list[i];
  if(i!=null&&!was)return;
  var agents=[''].concat((_settingsAgents||[]).slice());if(was&&was.agent&&agents.indexOf(was.agent)<0)agents.push(was.agent);
  var forms={
    states:['state',[['state','State','text','Two letters, like MI'],['member_phone','Member phone'],['local_name','Name there','text','Only if it differs'],['note','Note']]],
    contacts:['contact',[['name','Name'],['role','Role','text','For example Broker manager'],['phone','Phone'],['email','Email','email'],['states','States','text','For example MI, OH'],['note','Note']]],
    appointments:['appointment',[['agent','Agent',agents],['market','For',[['aca','Marketplace'],['medicare','Medicare']].concat(was?[]:[['both','Both']])],['state',was?'State':'States','text',was?'Two letters, like MI':'For example MI, OH'],['writing_number','Writing number'],['status','Status',['Active','Pending','Ended']]]]
  };
  var f=forms[kind],save=function(next){var b={};b[kind]=next;return _carSave(c,b);};
  openCarForm({title:(was?'Change ':'Add ')+(was?'':/^[aeiou]/.test(f[0])?'an ':'a ')+f[0],fields:f[1],values:was||{status:'Active',market:_carSells(c,'aca')?_carSells(c,'medicare')?'both':'aca':'medicare'},
    save:function(v){
      if(kind==='appointments'&&!v.agent)return 'Pick the agent.';
      if(was){list[i]=v;return save(list);}
      if(kind!=='appointments')return save(list.concat([v]));
      var sts=v.state.toUpperCase().split(/[^A-Z]+/).filter(Boolean);
      if(!sts.length)return 'Type the state, like MI.';
      var fors=v.market==='both'?['aca','medicare']:[v.market];
      return save(list.concat.apply(list,sts.map(function(s){return fors.map(function(m){return Object.assign({},v,{state:s,market:m});});})));
    },
    remove:was?function(){list.splice(i,1);return save(list);}:null});
}
function _carEditField(c,key){
  var f=_CAR_EDIT[key];if(!f)return;
  var values={};values[key]=c[key];
  openCarForm({title:f[0],fields:[[key,f[0],f[1],f[2]]],values:values,save:function(v){return _carSave(c,v);}});
}
function _carDelete(c){
  showConfirm('Delete '+c.name+'? Only a carrier no client has ever had can be deleted. Otherwise hide it.',function(){
    _carPost('/health-carriers/'+c.id+'/delete',{expected_version:c.version}).then(function(){
      _carrierSeq++;carriers=carriers.filter(function(x){return x.id!==c.id;});closeCarrier();toast(c.name+' deleted.','success');
    },function(e){if(e.current)_carPut(e.current);toast(e.status?e.message:'Not deleted. Check your connection and try again.','error',8000);});
  },{title:'Delete carrier',okText:'Delete'});
}

// ── A carrier's plans, by year ──
function _carLoadPlans(id){
  var gen=_sessionGen;_car.plans={id:id,state:'loading',list:[]};
  fetch(API_BASE+'/health-plan-catalog?carrier='+encodeURIComponent(id),{headers:apiHeaders()}).then(_apiOk).then(function(r){return r.json();}).then(function(d){
    if(gen!==_sessionGen||!_car.plans||_car.plans.id!==id)return;
    _car.plans={id:id,state:'ready',list:d.plans||[]};_carDraw();
  }).catch(function(){if(gen===_sessionGen&&_car.plans&&_car.plans.id===id){_car.plans.state='failed';_carDraw();}});
}
function _planFacts(p){return [p.medicare_kind,p.plan_type,p.metal_level,p.snp].filter(Boolean).join(' ');}
function _stars(v){return v==null||v===''?'':v+(Number(v)===1?' star':' stars');}
// A premium: whole dollars as they are, cents with both digits.
function _perMonth(v){return v==null||v===''?'':Number(v)%1?_moneyText(v):_money0(v);}
function _money0(v){return v==null||v===''?'':'$'+Number(v).toLocaleString('en-US',{maximumFractionDigits:2});}
function _carPlansHtml(){
  var d=_car.plans;
  if(!d||d.state==='loading')return _carHead('Plans')+'<p class="cr-note">Loading…</p>';
  if(d.state==='failed')return _carHead('Plans')+'<p class="cr-note">The plans could not be loaded. <button type="button" class="link-btn" data-plans-retry>Try again</button></p>';
  var head=_carHead('Plans','plan','Add a plan');
  if(!d.list.length)return head+'<p class="cr-note">No plans yet. healthcare.gov does not list plans for California, Georgia or Illinois, so add those here if you want them.</p>';
  var kinds=['aca','medicare'].filter(function(m){return d.list.some(function(p){return (p.market||'aca')===m;});});
  if(kinds.indexOf(_car.mk)<0)_car.mk=kinds[0];
  var med=_car.mk==='medicare',list=d.list.filter(function(p){return (p.market||'aca')===_car.mk;});
  var years=_uniqSorted(list.map(function(p){return p.plan_year;})).reverse();
  if(years.indexOf(String(_car.year))<0)_car.year=years[0];
  var inYear=list.filter(function(p){return String(p.plan_year)===String(_car.year);});
  var states=_uniqSorted(inYear.map(function(p){return p.state;}));
  if(_car.st&&states.indexOf(_car.st)<0)_car.st='';
  var q=_rlo(_car.pq).split(' ').filter(Boolean);
  var rows=inYear.filter(function(p){
    var hay=_rlo([p.plan_name,p.gov_plan_id,_planFacts(p)].join(' '));
    return (!_car.st||!p.state||p.state===_car.st)&&q.every(function(w){return hay.indexOf(w)>=0;});
  });
  var shown=rows.slice(0,100);
  return head+'<div class="cr-tools">'+(kinds.length>1?'<span class="cr-years" role="group" aria-label="Kind">'+kinds.map(function(m){return '<button type="button" data-plan-market="'+m+'"'+(m===_car.mk?' class="on" aria-pressed="true"':'')+'>'+_MARKETS[m]+'</button>';}).join('')+'</span>':'')+'<span class="cr-years" role="group" aria-label="Year">'+years.map(function(y){return '<button type="button" data-plan-year="'+escHtml(y)+'"'+(String(y)===String(_car.year)?' class="on" aria-pressed="true"':'')+'>'+escHtml(y)+'</button>';}).join('')+'</span>'+
    (states.length>1?'<select id="carPlanState" aria-label="State"><option value="">Every state</option>'+states.map(function(s){return '<option'+(s===_car.st?' selected':'')+'>'+escHtml(s)+'</option>';}).join('')+'</select>':'')+
    '<input id="carPlanSearch" placeholder="Find a plan" aria-label="Find a plan" value="'+escHtml(_car.pq)+'"></div>'+
    (rows.length?'<table class="cr-table cr-plans"><thead><tr><th>Plan</th><th>State</th>'+(med?'<th class="num">Premium</th><th class="num">Drug deductible</th>':'<th class="num">Deductible</th>')+'<th class="num">MOOP</th>'+(med?'<th class="num">Stars</th>':'')+'</tr></thead><tbody>'+shown.map(function(p){
      return '<tr><td><button type="button" class="cr-name" data-plan="'+p.id+'">'+escHtml(p.plan_name)+'</button><div class="cr-quiet">'+escHtml([_planFacts(p),p.source==='own'?_ownPlanTag(p):'',med?p.gov_plan_id:'',p.sanctioned?'Under a Medicare sanction':'',p.hidden?'Hidden':''].filter(Boolean).join(', '))+'</div></td>'+
        '<td>'+escHtml(p.state||'Every state')+'</td>'+(med?'<td class="num">'+_perMonth(p.premium)+'</td><td class="num">'+_money0(p.drug_deductible)+'</td>':'<td class="num">'+_money0(p.deductible)+'</td>')+'<td class="num">'+_money0(p.moop)+'</td>'+(med?'<td class="num">'+escHtml(p.star_rating==null?'':p.star_rating)+'</td>':'')+'</tr>';
    }).join('')+'</tbody></table>'+(rows.length>shown.length?'<p class="cr-note">Showing 100 of '+rows.length+'. Pick a state or type part of the name.</p>':''):'<p class="cr-note">No plans match.</p>');
}
function _ownPlanTag(p){return p.market==='medicare'?'Added by hand':'Off-market';}
var _SILVER=[['','Regular'],['73','73'],['87','87'],['94','94']];
// Each Silver version has its own benefits summary. When only the regular one is known, the link says so.
function _planLinks(p){return [_webLink(p.benefits_url,'Benefits summary'+(p.silver&&p.benefits_for!==p.silver?' (regular Silver only)':'')),_webLink(p.brochure_url,'Brochure'),_webLink(p.formulary_url,'Drug list'),_webLink(p.network_url,'Find a doctor')].filter(Boolean).join('');}
function _carPlanPut(p){_car.plans.list=_car.plans.list.filter(function(x){return x.id!==p.id;}).concat([p]).sort(function(a,b){return String(a.state||'').localeCompare(String(b.state||''))||String(a.plan_name).localeCompare(String(b.plan_name));});_carDraw();}
function _carPlanSave(p,body){
  return _carPost('/health-plan-catalog/'+p.id,Object.assign({expected_version:p.version},body)).then(_carPlanPut,function(e){if(e.current)_carPlanPut(e.current);throw e;});
}
function _carPlanForm(c,p){
  var y=new Date().getFullYear(),years=[y+1,y,y-1].map(String);if(p&&years.indexOf(String(p.plan_year))<0)years.push(String(p.plan_year));
  var key=_newOpId(),pick=function(list){return [['','Pick one']].concat(list);};
  openCarForm({title:p?'Change plan':'Add a plan',values:p?Object.assign({},p,{kind:p.medicare_kind||p.plan_type}):{plan_year:String(_car.year||(new Date().getMonth()>=9?y+1:y)),state:_car.st},
    fields:[['plan_name','Plan name'],['plan_year','Year',years],['state','State','text','Leave blank for every state'],['kind','Type',pick(['PPO','HMO','EPO','POS',['Med Supp','Medigap (Med Supp)'],['MAPD','Medicare Advantage with drugs'],['MA','Medicare Advantage, no drugs'],['PDP','Medicare drug plan (PDP)']])],['metal_level','Level',pick(['Bronze','Silver','Gold','Platinum','Catastrophic'])],
      ['deductible','Deductible'],['moop','MOOP'],['benefits_url','Benefits summary link'],['brochure_url','Brochure link']],
    save:function(v){
      if(!v.plan_name)return 'Give the plan a name.';
      // One list of types; a Medicare one puts the plan with the Medicare plans.
      var mk=/^(Med Supp|MAPD|MA|PDP)$/.test(v.kind);v.medicare_kind=mk?v.kind:'';v.plan_type=mk?'':v.kind;delete v.kind;
      return p?_carPlanSave(p,v):_carPost('/health-plan-catalog',Object.assign({create_key:key,carrier_id:c.id},v)).then(function(n){_car.year=String(n.plan_year);_car.mk=n.market||'aca';_carPlanPut(n);});
    },
    remove:p?function(){return _carPost('/health-plan-catalog/'+p.id+'/delete',{expected_version:p.version}).then(function(){_car.plans.list=_car.plans.list.filter(function(x){return x.id!==p.id;});_carDraw();});}:null});
}
var _planShown=null;
function _openPlan(p){
  var m=document.getElementById('planInfoModal');_planShown=p;
  document.getElementById('planInfoTitle').textContent=p.plan_name;
  var own=p.variants&&['73','87','94'].some(function(v){return p.variants[v]&&p.variants[v].sbc;});
  var line=function(label,x){return '<tr><td>'+label+'</td><td class="num">'+_money0(x.deductible!=null?x.deductible:x.ded)+'</td><td class="num">'+_money0(x.moop)+'</td><td class="num">'+_money0(x.family_deductible!=null?x.family_deductible:x.fded)+'</td><td class="num">'+_money0(x.family_moop!=null?x.family_moop:x.fmoop)+'</td>'+(own?'<td>'+_webLink(x.sbc||x.benefits_url,'Open')+'</td>':'')+'</tr>';};
  var med=p.market==='medicare',fact=function(label,v){return v?'<tr><td>'+label+'</td><td>'+escHtml(v)+'</td></tr>':'';};
  document.getElementById('planInfoBody').innerHTML='<p>'+escHtml([p.plan_year,p.state||'Every state',_planFacts(p),p.source==='own'?_ownPlanTag(p):'Plan ID '+p.gov_plan_id].filter(Boolean).join(', '))+'</p>'+
    (p.sanctioned?'<div class="rv-warn">Medicare has this plan under a sanction. Check before using it.</div>':'')+
    (med?'<table class="cr-table"><tbody>'+fact('Premium',_perMonth(p.premium))+fact('Deductible',_money0(p.deductible))+fact('Drug deductible',_money0(p.drug_deductible))+fact('MOOP, in network',_money0(p.moop))+fact('Star rating',_stars(p.star_rating))+
      fact('Only for',p.snp==='D-SNP'?'People with both Medicare and Medicaid':p.snp?'People with: '+(p.snp_for||'a chronic condition'):'')+'</tbody></table><div class="cr-links">'+_planLinks(p)+'</div>':
    '<div class="cr-scroll"><table class="cr-table"><thead><tr><th></th><th class="num">Deductible</th><th class="num">MOOP</th><th class="num">Family deductible</th><th class="num">Family MOOP</th>'+(own?'<th>Benefits summary</th>':'')+'</tr></thead><tbody>'+
    line(p.variants?'Regular':'Amounts',p)+(p.variants?['73','87','94'].map(function(v){return p.variants[v]?line('Silver '+v,p.variants[v]):'';}).join(''):'')+'</tbody></table></div>'+
    (p.drug_deductible!=null?'<p class="cr-note">Separate drug deductible: '+_money0(p.drug_deductible)+'</p>':'')+'<div class="cr-links">'+_planLinks(own?Object.assign({},p,{benefits_url:''}):p.variants?Object.assign({},p,{silver:'any'}):p)+'</div>');
  document.getElementById('planInfoHide').textContent=p.hidden?'Show this plan again':'Hide this plan';
  document.getElementById('planInfoEdit').style.display=p.source==='own'?'':'none';
  m.style.display='flex';
}
function closePlanInfo(){document.getElementById('planInfoModal').style.display='none';_planShown=null;}
function hideShownPlan(){var p=_planShown;closePlanInfo();if(p)_carPlanSave(p,{hidden:!p.hidden}).catch(function(e){toast(_carErr(e),'error');});}
function editShownPlan(){var p=_planShown;closePlanInfo();if(p)_carPlanForm(_carNow(),p);}

document.addEventListener('click',function(e){
  var view=document.getElementById('viewCarriers');if(!view||!view.contains(e.target))return;
  var hit=function(a){var el=e.target.closest('['+a+']');return el&&view.contains(el)?el:null;},el,c=_carNow();
  if((el=hit('data-car'))){if(!e.target.closest('a'))openCarrier(+el.dataset.car);}
  else if(hit('data-car-retry')){_carriersState='';loadCarriers();_carDraw();}
  else if(hit('data-loose-open')){_car.loose=!_car.loose;_carDraw();}
  else if((el=hit('data-loose-add')))_carLooseAdd(_carriersLoose[+el.dataset.looseAdd]);
  else if(!c)return;
  else if(hit('data-car-back'))closeCarrier();
  else if(hit('data-car-menu')){_car.tab='';_carDraw();}
  else if((el=hit('data-car-tab'))){_car.tab=el.dataset.carTab;_carDraw();}
  else if((el=hit('data-car-edit')))_carEditField(c,el.dataset.carEdit);
  else if((el=hit('data-car-add'))){if(el.dataset.carAdd==='plan')_carPlanForm(c,null);else _carItem(c,el.dataset.carAdd,null);}
  else if((el=hit('data-car-item'))){var x=el.dataset.carItem.split('|');_carItem(c,x[0],+x[1]);}
  else if(hit('data-car-hide'))_carSave(c,{hidden:!c.hidden}).catch(function(err){toast(_carErr(err),'error');});
  else if(hit('data-car-delete'))_carDelete(c);
  else if(hit('data-plans-retry')){_car.plans=null;_carDraw();}
  else if((el=hit('data-plan-market'))){_car.mk=el.dataset.planMarket;_car.year=null;_carDraw();}
  else if((el=hit('data-plan-year'))){_car.year=el.dataset.planYear;_carDraw();}
  else if((el=hit('data-plan')))_openPlan(_car.plans.list.filter(function(p){return p.id===+el.dataset.plan;})[0]);
});
document.addEventListener('input',function(e){
  if(e.target.id==='carrierSearch'){_car.q=e.target.value;_carDraw();}
  else if(e.target.id==='carPlanSearch'){_car.pq=e.target.value;_carDraw();}
});
document.addEventListener('change',function(e){
  var t=e.target;
  if(t.id==='carrierSells'){_car.sells=t.value;_carDraw();}
  else if(t.id==='carrierShowHidden'){_car.hidden=t.checked;_carDraw();}
  else if(t.id==='carPlanState'){_car.st=t.value;_carDraw();}
  else if(t.dataset&&t.dataset.looseSame!==undefined&&t.value)_carLooseSame(_carriersLoose[+t.dataset.looseSame],+t.value);
  else if(t.id==='f_planCarrier'||t.id==='f_agent'||t.id==='f_resSt')showAppointmentNote();
});

// ── On a client ──
// A reminder only: it never stops a save. Quiet for a carrier with no appointments filled in.
function appointmentNote(carrier,agent,state,medicare){
  var c=_carrierByName(carrier),st=String(state||'').trim().toUpperCase(),who=String(agent||'').trim();
  var mine=((c&&c.appointments)||[]).filter(function(a){return (a.market==='medicare')===!!medicare;});
  if(!mine.length||!who||!/^[A-Z]{2}$/.test(st))return '';
  var ok=mine.some(function(a){return a.status==='Active'&&a.state===st&&_rlo(a.agent)===_rlo(who);});
  return ok?'':who+' has no active '+(medicare?'Medicare ':'')+'appointment with '+c.name+' in '+st+'.';
}
function showAppointmentNote(){
  var el=document.getElementById('appointmentNote');if(!el)return;
  var v=function(id){return (document.getElementById(id)||{}).value;};
  el.textContent=appointmentNote(v('f_planCarrier'),v('f_agent'),v('f_resSt'),_isMedicare(v('f_planType')));
}
// The year whose plans to offer: the Plan year box, or a start date later than it.
function _planLookupYear(){
  var el=document.getElementById('f_planYear');
  return (el&&el.dataset.auto!=='1'&&+el.value)||Math.max(_startYear(),(el&&+el.value)||0)||_renewYear();
}
// What the plan on the form was picked from: {id, info}. Info is kept with the client's plan for as long as the plan name stays.
var _planPick=null;
function _planInfoOf(p){
  if(!p||!p.plan_info)return null;
  try{var x=JSON.parse(p.plan_info);return x&&typeof x==='object'?x:null;}catch(e){return null;}
}
function _planPickNow(){var nm=document.getElementById('f_planName');return _planPick&&nm&&_rlo(nm.value)===_rlo(_planPick.info.name)?_planPick:null;}
function _planInfoLine(info,id){
  if(!info)return '';
  var med=info.market==='medicare';
  return [escHtml((med?info.source==='own'?'Medicare plan added by hand':'Medicare plan':info.source==='own'?'Off-market plan':'healthcare.gov plan')+(info.year?' for '+info.year:'')+(info.silver?', Silver '+info.silver:'')+
    (med?[info.facts,info.drug_deductible!=null?'drug deductible '+_money0(info.drug_deductible):'',_stars(info.stars)].filter(Boolean).map(function(x){return ', '+x;}).join(''):'')+(id?', ID '+id:''))+(info.sanctioned?' <b>Under a Medicare sanction.</b>':'')].concat(_planLinks(info)||[]).join(' ');
}
function _showPlanPick(){
  _medicareForm();
  var el=document.getElementById('planPicked');if(!el)return;
  var p=_planPickNow();el.innerHTML=p?_planInfoLine(p.info,p.id):'';
}
// What a client's plan keeps from the list, so removing an old year takes nothing from it.
function _planInfoFrom(p,silver){
  var x=silver&&p.variants&&p.variants[silver]||{};
  var info={name:p.plan_name,year:p.plan_year,source:p.source,silver:silver||'',benefits_for:x.sbc?silver:'',benefits_url:x.sbc||p.benefits_url||'',brochure_url:p.brochure_url||'',formulary_url:p.formulary_url||'',network_url:p.network_url||''};
  return p.market==='medicare'?Object.assign(info,{market:'medicare',facts:_planFacts(p),drug_deductible:p.drug_deductible,stars:p.star_rating,sanctioned:!!p.sanctioned}):info;
}
// A Medicare plan has one premium and no metal level or subsidy. Amounts from another plan don't stay behind.
function _pickMedicare(p,was){
  var el=function(id){return document.getElementById(id)||{};},type=el('f_planType'),other=_rlo(was)!==_rlo(p.plan_name);
  if(type.options&&!_isMedicare(type.value))_setSelectValue(type,(Array.prototype.filter.call(type.options,function(o){return _isMedicare(o.value);})[0]||{value:'Medicare'}).value);
  el('f_level').value='';el('f_subsidy').value='';
  // The list has the drug deductible only. It is the plan's deductible just for a drug plan.
  var ded=p.medicare_kind==='PDP'?p.drug_deductible:p.deductible;
  if(ded!=null||other)el('f_deductible').value=_moneyText(ded);
  if(p.moop==null&&other)el('f_comoop').value='';
  if(p.premium!=null||other){el('f_totalPremium').value=_moneyText(p.premium);el('f_premium').value=_moneyText(p.premium);_premiumReset();try{calcTotalMonthly();}catch(e){}}
}
function pickPlan(p,silver){
  var was=(document.getElementById('f_planName')||{}).value;
  var x=silver&&p.variants&&p.variants[silver]||{ded:p.deductible,moop:p.moop};
  var set=function(id,v){var el=document.getElementById(id);if(el&&v!=null&&v!=='')el.value=v;};
  set('f_planName',p.plan_name);set('f_planCarrier',p.carrier);set('f_type',p.medicare_kind||p.plan_type);set('f_level',p.metal_level);
  set('f_deductible',_moneyText(x.ded));set('f_comoop',_moneyText(x.moop));
  if(p.market==='medicare')_pickMedicare(p,was);
  else if(p.source==='gov')set('f_planType','ACA/Marketplace');
  _planPick={id:p.gov_plan_id||'',info:_planInfoFrom(p,silver)};
  markFormDirty();_showPlanPick();showAppointmentNote();
}
var _planFindTimer=null,_planFindSeq=0;
function _hidePlanList(){_planFindSeq++;clearTimeout(_planFindTimer);document.querySelectorAll('#planNameACList,[data-partd-list]').forEach(function(l){l.style.display='none';});}
// Leaving a plan box closes its list, unless a search in another plan box has started since.
function _planBlur(){var seq=_planFindSeq;setTimeout(function(){if(seq===_planFindSeq)_hidePlanList();},200);}
function _planListRow(list,html,pick){
  var d=document.createElement('div');d.innerHTML=html;
  d.onmousedown=function(e){if(e&&e.preventDefault)e.preventDefault();pick();};
  list.appendChild(d);
}
// Silver plans come in four versions with their own amounts, so picking one asks which.
function _askSilver(list,p){
  list.innerHTML='<div class="pl-ask">Which version of '+escHtml(p.plan_name)+'?</div>';
  _SILVER.forEach(function(s){
    var x=s[0]?p.variants[s[0]]:{ded:p.deductible,moop:p.moop};if(!x)return;
    _planListRow(list,'<b>'+(s[0]?'Silver '+s[1]:'Regular Silver')+'</b><small>Deductible '+(_money0(x.ded)||'?')+', MOOP '+(_money0(x.moop)||'?')+'</small>',function(){pickPlan(p,s[0]);_hidePlanList();});
  });
}
// o.pick: what picking does, when it isn't the health plan. o.plain: names every company uses, not another client's.
function _drawPlanFinds(list,own,found,note,o){
  o=o||{};list.innerHTML='';
  var gov={};found.forEach(function(p){gov[_rlo(p.plan_name)]=1;});
  found.forEach(function(p){
    _planListRow(list,'<b>'+escHtml(p.plan_name)+'</b><small>'+escHtml([p.carrier,_planFacts(p),p.source==='own'?_ownPlanTag(p):'',p.premium!=null?_perMonth(p.premium)+' a month':'',p.deductible!=null?'deductible '+_money0(p.deductible):'',p.market==='medicare'&&p.moop!=null?'MOOP '+_money0(p.moop):'',p.market==='medicare'?_stars(p.star_rating):'',p.sanctioned?'under a Medicare sanction':'',
      // Several plans of one company can carry the same name; only the ID tells them apart.
      p.market==='medicare'?p.gov_plan_id:''].filter(Boolean).join(', '))+'</small>',
      function(){if(o.pick){o.pick(p);_hidePlanList();}else if(p.variants)_askSilver(list,p);else{pickPlan(p);_hidePlanList();}});
  });
  own.filter(function(n){return !gov[_rlo(n)];}).forEach(function(n){
    _planListRow(list,'<b>'+escHtml(n)+'</b>'+(found.length&&!o.plain?'<small>On another client</small>':''),function(){document.getElementById('f_planName').value=n;_hidePlanList();markFormDirty();planCarrierMemory();_showPlanPick();});
  });
  if(note)list.insertAdjacentHTML('beforeend','<div class="pl-ask">'+escHtml(note)+'</div>');
  list.style.display=list.children.length?'block':'none';
}

// CUSTOM REPORT BUILDER

// ===================== HEIGHT FORMATTER =====================
function fmtHeight(el){
  var raw=el.value.replace(/[^0-9]/g,'');
  if(!raw){return;}
  if(raw.length===1){el.value=raw;}
  else if(raw.length===2){
    // Could be feet only (e.g. "50" → "5'0") or partial
    el.value=raw[0]+"'"+raw[1];
  } else if(raw.length===3){
    el.value=raw[0]+"'"+raw.slice(1);
  } else if(raw.length>=4){
    el.value=raw[0]+"'"+raw.slice(1,3)+'"';
  }
}

// ===================== RECENT RECORDS =====================
// PHI-free: persist only client ids and access times; names resolve from the in-memory roster.
var _recentRecords=[]; // [{id, accessed}]
function loadRecentRecords(){
  try{
    var raw=JSON.parse(localStorage.getItem('crm_recent')||'[]');
    // Migration: old entries stored {id, name, planType, agent, accessed}. Strip everything but id + accessed.
    _recentRecords=raw.map(function(r){return {id:r.id,accessed:r.accessed||new Date().toISOString()};}).filter(function(r){return r.id;});
    // If any migration was needed, re-persist the sanitized shape immediately so old PHI is gone.
    if(raw.length&&raw[0]&&(raw[0].name||raw[0].planType||raw[0].agent))saveRecentRecords();
  }catch(e){_recentRecords=[];}
}
function saveRecentRecords(){localStorage.setItem('crm_recent',JSON.stringify(_recentRecords));}
loadRecentRecords();
function trackRecentRecord(id,_ignored){
  _recentRecords=_recentRecords.filter(function(r){return String(r.id)!==String(id);});
  _recentRecords.unshift({id:id,accessed:new Date().toISOString()});
  if(_recentRecords.length>20)_recentRecords=_recentRecords.slice(0,20);
  saveRecentRecords();
  renderSidebarRecent();
}
function renderRecentRecords(){
  var el=document.getElementById('recentRecordsList');
  var empty=document.getElementById('recentRecordsEmpty');
  if(!el)return;
  if(!_recentRecords.length){el.innerHTML='';empty.style.display='block';return;}
  empty.style.display='none';
  el.innerHTML='';
  _recentRecords.forEach(function(r,i){
    // Resolve display fields from the in-memory clients array; if a client was
    // deleted since it was last opened, show a muted placeholder and skip the click.
    var c=(clients||[]).find(function(x){return String(x._id)===String(r.id);});
    var name=c?((c.f_firstName||'')+' '+(c.f_lastName||'')).trim()||'Unnamed':'(client not found)';
    var planType=c?c.f_planType||'':'';
    var agent=c?c.f_agent||'':'';
    var when=new Date(r.accessed);
    var whenStr=when.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})+' '+when.toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'});
    var div=document.createElement('div');
    div.style.cssText='display:flex;align-items:center;gap:12px;padding:10px 12px;border-bottom:1px solid var(--border-light);'+(c?'cursor:pointer;transition:background 0.1s;':'opacity:0.55;');
    if(c){div.onmouseover=function(){this.style.background='#F3F3F3';};div.onmouseout=function(){this.style.background='';};}
    div.innerHTML=
      '<div style="width:24px;height:24px;border-radius:50%;background:var(--accent);color:#fff;font-size:11px;font-weight:bold;display:flex;align-items:center;justify-content:center;flex-shrink:0;">'+(i+1)+'</div>'+
      '<div style="flex:1;">'+
        '<div style="font-weight:600;font-size:13px;color:var(--accent);">'+escHtml(name)+'</div>'+
        '<div style="font-size:12px;color:var(--text-muted);margin-top:2px;">'+(planType?'<span style="background:var(--accent-tint);color:var(--accent);padding:1px 6px;border-radius:8px;font-size:10px;margin-right:6px;">'+escHtml(planType)+'</span>':'')+escHtml(agent||'')+'</div>'+
      '</div>'+
      '<div style="font-size:12px;color:var(--text-muted);white-space:nowrap;">'+whenStr+'</div>'+
      (c?'<button class="btn btn-blue" style="padding:4px 10px;font-size:11px;">Open</button>':'');
    if(c){
      div.querySelector('.btn').addEventListener('click',function(e){e.stopPropagation();editClient(r.id);});
      div.addEventListener('click',function(){editClient(r.id);});
    }
    el.appendChild(div);
  });
}
// Sidebar recent records: the last 5 openable clients. Same PHI rule, and missing clients are skipped
// rather than shown as placeholders.
function renderSidebarRecent(){
  var el=document.getElementById('sbRecentList');if(!el)return;
  el.innerHTML='';
  var resolved=[];
  for(var i=0;i<_recentRecords.length&&resolved.length<5;i++){
    var r=_recentRecords[i];
    var c=(clients||[]).find(function(x){return String(x._id)===String(r.id);});
    if(c)resolved.push(c);
  }
  if(!resolved.length){
    var d=document.createElement('div');
    d.className='sb-recent-empty';
    d.textContent='No records opened yet';
    el.appendChild(d);
    return;
  }
  resolved.forEach(function(c){
    var name=((c.f_firstName||'')+' '+(c.f_lastName||'')).trim()||'Unnamed';
    var btn=document.createElement('button');
    btn.className='sb-recent-item';
    btn.title=name;
    var lbl=document.createElement('span');lbl.className='sb-recent-name';
    lbl.textContent=name; // textContent, not innerHTML — client names are user data
    btn.appendChild(lbl);
    btn.addEventListener('click',function(){editClient(c._id);});
    el.appendChild(btn);
  });
}
function toggleSbRecent(){
  var box=document.getElementById('sbRecent');if(!box)return;
  var collapsed=box.classList.toggle('collapsed');
  localStorage.setItem('crm_sb_recent_collapsed',collapsed?'1':'0');
}
if(localStorage.getItem('crm_sb_recent_collapsed')==='1'){
  document.getElementById('sbRecent')&&document.getElementById('sbRecent').classList.add('collapsed');
}
function clearRecentRecords(){
  showConfirm('Clear recent records history?',function(){
    _recentRecords=[];saveRecentRecords();renderRecentRecords();renderSidebarRecent();
  },{title:'Clear History',okText:'Clear'});
}

// ===================== ADVANCED SEARCH - add create date filter =====================
// Stored dates come as 2026-01-15 or 01/15/2026; compared as dates. A client with no date is outside any range.
function _inDateRange(v,from,to){var d=_isoDay(v);if(!d)return false;return !(from&&d<from)&&!(to&&d>to);}
function runAdvSearch(){
  var fn=(document.getElementById('as_firstName').value||'').toLowerCase().trim();
  var ln=(document.getElementById('as_lastName').value||'').toLowerCase().trim();
  var dobStart=document.getElementById('as_dobStart').value;
  var dobEnd=document.getElementById('as_dobEnd').value;
  var agent=document.getElementById('as_agent').value;
  var gender=document.getElementById('as_gender').value;
  var tobacco=document.getElementById('as_tobacco').value;
  var marital=document.getElementById('as_marital').value;
  var planType=document.getElementById('as_planType').value;
  var carrier=document.getElementById('as_carrier').value;
  var level=document.getElementById('as_level').value;
  var pType=document.getElementById('as_type').value;
  var effStart=document.getElementById('as_effStart').value;
  var effEnd=document.getElementById('as_effEnd').value;
  var premMin=parseFloat(document.getElementById('as_premMin').value)||0;
  var pmx=parseFloat(document.getElementById('as_premMax').value),premMax=isNaN(pmx)?Infinity:pmx;
  var state=(document.getElementById('as_state').value||'').toUpperCase().trim();
  var zip=(document.getElementById('as_zip').value||'').trim();
  var city=(document.getElementById('as_city').value||'').toLowerCase().trim();
  var county=(document.getElementById('as_county').value||'').toLowerCase().trim();
  var email=(document.getElementById('as_email').value||'').toLowerCase().trim();
  var leadSource=document.getElementById('as_leadSource').value;
  var renews=document.getElementById('as_planYear').value;
  var leadStart=document.getElementById('as_leadStart').value;
  var leadEnd=document.getElementById('as_leadEnd').value;
  var createStart=document.getElementById('as_createStart').value;
  var createEnd=document.getElementById('as_createEnd').value;
  var submittedBy=(document.getElementById('as_submittedBy').value||'').toLowerCase().trim();
  var ageGroup=document.getElementById('as_ageGroup').value;
  var medicare=document.getElementById('as_medicare').value;
  var medicaid=document.getElementById('as_medicaid').value;
  var medication=(document.getElementById('as_medication').value||'').toLowerCase().trim();

  var results=clients.filter(function(c){
    if(fn&&!(c.f_firstName||'').toLowerCase().includes(fn))return false;
    if(ln&&!(c.f_lastName||'').toLowerCase().includes(ln))return false;
    if(agent&&c.f_agent!==agent)return false;
    if(gender&&c.f_gender!==gender)return false;
    if(tobacco&&c.f_tobacco!==tobacco)return false;
    if(marital&&c.f_marital!==marital)return false;
    if(planType&&c.f_planType!==planType)return false;
    if(carrier&&c.f_planCarrier!==carrier)return false;
    if(level&&c.f_level!==level)return false;
    if(pType&&c.f_type!==pType)return false;
    if(state&&(c.f_resSt||'').toUpperCase()!==state)return false;
    if(zip&&(c.f_resZip||'')!==zip)return false;
    if(city&&!(c.f_resCity||'').toLowerCase().includes(city))return false;
    if(county&&!(c.f_resCounty||'').toLowerCase().includes(county))return false;
    if(email&&!(c.f_email||'').toLowerCase().includes(email))return false;
    if(leadSource&&c.f_leadSource!==leadSource)return false;
    if(renews&&_renewState(c)!==renews)return false;
    if(submittedBy&&!(c.f_submittedBy||'').toLowerCase().includes(submittedBy))return false;
    if(medicare==='yes'&&!hasMedicare(c))return false;
    if(medicare==='no'&&hasMedicare(c))return false;
    if(medicaid==='yes'&&!hasMedicaid(c))return false;
    if(medicaid==='no'&&hasMedicaid(c))return false;
    if(premMin>0||premMax<Infinity){var prem=parseFloat((c.f_premium||'').replace(/[^0-9.]/g,''))||0;if(prem<premMin||prem>premMax)return false;}
    if((dobStart||dobEnd)&&!_inDateRange(c.f_dob,dobStart,dobEnd))return false;
    if((effStart||effEnd)&&!_inDateRange(c.f_healthEffective,effStart,effEnd))return false;
    if((leadStart||leadEnd)&&!_inDateRange(c.f_leadDate,leadStart,leadEnd))return false;
    if((createStart||createEnd)&&!_inDateRange(c.f_date,createStart,createEnd))return false;
    if(ageGroup){
      var age=calcClientAge(c);if(age===null)return false;
      if(ageGroup==='turning65'&&(c.ownClientId||!turnsThisYear(c.f_dob,65)))return false;
      if(ageGroup==='turning64'&&!turnsThisYear(c.f_dob,64))return false;
      if(ageGroup==='turning26'&&!turnsThisYear(c.f_dob,26))return false;
      if(ageGroup==='under18'&&age>=18)return false;
      if(ageGroup==='18to26'&&(age<18||age>26))return false;
      if(ageGroup==='26to64'&&(age<26||age>64))return false;
      if(ageGroup==='over64'&&age<=64)return false;
    }
    if(medication){var meds=c.meds||[];var found=meds.some(function(m){return(m.name||'').toLowerCase().includes(medication);});if(!found)return false;}
    return true;
  });

  _advSearchResults=results;
  _advSearchedWith=_advCriteria();
  var tbody=document.getElementById('advSearchBody');tbody.innerHTML='';
  document.getElementById('advSearchResults').style.display=results.length>0?'block':'none';
  document.getElementById('advSearchEmpty').style.display=results.length===0?'block':'none';
  document.getElementById('advSearchCount').textContent=results.length+' client'+(results.length!==1?'s':'')+' found';
  document.getElementById('advSearchExportBtn').style.display=results.length>0?'inline-block':'none';
  results.forEach(function(c){
    var tr=document.createElement('tr');
    var age=calcClientAge(c);
    tr.innerHTML='<td><span class="client-name-link" onclick="editClient(\''+escJsAttr(c._id)+'\')">'+escHtml(((c.f_firstName||'')+' '+(c.f_lastName||'')).trim())+'</span></td>'+
      '<td>'+escHtml(c.f_dob)+'</td><td>'+(age!==null?age:'')+'</td><td>'+escHtml(c.f_phone)+'</td><td>'+escHtml(c.f_email)+'</td>'+
      '<td>'+escHtml(c.f_planType)+'</td><td>'+escHtml(c.f_planCarrier)+'</td><td>'+escHtml(moneyShow(c.f_premium))+'</td>'+
      '<td>'+escHtml(c.f_agent)+'</td><td>'+escHtml(c.f_resSt)+'</td><td>'+escHtml(c.f_planYear)+'</td>';
    tbody.appendChild(tr);
  });
}

function exportFullBackup(){
  // §164.528: a bulk export of client records is a disclosure and must leave an audit record.
  if(!clients.length){toast('No clients to export.','error');return;}
  var rows=[['First Name','Last Name','DOB','Phone','Email','Plan Type','Plan Name','Carrier','Premium','Subsidy','Total Monthly','App Fee','Agent','Lead Source','Plan Year','State','City','ZIP','County','Medicare','Medicaid','Notes','App Date']];
  clients.forEach(function(c){
    rows.push([c.f_firstName||'',c.f_lastName||'',c.f_dob||'',c.f_phone||'',c.f_email||'',c.f_planType||'',c.f_planName||'',c.f_planCarrier||'',c.f_premium||'',c.f_subsidy||'',c.f_totalMonthly||'',c.f_appFee||'',c.f_agent||'',c.f_leadSource||'',c.f_planYear||'',c.f_resSt||'',c.f_resCity||'',c.f_resZip||'',c.f_resCounty||'',hasMedicare(c)?'Yes':'No',hasMedicaid(c)?'Yes':'No',clientNotesText(c),c.f_date||'']);
  });
  // fmtToday(), not toISOString(): the latter is UTC, so a backup taken after 8pm in Michigan
  // was filed under tomorrow's date — a disclosure record dated to the wrong day.
  return _logThen('export','client summary export downloaded by '+currentUserEmail(),function(){dlXLSX(rows,'health_client_summary_'+fmtToday()+'.xlsx');});
}
function clearPreviewData(){
  showConfirm('This will permanently delete all client data saved in Preview Mode. Are you sure?',function(){
    localStorage.removeItem('crm_preview');
    clients=[];renderClientTable(clients);renderReportCards();
    toast('Preview data cleared.','info');
  },{title:'Clear Preview Data',okText:'Delete All'});
}

// ===================== DOCUMENT UPLOAD =====================
function loadClientDocs(clientId){
  var sec=document.getElementById('clientDocsSection');
  if(!sec)return;
  sec.innerHTML='<div class="form-section-title">Documents</div><p style="font-size:12px;color:var(--text-muted);">Loading...</p>';
  fetch(API_BASE+'/documents?clientType=health&clientId='+clientId,{headers:apiHeaders()})
  .then(_apiOk).then(function(r){return r.json();})
  .then(function(docs){
    if(!Array.isArray(docs))throw new Error('bad document list');
    // #clientDocsSection is shared and rebuilt per record, so drop a response for a client no longer on
    // screen (document names often contain a patient's name).
    if(!stillOnRecord(clientId))return;
    renderClientDocs(clientId,docs);
  })
  .catch(function(){
    if(!stillOnRecord(clientId))return;
    // A FAILED load must never render as "no documents yet" — indistinguishable from genuinely
    // empty, and the agent then re-uploads a document that is already there.
    var sec=document.getElementById('clientDocsSection');
    if(sec)sec.innerHTML='<div class="form-section-title">Documents</div>'+
      '<p style="font-size:12px;color:var(--error);">Could not load documents. '+
      '<a href="#" onclick="loadClientDocs(\''+String(clientId).replace(/[^A-Za-z0-9_-]/g,'')+'\');return false;">Retry</a> '+
      '— do not re-upload until this loads, the files may already be here.</p>';
  });
}
function renderClientDocs(clientId,docs){
  var sec=document.getElementById('clientDocsSection');if(!sec)return;
  sec.innerHTML='<div class="form-section-title">Documents <span style="font-size:10px;font-weight:normal;color:var(--text-muted);">(SSN card, driver\'s license, etc.)</span></div>';
  if(docs&&docs.length){
    var ul=document.createElement('div');ul.style.cssText='margin-bottom:10px;';
    docs.forEach(function(d){
      var row=document.createElement('div');
      row.style.cssText='display:flex;align-items:center;gap:8px;padding:5px 0;border-bottom:1px solid var(--border-light);font-size:12px;';
      var ext=(d.name||'').split('.').pop().toLowerCase();
      var kb=d.size?Math.round(d.size/1024)+'KB':'';
      // Only emit an https URL — never let a stored value inject a javascript: scheme. A Health server
      // sends no links: each file is opened through openClientDoc, which the server logs.
      var safeUrl=/^https:\/\//i.test(d.url||'')?escHtml(d.url):'';
      row.innerHTML='<a href="'+(safeUrl||'#')+'" target="_blank" rel="noopener noreferrer" style="flex:1;color:var(--accent);text-decoration:none;word-break:break-all;">'+escHtml(d.displayName||d.name)+'</a>'+
        '<span style="color:var(--text-muted);font-size:10px;">'+kb+'</span>';
      if(!safeUrl)row.querySelector('a').addEventListener('click',function(e){e.preventDefault();openClientDoc(clientId,d.name);});
      // The filename comes from outside the app and could break out of an onclick string attribute. A real
      // element with a listener never parses it as code.
      var delBtn=document.createElement('button');
      delBtn.className='icon-btn icon-del';
      delBtn.innerHTML=SVG_X;
      delBtn.title='Delete document';delBtn.setAttribute('aria-label','Delete document');
      delBtn.addEventListener('click',function(){deleteClientDoc(clientId,encodeURIComponent(d.name));});
      row.appendChild(delBtn);
      ul.appendChild(row);
    });
    sec.appendChild(ul);
  } else {
    var emp=document.createElement('p');emp.style.cssText='font-size:12px;color:var(--text-muted);margin-bottom:8px;';emp.textContent='No documents uploaded yet.';sec.appendChild(emp);
  }
  var upRow=document.createElement('div');upRow.style.cssText='display:flex;align-items:center;gap:8px;margin-top:6px;flex-wrap:wrap;';
  upRow.innerHTML='<input type="file" id="docFileInput" accept=".pdf,.jpg,.jpeg,.png,.doc,.docx" style="font-size:11px;flex:1;min-width:0;" onchange="uploadClientDoc(\''+clientId+'\')" multiple>'+
    '<span id="docUploadStatus" style="font-size:11px;color:var(--error);"></span>';
  sec.appendChild(upRow);
  // Survives the list refresh after a partly failed upload, so the agent knows what to re-send.
  if(_docUploadFailed[clientId]){document.getElementById('docUploadStatus').textContent=_docUploadFailed[clientId];delete _docUploadFailed[clientId];}
}
var _docUploadFailed={};
function uploadClientDoc(clientId){
  // The upload box must belong to the record on screen, never one left over from before.
  if(!editingId||!stillOnRecord(clientId)){toast('Open the client first, then upload.','error');return;}
  var input=document.getElementById('docFileInput');
  if(!input||!input.files||!input.files.length)return;
  var status=document.getElementById('docUploadStatus');
  var files=Array.from(input.files);
  status.textContent='Uploading '+files.length+' file(s)...';
  var promises=files.map(function(file){
    var fd=new FormData();
    fd.append('file',file);
    fd.append('clientType','health');
    fd.append('clientId',clientId);
    // No upload id: the server names the file from the client and its contents, so the same file is never
    // stored twice, whether it is a retry or picked again.
    // Resolve to a per-file verdict rather than letting one rejection abandon the whole batch —
    // with Promise.all a single failure hid the fate of every other file in the selection.
    return fetch(API_BASE+'/documents',{method:'POST',headers:authUploadHeaders(),body:fd})
      .then(function(r){
        if(r.ok)return r.json().catch(function(){return null;}).then(function(b){
          var u=b&&b.uploaded&&b.uploaded[0];
          _carryClientVersion(clientId,b&&b.client_version);
          return {ok:true,name:file.name,existing:!!(u&&u.existing)};
        });
        return r.json().catch(function(){return null;}).then(function(b){
          return {ok:false,name:file.name,msg:(b&&b.error)||('HTTP '+r.status),lost:r.status===502||r.status===504};
        });
      })
      .catch(function(e){return {ok:false,name:file.name,msg:(e&&e.message)||'network error',lost:true};});
  });
  Promise.all(promises)
  .then(function(results){
    // The status element and file input belong to whichever client is on screen, so those writes are
    // guarded. The toast is global and never suppressed: a failed upload must be reported.
    var stillOpen=stillOnRecord(clientId);
    var failed=results.filter(function(x){return !x.ok;});
    var okCount=results.length-failed.length;
    // fileCount was `fileNames.length` on a JOINED STRING — it has always reported the character
    // count of the concatenated filenames, not how many files went up.
    if(okCount)aiTrack('DocumentUploaded',{clientType:'health',clientId:clientId,fileCount:okCount}); // filenames can carry PHI
    if(failed.length){
      // Leave the file input populated. Clearing it is the app's only "done" signal, and the agent
      // needs to see which files still have to go up.
      var lost=failed.filter(function(f){return f.lost;}),refused=failed.filter(function(f){return !f.lost;});
      var msg=(refused.length?'NOT saved: '+refused.map(function(f){return f.name;}).join(', ')+' — please upload again. ':'')+
        (lost.length?'Not confirmed: '+lost.map(function(f){return f.name;}).join(', ')+' — click Upload again; it is safe, a file that went in won\'t be stored twice.':'');
      if(stillOpen){status.textContent=msg;if(okCount)_docUploadFailed[clientId]=msg;}
      toast((refused.length?'Upload failed: '+refused.map(function(f){return f.name;}).join(', ')+' ('+refused[0].msg+'). ':'')+
        (lost.length?'We could not confirm '+lost.map(function(f){return f.name;}).join(', ')+' (no answer came back); upload again, it is safe. ':'')+
        (okCount?'The rest were saved.':''),'error',15000);
    } else if(stillOpen){
      status.textContent='';input.value='';
      var again=results.filter(function(x){return x.existing;});
      if(again.length)toast(again.map(function(x){return x.name;}).join(', ')+' is already on file for this client, so it was not stored twice.','info',10000);
    }
    if(okCount&&stillOpen)loadClientDocs(clientId);
  });
}
function openClientDoc(clientId,name){
  // Opened now, while the click still counts, so a pop-up blocker allows it; pointed at the file once
  // the server has logged the open.
  var w=window.open('about:blank','_blank'),gen=_sessionGen;
  if(w)try{w.opener=null;}catch(e){}
  return fetch(API_BASE+'/documents/open',{method:'POST',headers:apiHeaders(),body:JSON.stringify({clientType:'health',clientId:clientId,name:name})})
    .then(function(r){return r.json().catch(function(){return {};}).then(function(b){if(!r.ok||!/^https:\/\//i.test(b.url||''))throw new Error(b.error||('HTTP '+r.status));return b.url;});})
    .then(function(url){
      if(gen!==_sessionGen){if(w)try{w.close();}catch(e){}return;}   // signed out meanwhile
      if(w)w.location.href=url;else toast('Allow pop-ups for this site to open files.','info');
    })
    .catch(function(err){if(w)try{w.close();}catch(e){}toast('Could not open the file: '+((err&&err.message)||'try again'),'error');});
}
// Attaching or removing the application PDF moves the client's version (the "has a PDF" flag). The server
// says from what to what; a copy still at the old version moves with it, so the agent's own next save
// isn't mistaken for someone else's edit. A copy at any other version is left to the usual check.
function _carryClientVersion(clientId,cv){
  if(!cv||!cv.from||!cv.to)return;
  var same=function(a,b){return String(a||'').toUpperCase()===String(b||'').toUpperCase();};
  if(_rowVersion&&same(_rowVersion,cv.from)&&stillOnRecord(clientId))_rowVersion=cv.to;
  var c=clients.find(function(x){return String(x._id)===String(clientId);});
  if(c&&same(c.f_rowVersion,cv.from))c.f_rowVersion=cv.to;
  // The open client page too, or copying an SSN there is refused as out of date.
  var rv=_recordViewRow;
  if(rv&&String(rv.id)===String(clientId)&&same(rv.row_version_hex,cv.from))rv.row_version_hex=cv.to;
}
function deleteClientDoc(clientId,encodedName){
  showConfirm('Delete this document?',function(){
    // Send the name in the body, not the query string: filenames often embed a patient's name, and URLs
    // end up in access logs and telemetry.
    fetch(API_BASE+'/documents?clientType=health&clientId='+clientId,
      {method:'DELETE',headers:apiHeaders(),body:JSON.stringify({name:decodeURIComponent(encodedName)})})
    .then(_apiOk)
    .then(function(r){return r.json().catch(function(){return null;});})
    // Only refresh on success. Refreshing either way made a refused delete look like one that
    // worked and simply left the file in place.
    .then(function(b){_carryClientVersion(clientId,b&&b.client_version);loadClientDocs(clientId);})
    .catch(function(e){toast('Delete failed: '+((e&&e.message)||e)+' — the document is still there.','error',10000);});
  },{title:'Delete Document',okText:'Delete'});
}

// initMSAL called below
// Street-address autocomplete was removed: it sent partial patient addresses to a third party with no
// BAA. Do not reintroduce a client-side geocoder; proxy through our own API if it is ever needed.

// ===================== ADVANCED SEARCH (canonical - with create date) =====================
var _advSearchResults=[];
// The search boxes as they were when Search ran: Export uses only those, never boxes edited since.
var _advSearchedWith=null;
function _advCriteria(){
  var v=document.getElementById('view-advsearch')||document;
  return JSON.stringify([].slice.call(v.querySelectorAll('input[id^="as_"],select[id^="as_"]')).map(function(el){
    return el.id+'='+(el.type==='checkbox'?el.checked:el.value);
  }));
}
function populateAdvSearchCarriers(){
  var sel=document.getElementById('as_carrier');if(!sel)return;
  sel.innerHTML='<option value="">All</option>';
  (carriers||[]).forEach(function(c){var o=document.createElement('option');o.value=c.name;o.textContent=c.name;sel.appendChild(o);});
}
// DOBs are stored as YYYY-MM-DD, older ones as MM/DD/YYYY.
function dobParts(s){
  s=String(s||'').trim();var m;
  if((m=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)))return {y:+m[1],m:+m[2],d:+m[3]};
  if((m=s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)))return {y:+m[3],m:+m[1],d:+m[2]};
  return null;
}
// Calendar age: years since birth, minus one if this year's birthday hasn't come yet.
function ageFromDob(s,today){
  var p=dobParts(s);if(!p)return null;
  var t=today||new Date();
  var a=t.getFullYear()-p.y;
  if(t.getMonth()+1<p.m||(t.getMonth()+1===p.m&&t.getDate()<p.d))a--;
  return a>=0&&a<130?a:null;
}
// "Turning N this year": born exactly N years before this calendar year.
function turnsThisYear(s,n,today){
  var p=dobParts(s);if(!p)return false;
  return (today||new Date()).getFullYear()-p.y===n;
}
function moneyNum(v){return parseFloat(String(v==null?'':v).replace(/[^0-9.\-]/g,''))||0;}
// Premiums are stored as "$12.00" (older ones without the $); show exactly one $.
function moneyShow(v){v=String(v==null?'':v).trim();return v?'$'+v.replace(/^\$+/,''):'';}
// A number on file counts as having the program, even if the box was never ticked.
function hasMedicare(c){return !!(c.f_hasMedicare||String(c.f_medicareNum||'').trim());}
function hasMedicaid(c){return !!(c.f_hasMedicaid||String(c.f_medicaid||'').trim());}
function calcClientAge(c){return ageFromDob(c.f_dob);}
function clearAdvSearch(){
  ['as_firstName','as_lastName','as_dobStart','as_dobEnd','as_effStart','as_effEnd','as_leadStart','as_leadEnd','as_createStart','as_createEnd','as_premMin','as_premMax','as_state','as_zip','as_city','as_county','as_email','as_medication','as_submittedBy'].forEach(function(id){var el=document.getElementById(id);if(el)el.value='';});
  ['as_agent','as_gender','as_tobacco','as_marital','as_planType','as_carrier','as_level','as_type','as_leadSource','as_planYear','as_ageGroup','as_medicare','as_medicaid'].forEach(function(id){var el=document.getElementById(id);if(el)el.value='';});
  document.getElementById('advSearchResults').style.display='none';
  document.getElementById('advSearchEmpty').style.display='none';
  document.getElementById('advSearchExportBtn').style.display='none';
  _advSearchResults=[];
}
/* Column list — order also determines Excel column order.
   Defaults reflect the most-used report shape. */
var REPORT_FIELDS=[
  ['name','Name',true],['dob','Birth Date',false],['age','Age',false],['gender','Gender',false],['marital','Marital',false],['tobacco','Tobacco',false],
  ['phone','Phone',true],['altPhone','Alt Phone',false],['email','Email',true],['email2','Email 2',false],
  ['address','Address',false],['city','City',false],['state','State',false],['zip','Zip',false],['county','County',false],
  ['planType','Plan Type',true],['planName','Plan Name',false],['carrier','Carrier',false],['level','Plan Level',false],['type','Network',false],['deductible','Deductible',false],
  ['premium','Premium',true],['subsidy','Subsidy',false],['totalMonthly','Total Monthly',false],['healthEffective','Health Effective',false],
  ['medicare','Medicare',false],['medicaid','Medicaid',false],
  ['agent','Agent',true],['leadSource','Lead Source',false],['leadDate','Lead Date',false],['planYear','Plan Year',false],
  ['bankName','Bank Name',false],['accountType','Account Type',false],['accountName','Name on Account',false],
  ['cardType','Card Type',false],
  ['primaryEmployer','Primary Employer',false],['primaryIncome','Primary Income',false],['spouseEmployer','Spouse Employer',false],['spouseIncome','Spouse Income',false],
  ['otherIncome1','Other Income 1',false],['otherIncomeAmt1','Other Income Amt 1',false],['otherIncome2','Other Income 2',false],['otherIncomeAmt2','Other Income Amt 2',false],
  ['totalIncome','Total Income',false],['notes','Notes',false]
];
function reportFieldValue(c,f){
  switch(f){
    case 'name':return (c.f_firstName||'')+' '+(c.f_lastName||'');
    case 'age':return calcClientAge(c)||'';
    case 'address':return c.f_resAddress||'';
    case 'city':return c.f_resCity||'';
    case 'state':return c.f_resSt||'';
    case 'zip':return c.f_resZip||'';
    case 'county':return c.f_resCounty||'';
    case 'carrier':return c.f_planCarrier||'';
    case 'medicare':return hasMedicare(c)?'Yes':'No';
    case 'medicaid':return hasMedicaid(c)?'Yes':'No';
    case 'notes':return clientNotesText(c);
    default:return c['f_'+f]||'';
  }
}
function loadReportColumns(){
  try{
    var saved=JSON.parse(localStorage.getItem('crm_report_columns')||'null');
    if(saved){REPORT_FIELDS.forEach(function(f){var el=document.getElementById('rpt_'+f[0]);if(el)el.checked=saved.indexOf(f[0])!==-1;});}
  }catch(e){}
}
function saveReportColumns(){
  var picked=REPORT_FIELDS.filter(function(f){var el=document.getElementById('rpt_'+f[0]);return el&&el.checked;}).map(function(f){return f[0];});
  try{localStorage.setItem('crm_report_columns',JSON.stringify(picked));}catch(e){}
}
function toggleAdvColumns(){
  var body=document.getElementById('advColumnsBody'),tog=document.getElementById('advColumnsToggle');
  if(!body)return;
  var open=body.style.display!=='none';
  body.style.display=open?'none':'block';
  if(tog)tog.textContent=open?'(click to expand)':'(click to collapse)';
  if(!open)loadReportColumns();
}
function advColumnsSelectAll(v){REPORT_FIELDS.forEach(function(f){var el=document.getElementById('rpt_'+f[0]);if(el)el.checked=v;});saveReportColumns();}
function advColumnsResetDefault(){REPORT_FIELDS.forEach(function(f){var el=document.getElementById('rpt_'+f[0]);if(el)el.checked=f[2];});saveReportColumns();}
document.addEventListener('change',function(e){if(e.target&&e.target.id&&e.target.id.indexOf('rpt_')===0)saveReportColumns();});

function exportAdvSearchExcel(){
  // §164.528: a bulk export of client records is a disclosure and must leave an audit record.
  if(!_advSearchResults.length)return;
  if(_advSearchedWith!==_advCriteria()){toast('The search boxes changed since the last search. Click Search, check the list, then export.','error',12000);return;}
  // Searched again (same boxes), so the file reflects edits and deletes made since the search ran.
  var before=_advSearchResults.map(function(c){return c._id;}).join(',');
  try{runAdvSearch();}catch(e){}
  if(!_advSearchResults.length){toast('No clients match the search any more.','info');return;}
  if(_advSearchResults.map(function(c){return c._id;}).join(',')!==before){toast('The list changed since the search (someone added, edited or deleted a client). Check it, then export again.','info',12000);return;}
  var chosen=REPORT_FIELDS.filter(function(f){var el=document.getElementById('rpt_'+f[0]);return el?el.checked:f[2];});
  if(!chosen.length){toast('Select at least one column in "Columns to Include"','error');return;}
  var rows=[chosen.map(function(f){return f[1];})];
  _advSearchResults.forEach(function(c){
    rows.push(chosen.map(function(f){return reportFieldValue(c,f[0]);}));
  });
  return _logThen('export','advanced-search export downloaded by '+currentUserEmail(),function(){dlXLSX(rows,'advanced_search_results.xlsx');});
}

// ===================== TASKS =====================
// Tasks live on the server and in memory only: what a task says is about a client. The client's id is kept
// with it, never the name. A delete hides a task, so it can be undone or restored.
var _todos=[];
var _tasksState='';            // '', 'ok' or 'failed': an empty list is only called empty once it has loaded
var _TASK_WAITING=[['Client','the client'],['Carrier','the carrier'],['Marketplace','the Marketplace'],['Medicare or Social Security','Medicare or Social Security'],['Someone else','someone else']];
var _TASK_SEND={task:'text',note:'note',due:'due',time:'time',priority:'priority',waitingOn:'waiting_on',assignedTo:'assigned_to',clientId:'client_id',done:'done',deleted:'deleted'};
function _taskFill(t,r){
  t.id=t.dbId=r.id;
  t.task=r.task_text||'';t.note=r.note||'';
  t.due=r.due_date?String(r.due_date).split('T')[0]:'';t.time=r.due_time||'';
  t.priority=r.priority||'normal';t.waitingOn=r.waiting_on||'';t.assignedTo=r.assigned_to||'';
  t.clientId=r.client_id==null?'':String(r.client_id);
  t.done=!!r.done_at;t.doneAt=r.done_at||'';t.doneBy=r.done_by||'';
  t.deleted=!!r.deleted_at;t.deletedAt=r.deleted_at||'';t.deletedBy=r.deleted_by||'';
  t.created=r.created_at||'';t.createdBy=r.created_by||'';t.updated=r.updated_at||'';t.updatedBy=r.updated_by||'';
  t.version=r.version||'';t._unsaved=false;
  t.last=r.last_at?{at:r.last_at,kind:r.last_kind||'',result:r.last_result||'',called:r.last_called||'',name:r.last_called_name||'',by:r.last_by||''}:null;   // the client's latest contact
  return t;
}
function _taskBody(fields){
  var b={};
  Object.keys(fields).forEach(function(k){if(_TASK_SEND[k])b[_TASK_SEND[k]]=fields[k];});
  return b;
}
function _taskById(id){
  var same=function(x){return String(x.id)===String(id);};
  return _todos.find(same)||(_taskFound?_taskFound.rows.find(same):undefined);
}
// ── Saving ──
// Saves of one task go one after another, so each names the version the one before it made.
var _taskSaving=0,_taskSaveSeq=0,_taskReload=false;
function _taskPost(path,body){
  _taskSaving++;_taskSaveSeq++;
  var over=function(){_taskSaving--;_taskSaveSeq++;if(!_taskSaving&&_taskReload){_taskReload=false;loadTasksAPI();}};
  return Promise.resolve().then(function(){
    return fetch(API_BASE+'/health-tasks'+path,{method:'POST',headers:apiHeaders(),body:JSON.stringify(body)});
  }).then(_apiOk).then(function(r){return r.json();}).then(function(x){over();return x;},function(e){over();throw e;});
}
function _taskQueue(t,run){
  t._waitingSaves=(t._waitingSaves||0)+1;
  var fill=function(row){t._waitingSaves--;if(t._waitingSaves){t.dbId=row.id;t.version=row.version;}else _taskFill(t,row);return row;};
  var p=(t._saveQ||Promise.resolve()).then(run,run).then(fill,function(e){t._waitingSaves--;throw e;});
  t._saveQ=p.catch(function(){});
  return p;
}
// The key was made with the task, so trying again after a lost reply can't add it twice.
function createTaskAPI(t){
  return _taskQueue(t,function(){
    return _taskPost('',Object.assign({create_key:t.createKey},_taskBody({task:t.task,note:t.note||'',due:t.due,time:t.time||'',priority:t.priority||'normal',waitingOn:t.waitingOn||'',assignedTo:t.assignedTo||'',clientId:t.clientId||''})));
  });
}
// version: the one an undo or an open panel was made from; otherwise the newest this page knows.
function saveTaskAPI(t,fields,version){
  return _taskQueue(t,function(){
    if(!t.dbId)throw new Error('it was never added. Use Try again on the task first');
    return _taskPost('/'+t.dbId,Object.assign({expected_version:version||t.version},_taskBody(fields)));
  });
}
function _tasksDraw(t){renderTodos();_dashRefresh();_rerenderClientTodos(t);}
// Shows the change at once, saves it, and puts back only what this change set if the save fails.
function changeTask(t,fields,say,version){
  var before={};
  Object.keys(fields).forEach(function(k){before[k]=t[k];t[k]=fields[k];});
  if('done' in fields){before.doneAt=t.doneAt;t.doneAt=fields.done?new Date().toISOString():'';}
  _hideUndo();
  _tasksDraw(t);
  return saveTaskAPI(t,fields,version).then(function(row){
    _taskKeep(t);
    if(_taskPanel&&String(_taskPanel.id)===String(t.id))_panelRebase(t);
    _tasksDraw(t);
    if(say)_offerUndo(say,t,before);
    return row;
  },function(e){
    Object.keys(before).forEach(function(k){if(!(k in fields)||t[k]===fields[k])t[k]=before[k];});
    _taskNotSaved(t,e,!!version);
    _tasksDraw(t);
  });
}
// A task found by the search joins the list once it is open again; a deleted or older one stays where it was.
function _taskKeep(t){
  if(_todos.indexOf(t)<0&&!t.done&&!t.deleted)_todos.unshift(t);
  if(_taskFound)_taskFound.rows=_taskFound.rows.filter(function(x){return x!==t||(_taskFound.kind==='deleted'?t.deleted:t.done&&!t.deleted);});
}
function _taskNotSaved(t,e,undoing){
  if(e&&e.status===409&&e.current){
    _taskFill(t,e.current);
    toast(undoing?'Not undone: that task was changed again since. This is the latest.':t.deleted?'Someone else deleted that task just now. It can be restored from Finished.':'Someone else changed that task just now, so yours was not saved. This is the latest.','error',12000);
    return;
  }
  if(e&&e.status===404){
    _todos=_todos.filter(function(x){return x!==t;});
    toast('That task is no longer here. Its client may have been deleted.','info',10000);
    return;
  }
  toast('Not saved: '+((e&&e.message)||e)+'.','error',10000);
}
function toggleTodo(id){
  var t=_taskById(id);if(!t||!t.dbId)return;
  return changeTask(t,{done:!t.done},t.done?'Task reopened.':'Task done.');
}
function deleteTodo(id){
  var t=_taskById(id);if(!t)return;
  if(!t.dbId){_todos=_todos.filter(function(x){return x!==t;});_tasksDraw(t);return;}   // never saved: nothing to keep
  return changeTask(t,{deleted:true},'Task deleted.');
}
function restoreTodo(id){
  var t=_taskById(id);if(!t)return;
  return changeTask(t,{deleted:false},'Task restored.');
}
// ── Undo: takes back one change, and only if nothing has happened to the task since ──
var _taskUndo=null,_taskUndoTimer=null,_UNDO_MS=8000;
function _hideUndo(){
  _taskUndo=null;clearTimeout(_taskUndoTimer);
  var el=document.getElementById('taskUndo');if(el){el.hidden=true;el.innerHTML='';}
}
// A finished task about a client also offers the next one for them.
function _offerUndo(say,t,before,label,after){
  _hideUndo();
  var el=document.getElementById('taskUndo');if(!el)return;
  _taskUndo={id:t.id,t:t,before:before,version:t.version,after:after};
  el.innerHTML='<span>'+escHtml(say)+'</span> <button type="button" data-task-undo>'+escHtml(label||'Undo')+'</button>'+
    (t.done&&t.clientId&&'done' in before&&_taskClientName(t.clientId)?'<button type="button" data-task-next="'+escHtml(t.clientId)+'">Add a follow-up</button>':'');
  el.hidden=false;
  _undoLater();
}
function _undoLater(){clearTimeout(_taskUndoTimer);_taskUndoTimer=setTimeout(_hideUndo,_UNDO_MS);}
function undoTask(){
  var u=_taskUndo;if(!u)return;
  _hideUndo();
  return changeTask(_taskById(u.id)||u.t,u.before,null,u.version).then(function(row){if(row&&u.after)toast(u.after,'info',6000);return row;});
}
// ── Loading ──
function loadTasksAPI(){
  if(!_apiToken)return Promise.resolve();
  var seq=_taskSaveSeq,gen=_sessionGen;
  return fetch(API_BASE+'/health-tasks',{headers:apiHeaders()})
    .then(_apiOk).then(function(r){return r.json();})
    .then(function(rows){
      if(gen!==_sessionGen)return;
      // A save started or ended meanwhile, so this answer may be older than the screen: read it again.
      if(_taskSaving){_taskReload=true;return;}
      if(seq!==_taskSaveSeq)return loadTasksAPI();
      _todos=_todos.filter(function(t){return t._unsaved;}).concat((Array.isArray(rows)?rows:[]).map(function(r){return _taskFill({},r);}));
      _tasksState='ok';
      _lastTasksFetch=Date.now();
      if(_taskPanel&&!_taskPanelDirty()){var p=_taskById(_taskPanel.id);if(p)_panelRebase(p);else closeTaskPanel(true);}
      renderTodos();_dashRefresh();
      _redrawClientTodos();
    })
    .catch(function(e){
      if(_tasksState!=='ok')_tasksState='failed';
      renderTodos();
      toast('Could not load tasks: '+((e&&e.message)||e)+'. This list may be incomplete.','error',10000);
    });
}
// One-time upload of any tasks still on this device from before tasks were kept on the server. Only the ones
// the server accepted are removed, so the rest retry at the next sign-in.
function migrateLegacyTodos(){
  var legacy=[];
  try{legacy=JSON.parse(localStorage.getItem('crm_todos')||'[]');}catch(e){legacy=[];}
  if(!Array.isArray(legacy)||!legacy.length){
    try{localStorage.removeItem('crm_todos');}catch(e){}
    return Promise.resolve();
  }
  return Promise.all(legacy.map(function(x){
    if(!x||!String(x.task||'').trim())return Promise.resolve(true);
    if(!x.createKey)x.createKey=_newOpId();
    var t={createKey:x.createKey,task:x.task,due:x.due||'',priority:x.priority||'normal',clientId:x.clientId||''};
    return createTaskAPI(t).then(function(){return x.done?saveTaskAPI(t,{done:true}):null;}).then(function(){return true;}).catch(function(){return false;});
  })).then(function(results){
    if(results.every(Boolean)){
      try{localStorage.removeItem('crm_todos');}catch(e){}
    } else {
      try{localStorage.setItem('crm_todos',JSON.stringify(legacy.filter(function(t,i){return !results[i];})));}catch(e){}
      toast('Some tasks could not be moved to the server and are still only on this device. They will retry at next sign-in.','error',15000);
    }
  });
}
// ── Whose tasks ──
// Everyone shares the clients; the dashboard and tasks open on the signed-in person's own.
// The choice lasts until the page is reloaded, then it is their own again. A sign-in that matches no
// agent starts on everyone, so nothing is hidden from them, and their choice is remembered.
var _whoPick=null;
function _taskWho(){
  if(_whoPick!==null)return _whoPick;
  var me=_myAgent();if(me)return me;
  try{return localStorage.getItem('lch_task_who')||'';}catch(e){return '';}
}
function setTaskWho(v){
  _whoPick=v||'';
  if(!_myAgent())try{localStorage.setItem('lch_task_who',_whoPick);}catch(e){}
  renderTodos();_dashRefresh();renderReminderBanner();
}
// Something with no agent, or one no longer on the list, shows on everyone's own view so it can't get lost.
function _isWhose(agent,who){
  if(!who)return true;
  var known=!!agent&&_teamNames.indexOf(agent)>=0;
  if(who==='-')return !agent;
  return agent===who||(!known&&who===_myAgent());
}
function _fillWho(id){
  var sel=document.getElementById(id);if(!sel)return;
  var who=_taskWho(),me=_myAgent(),list=_teamNames.slice();
  if(who&&who!=='-'&&list.indexOf(who)<0)list.push(who);
  if(me)list=[me].concat(list.filter(function(a){return a!==me;}));
  sel.innerHTML=list.map(function(a){return '<option value="'+escHtml(a)+'">'+escHtml(a)+(a===me?' (you)':'')+'</option>';}).join('')+'<option value="">Everyone</option><option value="-">Not assigned</option>';
  sel.value=who;
}
function _addDays(day,n){var d=new Date(day+'T12:00:00');d.setDate(d.getDate()+n);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');}
function _agentOptions(sel,blank){
  var list=_teamNames.slice();
  if(sel&&list.indexOf(sel)<0)list.push(sel);
  return '<option value="">'+escHtml(blank)+'</option>'+list.map(function(a){return '<option'+(a===sel?' selected':'')+'>'+escHtml(a)+'</option>';}).join('');
}
// ── What shows where ──
function _taskTime(v){
  var m=/^(\d{2}):(\d{2})$/.exec(v||'');if(!m)return '';
  return ((+m[1]%12)||12)+':'+m[2]+' '+(+m[1]<12?'AM':'PM');
}
function _taskClockNow(){var d=new Date();return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');}
function _taskDay(day,today,long){
  if(day===today)return 'Today';
  if(day===_addDays(today,1))return 'Tomorrow';
  if(day>today&&day<=_addDays(today,7))return new Date(day+'T12:00:00').toLocaleDateString('en-US',{weekday:long?'long':'short'})+' '+day.slice(5,7)+'/'+day.slice(8,10);
  return _rvDate(day);
}
function _taskWhen(t,today){
  if(!t.due)return 'Set a date';
  var n=t.due<today?_dashDays(t.due,today):0;
  return (n?n+' day'+(n===1?'':'s')+' overdue':_taskDay(t.due,today)==='Today'&&t.time?'':_taskDay(t.due,today))+(t.time?(n||t.due!==today?', ':'')+_taskTime(t.time):'');
}
function taskGroup(t,today){
  if(t.done)return 'done';
  if(!t.due)return 'nodate';
  if(t.due<today)return 'overdue';
  if(t.due===today)return 'today';
  return t.due<=_addDays(today,7)?'week':'later';
}
// '' = everyone, '-' = nobody assigned, else an agent's name.
function _taskShown(t,who){return !t.deleted&&_isWhose(t.assignedTo,who);}
function _taskClient(id){return id?(clients||[]).find(function(c){return String(c._id)===String(id);}):null;}
function _taskClientName(id){var c=_taskClient(id);return c?(((c.f_firstName||'')+' '+(c.f_lastName||'')).trim()||'Unnamed'):'';}
function _taskMatches(t,q){
  if(!q)return true;
  var hay=(t.task+' '+(t.note||'')+' '+_taskClientName(t.clientId)).toLowerCase();
  return q.split(/\s+/).every(function(w){return hay.indexOf(w)>=0;});
}
// Starred first, then the soonest.
function _taskSoonest(a,b){
  return (b.priority==='high')-(a.priority==='high')||String(a.due||'9999').localeCompare(String(b.due||'9999'))||
    (a.time||'99:99').localeCompare(b.time||'99:99')||(b.dbId||0)-(a.dbId||0);
}
function _taskLatest(k){return function(a,b){return String(b[k]||'').localeCompare(String(a[k]||''))||(b.dbId||0)-(a.dbId||0);};}
// One list, in this order. Finished is folded at the bottom.
var _TASK_GROUPS=[['overdue','Overdue',['overdue']],['today','Today',['today']],['upcoming','Coming up',['week','later']],['nodate','No date',['nodate']],['done','Finished',['done']]];
function taskSections(list,today){
  return _TASK_GROUPS.map(function(g){
    return {key:g[0],label:g[1],items:list.filter(function(t){return g[2].indexOf(taskGroup(t,today))>=0;}).sort(g[0]==='done'?_taskLatest('doneAt'):_taskSoonest)};
  });
}
var _doneOpen=false,_taskFound=null;   // _taskFound: { kind: 'done' | 'deleted', rows, more }
function toggleDoneTasks(){_doneOpen=!_doneOpen;_taskFound=null;renderTodos();}
function _taskQuery(){return String((document.getElementById('taskSearch')||{}).value||'').trim().toLowerCase();}
function renderTodos(){
  var host=document.getElementById('todoListContainer');if(!host)return;
  var who=_taskWho();_fillWho('taskWho');
  var today=fmtToday(),q=_taskQuery(); // local calendar day: after 8pm in Michigan, UTC is already tomorrow
  var all=_todos.filter(function(t){return _taskShown(t,who)&&_taskMatches(t,q);}),secs=taskSections(all,today);
  var row=function(t){return _taskRowHtml(t,today,who);},done=secs.pop(),open=_doneOpen||!!(q&&done.items.length);
  var html=secs.filter(function(s){return s.items.length;}).map(function(s){
    return '<section class="task-group task-'+s.key+'"><h3 class="task-group-title">'+escHtml(s.label)+' <span>'+s.items.length+'</span></h3>'+s.items.map(row).join('')+'</section>';
  }).join('');
  if(!html)html='<p class="task-none">'+(_tasksState==='failed'&&!_todos.length?'Tasks could not be loaded. <button type="button" class="link-btn" data-task-retry-load>Try again</button>':
    !_tasksState&&!_todos.length&&_apiToken?'Loading tasks...':q?'No open tasks match your search.':'Nothing to do.')+'</p>';
  html+='<section class="task-group task-done"><button type="button" class="task-fold" data-task-fold aria-expanded="'+open+'">'+SVG_CHEVRON+'Finished <span>'+done.items.length+'</span></button>';
  if(open){
    html+=done.items.map(row).join('')||'<p class="task-none">'+(q?'No finished tasks match your search':'Nothing finished')+' in the last 30 days.</p>';
    if(_taskFound)html+='<h3 class="task-group-title">'+(_taskFound.kind==='deleted'?'Deleted':'Older finished tasks')+'</h3>'+
      (_taskFound.rows.map(row).join('')||'<p class="task-none">'+(_taskFound.kind==='deleted'?'No deleted tasks':'No older finished tasks')+(q?' match your search':'')+'.</p>')+
      (_taskFound.more?'<p class="task-none">Only the latest 200 are shown. Search to narrow it down.</p>':'');
    html+='<p class="task-more"><button type="button" class="link-btn" data-task-find="done">Show older finished tasks</button><button type="button" class="link-btn" data-task-find="deleted">Show deleted tasks</button></p>';
  }
  html+='</section>';
  _keepTaskFocus(host,function(){host.innerHTML=html;});
}
// A redraw replaces every row; whoever is working by keyboard keeps their place.
function _keepTaskFocus(host,draw){
  var a=document.activeElement,r=a&&host.contains(a)&&a.closest('[data-task-row]');
  var rows=function(){return Array.from(host.querySelectorAll('[data-task-row]'));};
  var at=r?rows().indexOf(r):-1,id=r&&r.getAttribute('data-task-row'),cls=a&&a.className;
  draw();
  if(!r)return;
  var now=rows(),to=now.filter(function(x){return x.getAttribute('data-task-row')===id;})[0]||now[Math.min(at,now.length-1)];
  var f=to&&(Array.from(to.querySelectorAll('button,input')).filter(function(x){return x.className===cls;})[0]||to.querySelector('input'));
  if(f)f.focus();
}
function _taskPerson(email){var e=String(email||'').toLowerCase();var p=_lists.person.filter(function(x){return x.sign_in&&x.sign_in.toLowerCase()===e;})[0];return p?p.name:(e==='copied'?'':email)||'';}
function _taskStamp(v){var s=String(v||'');if(!s)return '';var d=new Date(/Z|[+-]\d\d:\d\d$/.test(s)?s:s+'Z');return isNaN(d)?'':String(d.getMonth()+1).padStart(2,'0')+'/'+String(d.getDate()).padStart(2,'0')+'/'+d.getFullYear();}
// onClient: the row is on that client's own page, so it doesn't repeat the name.
function _taskRowHtml(t,today,who,onClient){
  var id=escHtml(String(t.id)),name=onClient?'':_taskClientName(t.clientId),bits=[],star=t.priority==='high';
  if(name)bits.push('<button type="button" class="task-client" data-task-client="'+escHtml(String(t.clientId))+'">'+escHtml(name)+'</button>');
  if(t.waitingOn&&!t.done)bits.push('<span class="task-wait">Waiting on '+escHtml((_TASK_WAITING.filter(function(w){return w[0]===t.waitingOn;})[0]||[0,t.waitingOn])[1])+'</span>');
  if(!t.assignedTo){if(who!=='-')bits.push('<span>Not assigned</span>');}
  else if(who!==t.assignedTo)bits.push('<span>'+escHtml(t.assignedTo)+'</span>');
  if(t.note)bits.push('<span>Has notes</span>');
  if(t.deleted)bits.push('<span>'+escHtml(['Deleted',_taskStamp(t.deletedAt),_taskPerson(t.deletedBy)&&'by '+_taskPerson(t.deletedBy)].filter(Boolean).join(' '))+'</span>');
  if(t._unsaved)bits.push('<span class="task-unsaved">Not saved</span> <button type="button" class="link-btn" data-task-again="'+id+'">Try again</button> <button type="button" class="link-btn" data-task-drop="'+id+'">Remove</button>');
  var late=!t.done&&t.due&&(t.due<today||(t.due===today&&t.time&&t.time<_taskClockNow()));
  if(t.done&&!t.deleted)bits.push('<span>'+escHtml(['Done',_taskStamp(t.doneAt)].filter(Boolean).join(' '))+'</span>');
  if(!t.done&&!t.deleted)bits.unshift('<button type="button" class="task-when'+(late?' late':'')+(t.due?'':' none')+'" data-task-when="'+id+'" title="Change the date"'+(t.dbId?'':' disabled')+'>'+escHtml(_taskWhen(t,today))+'</button>');
  return '<div class="task-row'+(t.done?' done':'')+(_taskPanel&&String(_taskPanel.id)===String(t.id)?' on':'')+'" data-task-row="'+id+'">'+
    (t.deleted?'':'<input type="checkbox" class="task-tick" data-task-tick="'+id+'" aria-label="'+(t.done?'Reopen: ':'Mark done: ')+escHtml(t.task)+'"'+(t.done?' checked':'')+(t.dbId?'':' disabled')+'>')+
    '<div class="task-main">'+(t.deleted||!t.dbId?'<span class="task-text">'+escHtml(t.task)+'</span>':'<button type="button" class="task-text" data-task-open="'+id+'">'+escHtml(t.task)+'</button>')+
      '<div class="task-meta">'+bits.join('')+'</div></div>'+
    (t.deleted?'<button type="button" class="btn" data-task-restore="'+id+'">Restore</button>':t.done?'':
      '<button type="button" class="task-star" data-task-star="'+id+'" aria-pressed="'+star+'" aria-label="Important: '+escHtml(t.task)+'" title="'+(star?'Important':'Mark as important')+'"'+(t.dbId?'':' disabled')+'>'+SVG_STAR+'</button>')+'</div>';
}
function starTask(id){
  var t=_taskById(id);if(!t||!t.dbId)return;
  return changeTask(t,{priority:t.priority==='high'?'normal':'high'});
}
// Finished tasks of any age, or deleted ones, from the server.
function findTasks(kind){
  var btn=document.querySelector('[data-task-find="'+kind+'"]');if(btn)btn.disabled=true;
  var q=_taskQuery(),gen=_sessionGen;
  return _taskSearchAPI({text:q,deleted:kind==='deleted'}).then(function(r){
    if(gen!==_sessionGen||_taskQuery()!==q)return;
    _doneOpen=true;
    var have={};_todos.forEach(function(t){if(!t.deleted)have[t.id]=1;});
    _taskFound={kind:kind,more:!!r.more,rows:r.tasks.map(function(x){return _taskFill({},x);}).filter(function(t){return !have[t.id];})};
    renderTodos();
  }).catch(function(e){if(btn)btn.disabled=false;toast('Could not search tasks: '+((e&&e.message)||e)+'.','error',8000);});
}
function _taskSearchAPI(body){
  return Promise.resolve().then(function(){return fetch(API_BASE+'/health-tasks-search',{method:'POST',headers:apiHeaders(),body:JSON.stringify(body)});}).then(_apiOk).then(function(r){return r.json();});
}
// ── Picking a client, in the add line and in the panel ──
function taskClientAC(el){
  var v=el.value.toLowerCase().trim(),list=el.parentNode.querySelector('.autocomplete-list');
  el.dataset.clientId='';
  if(el.id==='todoClientInput')_add.client=true;
  _taskAddNote();
  if(!list)return;
  var hits=v.length<2?[]:(clients||[]).filter(function(c){return ((c.f_firstName||'')+' '+(c.f_lastName||'')).toLowerCase().indexOf(v)>=0;}).slice(0,8);
  list.innerHTML=hits.map(function(c,i){
    return '<div data-task-pick="'+escHtml(String(c._id))+'"'+(i?'':' class="on"')+'><strong>'+escHtml(_taskClientName(c._id))+'</strong>'+(c.f_dob?' <span>'+escHtml(_rvDate(c.f_dob))+'</span>':'')+'</div>';
  }).join('');
  list.style.display=hits.length?'block':'none';
}
function _taskPickClient(el,id){
  el.value=_taskClientName(id);el.dataset.clientId=String(id);
  if(el.id==='todoClientInput')_add.client=true;
  var list=el.parentNode.querySelector('.autocomplete-list');if(list)list.style.display='none';
  _taskAddNote();
}
// The client in the box: picked from the list, or typed in full when only one has that name. null = can't tell.
function _taskClientIn(el){
  var id=el.dataset.clientId||'',typed=el.value.trim().replace(/\s+/g,' ').toLowerCase();
  if(id||!typed)return typed?id:'';
  var hits=(clients||[]).filter(function(c){return _taskClientName(c._id).replace(/\s+/g,' ').toLowerCase()===typed;});
  if(hits.length===1)return String(hits[0]._id);
  toast(hits.length?'More than one client has that name. Pick the right one from the list.':'No client has that name. Pick one from the list, or clear the client box.','error',10000);
  el.focus();
  return null;
}
// ── The add line ──
function _taskEl(id){return document.getElementById(id);}
// What the person set by hand is theirs; the rest follows what they type.
var _add={};   // day, time, client: set by hand. pick: choosing a date. keep: leave the words as typed
function resetTaskAdd(){
  var set=function(id,v){var el=_taskEl(id);if(el)el.value=v;};
  _add={};
  set('todoTaskInput','');set('todoClientInput','');set('todoDueInput',fmtToday());_setTime('todoTimeInput','');
  var c=_taskEl('todoClientInput'),list=c&&c.parentNode.querySelector('.autocomplete-list');
  if(c)c.dataset.clientId='';
  if(list)list.style.display='none';
  // A new task goes to whoever's tasks are on screen, else to the person adding it.
  var as=_taskEl('todoAssignInput'),w=_taskWho();
  if(as)as.innerHTML=_agentOptions(w==='-'?'':w||_myAgent(),'Not assigned');
  _taskAddNote();
}
var _TASK_DAYS=[['Today',0],['Tomorrow',1],['Next week',7]];
function _taskDayButtons(day){
  var today=fmtToday();
  return _TASK_DAYS.map(function(d){var v=_addDays(today,d[1]);return '<button type="button" data-task-day="'+v+'" aria-pressed="'+(v===day)+'">'+d[0]+'</button>';}).join('');
}
// Every half hour of the working day, plus the time already set if it is another one.
function _timeOptions(v){
  var all=[];
  for(var m=480;m<=1200;m+=30)all.push(String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0'));
  if(v&&all.indexOf(v)<0)all.push(v);
  return '<option value="">No time</option>'+all.sort().map(function(t){return '<option value="'+escHtml(t)+'"'+(t===v?' selected':'')+'>'+escHtml(_taskTime(t)||t)+'</option>';}).join('');
}
function _setTime(id,v){var el=_taskEl(id);if(el)el.innerHTML=_timeOptions(v);}
// ── Reading a day and time out of what was typed, like "call Ann tomorrow 2pm" ──
var _WEEKDAYS=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
var _MONTHS=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
var _LINE_DAY=new RegExp('(^|\\s)(?:(on|by|for|due|before|after|until|till|from|since|last|every|about|around)\\s+)?(?:(today)|(tom+or+ow|tmrw)|(next week)|in (\\d{1,2}|a|one|two|three) (day|week)s?|(?:(next|this)\\s+)?('+_WEEKDAYS.join('|')+')|'+
  '(\\d{1,2})/(\\d{1,2})(?:/(\\d{4}|\\d{2}))?|(jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\\.? (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?)(?=$|[\\s,.;!?)])','gi');
var _LINE_TIME=/(^|\s)(?:(at|by|for|after|around|about|before|until|till|from)\s+)?(?:(\d{1,2})(?::([0-5]\d))?\s?([ap])\.?m\.?|(noon))(?=$|[\s,.;!?)])/i;
var _LINE_AT=/(^|\s)at\s+(\d{1,2})(?::([0-5]\d)(?=$|[\s,.;!?)])|\s*$)/i;
var _LINE_RANGE=/\d\s*(?:[ap]m)?\s*(?:-|–|to)\s*\d{1,2}(?::\d\d)?\s*[ap]m/i;
function _lineDate(y,mo,d,today){
  var make=function(yr){var x=new Date(yr,mo-1,d,12);return x.getMonth()===mo-1&&x.getDate()===d?yr+'-'+String(mo).padStart(2,'0')+'-'+String(d).padStart(2,'0'):'';};
  if(y)return make(y<100?2000+y:y)>=today?make(y<100?2000+y:y):'';
  var v=make(+today.slice(0,4));
  return v&&v>=today?v:make(+today.slice(0,4)+1);
}
function readTaskLine(text,today){
  var left=String(text||''),due='',time='',m;
  var cut=function(m){left=left.slice(0,m.index)+' '+left.slice(m.index+m[0].length);};
  _LINE_DAY.lastIndex=0;
  while(!due&&(m=_LINE_DAY.exec(left))){
    _LINE_DAY.lastIndex=m.index+m[0].length;
    var lead=(m[2]||'').toLowerCase();
    if(lead&&!/^(on|by|for|due)$/.test(lead))continue;   // "before Friday" and "every Monday" are not a day to do it
    if(m[3])due=today;
    else if(m[4])due=_addDays(today,1);
    else if(m[5])due=_addDays(today,7);
    else if(m[6])due=_addDays(today,({a:1,one:1,two:2,three:3}[m[6].toLowerCase()]||+m[6])*(m[7].toLowerCase()==='week'?7:1));
    else if(m[9]){
      var now=new Date(today+'T12:00:00').getDay(),want=_WEEKDAYS.indexOf(m[9].toLowerCase());
      // "Next Friday" is the one in the week after this one, counting weeks from Monday.
      due=_addDays(today,(m[8]||'').toLowerCase()==='next'?7-(now+6)%7+(want+6)%7:(want-now+7)%7||7);
    }
    // A bare 1/1 is more often a coverage date than the day to do something.
    else if(lead&&lead!=='for')due=m[10]?_lineDate(+m[12]||0,+m[10],+m[11],today):_lineDate(+m[15]||0,_MONTHS.indexOf(m[13].slice(0,3).toLowerCase())+1,+m[14],today);
    if(due)cut(m);
  }
  if(!_LINE_RANGE.test(left)){
    m=_LINE_TIME.exec(left);
    if(m){
      var how=(m[2]||'').toLowerCase(),h=m[6]?12:+m[3];
      if(h>=1&&h<=12&&!/^(before|until|till|from)$/.test(how)){
        time=String(m[6]?12:h%12+(m[5].toLowerCase()==='p'?12:0)).padStart(2,'0')+':'+(m[4]||'00');
        if(!/^(after|around|about)$/.test(how))cut(m);   // "after 3pm" says more than the time does
      }
    } else if((m=_LINE_AT.exec(left))&&+m[2]>=1&&(+m[2]<=12||(m[3]&&+m[2]<24))){
      time=String(+m[2]<8?+m[2]+12:+m[2]).padStart(2,'0')+':'+(m[3]||'00');
      cut(m);
    }
  }
  return {task:left.replace(/\s+/g,' ').replace(/\s+([,.;!?)])/g,'$1').trim(),due:due,time:time};
}
// First names that are also everyday words only count with the last name.
var _WORD_NAMES=' will bill mark may grace hope joy art rich frank dawn april june august rob pat sue drew chase grant summer autumn faith penny miles chip page case dean christian price ray ';
// The client a line is about: { id } for one, { many } when a few share the name.
function _lineClient(text){
  var flat=function(v){return ' '+String(v||'').toLowerCase().replace(/[^a-z0-9\u00c0-\u024f]+/g,' ').trim()+' ';},line=flat(text),full=[],first=[];
  (clients||[]).forEach(function(c){
    var f=flat(c.f_firstName).trim(),l=flat(c.f_lastName).trim(),one=f.split(' ')[0];
    if(f&&l&&line.indexOf(' '+f+' '+l+' ')>=0)full.push(c);
    else if(one.length>2&&_WORD_NAMES.indexOf(' '+one+' ')<0&&line.indexOf(' '+one+' ')>=0)first.push(c);
  });
  var hits=full.length?full:first;
  return hits.length===1?{id:String(hits[0]._id)}:hits.length>1&&hits.length<=5?{many:hits}:{};
}
function _addRead(){
  var text=(_taskEl('todoTaskInput')||{}).value||'',r=readTaskLine(text,fmtToday());
  return _add.keep||!(r.due||r.time)?{task:text.trim(),due:'',time:''}:r;
}
function _taskAddTyped(){
  var r=_addRead(),c=_taskEl('todoClientInput');
  if(!_taskEl('todoTaskInput').value)_add.keep=false;
  if(!_add.day)_taskEl('todoDueInput').value=r.due||fmtToday();
  if(!_add.time)_setTime('todoTimeInput',r.time);
  if(!_add.client){var id=_lineClient(r.task).id||'';c.dataset.clientId=id;c.value=id?_taskClientName(id):'';}
  _taskAddNote();
}
// Redraws what follows the add line: the day list, how the words were read, which client, and what is already open.
function _taskAddNote(){
  var due=_taskEl('todoDueInput'),day=_taskEl('todoDaySelect'),el=_taskEl('todoClientNote'),c=_taskEl('todoClientInput');
  if(!due||!day||!el||!c)return;
  var today=fmtToday(),v=due.value,days=_TASK_DAYS.map(function(d){return [_addDays(today,d[1]),d[0]];});
  if(v&&!_add.pick&&!days.some(function(d){return d[0]===v;}))days.push([v,_taskDay(v,today)]);
  day.innerHTML=days.concat([['pick','Pick a date'],['','No date']]).map(function(d){return '<option value="'+escHtml(d[0])+'">'+escHtml(d[1])+'</option>';}).join('');
  day.value=_add.pick?'pick':v;
  due.hidden=!_add.pick;
  var r=_addRead(),time=_taskEl('todoTimeInput').value,read=_taskEl('todoRead');
  read.innerHTML=r.task&&(r.due||r.time)?'<span>Saves as "'+escHtml(r.task)+'"'+(v?', '+escHtml(_taskDay(v,today,true).replace(/^To/,'to')):'')+(time?' at '+escHtml(_taskTime(time)):'')+'.</span> <button type="button" class="link-btn" data-add-keep>Keep my words</button>':'';
  var many=!_add.client&&!c.value&&_lineClient(r.task).many;
  _taskEl('todoWhich').innerHTML=many?'<span>Which client?</span> '+many.map(function(x){return '<button type="button" class="link-btn" data-add-client="'+escHtml(String(x._id))+'">'+escHtml(_taskClientName(x._id)+(x.f_dob?', '+_rvDate(x.f_dob):''))+'</button>';}).join(' '):'';
  var open=c.dataset.clientId?_todos.filter(function(t){return !t.done&&!t.deleted&&t.clientId===c.dataset.clientId;}).sort(_taskSoonest):[];
  el.textContent=open.length?'Already open for '+c.value+': '+open.slice(0,3).map(function(t){return t.task+(t.due?' ('+_taskWhen(t,today)+')':'');}).join('; ')+(open.length>3?'; and '+(open.length-3)+' more':''):'';
}
function _taskAddDay(v){
  _add.day=true;_add.pick=v==='pick';
  var due=_taskEl('todoDueInput');
  if(!_add.pick)due.value=v;else if(!due.value)due.value=fmtToday();
  _taskAddNote();
  if(_add.pick){due.focus();try{due.showPicker();}catch(e){}}
}
function openAddTodo(){
  resetTaskAdd();
  var el=_taskEl('todoTaskInput');if(el)el.focus();
}
function openAddTodoForClient(clientId,day){
  showView('todo');
  var v=_taskEl('viewTodo');if(v&&v.style.display==='none')return;   // stayed to finish an unsaved form
  openAddTodo();
  if(day)_taskAddDay(day);
  _taskPickClient(_taskEl('todoClientInput'),clientId);
}
// After a client's task is finished: the next one for them, starting tomorrow.
function _taskFollowUp(clientId){
  _hideUndo();
  var typed=_taskEl('todoTaskInput');
  if(typed&&typed.value.trim()){toast('Add or clear the task you started typing first.','info',8000);showView('todo');typed.focus();return;}
  openAddTodoForClient(clientId,_addDays(fmtToday(),1));
}
function saveTodo(){
  var text=_addRead().task,box=_taskEl('todoTaskInput');
  if(!text){if(box.value.trim())toast('Say what needs to be done.','error',8000);box.focus();return;}
  var due=_taskEl('todoDueInput').value,time=(_taskEl('todoTimeInput')||{}).value||'';
  if(time&&!due){toast('Pick a day to go with the time.','error',8000);_taskEl('todoDaySelect').focus();return;}
  var clientId=_taskClientIn(_taskEl('todoClientInput'));if(clientId===null)return;
  var key=_newOpId();
  var t={id:'new-'+key,createKey:key,task:text,note:'',due:due,time:time,priority:'normal',waitingOn:'',done:false,deleted:false,
    created:new Date().toISOString(),clientId:clientId,assignedTo:(_taskEl('todoAssignInput')||{}).value||''};
  _todos.unshift(t);
  resetTaskAdd();box.focus();
  _tasksDraw(t);
  var today=fmtToday();
  if(!_taskShown(t,_taskWho()))toast('Added to '+(t.assignedTo?t.assignedTo+'\'s':'unassigned')+' tasks.','success');
  else if(due!==today)toast('Added '+(due?'for '+_taskDay(due,today,true).replace(/^To/,'to')+(time?' at '+_taskTime(time):''):'with no date')+'.','success');
  return _taskAdd(t);
}
// Nothing is kept on this device, so a task the server didn't take says so on its row until it is tried again.
function _taskAdd(t){
  return createTaskAPI(t).then(function(){_tasksDraw(t);}).catch(function(e){
    t._unsaved=true;_tasksDraw(t);
    toast('Task NOT saved: '+((e&&e.message)||e)+'. Use Try again on the task before you leave this page.','error',15000);
  });
}
// ── Changing the date on the row ──
function _closeTaskWhen(){var p=document.getElementById('taskWhenPop');if(p)p.remove();}
function openTaskWhen(btn){
  var row=btn.closest('.task-row'),open=document.getElementById('taskWhenPop'),same=open&&open.parentNode===row;
  _closeTaskWhen();if(same)return;
  var t=_taskById(btn.getAttribute('data-task-when'));if(!t)return;
  var p=document.createElement('div');
  p.id='taskWhenPop';p.className='task-pop';p.setAttribute('role','dialog');p.setAttribute('aria-label','Change the date');p.dataset.task=t.id;
  p.innerHTML='<div class="task-days">'+_taskDayButtons(t.due)+(t.waitingOn||!t.due?'':'<button type="button" data-task-day="">No date</button>')+'</div>'+
    '<div class="task-pop-row"><input type="date" aria-label="Date" value="'+escHtml(t.due)+'"><select aria-label="Time">'+_timeOptions(t.time)+'</select><button type="button" class="btn btn-blue" data-task-when-set>Set</button></div>';
  row.appendChild(p);
  p.querySelector('button').focus();
}
function _movedTo(day,time){return 'Moved to '+_taskDay(day,fmtToday(),true).replace(/^To/,'to')+(time?' at '+_taskTime(time):'')+'.';}
function _moveTask(id,day,time){
  var t=_taskById(id);_closeTaskWhen();if(!t)return;
  if(!day)time='';
  if(day===t.due&&time===(t.time||''))return;
  return changeTask(t,{due:day,time:time},day?_movedTo(day,time):'Date removed.');
}
// ── The panel: everything about one task, next to the list ──
var _taskPanel=null;   // { id, base, version }: the task as the panel last knew it
var _PANEL={task:'Task',clientId:'Client',due:'Day',time:'Time',waitingOn:'Waiting on',assignedTo:'Assigned to',priority:'Priority',note:'Notes'};
function _panelOf(t){var o={};Object.keys(_PANEL).forEach(function(k){o[k]=t[k]||(k==='priority'?'normal':'');});return o;}
function _panelField(k){return document.querySelector('#taskPanel [data-task-field="'+k+'"]');}
function _panelTyped(){
  var o={};
  Object.keys(_PANEL).forEach(function(k){
    var el=_panelField(k),b=_taskPanel.base[k];
    // An unfinished client name counts as a change without being one yet.
    o[k]=k!=='clientId'?(k==='task'||k==='note'?el.value.trim():el.value):el.dataset.clientId||(el.value.trim()?(b&&el.value===_taskClientName(b)?b:'?'):'');
  });
  return o;
}
function _taskPanelDirty(){
  if(!_taskPanel||!_panelField('task'))return false;
  var now=_panelTyped();
  return _callTyped()||Object.keys(_PANEL).some(function(k){return now[k]!==_taskPanel.base[k];});
}
function openTaskPanel(id){
  var t=_taskById(id);if(!t||!t.dbId||t.deleted)return;
  if(_taskPanel&&String(_taskPanel.id)===String(id))return;
  _taskPanelLeave(function(){
    _closeTaskWhen();
    _taskPanel={id:t.id,base:_panelOf(t),version:t.version};
    _drawTaskPanel(t);_markOpenRow();
    var el=_panelField('task');if(el)el.focus();
  });
}
function _drawTaskPanel(t){
  var p=document.getElementById('taskPanel');if(!p)return;
  var b=_taskPanel.base,c=_taskClient(b.clientId),opt=function(v,label,sel){return '<option value="'+escHtml(v)+'"'+(v===sel?' selected':'')+'>'+escHtml(label)+'</option>';};
  var by=function(what,at,who){var d=_taskStamp(at),w=_taskPerson(who);return d?what+' '+d+(w?' by '+w:''):'';};
  p.innerHTML='<form autocomplete="off"><header><h3>'+(t.done?'Finished task':'Task')+'</h3><span class="tp-tools"><button type="button" class="task-star" data-panel-star aria-label="Important">'+SVG_STAR+'</button><button type="button" class="icon-btn" data-task-close title="Close" aria-label="Close">'+SVG_X+'</button></span></header>'+
    '<div class="tp-body"><p class="tp-note" role="alert" hidden></p><fieldset><input type="hidden" id="tpPrio" data-task-field="priority" value="'+escHtml(b.priority)+'">'+
    '<div class="field"><label for="tpTask">Task</label><textarea id="tpTask" data-task-field="task" rows="2" maxlength="500">'+escHtml(b.task)+'</textarea></div>'+
    '<div class="field"><label for="tpClient">Client</label><div class="autocomplete-wrap"><input id="tpClient" data-task-field="clientId" data-task-ac data-client-id="'+escHtml(b.clientId)+'" value="'+escHtml(_taskClientName(b.clientId))+'" placeholder="None"><div class="autocomplete-list"></div></div>'+
      (c?'<p class="tp-client">'+(c.f_phone?'<a href="tel:'+escHtml(String(c.f_phone).replace(/[^\d+]/g,''))+'">'+escHtml(c.f_phone)+'</a>':'')+'<button type="button" class="link-btn" data-task-client="'+escHtml(b.clientId)+'">Open client</button></p>':'')+'</div>'+
    '<div id="tpCall">'+(t.done?'':_callHtml(t,{who:_callGuess(t)}))+'</div>'+
    '<div class="tp-two"><div class="field"><label for="tpDue">Day</label><input type="date" id="tpDue" data-task-field="due" value="'+escHtml(b.due)+'"></div>'+
    '<div class="field"><label for="tpTime">Time</label><select id="tpTime" data-task-field="time">'+_timeOptions(b.time)+'</select></div></div>'+
    '<div class="field"><label for="tpNote">Notes</label><textarea id="tpNote" data-task-field="note" rows="5" maxlength="4000">'+escHtml(b.note)+'</textarea></div>'+
    '<div class="tp-two"><div class="field"><label for="tpWho">Assigned to</label><select id="tpWho" data-task-field="assignedTo">'+_agentOptions(b.assignedTo,'Not assigned')+'</select></div>'+
    '<div class="field"><label for="tpWait">Waiting on</label><select id="tpWait" data-task-field="waitingOn">'+opt('','Nobody',b.waitingOn)+_TASK_WAITING.map(function(w){return opt(w[0],w[0],b.waitingOn);}).join('')+'</select><p class="tp-hint">The day is when to follow up.</p></div></div>'+
    '<p class="tp-hint">'+escHtml([by('Added',t.created,t.createdBy),t.done?by('Finished',t.doneAt,t.doneBy):by('Last changed',t.updated,t.updatedBy)].filter(Boolean).join('. '))+'</p></fieldset></div>'+
    '<footer><button type="submit" class="btn btn-blue">Save</button><button type="button" class="btn" data-task-finish>'+(t.done?'Reopen':'Mark done')+'</button><button type="button" class="link-btn tp-del" data-task-delete>Delete</button></footer></form>';
  _panelStar();
  _panelWaitHint();
  p.hidden=false;
}
function _panelStar(){var b=document.querySelector('[data-panel-star]'),on=_panelField('priority').value==='high';b.setAttribute('aria-pressed',on);b.title=on?'Important':'Mark as important';}
// The row whose details are open stands out in the list.
function _markOpenRow(){document.querySelectorAll('[data-task-row]').forEach(function(r){r.classList.toggle('on',!!_taskPanel&&r.getAttribute('data-task-row')===String(_taskPanel.id));});}
function _panelWaitHint(){var el=_panelField('waitingOn');if(el)el.parentNode.querySelector('.tp-hint').hidden=!el.value;}
// Brings a newer copy of the task into the open panel. What was typed stays; the rest follows.
// Returns the fields changed in both places.
function _panelRebase(t){
  if(!_panelField('task')){_taskPanel.base=_panelOf(t);_taskPanel.version=t.version;return [];}
  var was=_taskPanel.base,now=_panelOf(t),typed=_panelTyped(),clash=[],call=_callState();
  Object.keys(_PANEL).forEach(function(k){
    if(now[k]===was[k])return;
    if(typed[k]!==was[k]){if(typed[k]!==now[k])clash.push(k);return;}
    var el=_panelField(k);
    if(k==='clientId'){el.value=_taskClientName(now[k]);el.dataset.clientId=now[k];}
    else if(k==='assignedTo')el.innerHTML=_agentOptions(now[k],'Not assigned');
    else if(k==='time')el.innerHTML=_timeOptions(now[k]);
    else el.value=now[k];
  });
  _taskPanel.base=now;_taskPanel.version=t.version;
  document.querySelector('#taskPanel [data-task-finish]').textContent=t.done?'Reopen':'Mark done';
  _panelWaitHint();_panelStar();
  // Whoever was being called, it was about the client this task had then: ask again who it was.
  if(call){if(now.clientId!==was.clientId){call.who='';call.moved=true;}_taskEl('tpCall').innerHTML=_callHtml(t,call);}
  return clash;
}
function _panelNote(text){var n=document.querySelector('#taskPanel .tp-note');if(n){n.textContent=text||'';n.hidden=!text;}}
function _panelValue(k,v){
  if(!v)return k==='assignedTo'?'nobody':'empty';
  return k==='clientId'?_taskClientName(v)||'another client':k==='due'?_rvDate(v):k==='time'?_taskTime(v):v;
}
function saveTaskPanel(extra){
  var p=_taskPanel,t=p&&_taskById(p.id);if(!t)return;
  if(_callTyped()){_panelNote('The call is not saved yet. Press Save call, or Cancel next to it.');return;}
  var fields=_panelEdits();if(!fields)return;
  Object.assign(fields,extra||{});
  if(!Object.keys(fields).length){closeTaskPanel(true);return;}
  _panelBusy(true);_hideUndo();
  return saveTaskAPI(t,fields,p.version).then(function(){
    _taskKeep(t);
    if(_taskPanel===p)closeTaskPanel(true);
    _tasksDraw(t);
    if(extra&&extra.done){_offerUndo('Task done.',t,{done:false});return;}
    toast(!_taskShown(t,_taskWho())&&fields.assignedTo?'Moved to '+t.assignedTo+'\'s tasks.':extra?'Task reopened.':'Task saved.','success');
  },function(e){_panelFailed(p,t,e,false);});
}
function _panelBusy(on){document.querySelectorAll('#taskPanel fieldset,#taskPanel footer button').forEach(function(x){x.disabled=on;});}
// What the panel changes, or null with the reason shown. moveTo: the date a call result gives the task.
function _panelEdits(moveTo){
  var p=_taskPanel,clientId=_taskClientIn(_panelField('clientId'));if(clientId===null)return null;
  var typed=Object.assign(_panelTyped(),{clientId:clientId},moveTo||{});
  if(!typed.due){typed.time=typed.time&&typed.time===p.base.time?'':typed.time;}
  var stop=!typed.task?['task','Say what needs to be done.']:typed.time&&!typed.due?['due','Pick a date to go with the time.']:
    typed.waitingOn&&!typed.due?['due','Pick a date to follow up on when the task is waiting on someone.']:null;
  if(stop){_panelNote(stop[1]);_panelField(stop[0]).focus();return null;}
  var fields={};
  Object.keys(_PANEL).forEach(function(k){if(typed[k]!==p.base[k])fields[k]=typed[k];});
  if(p.restore)fields.deleted=false;
  return fields;
}
function _panelFailed(p,t,e,calling){
  var mine=_taskPanel===p;
  if(mine)_panelBusy(false);
  if(!(e&&e.status===409&&e.current&&mine)){
    if(mine&&!(e&&e.status===404)){_panelNote('Not saved: '+((e&&e.message)||e)+'. What you typed is still here.');return;}
    if(mine)closeTaskPanel(true);
    _taskNotSaved(t,e);_tasksDraw(t);return;
  }
  _taskFill(t,e.current);
  var clash=_panelRebase(t);
  p.restore=t.deleted;
  _panelNote((t.deleted?'Someone else deleted this task while you had it open. What you typed is still here. Save will bring the task back.':
    'Someone else changed this task while you had it open. '+(calling?'The call is not logged yet. Look it over, then press it again.':'What you typed is kept. Look it over, then save again.'))+
    (clash.length?' Theirs: '+clash.map(function(k){return _PANEL[k]+' '+_panelValue(k,t[k]);}).join('; ')+'.':''));
  _tasksDraw(t);
}
// ── After a call: the result, the client's contact log and the task's next date are saved together ──
function _callCarriers(clientId){
  var c=_taskClient(clientId),seen={};
  return (c?reportPlans(c):[]).filter(function(p){return !p.removed_at;}).map(function(p){return _rvText(p.carrier);}).filter(function(n){var k=_rlo(n);if(!k||seen[k])return false;seen[k]=1;return true;});
}
// Who the call most likely was with. More than one carrier: the agent picks.
function _callGuess(t){
  if(t.waitingOn==='Marketplace')return 'Marketplace';
  if(t.waitingOn!=='Carrier')return 'Client';
  var all=_callCarriers(t.clientId);
  return all.length>1?'':'Carrier|'+(all[0]||'');
}
function _callQ(s){return document.querySelector('#tpCall '+s);}
function _callState(){
  var who=_callQ('[data-call-who]'),v=function(s){return (_callQ(s)||{}).value||'';};if(!who)return null;
  return {who:who.value,open:!!_callQ('.tp-spoke'),note:v('#tpCallNote'),next:(_callQ('[name=tpNext]:checked')||{}).value||'',due:v('#tpCallDue'),time:v('#tpCallTime')};
}
function _callTyped(){var s=_callState();return !!(s&&s.open&&(s.note.trim()||s.next||s.due||s.time));}
function _callLast(t){
  var l=t.last;if(!l)return 'No contact logged for this client yet.';
  var who=_calledWho(l.called,l.name),by=_taskPerson(l.by);
  return 'Last contact '+_rvStamp(l.at)+': '+[(l.kind||'contact').toLowerCase()+(who?' with '+who:''),_callResult(l.result).toLowerCase(),by&&'by '+by].filter(Boolean).join(', ')+'.';
}
// The date No answer and Left voicemail give the task: one the agent just picked in the panel, else a couple of days on.
function _callRetryDay(){
  var el=_panelField('due'),v=el?el.value:'';
  return v>=fmtToday()&&_taskPanel&&v!==_taskPanel.base.due?v:_addDays(fmtToday(),_prefs.retry_days);
}
function _callHint(){return 'No answer or a voicemail moves this task to '+_taskDay(_callRetryDay(),fmtToday(),true).replace(/^To/,'to')+'.';}
function _callHtml(t,s){
  if(!t.clientId&&!s.open&&!s.moved)return '';
  var name=_taskClientName(t.clientId)||'the client',carriers=_callCarriers(t.clientId);
  var opts=[['','Pick who you called'],['Client',name]].concat((carriers.length?carriers:['']).map(function(n){return ['Carrier|'+n,n||'The carrier'];}),[['Marketplace','The Marketplace'],['Someone else','Someone else']]);
  var can=!!t.clientId;
  return '<div class="tp-call">'+
    (s.moved?'<p class="tp-note">'+escHtml(can?'This task is now about '+name+'. Pick who you really called. A call about someone else goes on their own page.':'This task no longer has a client, so the call can\'t be logged here.')+'</p>':'<p class="tp-hint">'+escHtml(_callLast(t))+'</p>')+
    '<div class="field"><label for="tpCalled">After a call with</label><select id="tpCalled" data-call-who'+(can?'':' disabled')+'>'+opts.map(function(o){return '<option value="'+escHtml(o[0])+'"'+(o[0]===s.who?' selected':'')+'>'+escHtml(o[1])+'</option>';}).join('')+'</select></div>'+
    '<div class="tp-results">'+[['No answer','No answer'],['Left voicemail','Left voicemail'],['Spoke','Spoke with them']].map(function(b){return '<button type="button" class="btn" data-call-result="'+b[0]+'"'+(b[0]==='Spoke'?' aria-expanded="'+!!s.open+'"':'')+(can?'':' disabled')+'>'+b[1]+'</button>';}).join('')+'</div>'+
    (s.open?'<div class="tp-spoke"><div class="field"><label for="tpCallNote">What was said (optional)</label><textarea id="tpCallNote" rows="3" maxlength="2000">'+escHtml(s.note||'')+'</textarea></div>'+
      '<div class="tp-next" role="radiogroup" aria-label="What is next"><label><input type="radio" name="tpNext" value="done"'+(s.next==='done'?' checked':'')+'> The task is done</label>'+
      '<label><input type="radio" name="tpNext" value="follow"'+(s.next==='follow'?' checked':'')+'> Follow up on</label>'+
      '<div class="tp-two"><input type="date" id="tpCallDue" aria-label="Follow-up date" min="'+fmtToday()+'" value="'+escHtml(s.due||'')+'"><select id="tpCallTime" aria-label="Follow-up time (optional)">'+_timeOptions(s.time||'')+'</select></div></div>'+
      '<p class="tp-call-save"><button type="button" class="btn btn-blue" data-call-save'+(can?'':' disabled')+'>Save call</button><button type="button" class="link-btn" data-call-cancel>Cancel</button></p></div>':
      '<p class="tp-hint" data-call-hint>'+escHtml(_callHint())+'</p>')+'</div>';
}
function _callOpen(on){
  var t=_taskPanel&&_taskById(_taskPanel.id),s=_callState();if(!t||!s)return;
  _taskEl('tpCall').innerHTML=_callHtml(t,{who:s.who,open:on});
  var el=on?_callQ('#tpCallNote'):_callQ('[data-call-result=Spoke]');if(el)el.focus();
}
function logTaskCall(result){
  var p=_taskPanel,t=p&&_taskById(p.id),s=_callState();if(!t||!s)return;
  var stop=function(text,el){_panelNote(text);if(el)el.focus();};
  if(!s.who)return stop('Pick who you called.',_callQ('[data-call-who]'));
  if(_panelTyped().clientId!==p.base.clientId)return stop('Save the change of client first, then log the call.',_panelField('clientId'));
  var spoke=result==='Spoke',done=spoke&&s.next==='done';
  if(!spoke&&_callTyped())return stop('You started writing up a conversation. Save call, or Cancel next to it.');
  if(spoke&&!s.next)return stop('Say what is next: the task is done, or a day to follow up.',_callQ('[name=tpNext]'));
  if(spoke&&!done&&(!s.due||s.due<fmtToday()))return stop('Pick a day to follow up, today or later.',_callQ('#tpCallDue'));
  var move=done?{}:spoke?{due:s.due,time:s.time}:{due:_callRetryDay()};
  var fields=_panelEdits(move);if(!fields)return;
  fields.done=done;
  if(!done)fields.due=move.due;
  var before={};
  ['due','time','done'].forEach(function(k){if(k in fields&&fields[k]!==t[k])before[k]=t[k];});
  var who=s.who.split('|'),body=Object.assign({result:result,called:who[0],called_name:who[1]||'',call_note:spoke?s.note.trim():''},_taskBody(fields));
  // The same call tried again after a lost reply keeps its key, so it is logged once.
  var same=JSON.stringify([p.version,body]);
  if(!p.call||p.call.same!==same)p.call={same:same,key:_newOpId()};
  _panelBusy(true);_panelNote('');_hideUndo();
  var contact=null,clientId=t.clientId;
  return _taskQueue(t,function(){
    return _taskPost('/'+t.dbId+'/call',Object.assign({expected_version:p.version,call_key:p.call.key},body)).then(function(x){contact=x.contact;return x.task;});
  }).then(function(){
    _taskKeep(t);
    _todos.forEach(function(o){if(o.clientId===clientId)o.last=t.last;});
    if(_taskPanel===p)closeTaskPanel(true);
    _tasksDraw(t);
    _showCallInLog(clientId,contact);
    var said=(spoke?'Call':result==='No answer'?'No answer':'Voicemail')+' logged. '+(done?'Task done.':_movedTo(t.due,t.time));
    if(Object.keys(before).length)_offerUndo(said,t,before,done?'Reopen task':'Undo move','The call stays in the contact log.');
    else toast(said,'success');
  },function(e){_panelFailed(p,t,e,true);});
}
function closeTaskPanel(sure){
  if(!_taskPanel)return;
  if(!sure){_taskPanelLeave(function(){});return;}
  var id=String(_taskPanel.id),p=document.getElementById('taskPanel');
  var inside=p&&p.contains(document.activeElement);
  _taskPanel=null;_markOpenRow();
  if(p){p.hidden=true;p.innerHTML='';}
  if(inside){var b=Array.from(document.querySelectorAll('[data-task-open]')).filter(function(x){return x.getAttribute('data-task-open')===id;})[0];if(b)b.focus();}
}
// Closes the panel, asking first if something in it isn't saved, then goes on.
function _taskPanelLeave(then){
  if(!_taskPanelDirty()){closeTaskPanel(true);then();return;}
  showConfirm('This task has changes you haven\'t saved.',function(){closeTaskPanel(true);then();},{title:'Close without saving?',okText:'Close without saving',cancelText:'Keep editing'});
}
// ── Clicks and keys, wherever a task shows: the Tasks page, a client's page, the dashboard ──
document.addEventListener('click',function(e){
  var hit=function(s){return e.target&&e.target.closest?e.target.closest(s):null;},b;
  if(!hit('#taskWhenPop')&&!hit('[data-task-when]'))_closeTaskWhen();
  if((b=hit('[data-task-open]'))){e.preventDefault();openTaskPanel(b.getAttribute('data-task-open'));}
  else if((b=hit('[data-task-when]')))openTaskWhen(b);
  else if((b=hit('[data-task-day]'))){
    var pop=hit('#taskWhenPop'),day=b.getAttribute('data-task-day');
    if(pop)_moveTask(pop.dataset.task,day,pop.querySelector('select').value);
  }
  else if(hit('[data-task-when-set]')){
    var box=hit('#taskWhenPop'),d=box.querySelector('[type=date]').value,tm=box.querySelector('select').value;
    if(!d&&tm){toast('Pick a date to go with the time.','error');return;}
    if(!d&&(_taskById(box.dataset.task)||{}).waitingOn){toast('Pick a date to follow up on when the task is waiting on someone.','error',8000);return;}
    _moveTask(box.dataset.task,d,tm);
  }
  else if((b=hit('[data-task-client]'))){var cid=b.getAttribute('data-task-client');_taskPanelLeave(function(){editClient(cid);});}
  else if(hit('[data-task-fold]'))toggleDoneTasks();
  else if((b=hit('[data-task-star]')))starTask(b.getAttribute('data-task-star'));
  else if(hit('[data-panel-star]')){var pr=_panelField('priority');pr.value=pr.value==='high'?'normal':'high';_panelStar();}
  else if((b=hit('[data-task-next]')))_taskFollowUp(b.getAttribute('data-task-next'));
  else if(hit('[data-add-keep]')){_add.keep=true;_taskAddTyped();_taskEl('todoTaskInput').focus();}
  else if((b=hit('[data-add-client]'))){_taskPickClient(_taskEl('todoClientInput'),b.getAttribute('data-add-client'));_taskEl('todoTaskInput').focus();}
  else if((b=hit('[data-task-find]')))findTasks(b.getAttribute('data-task-find'));
  else if((b=hit('[data-task-restore]')))restoreTodo(b.getAttribute('data-task-restore'));
  else if((b=hit('[data-task-again]'))){var t=_taskById(b.getAttribute('data-task-again'));if(t&&!t.dbId){t._unsaved=false;_tasksDraw(t);_taskAdd(t);}}
  else if((b=hit('[data-task-drop]')))deleteTodo(b.getAttribute('data-task-drop'));
  else if((b=hit('[data-task-older]')))_olderClientTasks(b);
  else if(hit('[data-task-retry-load]')){_tasksState='';renderTodos();loadTasksAPI();}
  else if(hit('[data-task-undo]'))undoTask();
  else if((b=hit('[data-call-result]'))){var res=b.getAttribute('data-call-result');if(res!=='Spoke')logTaskCall(res);else if(!_callQ('.tp-spoke'))_callOpen(true);}
  else if(hit('[data-call-save]'))logTaskCall('Spoke');
  else if(hit('[data-call-cancel]')){_panelNote('');_callOpen(false);}
  else if(hit('[data-task-close]'))closeTaskPanel();
  else if(hit('[data-task-finish]')){var x=_taskPanel&&_taskById(_taskPanel.id);if(x)saveTaskPanel({done:!x.done});}
  else if(hit('[data-task-delete]')){if(_taskPanel){var id=_taskPanel.id;closeTaskPanel(true);deleteTodo(id);}}
  // Anywhere else on a row of the list opens it.
  else if((b=hit('#todoListContainer [data-task-row]'))&&!hit('button,input,.task-pop'))openTaskPanel(b.getAttribute('data-task-row'));
});
document.addEventListener('mousedown',function(e){
  // Before the box loses focus, so the list is still there to pick from.
  var d=e.target&&e.target.closest&&e.target.closest('[data-task-pick]');if(!d)return;
  e.preventDefault();
  _taskPickClient(d.closest('.autocomplete-wrap').querySelector('[data-task-ac]'),d.getAttribute('data-task-pick'));
});
document.addEventListener('change',function(e){
  var el=e.target;if(!el||!el.hasAttribute)return;
  if(el.hasAttribute('data-task-tick'))toggleTodo(el.getAttribute('data-task-tick'));
  else if(el.id==='todoDaySelect')_taskAddDay(el.value);
  else if(el.id==='todoDueInput'){_add.day=true;_taskAddNote();}
  else if(el.id==='todoTimeInput'){_add.time=true;_taskAddNote();}
  else if(el.getAttribute('data-task-field')==='waitingOn')_panelWaitHint();
  else if(el.getAttribute('data-task-field')==='due'){var h=_callQ('[data-call-hint]');if(h)h.textContent=_callHint();}
  else if((el.id==='tpCallDue'||el.id==='tpCallTime')&&el.value)_callQ('[value=follow]').checked=true;
});
document.addEventListener('input',function(e){
  var el=e.target;if(!el||!el.hasAttribute)return;
  if(el.hasAttribute('data-task-ac'))taskClientAC(el);
  else if(el.id==='todoTaskInput')_taskAddTyped();
  else if(el.id==='taskSearch'){_taskFound=null;renderTodos();}
});
document.addEventListener('focusout',function(e){
  var el=e.target;if(!el||!el.hasAttribute||!el.hasAttribute('data-task-ac'))return;
  var list=el.parentNode.querySelector('.autocomplete-list');if(list)list.style.display='none';
});
document.addEventListener('submit',function(e){
  if(!e.target||!e.target.closest)return;
  if(e.target.id==='taskAdd'){e.preventDefault();saveTodo();}
  else if(e.target.closest('#taskPanel')){e.preventDefault();saveTaskPanel();}
});
document.addEventListener('keydown',function(e){
  var el=e.target,list=el&&el.hasAttribute&&el.hasAttribute('data-task-ac')?el.parentNode.querySelector('.autocomplete-list'):null;
  if(list&&list.style.display==='block'){
    var all=Array.from(list.children),at=all.findIndex(function(x){return x.className==='on';});
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();at=(at+(e.key==='ArrowDown'?1:-1)+all.length)%all.length;all.forEach(function(x,i){x.className=i===at?'on':'';});return;}
    if(e.key==='Enter'){e.preventDefault();_taskPickClient(el,all[at].getAttribute('data-task-pick'));return;}
    if(e.key==='Escape'){list.style.display='none';return;}
  }
  if(e.key!=='Escape')return;
  if(document.getElementById('taskWhenPop')){var row=document.getElementById('taskWhenPop').parentNode,w=row.querySelector('[data-task-when]');_closeTaskWhen();if(w)w.focus();return;}
  var cm=document.getElementById('confirmModal');
  if(_taskPanel&&!(cm&&cm.style.display==='flex'))closeTaskPanel();
});
// Undo stays while the pointer or keyboard is on it.
['mouseover','focusin'].forEach(function(ev){document.addEventListener(ev,function(e){if(_taskUndo&&e.target.closest&&e.target.closest('#taskUndo'))clearTimeout(_taskUndoTimer);});});
['mouseout','focusout'].forEach(function(ev){document.addEventListener(ev,function(e){if(_taskUndo&&e.target.closest&&e.target.closest('#taskUndo'))_undoLater();});});
// A page left open follows the clock: at midnight, on waking, and as each timed task passes.
var _taskClockKey='';
function _taskClock(){
  var today=fmtToday(),now=_taskClockNow();
  var passed=_todos.filter(function(t){return !t.done&&t.due===today&&t.time&&t.time<now;}).length;
  var key=today+'|'+passed,was=_taskClockKey;
  if(key===was)return;
  _taskClockKey=key;if(!was)return;
  var due=_taskEl('todoDueInput');if(due&&due.value===was.split('|')[0])due.value=today;
  if(document.getElementById('taskWhenPop')){_taskClockKey=was;return;}   // someone is picking a date: next time
  _taskAddNote();renderTodos();_dashRefresh();
}
setInterval(_taskClock,30000);
document.addEventListener('visibilitychange',function(){if(document.visibilityState==='visible')_taskClock();});

// ── Tasks on a client's page (called after setFormData, and by the read view) ──
// Redrawn only when that client's task list is the one on screen.
// Whichever client is open now: the list just loaded holds everyone's tasks.
function _redrawClientTodos(){if(editingId)_rerenderClientTodos({clientId:editingId});}
function _rerenderClientTodos(t){
  if(!t||t.clientId==null||t.clientId===''||!document.getElementById('clientTodoSection')||String(editingId)!==String(t.clientId))return;
  try{renderClientTodos(String(t.clientId));}catch(e){}
}
function renderClientTodos(clientId){
  var existing=document.getElementById('clientTodoSection');
  if(existing)existing.remove();
  if(!clientId)return;
  var mine=_todos.filter(function(t){return !t.deleted&&String(t.clientId)===String(clientId);}),today=fmtToday();
  var open=mine.filter(function(t){return !t.done;}).sort(_taskSoonest),done=mine.filter(function(t){return t.done;}).sort(_taskLatest('doneAt'));
  // On the read view the tasks go in its Tasks section; on the form, above Notes as before.
  var rvHost=document.getElementById('rv-tasks-list'),rv=document.getElementById('viewRecord');
  var inRead=!!(rvHost&&rv&&rv.style.display!=='none');
  var formCard=document.querySelector('#viewForm .form-card');
  if(!inRead&&!formCard)return;
  var sec=document.createElement('div');sec.className='form-section';sec.id='clientTodoSection';
  var rows=function(l){return l.map(function(t){return _taskRowHtml(t,today,'',true);}).join('');};
  // The client page already has a Tasks heading.
  sec.innerHTML=(inRead?'':'<div class="form-section-title">Tasks for this client</div>')+
    (rows(open)||'<p class="task-none">No open tasks for this client.</p>')+rows(done)+'<div data-task-old></div>'+
    '<p class="task-more"><button type="button" class="link-btn" data-task-new="'+escHtml(String(clientId))+'">Add a task</button><button type="button" class="link-btn" data-task-older="'+escHtml(String(clientId))+'">Show older finished tasks</button></p>';
  sec.querySelector('[data-task-new]').onclick=function(){openAddTodoForClient(clientId);};
  if(inRead){rvHost.innerHTML='';rvHost.appendChild(sec);return;}
  // Insert before the Notes section (last form-section before form-actions)
  formCard.insertBefore(sec,formCard.querySelector('.form-actions'));
}
function _olderClientTasks(btn){
  var id=btn.getAttribute('data-task-older'),host=document.querySelector('#clientTodoSection [data-task-old]');
  btn.disabled=true;
  _taskSearchAPI({client_id:id}).then(function(r){
    if(!host||!host.isConnected)return;
    var have={};_todos.forEach(function(t){have[t.id]=1;});
    var old=r.tasks.filter(function(x){return !have[x.id];});
    // Shown, not edited: opening one again is done from the Tasks page.
    host.innerHTML=old.map(function(x){return '<div class="task-row done"><div class="task-main"><span class="task-text">'+escHtml(x.task_text)+'</span>'+(x.note?'<div class="task-meta"><span>'+escHtml(x.note)+'</span></div>':'')+'</div><span class="task-when">Done '+escHtml(_taskStamp(x.done_at))+'</span></div>';}).join('')||
      '<p class="task-none">No older finished tasks.</p>';
    btn.hidden=true;
  }).catch(function(e){btn.disabled=false;toast('Could not load older tasks: '+((e&&e.message)||e)+'.','error',8000);});
}

// ===================== SETTINGS =====================
// A typed source matching a listed one, in any case or by a name it used to have, takes the listed spelling.
function canonicalLeadSource(v){
  var t=String(v||'').trim(),e=_listByName('lead_source',t);
  return e?e.name:t;
}
// A new source typed on a client joins the shared list, so it can be picked and filtered on next time.
function _rememberLeadSource(v){
  var t=String(v||'').trim();
  if(!t||/^referral\s*:/i.test(t)||t.length>60||_listsState!=='ready'||_listByName('lead_source',t))return;
  return _listQuiet('lead_source',t).catch(function(){ /* the client is saved; only the shortcut is missing */ });
}
function applySettingsToDropdowns(){
  function repopSel(id,items,blank){var sel=document.getElementById(id);if(!sel||sel.tagName!=='SELECT')return;var cur=sel.value;sel.innerHTML=blank||'';items.forEach(function(v){var o=document.createElement('option');o.value=v;o.textContent=v;sel.appendChild(o);});if(/^f_/.test(id))_setSelectValue(sel,cur);else sel.value=cur;}
  function repopDatalist(id,items){var dl=document.getElementById(id);if(!dl)return;dl.innerHTML='';items.forEach(function(v){var o=document.createElement('option');o.value=v;dl.appendChild(o);});}
  refreshReferrerDatalist();
  if(_listsState==='ready'){
    repopSel('f_agent',_settingsAgents,'<option value=""></option>');
    repopDatalist('leadSourceOptions',_settingsLeadSources);
    repopSel('f_planType',_settingsPlanTypes,'<option value="">Select</option>');
  }
  _fillFilters();_fillYearFilters();
}
// What a filter offers: the list, plus anything clients still have that is hidden or not on it.
var _FILTER_ON={agent:['f_agent',function(){return _settingsAgents;}],leadSource:['f_leadSource',function(){return _settingsLeadSources;}],planType:['f_planType',function(){return _settingsPlanTypes;}]};
function _filterNames(what){
  var f=_FILTER_ON[what];
  return _uniqSorted(f[1]().concat((clients||[]).map(function(c){var v=c[f[0]]||'';return what==='leadSource'&&/^referral\s*:/i.test(v)?'Referral':v;}))).sort(_byName);
}
function _fillFilters(){
  if(_listsState!=='ready')return;
  [['filterAgent','agent','All agents'],['as_agent','agent','All agents'],['filterLeadSource','leadSource','Any'],['as_leadSource','leadSource','All'],
    ['filterPlan','planType','Any'],['as_planType','planType','All']].forEach(function(x){
    var sel=document.getElementById(x[0]);if(!sel)return;
    var cur=sel.value;
    sel.innerHTML='<option value="">'+x[2]+'</option>'+_filterNames(x[1]).map(function(n){return '<option value="'+escHtml(n)+'">'+escHtml(n)+'</option>';}).join('');
    sel.value=cur;if(sel.selectedIndex<0)sel.value='';
  });
}

// ── Changing a list ──
function _listPut(e){
  var was=_lists[e.list].filter(function(x){return x.id===e.id;})[0];
  _listSeq++;
  if(was&&was.name===_me)_me=e.name;
  _lists[e.list]=_lists[e.list].filter(function(x){return x.id!==e.id;}).concat([e]);
  _listsDerive();
  return e;
}
function _listAdd(list,name,extra){return _carPost('/health-lists',Object.assign({create_key:_newOpId(),list:list,name:name},extra)).then(_listPut);}
// A name typed on a client. If the list has it already, that entry comes back.
function _listQuiet(list,name){return _listAdd(list,name,{quiet:true});}
function _listSave(e,body){
  return _askRename(function(extra){return _carPost('/health-lists/'+e.id,Object.assign({expected_version:e.version},body,extra));}).then(function(now){
    if(now.clients_changed)loadClients();
    if(now.tasks_changed)loadTasksAPI();
    _listPut(now);_loadListUsage();
    return now;
  },function(x){
    if(x.current){_listPut(x.current);throw _carSay('Someone else changed this just now. Close this to see their version, then make your change again.');}
    throw x;
  });
}
function _listDelete(e){
  return _carPost('/health-lists/'+e.id+'/delete',{expected_version:e.version}).then(function(){
    _listSeq++;_lists[e.list]=_lists[e.list].filter(function(x){return x.id!==e.id;});_listsDerive();
  },function(x){if(x.current)_listPut(x.current);throw x;});
}
var _listUsage=null;   // by entry id: { clients, tasks, used }. null until it is known.
function _loadListUsage(){
  if(!_apiToken)return Promise.resolve();
  var gen=_sessionGen;
  return fetch(API_BASE+'/health-list-usage',{headers:apiHeaders()}).then(_apiOk).then(function(r){return r.json();}).then(function(d){
    if(gen===_sessionGen){_listUsage=d.usage||{};_setDraw();}
  }).catch(function(){if(gen===_sessionGen){_listUsage=null;_setDraw();}});
}

// ── The Settings page ──
var _set={tab:'',hidden:false,q:''};
var _SET_TABS=[['mine','My preferences'],['person','Team'],['lead_source','Lead sources'],['plan_type','Plan types'],['medication','Medications'],['data','Import and export']];
var _SET_LIST={
  person:{one:'person',note:'An agent can be a client\u2019s agent. Staff get tasks but can\u2019t be a client\u2019s agent. Adding someone here does not let them sign in.'},
  lead_source:{one:'lead source'},plan_type:{one:'plan type'},
  medication:{one:'medication',note:'The CRM already knows the common medications. These are the ones you added.'}
};
var _ROLE_HINT='Agent: can be a client\u2019s agent. Staff: gets tasks only.';
function openSettings(){
  // On a phone the menu comes first, then the part picked from it.
  _set.tab=window.matchMedia&&window.matchMedia('(max-width:720px)').matches?'':'mine';
  _set.hidden=false;_set.q='';
  _setDraw();loadLists();_loadListUsage();
}
function _setGo(tab){
  _set.tab=tab;_set.hidden=false;_set.q='';_setDraw();
  var main=document.querySelector('.main');if(main)main.scrollTop=0;
}
function _setDraw(){
  var page=document.getElementById('setPage'),view=document.getElementById('viewSettings');
  if(!page||!view||view.style.display==='none')return;
  var tab=_set.tab||'mine',at=document.activeElement&&document.activeElement.id==='setSearch'?document.activeElement.selectionStart:null;
  page.classList.toggle('cr-menu-first',!_set.tab);
  document.getElementById('setMenu').innerHTML=_SET_TABS.map(function(t){
    return '<button type="button" data-set-tab="'+t[0]+'"'+(t[0]===tab?' class="on" aria-current="page"':'')+'>'+t[1]+'</button>';}).join('');
  document.getElementById('setData').style.display=tab==='data'?'':'none';
  var body=document.getElementById('setBody');
  body.innerHTML=tab==='data'?'':
    _listsState==='failed'?'<p class="cr-note">Settings could not be loaded. <button type="button" class="link-btn" data-set-retry>Try again</button></p>':
    _listsState!=='ready'?'<p class="cr-note">Loading\u2026</p>':tab==='mine'?_setMine():_setList(tab);
  if(at!=null){var s=document.getElementById('setSearch');if(s){s.focus();s.setSelectionRange(at,at);}}
}
function _setMine(){
  var row=function(key,label,choices){
    return '<label class="set-pref"><span>'+label+'</span><select data-pref="'+key+'">'+choices.map(function(c){
      return '<option value="'+c[0]+'"'+(String(c[0])===String(_prefs[key])?' selected':'')+'>'+c[1]+'</option>';}).join('')+'</select></label>';
  };
  return '<div class="cr-head"><h3>My preferences</h3></div><p class="cr-note">Only for you, on any computer you sign in on.</p><div class="cr-rows">'+
    row('opening_page','Open the CRM on',[['dashboard','Dashboard'],['clients','Clients'],['tasks','Tasks']])+
    row('clients_start','The Clients page starts with',[['everyone','Everyone\u2019s clients'],['mine','My clients']])+
    row('retry_days','After no answer, try again in',[[1,'1 day'],[2,'2 days'],[3,'3 days'],[7,'7 days']])+'</div>';
}
function _prefSave(key,value){
  var gen=_sessionGen,was=_prefs[key],body={};
  body[key]=_prefs[key]=value;_listSeq++;
  return _carPost('/health-preferences',body).then(function(){_listSeq++;if(gen===_sessionGen)toast('Saved.','success');},function(e){
    if(gen!==_sessionGen)return;
    if(_prefs[key]===value)_prefs[key]=was;
    _setDraw();toast(_carErr(e),'error');
  });
}
function _setUse(e){return _listUsage?_listUsage[e.id]||{clients:0,tasks:0,used:false}:null;}
function _setCount(e){
  var u=_setUse(e);if(!u)return '';
  var n=function(x,w){return x+' '+w+(x===1?'':'s');};
  return [u.clients||!u.tasks?(u.clients?n(u.clients,'client'):'No clients'):'',u.tasks?n(u.tasks,'open task'):''].filter(Boolean).join(', ');
}
function _setCanOpen(e){return !e.fixed&&(e.list!=='person'||_isOwner);}
function _setList(list){
  var L=_SET_LIST[list],title=_SET_TABS.filter(function(t){return t[0]===list;})[0][1],all=_listEntries(list),q=_rlo(_set.q);
  var some=all.some(function(e){return e.hidden;});if(!some)_set.hidden=false;
  var rows=all.filter(function(e){return (_set.hidden||!e.hidden)&&(!q||_rlo([e.name].concat(e.old_names||[]).join(' ')).indexOf(q)>=0);});
  var may=list!=='person'||_isOwner;
  return '<div class="cr-head"><h3>'+title+'</h3>'+(may?'<button type="button" class="btn btn-blue" data-set-add>Add a '+L.one+'</button>':'')+'</div>'+
    (L.note?'<p class="cr-note">'+L.note+(may?'':' Only an owner can change the team.')+'</p>':'')+
    (list==='medication'&&all.length?'<div class="cr-tools"><input id="setSearch" placeholder="Find a medication" aria-label="Find a medication" value="'+escHtml(_set.q)+'"></div>':'')+
    (rows.length?'<div class="cr-rows">'+rows.map(function(e){
      var open=_setCanOpen(e);
      return (open?'<button type="button" class="cr-row" data-set-entry="'+e.id+'">':'<div class="cr-row set-still">')+
        '<span class="cr-label">'+escHtml(e.name)+(e.hidden?'<span class="cr-tag">Hidden</span>':'')+'</span><span class="cr-value">'+escHtml([e.role,_setCount(e)].filter(Boolean).join(', '))+'</span>'+
        '<span class="cr-arrow" aria-hidden="true">\u203a</span>'+(open?'</button>':'</div>');
    }).join('')+'</div>':'<p class="cr-note">'+(all.length?(q?'Nothing matches.':'All of them are hidden.'):'None yet.')+'</p>')+
    (some?'<label class="cr-check"><input type="checkbox" data-set-hidden'+(_set.hidden?' checked':'')+'> Show hidden</label>':'');
}
function _setNameProblem(list,name){
  if(!name)return 'Type a name.';
  return list==='medication'&&MED_LIST.some(function(m){return _rlo(m)===_rlo(name);})?'The CRM already knows '+name+'.':'';
}
function _setAdd(){
  var list=_set.tab||'mine',L=_SET_LIST[list];if(!L||(list==='person'&&!_isOwner))return;
  var key=_newOpId(),fields=[['name',list==='person'?'Full name':'Name']];
  if(list==='person')fields.push(['role','Role',[['','Pick one'],'Agent','Staff'],_ROLE_HINT]);
  openCarForm({title:'Add a '+L.one,fields:fields,values:{},note:list==='person'?'Adding someone here does not let them sign in.':'',save:function(v){
    var bad=_setNameProblem(list,v.name)||(list==='person'&&!v.role?'Pick a role.':'');
    return bad||_listAdd(list,v.name,Object.assign({create_key:key},v.role?{role:v.role}:{})).then(function(){_loadListUsage();});
  }});
}
function _setOpen(id){
  var e=(_lists[_set.tab]||[]).filter(function(x){return x.id===id;})[0];if(!e||!_setCanOpen(e))return;
  var u=_setUse(e),owner=e.role==='Owner',fields=[['name',e.list==='person'?'Full name':'Name']];
  if(e.list==='person'&&!owner)fields.push(['role','Role',['Agent','Staff'],_ROLE_HINT]);
  var note=owner?'An owner can do everything, including changing the team and deleting clients for good.':
    !u||!u.used?'':e.list==='person'?(u.clients||u.tasks?'They have '+_setCount(e).replace(', ',' and '):'Past records name them')+', so they can be hidden but not deleted.':
      (u.clients?_setCount(e)+(u.clients===1?' has':' have'):'Past records have')+' this, so it can be hidden but not deleted.';
  openCarForm({title:'Change '+_SET_LIST[e.list].one,fields:fields,values:e,note:note,
    save:function(v){return (v.name!==e.name&&_setNameProblem(e.list,v.name))||_listSave(e,v);},
    hide:owner?null:{text:e.hidden?'Show again':'Hide',run:function(){return _listSave(e,{hidden:!e.hidden});}},
    remove:owner||!u||u.used?null:function(){return _listDelete(e);},removeText:'Delete'});
}
document.addEventListener('click',function(ev){
  var t=ev.target.closest&&ev.target.closest('#viewSettings button');if(!t)return;
  var at=function(n){return t.getAttribute(n);};
  if(at('data-set-tab'))_setGo(at('data-set-tab'));
  else if(at('data-set-entry'))_setOpen(+at('data-set-entry'));
  else if(t.hasAttribute('data-set-add'))_setAdd();
  else if(t.hasAttribute('data-set-menu'))_setGo('');
  else if(t.hasAttribute('data-set-retry')){_listsState='loading';_setDraw();loadLists();_loadListUsage();}
});
document.addEventListener('change',function(ev){
  var t=ev.target;if(!t.matches||!t.closest('#viewSettings'))return;
  if(t.matches('[data-pref]'))_prefSave(t.getAttribute('data-pref'),t.getAttribute('data-pref')==='retry_days'?+t.value:t.value);
  else if(t.matches('[data-set-hidden]')){_set.hidden=t.checked;_setDraw();}
});
document.addEventListener('input',function(ev){if(ev.target.id==='setSearch'){_set.q=ev.target.value;_setDraw();}});

purgeLegacyAuditLog();
try{initMSAL();applySettingsToDropdowns();}catch(e){console.log('MSAL error:',e);showAuthScreen();}
