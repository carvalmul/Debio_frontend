'use strict';

// Debio: frontend independiente. El origen de la API se configura en config.js.
const $ = id => document.getElementById(id);
const state = { user: null, csrf: null, people: [], debts: [], balances: null,
    view: 'dashboard', authMode: 'login', detailId: null, payments: [], epoch: 0, dataReady: false };
let editorAction = null, confirmAction = null, toastTimer, loadVersion = 0;
const features = window.DEBIO_FEATURES || {};
let invitations = [], settingsBusy = false;

// Los identificadores Long y los importes BigDecimal se conservan como texto.
// No se convierten a Number: JavaScript perdería precisión en importes grandes.
function parseExact(text) {
    return JSON.parse(text.replace(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
        token => token.startsWith('"') ? token : JSON.stringify(token)));
}
function cents(value) {
    const m = String(value ?? '0').match(/^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/);
    if (!m) throw new Error('Importe no válido recibido del servidor.');
    const digits = m[2] + (m[3] || '');
    const shift = 2 + Number(m[4] || 0) - (m[3] || '').length;
    if (Math.abs(shift) > 100) throw new Error('Importe fuera de rango.');
    const n = BigInt(digits) * (shift >= 0 ? 10n ** BigInt(shift) : 1n) /
        (shift < 0 ? 10n ** BigInt(-shift) : 1n);
    return m[1] ? -n : n;
}
function decimal(value) {
    const n = cents(value), a = n < 0n ? -n : n;
    return `${n < 0n ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
}
function money(value, signed = false) {
    if (value == null) return '—';
    const n = cents(value), a = n < 0n ? -n : n;
    return `${n < 0n ? '−' : signed && n > 0n ? '+' : ''}${(a / 100n).toLocaleString('es-ES')},${String(a % 100n).padStart(2, '0')} €`;
}
function amountInput(value) {
    const clean = String(value).trim().replace(',', '.');
    if (!/^\d{1,17}(?:\.\d{1,2})?$/.test(clean) || cents(clean) <= 0n)
        throw new Error('Introduce un importe positivo, con hasta 17 cifras enteras y 2 decimales.');
    return decimal(clean);
}
// Escapado de contenido dinámico antes de insertarlo en HTML (incluye atributos).
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const initial = name => (String(name || '?').trim()[0] || '?').toUpperCase();
const eq = (a,b) => a != null && b != null && String(a) === String(b);
const byId = (items,id) => items.find(item => eq(item.id,id));
const pathId = id => encodeURIComponent(String(id));
const personName = id => byId(state.people,id)?.nombre || 'Persona';
const ownId = () => state.user?.personaPropiaId;
const direction = d => eq(d.personaDeudoraId,ownId()) ? 'owing' : eq(d.personaAcreedoraId,ownId()) ? 'owed' : 'other';
const directionLabel = d => ({owing:'Debo',owed:'Me deben',other:'Entre contactos'})[direction(d)];
const dirClass = d => direction(d) === 'owing' ? 'negative' : direction(d) === 'owed' ? 'positive' : '';
const names = d => `${d.personaDeudora || personName(d.personaDeudoraId)} → ${d.personaAcreedora || personName(d.personaAcreedoraId)}`;
const normal = s => String(s || '').toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g,'');
const actionButton = (label, action, id, extra = '') => `<button type="button" class="mini ${extra}" data-action="${action}" data-id="${esc(id)}">${esc(label)}</button>`;
const empty = (title, description) => `<div class="empty"><strong>${esc(title)}</strong>${esc(description)}</div>`;

// Una sola barra de actividad para todas las peticiones, incluidas las paralelas.
// El retraso evita destellos en respuestas rápidas; el contador evita ocultarla antes de tiempo.
let pendingRequests = 0, networkTimer;
function beginNetwork() {
    if (++pendingRequests === 1) {
        networkTimer = setTimeout(() => { if (pendingRequests > 0) $('network-progress').hidden = false; }, 140);
    }
}
function endNetwork() {
    pendingRequests = Math.max(0, pendingRequests - 1);
    if (!pendingRequests) { clearTimeout(networkTimer); $('network-progress').hidden = true; }
}
class ApiError extends Error {
    constructor(status,message) { super(message); this.status = status; }
}
async function request(path, options = {}) {
    beginNetwork();
    try { return await performRequest(path, options); }
    finally { endNetwork(); }
}
async function performRequest(path, options = {}) {
    if (location.protocol === 'file:') throw new Error('Abre Debio con Live Server para conectarte a la API.');
    const { method = 'GET', json, form, body, authRequest = false } = options;
    const headers = { Accept: 'application/json' };
    const modifying = !['GET','HEAD','OPTIONS'].includes(method);
    if (modifying) {
        if (!state.csrf) await refreshCsrf();
        headers[state.csrf.headerName] = state.csrf.token;
    }
    let payload = body;
    if (json !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(json); }
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form); }
    let response;
    try { response = await fetch(`${window.DEBIO_API_BASE}${path}`, { method, headers, body:payload, credentials:'include', cache:'no-store', signal: options.signal ?? AbortSignal.timeout(20000) }); }
    catch (e) { throw new Error(e.name === 'TimeoutError' ? 'El servidor tarda demasiado en responder. Actualiza los datos antes de volver a intentarlo.' : 'No se ha podido conectar con Debio. Comprueba que el servidor esté en marcha.'); }
    const text = await response.text();
    let data = null;
    if (text && ((response.headers.get('content-type') || '').includes('json') || /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text.trim()))) {
        try { data = parseExact(text); } catch { if (response.ok) throw new Error('Respuesta del servidor no válida.'); }
    }
    if (response.status === 404 && path.startsWith('/auth/')) { throw new ApiError(404,'No se ha encontrado la API de autenticación. Comprueba la URL del backend en config.js.'); }
    if (!response.ok) {
        if (response.status === 401 && !authRequest) {
            if (state.user) { showAuth(); notify('La sesión ha caducado. Vuelve a iniciar sesión.',true); }
        }
        if (response.status === 403) state.csrf = null;
        const messages = {400:'Comprueba los datos introducidos.',401:'Correo o contraseña incorrectos, correo sin verificar o sesión caducada.',403:'Petición no autorizada. Vuelve a intentarlo.',404:'El registro ya no existe o no está disponible.',409:'La operación entra en conflicto con los datos existentes.'};
        const message = response.status >= 500 ? 'Ha ocurrido un error en el servidor. Inténtalo más tarde.' :
            (response.status === 403 ? messages[403] : data?.message && data.message !== 'No message available' ? data.message : messages[response.status] || 'No se ha podido completar la operación.');
        throw new ApiError(response.status,message);
    }
    return data;
}
async function refreshCsrf() {
    const token = await request('/auth/csrf', {authRequest:true});
    if (!token?.token || !token?.headerName) throw new Error('No se ha podido obtener el token de seguridad.');
    state.csrf = token;
}
function notify(message,error = false) {
    clearTimeout(toastTimer); $('toast').textContent = message; $('toast').classList.toggle('error',error); $('toast').hidden = false;
    toastTimer = setTimeout(() => $('toast').hidden = true,4500);
}
function showError(id,message = '') { $(id).textContent = message; $(id).hidden = !message; }
function setBusy(button,busy) {
    button.disabled = busy; button.setAttribute('aria-busy',String(busy));
    const dialog = button.closest('dialog');
    if (dialog) dialog.querySelectorAll('[data-close]').forEach(b => b.disabled = busy);
}
for (const id of ['editor','confirm-dialog']) $(id).addEventListener('cancel', event => {
    if ($(id === 'editor' ? 'editor-submit' : 'confirm-submit').getAttribute('aria-busy') === 'true') event.preventDefault();
});
function closeDialogs() { document.querySelectorAll('dialog[open]').forEach(d => d.close()); }
function showAuth() {
    state.epoch++; loadVersion++; closeDialogs(); setMobileMenu(false); $('boot-screen').hidden = true; $('loading').hidden = true; $('refresh').disabled = false; $('refresh').setAttribute('aria-busy','false');
    state.user = null; state.csrf = null; state.people = []; state.debts = []; state.balances = null; state.payments = []; state.detailId = null; state.dataReady = false;
    $('notification-count').hidden=true; $('notification-count').textContent='';
    $('app-screen').hidden = true; $('auth-screen').hidden = false; $('auth-password').value = ''; $('auth-password').type = 'password'; $('toggle-password').textContent = 'Ver'; $('toggle-password').setAttribute('aria-label','Mostrar contraseña'); $('toggle-password').setAttribute('aria-pressed','false'); $('auth-name').value = ''; $('auth-email').value = '';
    for (const id of ['contacts-list','debts-list','dashboard-debts','friend-notifications','debt-notifications','invitations-list','detail-content','editor-fields','account-name','account-email','greeting']) $(id).textContent = '';
    ['balance','owed','owing','pending-count','paid-count','contact-count'].forEach(id => $(id).textContent = '—');
    editorAction = confirmAction = null; invitations = []; clearSettings(); setAuthMode('login');
}
function setAuthMode(mode) {
    const changed = state.authMode !== mode;
    state.authMode = mode;
    const register = mode === 'register', verify = mode === 'verify', reset = mode === 'reset', resetRequest = mode === 'reset-request';
    $('login-tab').classList.toggle('active',mode==='login'); $('register-tab').classList.toggle('active',register);
    $('login-tab').setAttribute('aria-pressed',String(mode==='login')); $('register-tab').setAttribute('aria-pressed',String(register));
    $('auth-title').textContent = ({login:'Bienvenido a Debio',register:'Crea tu cuenta',verify:'Verifica tu correo','reset-request':'Recupera tu contraseña',reset:'Recupera tu contraseña'})[mode];
    $('auth-subtitle').textContent = ({login:'Inicia sesión para gestionar tus cuentas.',register:'Empieza a organizar tus deudas en minutos.',verify:'Introduce el código de seis cifras que te enviamos.','reset-request':'Introduce tu correo para solicitar un código de recuperación.',reset:'Introduce el código recibido y elige una contraseña nueva. No necesitas la anterior.'})[mode];
    $('name-field').hidden = !register; $('auth-name').required = register;
    $('auth-password-field').hidden = verify||resetRequest; $('auth-password').required = !(verify||resetRequest);
    $('auth-password-label').textContent = reset ? 'Nueva contraseña' : 'Contraseña';
    $('auth-password').placeholder = reset ? 'Tu nueva contraseña' : 'Tu contraseña';
    $('auth-email').readOnly = reset;
    if (changed) { $('auth-password').value = ''; $('auth-password').type = 'password'; $('toggle-password').textContent = 'Ver'; $('toggle-password').setAttribute('aria-label','Mostrar contraseña'); $('toggle-password').setAttribute('aria-pressed','false'); }
    $('password-hint').hidden = !(register||reset);
    $('auth-password').autocomplete = register||reset ? 'new-password' : 'current-password';
    $('auth-password').minLength = register||reset ? 8 : 0;
    $('spam-note').hidden = !(verify||reset);
    $('auth-code-field').hidden = !(verify||reset); $('auth-code').required = verify||reset;
    $('auth-code').value=''; $('auth-send-code').hidden = !(verify||reset);
    $('auth-send-code').textContent = 'Reenviar código';
    $('auth-submit').textContent = ({login:'Iniciar sesión',register:'Crear cuenta',verify:'Verificar correo','reset-request':'Enviar código',reset:'Restablecer contraseña'})[mode];
    $('auth-verify-link').hidden=verify; $('auth-reset-link').hidden=resetRequest; $('auth-reset-link').textContent=reset?'Cambiar correo':'¿Olvidaste tu contraseña?';
    showError('auth-error');
    if (changed) motion([$('auth-title'), $('auth-subtitle'), $('auth-form')],250,25);
}
async function showApp(user) {
    state.epoch++; state.user = user; state.dataReady = false; $('boot-screen').hidden = true; $('auth-screen').hidden = true; $('app-screen').hidden = false;
    $('account-name').textContent = user.nombre; $('account-email').textContent = user.email; $('account-avatar').textContent = initial(user.nombre);
    $('greeting').textContent = user.nombre || 'bienvenido'; $('auth-password').value = ''; fillSettings(user);
    for (const id of ['contact-search','debt-search']) $(id).value = '';
    $('debt-filter').value = 'pending'; $('debt-direction').value = 'all';
    switchView('dashboard'); const epoch = state.epoch; await loadData();
    if (state.epoch === epoch && state.user && state.dataReady && !document.querySelector('dialog[open]') && !tutorialSeen(user)) openTutorial(true);
}
async function boot() {
    $('today').textContent = new Intl.DateTimeFormat('es-ES',{weekday:'long',day:'numeric',month:'long',year:'numeric'}).format(new Date());
    try { const user = await request('/auth/me',{authRequest:true,signal:AbortSignal.timeout(5000)}); if (!user?.id || !user?.email) throw new Error('Respuesta de sesión no válida.'); await showApp(user); }
    catch (e) { showAuth(); /* El acceso inicial no es una acción del usuario. */ }
}
$('auth-form').addEventListener('submit',async event => {
    event.preventDefault(); const button=$('auth-submit'), mode=state.authMode;
    const nombre=$('auth-name').value.trim(), email=$('auth-email').value.trim().toLowerCase(), password=$('auth-password').value;
    const codigo=$('auth-code').value.trim();
    setBusy(button,true); $('login-tab').disabled=$('register-tab').disabled=$('auth-send-code').disabled=true; showError('auth-error');
    try {
        if (['register','reset'].includes(mode) && (password.length<8 || new TextEncoder().encode(password).length>72)) throw new Error('La contraseña debe tener al menos 8 caracteres y hasta 72 bytes.');
        await refreshCsrf();
        if (mode==='reset-request') {
            await request('/auth/recuperar',{method:'POST',json:{email},authRequest:true});
            $('auth-email').value=email; setAuthMode('reset');
            notify('Si la cuenta cumple los requisitos, recibirás un código. Revisa también spam.');
            $('auth-code').focus(); return;
        }
        if (mode==='register') {
            await request('/auth/registro',{method:'POST',json:{nombre,email,password},authRequest:true});
            $('auth-password').value=''; setAuthMode('verify'); notify('Te hemos enviado un código. Revisa tu correo y la carpeta de spam.'); return;
        }
        if (mode==='verify' || mode==='reset') {
            await request(mode==='verify'?'/auth/verificar':'/auth/restablecer',{method:'POST',json:mode==='verify'?{email,codigo}:{email,codigo,passwordNueva:password},authRequest:true});
            $('auth-password').value=''; setAuthMode('login'); notify(mode==='verify'?'Correo verificado. Ya puedes entrar.':'Contraseña actualizada. Inicia sesión.'); return;
        }
        await request('/auth/login',{method:'POST',form:{email,password},authRequest:true});
        state.csrf=null; await refreshCsrf();
        const user=await request('/auth/me',{authRequest:true}); if(!user?.id||!user?.email)throw new Error('Respuesta de sesión no válida.'); await showApp(user);
    } catch(e) { showError('auth-error',e.message); }
    finally { setBusy(button,false); $('login-tab').disabled=$('register-tab').disabled=$('auth-send-code').disabled=false; }
});
$('auth-verify-link').onclick=()=>{ if(!$('auth-submit').disabled) { $('auth-password').value=''; setAuthMode('verify'); } };
$('auth-reset-link').onclick=()=>{ if(!$('auth-submit').disabled) { $('auth-password').value=''; setAuthMode('reset-request'); } };
$('auth-send-code').onclick=async()=>{
    const field=$('auth-email'); if(!field.reportValidity())return;
    const mode=state.authMode; setBusy($('auth-send-code'),true); $('auth-submit').disabled=$('login-tab').disabled=$('register-tab').disabled=true; showError('auth-error');
    try { await request(mode==='verify'?'/auth/reenviar':'/auth/recuperar',{method:'POST',json:{email:field.value.trim().toLowerCase()},authRequest:true}); notify('Si la cuenta cumple los requisitos, recibirás un código. Revisa también spam.'); }
    catch(e){showError('auth-error',e.message);}
    finally{setBusy($('auth-send-code'),false);$('auth-submit').disabled=$('login-tab').disabled=$('register-tab').disabled=false;}
};
$('login-tab').onclick = () => setAuthMode('login'); $('register-tab').onclick = () => setAuthMode('register');
$('toggle-password').onclick = () => { const field = $('auth-password'); field.type = field.type === 'password' ? 'text' : 'password'; $('toggle-password').textContent = field.type === 'password' ? 'Ver' : 'Ocultar'; $('toggle-password').setAttribute('aria-label',field.type === 'password' ? 'Mostrar contraseña' : 'Ocultar contraseña'); $('toggle-password').setAttribute('aria-pressed',String(field.type !== 'password')); };
$('logout').onclick = async () => {
    setBusy($('logout'),true);
    try { await request('/auth/logout',{method:'POST'}); showAuth(); notify('Sesión cerrada.'); }
    catch (e) { notify(e.message,true); }
    finally { setBusy($('logout'),false); }
};

async function loadData() {
    if (!state.user) return;
    const epoch = state.epoch, version = ++loadVersion;
    $('loading').hidden = false; $('refresh').disabled = true; $('refresh').setAttribute('aria-busy','true'); showError('app-error');
    if (!state.dataReady) renderAll();
    try {
        // Reconciliar deudas antiguas antes de consultar los saldos.
        await request('/deudas/compensar', {method:'POST'});
        if (epoch !== state.epoch || version !== loadVersion) return;
        const id = ownId(); const endpoints = ['/personas','/deudas'];
        if (id != null) endpoints.push(...['total-que-debo','total-que-me-deben','saldo-neto'].map(p=>`/deudas/${p}?personaId=${pathId(id)}`));
        const [people,debts,owing,owed,net] = await Promise.all(endpoints.map(p => request(p)));
        let links = [], linkError = '';
        if (features.linking) { try { links = await request('/amistades'); } catch(e) { linkError = e.message; } }
        if (epoch !== state.epoch || version !== loadVersion) return;
        if (!Array.isArray(people) || !Array.isArray(debts)) throw new Error('El servidor no ha devuelto las listas esperadas.');
        invitations = Array.isArray(links) ? links : [];
        state.dataReady = true; state.people = people; state.debts = debts; state.balances = id == null ? null : {owing,owed,net};
        renderAll();
        animateCurrentContent();
        if (linkError) showError('app-error','No se pudieron cargar las amistades: '+linkError);
        if (id == null) showError('app-error','Tu cuenta no tiene persona propia asignada. Los saldos personales no están disponibles.');
    } catch (e) { if (epoch === state.epoch && version === loadVersion) { showError('app-error',e.message); if (!state.dataReady) for (const id of ['dashboard-debts','contacts-list','debts-list','friend-notifications','debt-notifications']) $(id).innerHTML = empty('Datos no disponibles','Pulsa Actualizar para intentarlo de nuevo.'); } }
    finally { if (version === loadVersion) { $('loading').hidden = true; $('refresh').disabled = false; $('refresh').setAttribute('aria-busy','false'); } }
}
$('refresh').onclick = loadData;
function setMobileMenu(open) {
    const menu = $('mobile-menu');
    menu.setAttribute('aria-expanded',String(open));
    menu.setAttribute('aria-label',open?'Cerrar menú':'Abrir menú');
    menu.closest('.sidebar').classList.toggle('menu-open',open);
}
$('mobile-menu').onclick=()=>setMobileMenu($('mobile-menu').getAttribute('aria-expanded')!=='true');
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&$('mobile-menu').getAttribute('aria-expanded')==='true'){setMobileMenu(false);$('mobile-menu').focus();}});
function switchView(view) {
    const changed = state.view !== view;
    state.view = view;
    setMobileMenu(false);
    for (const key of ['dashboard','contacts','debts','notifications','settings']) $('view-'+key).hidden = key !== view;
    document.querySelectorAll('[data-view]').forEach(b => { b.classList.toggle('active',b.dataset.view === view); if (b.dataset.view === view) b.setAttribute('aria-current','page'); else b.removeAttribute('aria-current'); });
    $('page-title').textContent = {dashboard:'Resumen',contacts:'Personas',debts:'Deudas',notifications:'Notificaciones',settings:'Ajustes'}[view];
    $('refresh').hidden = false;
    if (view === 'settings' && changed && !settingsBusy) fillSettings(state.user);
    renderAll();
    if (changed) animateCurrentContent();
}
function renderAll() {
    if (!state.user) return;
    if (!state.dataReady) {
        const placeholder = $('app-error').hidden ? '<div class="skeleton-list" aria-hidden="true"><span></span><span></span><span></span></div>' : empty('Datos no disponibles','Pulsa Actualizar para intentarlo de nuevo.');
        for (const id of ['dashboard-debts','contacts-list','debts-list','friend-notifications','debt-notifications']) $(id).innerHTML = placeholder;
        $('contacts-total').textContent = ''; $('paid-caption').textContent = ''; $('paid-bar').style.width = '0%';
        return;
    }
    renderDashboard(); renderContacts(); renderDebts(); renderInvitations();
}
function renderDashboard() {
    $('balance').textContent = money(state.balances?.net,true); $('owed').textContent = money(state.balances?.owed); $('owing').textContent = money(state.balances?.owing);
    const active=state.debts.filter(d=>d.estado==='ACEPTADA'); const pending = active.filter(d=>!d.pagada), paid = active.length-pending.length;
    $('pending-count').textContent = pending.length; $('paid-count').textContent = paid; $('contact-count').textContent = state.people.filter(p=>!eq(p.id,ownId())).length;
    const pct = active.length ? Math.round(paid/active.length*100) : 0;
    $('paid-bar').style.width = `${pct}%`; $('paid-caption').textContent = `${pct}% de deudas liquidadas`;
    const sorted = [...pending].sort((a,b)=>cents(b.importePendiente)>cents(a.importePendiente)?1:cents(b.importePendiente)<cents(a.importePendiente)?-1:0).slice(0,5);
    $('dashboard-debts').innerHTML = sorted.length ? sorted.map(d=>debtRow(d,true)).join('') : empty('No tienes deudas pendientes','Tus cuentas están al día.');
}
function renderContacts() {
    if (!state.dataReady) return;
    const q = normal($('contact-search').value);
    const all = [...state.people].sort((a,b)=>eq(a.id,ownId())?-1:eq(b.id,ownId())?1:a.nombre.localeCompare(b.nombre,'es'));
    const list = all.filter(p=>normal(p.nombre).includes(q));
    $('contacts-total').textContent = `${list.length} de ${all.length} personas`;
    $('contacts-list').innerHTML = list.length ? list.map(p=>{
        const self = eq(p.id,ownId());
        const link=invitations.find(v=>eq(v.personaId,p.id));
        const relation=invitations.find(v=>eq(v.id,p.amistadLocalId));
        const subtitle=self?'Tu persona propia':link?.estado==='ACEPTADA'?'Amigo en Debio':link?'Amistad inactiva · historial conservado':relation?`Contacto local · Relación realizada con ${relation.nombre}${relation.estado!=='ACEPTADA'?' (inactiva)':''}`:'Contacto local';
        const localActions=relation?(relation.estado==='ACEPTADA'?actionButton('Compartir historial','link-contact',p.id):''):(features.contactMerging&&invitations.some(v=>v.estado==='ACEPTADA')?actionButton('Relacionar con amigo','link-contact',p.id):'');
        const friendActions=link?.estado==='ACEPTADA'?actionButton('Dejar de ser amigos','revoke-friend',link.id,'remove'):'';
        const removal=relation&&p.tieneDeudas?'<small class="muted">Podrás eliminar el local cuando no tenga deudas asociadas.</small>':actionButton(relation?'Eliminar local':'Eliminar','delete-contact',p.id,'remove');
        const actions=self?'':actionButton('Editar','edit-contact',p.id)+(link?friendActions:localActions+removal);
        return `<div class="contact-row"><div class="contact-info"><span class="avatar">${esc(initial(p.nombre))}</span><div class="row-copy"><strong>${esc(p.nombre)} ${self?'<span class="chip self">Tú</span>':''}</strong><small>${esc(subtitle)}</small></div></div><div class="row-actions">${actions}</div></div>`;
    }).join('') : empty('No se encontraron personas',q?'Prueba otra búsqueda.':'Añade tu primer contacto.');
}
function debtStatus(d) {
    return d.estado==='PENDIENTE'?'Por aceptar':d.estado==='RECHAZADA'?'Rechazada':d.pagada?'Liquidada':'Pendiente';
}
function canShareExisting(d) {
    if (!features.contactMerging || d.compartida || direction(d)==='other') return false;
    const other = direction(d)==='owing'?d.personaAcreedoraId:d.personaDeudoraId;
    const local=byId(state.people,other);
    return invitations.some(v=>v.estado==='ACEPTADA'&&(eq(v.personaId,other)||eq(v.id,local?.amistadLocalId)));
}
function sharedChangeActions(d) {
    if (d.tipoCambio) {
        const desc=d.tipoCambio==='PAGO'?`Confirmar pago de ${esc(money(d.importePropuesto))}`:d.tipoCambio==='ELIMINAR'?'Eliminar esta deuda':`Cambiar a «${esc(d.conceptoPropuesto)}» · ${esc(money(d.importePropuesto))}`;
        return `<div class="change-request"><small>Solicitud: ${desc}. El saldo no cambia hasta confirmar.</small>${d.puedeResponderCambio?actionButton(d.tipoCambio==='PAGO'?'Confirmar pago':'Aceptar cambio','accept-change',d.id)+actionButton(d.tipoCambio==='PAGO'?'Rechazar pago':'Rechazar cambio','reject-change',d.id,'remove'):d.puedeCancelarCambio?actionButton('Cancelar solicitud','cancel-change',d.id,'remove'):''}</div>`;
    }
    return (d.puedeSolicitarCambio?actionButton('Solicitar edición','request-edit',d.id):'')+(d.puedeSolicitarEliminar?actionButton('Solicitar eliminación','request-delete',d.id,'remove'):'');
}
function debtActions(d) {
    return (canShareExisting(d)?actionButton('Proponer a amigo','share-existing',d.id):'')+(d.puedeAceptar?actionButton('Aceptar','accept-debt',d.id)+actionButton('Rechazar','reject-debt',d.id,'remove'):'')+(d.puedeEditar?actionButton('Editar','edit-debt',d.id):'')+(d.puedeEliminar?actionButton(d.compartida?'Cancelar':'Eliminar','delete-debt',d.id,'remove'):'')+(d.compartida&&d.estado==='ACEPTADA'?sharedChangeActions(d):'');
}
function debtRow(d,compact=false) {
    return `<div class="debt-row"><div class="debt-main"><div class="debt-info"><span class="avatar">${direction(d)==='owed'?'↙':direction(d)==='owing'?'↗':'↔'}</span><div class="row-copy"><strong>${esc(d.concepto)}</strong><small>${esc(names(d))}</small>${d.fechaCreacion?`<small>Creada: ${esc(formatDateTime(d.fechaCreacion))}</small>`:''}<small>${directionLabel(d)} · <span class="chip ${d.pagada?'paid':''}">${debtStatus(d)}</span>${d.compartida?' · Compartida':''}</small></div></div><div class="amount"><strong class="${dirClass(d)}">${esc(money(d.importePendiente))}</strong><small>de ${esc(money(d.importe))}</small></div></div><div class="row-actions">${actionButton('Ver deuda y pagos','detail',d.id)}${!compact&&d.puedeRegistrarPago&&!d.pagada&&cents(d.importePendiente)>0n?actionButton('Registrar pago','quick-payment',d.id):''}${compact?'':debtActions(d)}</div></div>`;
}
function renderDebts() {
    if (!state.dataReady) return;
    const q = normal($('debt-search').value), filter = $('debt-filter').value, dir = $('debt-direction').value;
    const list = state.debts.filter(d => normal(`${d.concepto} ${names(d)}`).includes(q) && (filter==='all'||(filter==='paid'?d.estado==='ACEPTADA'&&d.pagada:filter==='pending'?d.estado==='ACEPTADA'&&!d.pagada:filter==='proposal'?d.estado==='PENDIENTE':d.estado==='RECHAZADA')) && (dir==='all'||direction(d)===dir));
    $('debts-list').innerHTML = list.length ? list.map(d=>debtRow(d)).join('') : empty('No hay deudas para mostrar',state.debts.length?'Cambia los filtros o la búsqueda.':'Aquí aparecerán tus deudas cuando las registres.');
}
$('contact-search').addEventListener('input',renderContacts); $('debt-search').addEventListener('input',renderDebts); $('debt-filter').onchange=renderDebts; $('debt-direction').onchange=renderDebts;

// Formularios y acciones CRUD. Todos los datos se validan de nuevo en el backend.
function openEditor(title,fields,action) {
    $('editor-title').textContent = title; $('editor-fields').oninput=null; $('editor-fields').innerHTML = fields; editorAction = action; showError('editor-error'); $('editor').showModal();
}
function contactEditor(p) {
    openEditor(p?'Editar persona':'Nueva persona',`<label>Nombre<input name="nombre" required maxlength="255" value="${esc(p?.nombre || '')}" placeholder="Ej. María"></label>${eq(p?.id,ownId())?'<p class="form-help">Este cambio modifica el nombre de tu persona, no el de tu cuenta.</p>':''}`,async data=>{
        const nombre=String(data.get('nombre')).trim(); if(!nombre) throw new Error('Introduce un nombre.');
        await request(p?`/personas/${pathId(p.id)}`:'/personas',{method:p?'PUT':'POST',json:{nombre}});
        return p?'Persona actualizada.':'Persona creada.';
    });
}
// Las operaciones de cuenta se guardan en el servidor.
function fillSettings(user) {
    if (!user) return;
    $('settings-name').textContent = user.nombre || '';
    $('settings-email').textContent = user.email || '';
    $('settings-avatar').textContent = initial(user.nombre);
    $('profile-name').value = user.nombre || '';
    $('profile-email').value = user.email || '';
    $('profile-current').value = ''; $('profile-code').value=''; $('profile-code-panel').hidden=true;
    $('password-form').reset();
    showError('profile-error'); showError('settings-password-error');
    $('account-api-note').hidden = $('password-api-note').hidden = !!features.accountEditing;
    $('profile-fields').disabled = $('password-fields').disabled = !features.accountEditing;
}
function clearSettings() {
    $('profile-form').reset(); $('password-form').reset();
    $('settings-name').textContent = $('settings-email').textContent = '';
    $('settings-avatar').textContent = 'D';
    $('profile-fields').disabled = $('password-fields').disabled = true;
    showError('profile-error'); showError('settings-password-error');
}
async function saveAccount(event, passwordChange) {
    event.preventDefault();
    if (!state.user || !features.accountEditing || settingsBusy) return;
    const data = new FormData(event.currentTarget), epoch = state.epoch;
    const button = $(passwordChange ? 'password-submit' : 'profile-submit');
    const error = passwordChange ? 'settings-password-error' : 'profile-error';
    settingsBusy = true; setBusy(button,true); showError(error);
    try {
        const passwordActual = String(data.get('passwordActual') || '');
        if (!passwordActual) throw new Error('Introduce tu contraseña actual.');
        if (passwordChange) {
            const passwordNueva = String(data.get('passwordNueva') || '');
            if (passwordNueva.length < 8 || new TextEncoder().encode(passwordNueva).length > 72) throw new Error('Usa al menos 8 caracteres y hasta 72 bytes.');
            if (passwordNueva !== data.get('confirmacion')) throw new Error('Las contraseñas no coinciden.');
            await request('/cuenta/password',{method:'PUT',json:{passwordActual,passwordNueva},authRequest:true});
        } else {
            const nombre = String(data.get('nombre') || '').trim(), email = String(data.get('email') || '').trim().toLowerCase();
            if (!nombre || !email) throw new Error('Completa el nombre y el correo.');
            const codigo=String(data.get('codigo')||'').trim(); if(email!==state.user.email&&!/^[0-9]{6}$/.test(codigo)) throw new Error('Solicita e introduce el código enviado a tu nuevo correo.');
            await request('/cuenta/perfil',{method:'PUT',json:{nombre,email,passwordActual,...(email!==state.user.email?{codigo}:{})},authRequest:true});
        }
        if (epoch !== state.epoch) return;
        // El contrato exige invalidar la sesión al cambiar credenciales o perfil.
        showAuth(); notify('Cambios guardados. Vuelve a iniciar sesión.');
    } catch(e) { if(epoch === state.epoch) showError(error,e.message); }
    finally { settingsBusy = false; setBusy(button,false); }
}
$('profile-form').onsubmit = e => saveAccount(e,false);
$('password-form').onsubmit = e => saveAccount(e,true);
$('profile-email').addEventListener('input',()=>{
    $('profile-code-panel').hidden=$('profile-email').value.trim().toLowerCase()===state.user?.email; $('profile-code').value='';
});
$('profile-send-code').onclick=async()=>{
    if(!$('profile-email').reportValidity()||!$('profile-name').reportValidity()||!$('profile-current').reportValidity())return;
    const data=new FormData($('profile-form')); setBusy($('profile-send-code'),true); $('profile-submit').disabled=true; showError('profile-error');
    try {await request('/cuenta/correo/codigo',{method:'POST',json:{nombre:String(data.get('nombre')).trim(),email:String(data.get('email')).trim().toLowerCase(),passwordActual:data.get('passwordActual')}});notify('Código enviado al nuevo correo.');}
    catch(e){showError('profile-error',e.message);}
    finally{setBusy($('profile-send-code'),false);$('profile-submit').disabled=false;}
};
function linkContact(p) {
    if (!p || eq(p.id,ownId()) || invitations.some(v=>eq(v.personaId,p.id))) return;
    const friends=invitations.filter(v=>v.estado==='ACEPTADA'&&(p.amistadLocalId==null||eq(v.id,p.amistadLocalId)));
    if (!friends.length) { notify('Primero agrega al amigo y espera a que acepte.',true); return; }
    const options=friends.map(v=>`<option value="${esc(v.id)}">${esc(v.nombre)} · ${esc(personName(v.personaId))}</option>`).join('');
    const debts=state.debts.filter(d=>!d.compartida&&direction(d)!=='other'&&(eq(d.personaDeudoraId,p.id)||eq(d.personaAcreedoraId,p.id)));
    openEditor('Relacionar contacto con amigo',`<p class="form-help">Relaciona <strong>${esc(p.nombre)}</strong> con una cuenta de Debio. Ambos contactos se conservarán.</p><label>Cuenta del amigo<select name="amistad" required><option value="">Selecciona un amigo</option>${options}</select></label><p class="form-help">Se enviarán ${debts.length} deuda(s), incluidas las liquidadas, con todos sus pagos. Cuando el amigo acepte, pasarán a su contacto real sin duplicar registros. Si rechaza, seguirán siendo privadas. Las deudas de terceros no se compartirán.</p><p class="form-help">Después podrás mantener el contacto local o pulsar Eliminar local cuando no tenga deudas asociadas.</p><label class="split-person"><input type="checkbox" required name="confirmar">Confirmo que ambas personas son la misma y quiero compartir su historial.</label>`,async data=>{
        const id=String(data.get('amistad')||''); if(!byId(friends,id)||!data.get('confirmar'))throw new Error('Confirma la vinculación.');
        const count=await request(`/amistades/${pathId(id)}/vincular-contacto?${new URLSearchParams({personaId:p.id})}`,{method:'POST'});
        return `Relación realizada. ${count} propuesta(s) enviada(s). Puedes mantener el local o eliminarlo cuando quede sin deudas.`;
    });
}
function addFriend() {
    openEditor('Agregar amigo',`<p class="form-help">Envía una solicitud a su correo. Si tiene una cuenta verificada en Debio, recibirá la solicitud. Al aceptarla, ambos os añadiréis a contactos.</p><label>Correo electrónico<input name="email" type="email" required maxlength="254" placeholder="amigo@email.com"></label>`,async data=>{
        await request('/amistades',{method:'POST',json:{email:String(data.get('email')).trim().toLowerCase()}});
        return 'Solicitud procesada. Si su cuenta está disponible, recibirá un aviso.';
    });
}
function renderInvitations() {
    const pending=invitations.filter(v=>v.estado==='PENDIENTE');
    const html=pending.length?pending.map(v=>`<div class="contact-row"><div class="row-copy"><strong>${esc(v.nombre)}</strong><small>${v.direccion==='RECIBIDA'?'Solicitud recibida':'Solicitud enviada'}</small></div><div class="row-actions">${v.direccion==='RECIBIDA'?actionButton('Aceptar','accept-friend',v.id):''}${actionButton(v.direccion==='RECIBIDA'?'Rechazar':'Cancelar','revoke-friend',v.id,'remove')}</div></div>`).join(''):empty('Sin solicitudes pendientes','Agrega a tus amigos por correo.');
    $('invitations-panel').hidden=false; $('invitations-list').innerHTML=html; $('friend-notifications').innerHTML=html;
    const proposals=state.debts.filter(d=>d.compartida&&(d.estado==='PENDIENTE'||d.tipoCambio));
    $('debt-notifications').innerHTML=proposals.length?proposals.map(d=>debtRow(d)).join(''):empty('Sin propuestas pendientes','Las nuevas deudas y solicitudes de cambio aparecerán aquí.');
    const count=pending.filter(v=>v.direccion==='RECIBIDA').length+proposals.filter(d=>d.puedeAceptar||d.puedeResponderCambio).length;
    $('notification-count').textContent=String(count);$('notification-count').hidden=count===0;
}
async function respond(path,message,button) {
    if(button?.disabled)return; if(button)setBusy(button,true);
    try {await request(path,{method:'POST'});notify(message);await loadData();if($('debt-dialog').open)await refreshDetail();}
    catch(e){notify(e.message,true);}
    finally{if(button)setBusy(button,false);}
}
function revokeFriend(id) {
    askDelete('¿Cancelar la solicitud o amistad? Se conservará el historial de deudas y pagos aceptados.',async()=>{
        await request(`/amistades/${pathId(id)}`,{method:'DELETE'});return 'Solicitud o amistad cancelada.';
    });
}
function personOptions(selected) {
    return '<option value="">Selecciona una persona</option>'+state.people.filter(p=>!invitations.some(v=>eq(v.personaId,p.id)&&v.estado!=='ACEPTADA')||eq(p.id,selected)).map(p=>`<option value="${esc(p.id)}" ${eq(p.id,selected)?'selected':''}>${esc(p.nombre)}${eq(p.id,ownId())?' (tú)':p.amistadLocalId!=null?' (local relacionado)':invitations.some(v=>eq(v.personaId,p.id))?' (amigo en Debio)':''}</option>`).join('');
}
function debtEditor(d, requestChange=false) {
    if (!d) { newDebtEditor(); return; }
    if (!state.dataReady) { notify('Espera a que se carguen tus datos.',true); return; }
    if (state.people.length < 2) { switchView('contacts'); notify('Necesitas al menos dos personas para crear una deuda.',true); contactEditor(); return; }
    openEditor(requestChange?'Solicitar edición':d?'Editar deuda':'Nueva deuda',`<label>Concepto<input name="concepto" required maxlength="255" value="${esc(d?.concepto||'')}" placeholder="Ej. Cena del viernes"></label><label>¿Quién debe el dinero?<select name="deudor" required>${personOptions(d?.personaDeudoraId ?? ownId())}</select></label><label>¿A quién se lo debe?<select name="acreedor" required>${personOptions(d?.personaAcreedoraId)}</select></label><label>Importe total (€)<input name="importe" inputmode="decimal" required placeholder="0,00" value="${d?esc(decimal(d.importe).replace('.',',')):''}"></label>${requestChange?'<p class="form-help">Tu amigo debe confirmar el nuevo concepto e importe. Mientras tanto se conserva la deuda actual.</p>':d?.compartida?'<p class="form-help">Puedes cambiar el concepto y el importe de tu propuesta pendiente, pero no sus participantes. Tu amigo deberá revisar la nueva versión.</p>':''}${d?`<p class="form-help">Ya saldado: ${esc(money(d.totalPagado))}. El nuevo importe no puede ser inferior.</p>`:''}`,async data=>{
        const concepto=String(data.get('concepto')).trim(), deudor=String(data.get('deudor')), acreedor=String(data.get('acreedor')), importe=amountInput(data.get('importe'));
        if(!concepto) throw new Error('Introduce un concepto.');
        if(!byId(state.people,deudor)||!byId(state.people,acreedor)||!/^\d+$/.test(deudor)||!/^\d+$/.test(acreedor)) throw new Error('Selecciona dos personas válidas.');
        if(eq(deudor,acreedor)) throw new Error('Una persona no puede deberse dinero a sí misma.');
        if(!eq(deudor,ownId())&&!eq(acreedor,ownId())) throw new Error('Debes ser el deudor o el acreedor.');
        if(d?.compartida&&(!eq(deudor,d.personaDeudoraId)||!eq(acreedor,d.personaAcreedoraId)))throw new Error('No puedes cambiar los participantes de una deuda compartida.');
        if(d && cents(importe)<cents(d.totalPagado)) throw new Error('El importe no puede ser inferior al total ya pagado.');
        const body=`{"personaDeudoraId":${deudor},"personaAcreedoraId":${acreedor},"concepto":${JSON.stringify(concepto)},"importe":${importe}}`;
        await request(requestChange?`/deudas/${pathId(d.id)}/solicitar-edicion`:d?`/deudas/${pathId(d.id)}`:'/deudas',{method:d&&!requestChange?'PUT':'POST',body});
        return requestChange?'Solicitud enviada. La deuda no cambia hasta que tu amigo acepte.':d?'Deuda actualizada.':'Deuda creada.';
    });
    const deudorSelect=$('editor-fields').querySelector('[name="deudor"]');
    const acreedorSelect=$('editor-fields').querySelector('[name="acreedor"]');
    function limitarParticipantes(cambiado) {
        if(d.compartida||!d.puedeEliminar) {
            for(const select of [deudorSelect,acreedorSelect]) for(const option of select.options) option.disabled=!option.selected;
            return;
        }
        const otro=cambiado===deudorSelect?acreedorSelect:deudorSelect;
        if(cambiado.value&&!eq(cambiado.value,ownId())) otro.value=String(ownId());
        if(eq(deudorSelect.value,acreedorSelect.value)) otro.value='';
        for(const [select,opuesto] of [[deudorSelect,acreedorSelect],[acreedorSelect,deudorSelect]]) {
            for(const option of select.options) option.disabled=!!option.value&&(eq(option.value,opuesto.value)|| (!!opuesto.value&&!eq(opuesto.value,ownId())&&!eq(option.value,ownId())));
        }
    }
    // Permitir cambiar de sentido eligiendo primero la opción vacía.
    deudorSelect.onchange=()=>limitarParticipantes(deudorSelect);
    acreedorSelect.onchange=()=>limitarParticipantes(acreedorSelect);
    if(d.compartida||eq(deudorSelect.value,ownId())||eq(acreedorSelect.value,ownId())) limitarParticipantes(deudorSelect);

}
// Crear una deuda individual o dividir un gasto desde el mismo formulario.
function newDebtEditor() {
    if (!state.dataReady) { notify('Espera a que se carguen tus datos.',true); return; }
    const propia = String(ownId());
    const disponibles = state.people.filter(p=>!eq(p.id,propia)&&!invitations.some(v=>eq(v.personaId,p.id)&&v.estado!=='ACEPTADA'));
    if (!disponibles.length) { switchView('contacts'); notify('Añade un contacto antes de crear una deuda.',true); contactEditor(); return; }
    const etiqueta = p => `${esc(p.nombre)}${p.amistadLocalId!=null?' (local relacionado)':invitations.some(v=>eq(v.personaId,p.id))?' (amigo en Debio)':''}`;
    const opciones = '<option value="">Selecciona una persona</option>'+disponibles.map(p=>`<option value="${esc(p.id)}">${etiqueta(p)}</option>`).join('');
    const fields = `<label>Concepto<input name="concepto" required maxlength="255" placeholder="Ej. Cena del viernes"></label>
        <label>Tipo de deuda<select name="sentido" id="new-debt-direction"><option value="owed">Me deben dinero</option><option value="owing">Debo dinero</option></select></label>
        <div id="debt-owed-fields"><fieldset class="split-participants"><legend>¿Quién te debe dinero?</legend><p class="form-help">Selecciona una persona o varias para repartir el importe.</p>${disponibles.map(p=>`<label class="split-person"><input type="checkbox" name="participantes" value="${esc(p.id)}"><span>${etiqueta(p)}</span></label>`).join('')}<label class="split-person split-own"><input type="checkbox" name="participantes" value="${esc(propia)}"><span>Incluir mi parte en el reparto (tú)</span></label></fieldset></div>
        <div id="debt-owing-fields" hidden><label>¿A quién le debes dinero?<select name="acreedor" disabled>${opciones}</select></label></div>
        <label>Importe total (€)<input name="importe" inputmode="decimal" required placeholder="0,00"></label><div id="split-preview" class="split-preview" aria-live="polite" hidden></div>`;
    const valid = id => disponibles.some(p=>eq(p.id,id));
    function reparto(data) {
        const ids = data.getAll('participantes').map(String).sort((a,b)=>BigInt(a)<BigInt(b)?-1:BigInt(a)>BigInt(b)?1:0);
        if(!ids.length || ids.length>100 || !ids.some(valid) || ids.some(id=>!eq(id,propia)&&!valid(id)) || new Set(ids).size!==ids.length) throw new Error('Selecciona al menos un contacto válido.');
        const importe = amountInput(data.get('importe')), total = cents(importe), n = BigInt(ids.length);
        if(total<n) throw new Error('Debe corresponder al menos un céntimo por participante.');
        return {ids,importe,partes:ids.map((id,i)=>({id,valor:total/n+(BigInt(i)<total%n?1n:0n)}))};
    }
    async function individual(deudor,acreedor,concepto,importe) {
        const body=`{"personaDeudoraId":${deudor},"personaAcreedoraId":${acreedor},"concepto":${JSON.stringify(concepto)},"importe":${importe}}`;
        await request('/deudas',{method:'POST',body});
        return 'Deuda creada.';
    }
    openEditor('Nueva deuda',fields,async data=>{
        const concepto=String(data.get('concepto')).trim();
        if(!concepto) throw new Error('Introduce un concepto.');
        if(data.get('sentido')==='owing') {
            const acreedor=String(data.get('acreedor'));
            if(!valid(acreedor)) throw new Error('Selecciona un contacto válido.');
            return individual(propia,acreedor,concepto,amountInput(data.get('importe')));
        }
        const r=reparto(data);
        if(r.ids.length===1) return individual(r.ids[0],propia,concepto,r.importe);
        const body=`{"concepto":${JSON.stringify(concepto)},"pagadorId":${propia},"importe":${r.importe},"participantes":[${r.ids.join(',')}]}`;
        const result=await request('/deudas/dividir',{method:'POST',body});
        if(!Array.isArray(result)) throw new Error('No se pudo confirmar el reparto. Actualiza antes de volver a intentarlo.');
        return `Gasto dividido: ${result.length} deudas creadas.`;
    });
    function preview() {
        const owing=$('new-debt-direction').value==='owing';
        $('debt-owed-fields').hidden=owing;
        $('debt-owing-fields').hidden=!owing;
        for(const input of $('debt-owed-fields').querySelectorAll('input')) input.disabled=owing;
        const creditor=$('debt-owing-fields').querySelector('select');
        creditor.disabled=!owing; creditor.required=owing;
        const data=new FormData($('editor-form')), el=$('split-preview');
        el.hidden=owing||data.getAll('participantes').length<2;
        if(el.hidden) return;
        try {
            const r=reparto(data);
            el.innerHTML=`<strong>Reparto del importe</strong>${r.partes.map(p=>`<div class="split-line"><span>${esc(personName(p.id))}${eq(p.id,propia)?' · parte propia':''}</span><strong>${esc(money(`${p.valor/100n}.${String(p.valor%100n).padStart(2,'0')}`))}</strong></div>`).join('')}<small class="muted">Se crearán ${r.ids.filter(id=>!eq(id,propia)).length} deudas. Las de tus amigos requieren aceptación.</small>`;
        } catch(e) { el.textContent=e.message; }
    }
    $('editor-fields').oninput=preview; preview();
}
function paymentEditor(p) {
    const d = byId(state.debts,state.detailId); if(!d||!d.puedeRegistrarPago||(p&&d.compartida)) return;
    const solicitar = !p && d.compartida && direction(d)==='owing';
    const max = cents(d.importePendiente)+(p?cents(p.importe):0n);
    const maxText = `${max/100n}.${String(max%100n).padStart(2,'0')}`;
    openEditor(p?'Editar pago':'Registrar pago',`<label>Importe del pago (€)<input name="importe" required inputmode="decimal" placeholder="0,00" value="${p?esc(decimal(p.importe).replace('.',',')):''}"></label><p class="form-help">Máximo disponible: ${esc(money(maxText))}</p>${solicitar?'<p class="form-help">Tu amigo deberá confirmar que ha recibido el pago.</p>':''}`,async data=>{
        const importe=amountInput(data.get('importe')); if(cents(importe)>max) throw new Error('El pago supera el importe disponible.');
        if(solicitar){
            await request(`/deudas/${pathId(d.id)}/solicitar-pago?${new URLSearchParams({importe})}`,{method:'POST'});
            return 'Pago pendiente de confirmación.';
        }
        await request(`/deudas/${pathId(d.id)}/pagos${p?'/'+pathId(p.id):''}?${new URLSearchParams({importe})}`,{method:p?'PUT':'POST'});
        return p?'Pago actualizado.':'Pago registrado.';
    });
}
$('editor-form').onsubmit = async event => {
    event.preventDefault(); const action=editorAction, epoch=state.epoch; if(!action) return;
    const button=$('editor-submit'); setBusy(button,true); showError('editor-error');
    try { const message=await action(new FormData(event.currentTarget)); if(epoch!==state.epoch)return; $('editor').close(); notify(message); await loadData(); if($('debt-dialog').open) await refreshDetail(); }
    catch(e){if(epoch===state.epoch)showError('editor-error',e.message);}
    finally{setBusy(button,false);}
};
function askDelete(message,action,label='Eliminar') { $('confirm-title').textContent=label==='Eliminar'?'Confirmar eliminación':'Confirmar acción'; $('confirm-submit').textContent=label; $('confirm-message').textContent=message; confirmAction=action; showError('confirm-error'); $('confirm-dialog').showModal(); }
$('confirm-submit').onclick = async () => {
    const action=confirmAction, epoch=state.epoch; if(!action)return;
    setBusy($('confirm-submit'),true);showError('confirm-error');
    try{const message=await action();if(epoch!==state.epoch)return;$('confirm-dialog').close();notify(message);await loadData();if($('debt-dialog').open)await refreshDetail();}
    catch(e){if(epoch===state.epoch)showError('confirm-error',e.message);}
    finally{setBusy($('confirm-submit'),false);}
};
async function openDetail(id) {
    state.detailId=id; state.payments=[]; $('detail-title').textContent='Cargando…'; $('detail-content').innerHTML='<div class="detail-loading loading-indicator" role="status"><span class="spinner" aria-hidden="true"></span>Cargando deuda y pagos…</div>'; $('add-payment').disabled=true; $('add-payment').hidden=false; showError('detail-error'); $('debt-dialog').showModal(); await refreshDetail();
}
async function refreshDetail() {
    const id=state.detailId, epoch=state.epoch;if(id==null)return;
    showError('detail-error');$('add-payment').disabled=true;
    try {
        const [debt,payments]=await Promise.all([request(`/deudas/${pathId(id)}`),request(`/deudas/${pathId(id)}/pagos`)]);
        if(epoch!==state.epoch||!eq(id,state.detailId)||!$('debt-dialog').open)return;
        const idx=state.debts.findIndex(d=>eq(d.id,id));if(idx!==-1)state.debts[idx]=debt;else state.debts.push(debt);state.payments=payments;renderAll();
        $('detail-title').textContent=debt.concepto;
        $('detail-content').innerHTML=`<div class="detail-top"><div><p>${esc(names(debt))}</p><p class="muted">${directionLabel(debt)}</p>${debt.fechaCreacion?`<p class="muted">Creada: ${esc(formatDateTime(debt.fechaCreacion))}</p>`:''}</div><span class="chip ${debt.pagada?'paid':''}">${debtStatus(debt)}</span></div><div class="detail-summary"><div><small>Importe total</small><strong>${esc(money(debt.importe))}</strong></div><div><small>Saldado</small><strong class="positive">${esc(money(debt.totalPagado))}</strong></div><div><small>Pendiente</small><strong>${esc(money(debt.importePendiente))}</strong></div></div><div class="detail-actions">${debtActions(debt)}</div><h3 class="detail-heading">Historial de pagos</h3>${payments.length?payments.map(p=>`<div class="payment-row"><div class="row-copy"><strong>${esc(money(p.importe))}</strong><small>${esc(formatDateTime(p.fechaHora, p.fecha))} · ${p.tipo==='COMPENSACION'?'Compensación (sin movimiento de dinero)':'Pago'}</small></div><div class="row-actions">${debt.compartida||p.tipo==='COMPENSACION'?'':actionButton('Editar','edit-payment',p.id)+actionButton('Eliminar','delete-payment',p.id,'remove')}</div></div>`).join(''):empty('Todavía no hay pagos','Registra un pago parcial o liquida la deuda.')}`;
        $('add-payment').disabled=!debt.puedeRegistrarPago||debt.pagada||cents(debt.importePendiente)<=0n; $('add-payment').hidden=!debt.puedeRegistrarPago;
    }catch(e){if(epoch===state.epoch&&eq(id,state.detailId)){ $('detail-content').querySelector('.detail-loading')?.remove(); showError('detail-error',e.message); }}
}
// La API guarda el instante UTC; se muestra en la zona horaria del navegador.
// Los pagos anteriores conservan solo su fecha, sin una hora ficticia.
function formatDateTime(instant, date) {
    if (instant) {
        const value = new Date(instant);
        if (!Number.isNaN(value.getTime())) {
            return new Intl.DateTimeFormat('es-ES', {
                day: '2-digit', month: '2-digit', year: 'numeric',
                hour: '2-digit', minute: '2-digit', hour12: false
            }).format(value);
        }
    }
    return formatDate(date);
}
function formatDate(date){const m=String(date||'').match(/^(\d{4})-(\d{2})-(\d{2})/);return m?`${m[3]}/${m[2]}/${m[1]}`:'Fecha no disponible';}
$('add-payment').onclick=()=>paymentEditor();
$('debt-dialog').addEventListener('close',()=>{if(!$('debt-dialog').open){state.detailId=null;state.payments=[];}});
// Delegación de eventos para las listas renderizadas dinámicamente.
document.addEventListener('click',event=>{
    const button=event.target.closest('button');if(!button)return;
    if(button.dataset.close){$(button.dataset.close).close();return;}
    if(!state.user)return;
    if(button.dataset.view||button.dataset.go){switchView(button.dataset.view||button.dataset.go);return;}
    const id=button.dataset.id, action=button.dataset.action;
    const p=byId(state.people,id), d=byId(state.debts,id), pay=byId(state.payments,id);
    switch(action){
        case 'new-contact':contactEditor();break;
        case 'edit-contact':if(p)contactEditor(p);break;
        case 'add-friend':addFriend();break;
        case 'link-contact':linkContact(p);break;
        case 'share-existing':if(d&&canShareExisting(d))askDelete('¿Compartir esta deuda y su historial de pagos con tu amigo? Hasta que la acepte no contará en los saldos.',async()=>{await request(`/amistades/deudas/${pathId(id)}/compartir`,{method:'POST'});return 'Propuesta enviada.';},'Compartir');break;
        case 'accept-friend':respond(`/amistades/${pathId(id)}/aceptar`,'Amistad aceptada.',button);break;
        case 'revoke-friend':revokeFriend(id);break;
        case 'accept-debt':respond(`/deudas/${pathId(id)}/aceptar${d?.revisionPropuesta!=null?'?'+new URLSearchParams({revision:d.revisionPropuesta}):''}`,'Deuda aceptada. Se han aplicado las compensaciones que correspondan.',button);break;
        case 'reject-debt':respond(`/deudas/${pathId(id)}/rechazar`,'Propuesta rechazada.',button);break;
        case 'split-expense':newDebtEditor();break;
        case 'delete-contact':if(p&&!eq(p.id,ownId()))askDelete(`¿Eliminar a ${p.nombre}? Si tiene propuestas pendientes, deudas rechazadas o privadas, primero debes resolverlas.`,async()=>{await request(`/personas/${pathId(id)}`,{method:'DELETE'});return 'Persona eliminada.';});break;
        case 'new-debt':debtEditor();break;
        case 'edit-debt':if(d)debtEditor(d);break;
        case 'request-edit':if(d?.puedeSolicitarCambio)debtEditor(d,true);break;
        case 'request-delete':if(d?.puedeSolicitarEliminar)askDelete(`¿Solicitar eliminar «${d.concepto}»? Tu amigo tendrá que confirmarlo.`,async()=>{await request(`/deudas/${pathId(id)}/solicitar-eliminacion`,{method:'POST'});return 'Solicitud enviada.';},'Solicitar');break;
        case 'accept-change':case 'reject-change':case 'cancel-change':if(d?.tipoCambio){const accion=action==='accept-change'?'ACEPTAR':action==='reject-change'?'RECHAZAR':'CANCELAR';askDelete(accion==='ACEPTAR'?(d.tipoCambio==='PAGO'?`¿Confirmas que has recibido ${money(d.importePropuesto)}?`:d.tipoCambio==='ELIMINAR'?`¿Confirmas eliminar «${d.concepto}»?`:`¿Confirmas cambiar a «${d.conceptoPropuesto}» por ${money(d.importePropuesto)}?`):'¿Confirmas esta acción sobre la solicitud?',async()=>{await request(`/deudas/${pathId(id)}/responder-cambio?${new URLSearchParams({revision:d.revisionPropuesta,accion})}`,{method:'POST'});if(accion==='ACEPTAR'&&d.tipoCambio==='ELIMINAR'&&eq(state.detailId,id))$('debt-dialog').close();return accion==='ACEPTAR'?(d.tipoCambio==='PAGO'?'Pago confirmado.':'Cambio confirmado.'):accion==='RECHAZAR'?'Solicitud rechazada.':'Solicitud cancelada.';},'Confirmar');}break;
        case 'detail':openDetail(id);break;
        case 'quick-payment':if(d?.puedeRegistrarPago&&!d.pagada)openDetail(id).then(()=>{if($('debt-dialog').open&&eq(state.detailId,id)&&!$('add-payment').disabled)paymentEditor();});break;
        case 'delete-debt':if(d)askDelete(d.compartida?`¿Cancelar la propuesta «${d.concepto}»? Si procedía de una deuda local, volverá a ser privada y conservará sus pagos.`:`¿Eliminar «${d.concepto}»? También se eliminarán todos sus pagos. Esta acción no se puede deshacer.`,async()=>{await request(`/deudas/${pathId(id)}`,{method:'DELETE'});if(eq(state.detailId,id))$('debt-dialog').close();return d.compartida?'Propuesta cancelada.':'Deuda eliminada.';},d.compartida?'Cancelar propuesta':'Eliminar');break;
        case 'edit-payment':if(pay)paymentEditor(pay);break;
        case 'delete-payment':if(pay){const debtId=state.detailId;askDelete(`¿Eliminar el pago de ${money(pay.importe)}? Se recalculará el importe pendiente.`,async()=>{await request(`/deudas/${pathId(debtId)}/pagos/${pathId(id)}`,{method:'DELETE'});return 'Pago eliminado.';});}break;
    }
});
// Movimiento discreto: no alterar importes ni datos para crear animaciones.
function motion(elements, duration = 320, stagger = 45) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    [...elements].slice(0, 7).forEach((element, index) => {
        if (!element || typeof element.animate !== 'function') return;
        // Cancelar exclusivamente las animaciones creadas por este helper.
        element._debioMotion?.cancel();
        element._debioMotion = element.animate([
            { opacity: .35, transform: 'translateY(7px)' },
            { opacity: 1, transform: 'translateY(0)' }
        ], { duration, delay: index * stagger, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards' });
    });
}
function animateCurrentContent() {
    if (state.view === 'dashboard') motion(document.querySelectorAll('.stats .stat, .dashboard-grid > .panel'));
    else motion(document.querySelectorAll(`#view-${state.view} .contact-row, #view-${state.view} .debt-row, #view-${state.view} .empty`), 260, 32);
}

// Tutorial voluntario. Preferencia por cuenta y por navegador, sin crear datos.
const tutorialMemory = new Set();
const tutorialSteps = [
    {title:'Mira tu resumen',description:'Soy Debio. En el resumen te enseño lo que te deben, lo que debes y tu saldo neto: la diferencia entre ambos.',demo:'<span class="demo-label">Saldo neto</span><strong class="demo-balance positive">+25,00 €</strong><div class="demo-debt"><span>Me deben</span><strong>40,00 €</strong></div><div class="demo-debt"><span>Debo</span><strong>15,00 €</strong></div>'},
    {title:'Añade tus personas',description:'En Personas puedes crear contactos locales aunque no tengan Debio. Las deudas que anotes con ellos son privadas.',demo:'<div class="demo-contact"><span class="demo-avatar">P</span><div><strong>Pedro</strong><small>Contacto local</small></div><span class="demo-check">✓</span></div><span class="demo-pill">+ Crear contacto local</span>'},
    {title:'Invita a un amigo',description:'Invita a un amigo con su correo. Cuando acepte, apareceréis en los contactos del otro.',demo:'<div class="demo-contact"><span class="demo-avatar">P</span><div><strong>Pedro</strong><small>Amigo en Debio</small></div><span class="demo-check">✓</span></div><span class="demo-pill">Solicitud → Aceptar</span>'},
    {title:'Vincula un contacto existente',description:'Relaciona un contacto local con su cuenta real y comparte su historial. Tu amigo debe aceptarlo; después puedes conservar o eliminar el local si está vacío.',demo:'<div class="demo-debt"><span>Pedro local + amigo</span><strong>→ 2 contactos relacionados</strong></div><span class="demo-pill">Propuestas pendientes</span>'},
    {title:'Registra una deuda',description:'Pulsa Nueva deuda. Elige si debes dinero o te lo deben, el contacto y el importe. Tú siempre participas.',demo:'<div class="demo-label">Compra del viernes</div><div class="demo-debt"><span>Pedro → Tú</span><strong>40,00 €</strong></div><span class="demo-pill">Pendiente</span>'},
    {title:'Acepta las propuestas',description:'Las deudas con amigos cuentan en el saldo cuando se aceptan. Los cambios también necesitan confirmación; si ya tienen pagos, no pueden eliminarse.',demo:'<div class="demo-debt"><span>Pedro → Tú</span><strong>40,00 €</strong></div><div class="demo-debt"><span class="demo-pill">Aceptar</span><span class="demo-pill">Rechazar</span></div>'},
    {title:'Registra pagos',description:'Registra dinero que has pagado o recibido. Si eres quien paga a un amigo, deberá confirmarlo. Un pago de 15 € sobre 40 € deja 25 € pendientes.',demo:'<div class="demo-debt"><span>Pagado</span><strong class="positive">15,00 €</strong></div><div class="demo-bar"><span></span></div><div class="demo-debt"><span>Pendiente</span><strong>25,00 €</strong></div>'},
    {title:'Reparte tus gastos',description:'Desde Nueva deuda, selecciona varias personas si has adelantado un gasto. Inclúyete si también te toca pagar una parte: 60 € entre tres son 20 € por persona.',demo:'<div class="demo-debt"><span>Tú</span><strong>20 €</strong></div><div class="demo-debt"><span>Pedro</span><strong>20 €</strong></div><div class="demo-debt"><span>María</span><strong>20 €</strong></div>'},
    {title:'Compenso las deudas opuestas',description:'Si debes 12 € a Pedro y él te debe 13 €, compenso ambas deudas aceptadas y queda 1 € a tu favor, sin mover dinero.',demo:'<div class="demo-debt"><span>12 € ↔ 13 €</span><strong>−12 €</strong></div><div class="demo-debt"><span>Saldo a tu favor</span><strong class="positive">+1 €</strong></div>'},
    {title:'No pierdas ninguna notificación',description:'En Notificaciones verás las solicitudes pendientes. Pulsa Actualizar para ver novedades y el sol o la luna para cambiar de tema.',demo:'<div class="demo-contact"><span class="demo-avatar">1</span><div><strong>Nueva propuesta</strong><small>Revisa Notificaciones</small></div><span class="demo-check">↻</span></div>'},
    {title:'Tu cuenta, bajo control',description:'En Ajustes puedes cambiar tu nombre, correo y contraseña. También puedes volver a abrir este tutorial cuando quieras.',demo:'<span class="demo-label">Ajustes</span><div class="demo-debt"><span>Mi cuenta</span><strong>✓</strong></div><div class="demo-debt"><span>Seguridad</span><strong>✓</strong></div>'}
];
let tutorialIndex = -1;
let tutorialKey = null;
function tutorialStorageKey(user) { return `debio-tutorial-v3:${window.DEBIO_API_BASE || location.origin}:${user.id}`; }
function tutorialSeen(user) {
    const key = tutorialStorageKey(user);
    try { return tutorialMemory.has(key) || localStorage.getItem(key) === '1'; }
    catch (_) { return tutorialMemory.has(key); }
}
function renderTutorial() {
    const intro = tutorialIndex === -1;
    const step = intro ? {title:'¡Hola! Soy Debio.',description:'Voy a enseñarte a organizar tus cuentas paso a paso. Puedes omitir el tutorial y volver cuando quieras.',demo:'<div class="demo-welcome"><strong>¡Vamos!</strong></div>'} : tutorialSteps[tutorialIndex];
    $('tutorial-counter').textContent = intro ? 'PRIMEROS PASOS' : `PASO ${tutorialIndex + 1} DE ${tutorialSteps.length}`;
    $('tutorial-title').textContent = step.title;
    const description=$('tutorial-description');
    description.textContent = step.description;
    description.classList.remove('speech-enter'); void description.offsetWidth; description.classList.add('speech-enter');
    $('tutorial-demo').innerHTML = step.demo; // Solo ejemplos constantes, no datos del usuario.
    $('tutorial-progress').setAttribute('aria-valuemax',String(tutorialSteps.length));
    $('tutorial-progress').innerHTML = '<span></span>'.repeat(tutorialSteps.length);
    $('tutorial-progress').setAttribute('aria-valuenow',String(tutorialIndex+1));
    $('tutorial-progress').querySelectorAll('span').forEach((dot,i) => dot.classList.toggle('filled', i <= tutorialIndex));
    $('tutorial-back').hidden = intro;
    $('tutorial-skip').textContent = intro ? 'Ahora no' : 'Omitir';
    $('tutorial-next').textContent = intro ? 'Ver tutorial' : tutorialIndex === tutorialSteps.length-1 ? 'Empezar' : 'Siguiente';
    motion([$('tutorial-slide')], 300, 0);
    const mascot=$('tutorial-slide').querySelector('.tutorial-mascot');
    mascot.classList.remove('speaking'); void mascot.offsetWidth; mascot.classList.add('speaking');
}
function openTutorial(offer = false) {
    if (!state.user || $('tutorial-dialog').open || document.querySelector('dialog[open]')) return;
    tutorialKey = tutorialStorageKey(state.user);
    tutorialIndex = offer ? -1 : 0;
    renderTutorial();
    $('tutorial-dialog').showModal();
    $('tutorial-title').focus();
}
function dismissTutorial() {
    if (tutorialKey) {
        tutorialMemory.add(tutorialKey);
        try { localStorage.setItem(tutorialKey,'1'); } catch (_) {}
    }
    $('tutorial-dialog').close();
}
$('tutorial-help').onclick = $('settings-tutorial').onclick = () => {setMobileMenu(false);openTutorial();};
$('tutorial-close').onclick = $('tutorial-skip').onclick = dismissTutorial;
$('tutorial-next').onclick = () => {
    if (tutorialIndex === tutorialSteps.length-1) dismissTutorial();
    else { tutorialIndex++; renderTutorial(); $('tutorial-title').focus(); }
};
$('tutorial-back').onclick = () => { if(tutorialIndex >= 0) { tutorialIndex--; renderTutorial(); $('tutorial-title').focus(); } };
$('tutorial-dialog').addEventListener('cancel', event => { event.preventDefault(); dismissTutorial(); });
$('tutorial-dialog').addEventListener('close', () => { if (!$('tutorial-dialog').open) tutorialKey = null; });
boot();
