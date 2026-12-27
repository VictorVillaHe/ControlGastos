/* ControlGastos v1 — lógica completa (un solo archivo).
   Firebase: SDK modular v13.4.0 por import dinámico (patrón FacturaIA).
   Sin librerías externas salvo Firebase y SheetJS (solo para importar Excel). */
'use strict';

/* ---------- Utilidades ---------- */
function $(id) { return document.getElementById(id); }
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
/* v16: escape seguro para literales JS con comilla simple dentro de atributos HTML onclick="..." */
function escJsAttr(s) {
  return esc(String(s == null ? '' : s)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n'));
}
/* v16/v17: parseo robusto de importes (soporta símbolos de moneda, miles y coma decimal) */
function parseAmount(raw) {
  var s = String(raw == null ? '' : raw).replace(/US\$|[$€]/g, '').trim().replace(/\s+/g, '');
  if (!s) return NaN;
  var lastComma = s.lastIndexOf(',');
  var lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    if (/^-?\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');
    else s = s.replace(/,/g, '');
  }
  return parseFloat(s);
}
/* v16: llaves seguras para budgets en Firebase RTDB (compatible con nombres existentes sin caracteres prohibidos) */
function encodeBudgetKey(cat) {
  return String(cat == null ? '' : cat).replace(/[%\.#$\[\]\/]/g, function (ch) {
    return '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0');
  });
}
function decodeBudgetKey(key) {
  try { return decodeURIComponent(String(key == null ? '' : key)); } catch (e) { return String(key == null ? '' : key); }
}
function getBudgetLimit(cat) {
  var b = curBudgets();
  var k = encodeBudgetKey(cat);
  if (b[k] && typeof b[k].limit === 'number') return b[k].limit;
  if (b[cat] && typeof b[cat].limit === 'number') return b[cat].limit;
  return 0;
}
function uid() { return 'id' + Date.now().toString(36) + Math.random().toString(36).slice(2, 9); }
function todayISO() {
  var d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function dateOnly(iso) { return String(iso || '').slice(0, 10); }
function monthOf(iso) { return String(iso || '').slice(0, 7); }
function monthLabel(ym) {
  var p = ym.split('-'), y = +p[0], m = +p[1] - 1;
  var d = new Date(y, m, 1);
  var s = d.toLocaleDateString('es-MX', { month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function shiftMonth(ym, n) {
  var p = ym.split('-'), d = new Date(+p[0], +p[1] - 1 + n, 1);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}
function dayLabel(iso) {
  var p = String(iso).split('-');
  var d = new Date(+p[0], +p[1] - 1, +p[2]);
  var s = d.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function addDaysISO(iso, n) {
  var p = String(iso).split('-'), d = new Date(+p[0], +p[1] - 1, +p[2] + n);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function addMonthsISO(iso, n, anchorDay) {
  var p = String(iso).split('-');
  var y = +p[0], m = +p[1] - 1 + n;
  var origDay = anchorDay ? +anchorDay : +p[2];
  var target = new Date(y, m, 1);
  var lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  var day = Math.min(origDay, lastDay);
  return target.getFullYear() + '-' + String(target.getMonth() + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
}
function advanceDate(iso, freq, anchorDay) {
  if (freq === 'daily') return addDaysISO(iso, 1);
  if (freq === 'weekly') return addDaysISO(iso, 7);
  return addMonthsISO(iso, 1, anchorDay);
}
/* v39: primera ocurrencia ESTRICTAMENTE posterior a hoy. Al crear un
   recurrente con fecha pasada (o reactivar uno pausado) nunca se generan
   instancias hacia atrás: el movimiento capturado es el único del pasado. */
function nextRecurringDate(iso, freq, anchorDay, today) {
  var t = today || todayISO();
  var next = advanceDate(String(iso).slice(0, 10), freq, anchorDay);
  var guard = 0;
  while (next <= t && guard < 10000) { next = advanceDate(next, freq, anchorDay); guard++; }
  return next;
}
/* v40: decidir si guardar con "Repetir cada" crea plantilla. También al
   EDITAR un movimiento existente (antes solo al crear, y Victor guardaba
   en edición sin que pasara nada). No duplica: si el movimiento ya fue
   generado por una plantilla (generatedKey) o ya existe una plantilla
   activa equivalente (tipo/cuenta/categoría/monto/frecuencia/día ancla),
   no crea otra. La próxima fecha nunca mira atrás (v39). */
function recurringTemplateDecision(recMap, tx, repeat, date, today, generatedKey) {
  if (!repeat || repeat === 'none') return { action: 'none' };
  if (generatedKey) return { action: 'generated' };
  var anchorDay = +String(date).slice(8, 10) || 1;
  var cat = (tx && tx.category) || 'General';
  var amount = Math.round((+((tx && tx.amount) || 0)) * 100);
  var exists = Object.values(recMap || {}).some(function (t) {
    return t && t.active && t.kind === tx.type && t.accountId === tx.accountId &&
      ((t.category || 'General') === cat) &&
      Math.round((+t.amount || 0) * 100) === amount &&
      (t.frequency || 'monthly') === repeat &&
      (+t.anchorDay || +String(t.nextDate || '').slice(8, 10)) === anchorDay;
  });
  if (exists) return { action: 'exists', anchorDay: anchorDay };
  return {
    action: 'create', anchorDay: anchorDay,
    nextDate: nextRecurringDate(date, repeat, anchorDay, today)
  };
}
function signed(tx) {
  if (tx.type === 'income' || tx.type === 'transfer_in') return +tx.amount || 0;
  return -(+tx.amount || 0);
}
function isTransfer(tx) { return tx.type === 'transfer_in' || tx.type === 'transfer_out'; }

/* ---------- Estado ---------- */
var fbAuth = null, fbDb = null, auth = null, db = null, fbReady = false;
var currentUser = null, listenersOn = false, recurringDone = false;
var dataLoaded = { accounts: false, transactions: false, categories: false, recurring: false }; /* instantáneas iniciales recibidas */
var profile = { name: '', email: '', currency: 'MXN' };
var accounts = {}, transactions = {}, budgets = {}, recurring = {}, myWallets = {}, favorites = {};
var categories = {}; /* users/{uid}/categories — gestionadas por el usuario */
var categoriesSeededWallets = {}; /* walletId -> true (siembra una vez por cartera) */
var walletData = {}; /* walletId -> {name, ownerUid, members, accounts, transactions, budgets, categories, recurring, favorites} */
var walletListeners = {}; /* walletId -> función unsubscribe */
var activeWalletListenerId = null;
var txDeltaUnsub = null;
var deletedDeltaUnsub = null;
var receiptCache = {}; /* path -> dataUrl (caché en memoria bajo demanda) */
var bgOfflineTimer = null;
var lastFullSyncAt = 0;
var FULL_SYNC_TTL_MS = 15 * 24 * 60 * 60 * 1000; /* v19: sync completo cada 15 días; altas/ediciones/borrados van por delta */
var currentWalletId = 'personal';
var currentTab = 'accounts'; /* Ronda dic 2026 (4): la app abre en Cuentas */
var transView = 'daily';
var currentMonth = monthOf(todayISO());
var budgetMode = 'month';
var budgetYear = String(new Date().getFullYear());
var searchQuery = '';
var transSearchQuery = '';
var calDay = null; /* ISO del día tocado en el Calendario (detalle del día) */
/* Ronda dic 2026 (2): periodo de Estadísticas */
var statsMode = 'month'; /* week | month | year | custom */
var statsYear = new Date().getFullYear();
var statsWeekStart = null; /* ISO del lunes de la semana mostrada */
var statsCustomFrom = '', statsCustomTo = '';
/* Ronda dic 2026 (v12): detalle de categoría en Estadísticas.
   { name, kind: 'expense'|'income', month: 'YYYY-MM' } o null (lista).
   Vive solo en memoria; cambiar de pestaña lo conserva (como las demás
   vistas), y el doble toque en Estad. lo cierra (resetSectionHome). */
var catDetail = null;
/* Ronda dic 2026 (v13): detalle de un gasto repetido en Estadísticas.
   { key } o null (clave del grupo: 'D|<descripción normalizada>' o
   'C|<categoría>|<importe>'). Vive solo en memoria; el doble toque en
   Estad. lo cierra (resetSectionHome), igual que catDetail. */
var repDetail = null;
/* Ronda dic 2026 (v10): filtros de Transacciones (cuenta y categoría).
   '' = todas. Solo afectan a Diario y Mensual; se combinan con la
   búsqueda de texto. Persisten al cambiar de mes/vista hasta que se
   quitan con "Limpiar" o eligiendo "Todas". */
var transFilterAccount = '';
var transFilterCategory = '';
/* Ronda dic 2026 (1): pantalla de Categorías dentro de Más */
var moreView = 'main'; /* main | categories | wallets | recurring */
var catKindView = 'expense'; /* expense | income */
var collapsedCats = {}; /* id de categoría -> true (subcategorías colapsadas) */
/* Ronda dic 2026 (v5): grupos de cuentas colapsados en Cuentas (tipo -> true).
   Solo vive en memoria, no se persiste. */
var collapsedGroups = {};
var editingCatNameId = null;
/* Ronda dic 2026: vista de cuentas (list | manage | detail) y detalle por cuenta. */
var accountsView = 'list';
var detailAccId = null, detailTab = 'daily', detailMonth = currentMonth, detailYear = String(new Date().getFullYear());
var openAccMenuId = null;
var editingAccId = null;
var theme = 'light';
try { theme = localStorage.getItem('cg_theme') || 'light'; } catch (e) { /* sin almacenamiento */ }
if (theme === 'dark') document.body.classList.add('dark');

/* ---------- Ronda dic 2026 (v15): recordar dónde estaba la app ----------
   Red de seguridad contra recargas (pull-to-refresh, cierre del navegador,
   actualización): solo estado de la INTERFAZ en localStorage (clave
   'cg_ui_state'), nunca datos — los datos viven en IndexedDB/Firebase y no
   se tocan. Al cargar se restaura la pestaña y la vista abierta dentro de
   ella; desde v32 (M17) también el modo/año de presupuestos, la cartera
   activa y el texto de búsqueda. Si algo guardado ya no es válido (p. ej. se borró la cuenta del
   detalle) se ignora y se usa el valor por defecto. La posición de scroll
   se restaura tras el primer pintado con datos (ver restorePendingScroll).
   NO se restaura: el sheet del día del Calendario (calDay), los modales
   (formulario, editar cuenta, importar, pickers) ni el menú ⋯ abierto:
   son transitorios y reabrirlos solos confundiría más que ayudar. */
var UI_STATE_KEY = 'cg_ui_state';
var pendingScrollY = null; /* scroll a restaurar tras el primer render con datos */
function saveUIState() {
  try {
    localStorage.setItem(UI_STATE_KEY, JSON.stringify({
      tab: currentTab,
      transView: transView, month: currentMonth,
      transFilterAccount: transFilterAccount, transFilterCategory: transFilterCategory,
      statsMode: statsMode, statsYear: statsYear, statsWeekStart: statsWeekStart,
      statsCustomFrom: statsCustomFrom, statsCustomTo: statsCustomTo,
      catDetail: catDetail, repDetail: repDetail,
      accountsView: accountsView, detailAccId: detailAccId, detailTab: detailTab,
      detailMonth: detailMonth, detailYear: detailYear,
      moreView: moreView, catKindView: catKindView,
      budgetMode: budgetMode, budgetYear: budgetYear,
      currentWalletId: currentWalletId, searchQuery: searchQuery,
      scrollY: window.scrollY || 0
    }));
  } catch (e) { /* sin almacenamiento: la app sigue igual, solo no recuerda */ }
}
function restoreUIState() {
  var s = null;
  try { s = JSON.parse(localStorage.getItem(UI_STATE_KEY) || 'null'); } catch (e) { s = null; }
  if (!s || typeof s !== 'object') return;
  function isYM(v) { return typeof v === 'string' && /^\d{4}-\d{2}$/.test(v); }
  function isISODate(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v); }
  if (['accounts', 'trans', 'budgets', 'stats', 'more'].indexOf(s.tab) >= 0) currentTab = s.tab;
  if (['daily', 'calendar', 'monthly', 'note'].indexOf(s.transView) >= 0) transView = s.transView;
  if (isYM(s.month)) currentMonth = s.month;
  if (typeof s.transFilterAccount === 'string') transFilterAccount = s.transFilterAccount;
  if (typeof s.transFilterCategory === 'string') transFilterCategory = s.transFilterCategory;
  if (['week', 'month', 'year', 'custom'].indexOf(s.statsMode) >= 0) statsMode = s.statsMode;
  if (typeof s.statsYear === 'number' && s.statsYear >= 2000 && s.statsYear <= 2100) statsYear = s.statsYear;
  if (isISODate(s.statsWeekStart)) statsWeekStart = s.statsWeekStart;
  if (isISODate(s.statsCustomFrom)) statsCustomFrom = s.statsCustomFrom;
  if (isISODate(s.statsCustomTo)) statsCustomTo = s.statsCustomTo;
  if (s.catDetail && typeof s.catDetail.name === 'string' &&
      (s.catDetail.kind === 'expense' || s.catDetail.kind === 'income') && isYM(s.catDetail.month))
    catDetail = { name: s.catDetail.name, kind: s.catDetail.kind, month: s.catDetail.month };
  if (s.repDetail && typeof s.repDetail.key === 'string') repDetail = { key: s.repDetail.key };
  if (['list', 'manage', 'detail'].indexOf(s.accountsView) >= 0) accountsView = s.accountsView;
  if (typeof s.detailAccId === 'string') detailAccId = s.detailAccId;
  if (['daily', 'monthly', 'yearly'].indexOf(s.detailTab) >= 0) detailTab = s.detailTab;
  if (isYM(s.detailMonth)) detailMonth = s.detailMonth;
  if (typeof s.detailYear === 'string' && /^\d{4}$/.test(s.detailYear)) detailYear = s.detailYear;
  if (['main', 'categories', 'wallets', 'recurring'].indexOf(s.moreView) >= 0) moreView = s.moreView;
  if (s.catKindView === 'expense' || s.catKindView === 'income') catKindView = s.catKindView;
  /* v32 (M17): también se restauran modo/año de presupuestos, cartera activa
     y búsqueda. La cartera se valida después contra myWallets
     (renderWalletSelect / listener de myWallets vuelven a 'personal' si ya
     no existe), así que aquí basta con aceptar un string no vacío. */
  if (s.budgetMode === 'month' || s.budgetMode === 'year') budgetMode = s.budgetMode;
  if (typeof s.budgetYear === 'string' && /^\d{4}$/.test(s.budgetYear) &&
      +s.budgetYear >= 2000 && +s.budgetYear <= 2100) budgetYear = s.budgetYear;
  if (typeof s.currentWalletId === 'string' && s.currentWalletId) {
    currentWalletId = s.currentWalletId;
    /* renderWalletSelect lee primero el <input hidden> #walletSelect, cuyo
       valor inicial en el HTML es "personal": si no se sincroniza aquí, el
       valor del HTML ganaría a la cartera restaurada. */
    if ($('walletSelect')) $('walletSelect').value = s.currentWalletId;
  }
  if (typeof s.searchQuery === 'string') searchQuery = s.searchQuery;
  /* Un detalle de cuenta sin cuenta no tiene sentido (y renderAccountDetail
     ya vuelve solo a la lista si la cuenta ya no existe). */
  if (accountsView === 'detail' && !detailAccId) accountsView = 'list';
  if (typeof s.scrollY === 'number' && s.scrollY > 0) pendingScrollY = s.scrollY;
}
function restorePendingScroll() {
  if (pendingScrollY == null) return;
  /* Solo con datos ya cargados: si no, el contenido aún es corto y el
     scroll se quedaría clavado arriba. render() se vuelve a llamar cuando
     llegan los datos, así que ahí se reintenta solo. */
  if (!dataLoaded.accounts || !dataLoaded.transactions) return;
  var y = pendingScrollY; pendingScrollY = null;
  try { window.scrollTo(0, y); } catch (e) { /* sin scroll */ }
}

var CURRENCY_SYMBOLS = { MXN: '$', USD: 'US$', EUR: '€' };
function currencySymbol() { return CURRENCY_SYMBOLS[profile.currency] || '$'; }
function fmt(n) {
  var v = Number(n || 0);
  if (Math.abs(v) < 0.005) v = 0; /* v17: evita mostrar "$ -0.00" */
  return currencySymbol() + ' ' + v.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
/* v17: formateo en vivo de campos de importe con símbolo de moneda y miles */
function formatCurrencyValue(n) {
  var v = Number(n);
  if (!isFinite(v)) return '';
  if (Math.abs(v) < 0.005) v = 0;
  return currencySymbol() + ' ' + v.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function formatCurrencyText(raw, finalize) {
  var s = String(raw == null ? '' : raw).replace(/US\$|[$€\s]/g, '');
  if (!s) return '';
  /* Permitir coma como decimal si no hay punto y solo tiene 0-2 dígitos tras la última coma */
  if (s.indexOf('.') < 0 && s.indexOf(',') >= 0) {
    var partsC = s.split(',');
    if (partsC.length === 2 && partsC[1].length <= 2) s = partsC[0] + '.' + partsC[1];
  }
  s = s.replace(/[^\d.]/g, '');
  if (!s) return '';
  var dotIdx = s.indexOf('.');
  var intPart = dotIdx >= 0 ? s.slice(0, dotIdx) : s;
  var decPart = dotIdx >= 0 ? s.slice(dotIdx + 1).replace(/\./g, '').slice(0, 2) : null;
  intPart = intPart.replace(/^0+(?=\d)/, '') || '0';
  var intFormatted = Number(intPart).toLocaleString('es-MX');
  var prefix = currencySymbol() + ' ';
  if (finalize) {
    var num = parseFloat(intPart + (decPart !== null ? '.' + decPart : ''));
    return isFinite(num) ? formatCurrencyValue(num) : '';
  }
  if (decPart !== null) return prefix + intFormatted + '.' + decPart;
  return prefix + intFormatted;
}
function formatCurrencyInput(el, finalize) {
  if (!el) return;
  var oldVal = el.value;
  var formatted = formatCurrencyText(oldVal, finalize);
  if (formatted === oldVal) return;
  el.value = formatted;
  if (!finalize && document.activeElement === el && el.setSelectionRange) {
    try { el.setSelectionRange(formatted.length, formatted.length); } catch (e) { /* noop */ }
  }
}
function configMissing() {
  var c = window.FIREBASE_CONFIG;
  return !c || !c.apiKey || String(c.apiKey).indexOf('TU_') === 0 || !c.projectId || String(c.projectId).indexOf('TU_') === 0;
}

/* ---------- Firebase ---------- */
function loginGoogle() {
  /* v32 (M15): si el SDK aún no terminó de cargar, no salir en silencio:
     el botón queda "muerto" sin explicar nada. */
  if (!auth || !fbAuth) {
    var lm0 = $('loginMsg');
    if (lm0) lm0.textContent = 'Cargando… inténtalo de nuevo.';
    return;
  }
  var p = new fbAuth.GoogleAuthProvider();
  p.setCustomParameters({ prompt: 'select_account' });
  $('loginMsg').textContent = 'Abriendo Google...';
  var goRedirect = function () {
    $('loginMsg').textContent = 'Redirigiendo a Google...';
    fbAuth.signInWithRedirect(auth, p).catch(function (e2) {
      $('loginMsg').textContent = 'No se pudo iniciar sesión con Google (' + (e2.code || e2.message || e2) + '). Revisa tu conexión o usa correo y contraseña.';
    });
  };
  /* v30: usar signInWithPopup primero también en iPhone/iPad, porque Safari ITP
     bloquea las cookies de terceros en signInWithRedirect cross-origin (GitHub Pages -> firebaseapp.com). */
  fbAuth.signInWithPopup(auth, p).catch(function (e) {
    /* v32 (M15): un rechazo sin objeto de error también dejaba el botón sin
       mensaje; cualquier fallo termina con algo accionable en loginMsg. */
    if (!e) { $('loginMsg').textContent = 'No se pudo iniciar sesión con Google. Inténtalo de nuevo o usa correo y contraseña.'; return; }
    if (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request') {
      $('loginMsg').textContent = 'Inicio de sesión cancelado. Intenta de nuevo.';
      return;
    }
    /* v32 (M15): más errores caen al redirect (antes solo 3 códigos). En la
       PWA de iPhone el popup puede fallar de estas formas y el redirect es
       la vía que queda; si el redirect también falla, su catch deja el
       mensaje accionable. */
    if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment' ||
        e.code === 'auth/operation-not-supported' ||
        e.code === 'auth/network-request-failed' || e.code === 'auth/unauthorized-domain' ||
        e.code === 'auth/web-storage-unsupported') {
      return goRedirect();
    }
    $('loginMsg').textContent = 'No se pudo iniciar sesión con Google (' + (e.code || e.message || e) + '). Si estás en iPhone, prueba abrir en Safari o usar correo y contraseña.';
  });
}
function loginEmail() {
  if (!auth || !fbAuth) return;
  var em = $('loginEmail').value.trim(), pw = $('loginPass').value;
  if (!em || !pw) { $('loginMsg').textContent = 'Escribe tu correo y tu contraseña.'; return; }
  $('loginMsg').textContent = 'Entrando...';
  fbAuth.signInWithEmailAndPassword(auth, em, pw).catch(function (e) {
    var c = e.code || '';
    $('loginMsg').textContent = 'No se pudo entrar: ' + (
      c === 'auth/invalid-credential' || c === 'auth/wrong-password' || c === 'auth/user-not-found'
        ? 'Correo o contraseña incorrectos. Si aún no tienes contraseña, usa "¿Olvidaste tu contraseña?" para crear una.'
        : (e.message || c || e));
  });
}
function registerEmail() {
  if (!auth || !fbAuth) return;
  var em = $('loginEmail').value.trim(), pw = $('loginPass').value;
  if (!em || !pw) { $('loginMsg').textContent = 'Escribe tu correo y una contraseña para crear tu cuenta.'; return; }
  $('loginMsg').textContent = 'Creando tu cuenta...';
  fbAuth.createUserWithEmailAndPassword(auth, em, pw).catch(function (e) {
    var c = e.code || '';
    $('loginMsg').textContent = 'No se pudo crear la cuenta: ' + (
      c === 'auth/email-already-in-use' ? 'Ese correo ya tiene cuenta. Entra con tu contraseña o usa "¿Olvidaste tu contraseña?".' :
      c === 'auth/weak-password' ? 'La contraseña debe tener al menos 6 caracteres.' :
      c === 'auth/invalid-email' ? 'Ese correo no se ve válido.' : (e.message || c || e));
  });
}
function resetPassword() {
  if (!auth || !fbAuth) return;
  var em = $('loginEmail').value.trim();
  if (!em) { $('loginMsg').textContent = 'Escribe tu correo arriba y luego pica "¿Olvidaste tu contraseña?".'; return; }
  $('loginMsg').textContent = 'Enviando correo...';
  fbAuth.sendPasswordResetEmail(auth, em).then(function () {
    $('loginMsg').textContent = 'Te envié un correo a ' + em + ' para crear tu contraseña. Revisa tu bandeja (y el spam).';
  }).catch(function (e) { $('loginMsg').textContent = 'No se pudo enviar el correo: ' + (e.message || e.code || e); });
}
var BACK_ICON_SVG = '<svg class="back-ic" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>';
function getSavedSessionFlag() {
  try { return localStorage.getItem('cg_has_session'); } catch (e) { return null; }
}
function setSavedSessionFlag(on) {
  try { localStorage.setItem('cg_has_session', on ? '1' : '0'); } catch (e) { /* noop */ }
}
function logout() {
  setSavedSessionFlag(false);
  metaPut('lastUid', '');
  if (auth && fbAuth) fbAuth.signOut(auth).catch(function () { /* noop */ });
}

var firebaseInitStarted = false; /* v32 (M13): initFirebase solo arranca una vez */
/* v32 (M14): rechaza si la promesa no resuelve en `ms`. */
function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise(function (_, rej) { setTimeout(function () { rej(new Error((label || 'Operación') + ' no respondió en 12 s')); }, ms); })
  ]);
}
/* v32 (C8): oculta el splash de arranque cuando la app pinta por primera
   vez (se llama desde setLoggedIn y desde el primer render con datos). */
var bootSplashHidden = false;
function hideBootSplash() {
  if (bootSplashHidden) return;
  bootSplashHidden = true;
  var el = $('bootSplash');
  if (el) el.classList.add('hidden');
}

async function initFirebase() {
  if (fbReady || firebaseInitStarted) return; /* v32 (M13): un solo arranque de Firebase */
  firebaseInitStarted = true;
  if (configMissing()) {
    $('configWarn').classList.remove('hidden');
    $('loginMsg').textContent = 'Falta configurar Firebase: pega tu configuración en firebase-config.js';
    return;
  }
  try {
    /* v32 (M14): timeout sobre el import() dinámico del SDK. Sin esto,
       con red muy lenta o CDN inaccesible la app quedaba muerta sin
       mensaje: el import() colgado nunca llegaba al catch. */
    var a = await withTimeout(import('https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js'), 12000, 'SDK de Firebase (app)');
    var b = await withTimeout(import('https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js'), 12000, 'SDK de Firebase (auth)');
    var c = await withTimeout(import('https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js'), 12000, 'SDK de Firebase (database)');
    fbDb = c; fbAuth = b;
    var app;
    try { app = a.initializeApp(window.FIREBASE_CONFIG); } catch (e2) { app = a.getApp(); }
    auth = b.getAuth(app);
    db = c.getDatabase(app);
    fbReady = true;
    var authDone = false;
    b.onAuthStateChanged(auth, function (u) {
      authDone = true;
      if (!u) {
        setSavedSessionFlag(false);
        currentUser = null;
        setLoggedIn(false);
        return;
      }
      setSavedSessionFlag(true);
      var alreadyBooted = !!(currentUser && currentUser.uid === u.uid && localLoaded);
      currentUser = u;
      $('userChip').textContent = u.email || '';
      metaPut('lastUid', u.uid);
      metaPut('lastEmail', u.email || '');
      /* v18: si el arranque instantáneo ya pintó los datos locales de este mismo
         usuario, evitamos recargar IndexedDB y solo conectamos Firebase en segundo plano. */
      var readyP = alreadyBooted ? Promise.resolve() : loadLocalState().then(function () {
        setLoggedIn(true);
      });
      readyP.then(function () {
        if (!recurringDone) { recurringDone = true; generateRecurring(); }
        if (!navigator.onLine) return;
        return ensureUser().then(function () {
          attachListeners();
          flushOutbox();
        }).catch(function (e) {
          if (!navigator.onLine) { updateSyncUI(); return; }
          $('loginMsg').textContent = 'No se pudo cargar tu cuenta: ' + (e.message || e.code || e);
          setLoggedIn(false);
        });
      });
    });
    setTimeout(function () {
      if (!authDone) {
        enterOfflineMode().then(function (ok) {
          if (!ok) { $('loginMsg').textContent = 'Firebase está tardando en responder. Revisa tu conexión y recarga la página.'; setLoggedIn(false); }
        });
      }
    }, 12000);
    try { await b.getRedirectResult(auth); } catch (e) {
      console.warn('Resultado de redirección:', e);
      /* v32 (C9): no mostrar el error ni cerrar la sesión todavía.
         onAuthStateChanged es asíncrono y puede resolver la sesión un
         instante después; solo se muestra el error si, pasados 2 s,
         sigue sin haber usuario y la autenticación ya resolvió. */
      var redirectErr = e;
      setTimeout(function () {
        if (!currentUser && authDone) {
          $('loginMsg').textContent = 'Error al volver de Google: ' + (redirectErr.message || redirectErr.code || redirectErr);
          setLoggedIn(false);
        }
      }, 2000);
    }
  } catch (e) {
    /* Sin red (o sin SDK en caché): entrar con la última sesión y lo local. */
    enterOfflineMode().then(function (ok) {
      if (!ok) {
        var msg = (e && /no respondió en 12 s/.test(String(e.message || '')))
          ? 'Firebase no respondió en 12 segundos. Revisa tu conexión y recarga la página.'
          : 'No se pudo iniciar Firebase: ' + (e.message || e);
        $('loginMsg').textContent = msg;
        setLoggedIn(false);
      }
    });
  }
}

/* Al primer login: perfil + índice usersByEmail (para invitaciones por correo).
   Solo corre con internet; sin internet se omite (el perfil ya está en local). */
async function ensureUser() {
  if (!navigator.onLine || !fbReady) return;
  var u = currentUser;
  var sig = u.uid + '|' + (u.email || '').toLowerCase();
  var cachedSig = await metaGet('ensuredUserSig');
  if (cachedSig === sig) return; /* v17: evita lecturas/escrituras redundantes en cada recarga */
  var snap = await fbDb.get(fbDb.ref(db, 'users/' + u.uid + '/profile'));
  if (!snap.exists()) {
    var prof = { name: u.displayName || '', email: u.email || '', currency: 'MXN', createdAt: Date.now() };
    await fbDb.set(fbDb.ref(db, 'users/' + u.uid + '/profile'), prof);
  }
  if (u.email) {
    var key = u.email.toLowerCase().replace(/\./g, ',');
    await fbDb.set(fbDb.ref(db, 'usersByEmail/' + key), u.uid);
  }
  metaPut('ensuredUserSig', sig);
}

/* ---------- v14: modo offline-first (IndexedDB + cola de sincronización) ----------
   La pantalla se pinta desde IndexedDB (fuente de verdad local); Firebase
   sigue siendo la fuente remota. Cada escritura se aplica primero en memoria
   y en IndexedDB, se encola en 'outbox' y se envía a Firebase cuando hay
   internet, en orden. Al volver la conexión la cola se vacía sola.
   Regla de conflicto (simple): gana el cambio más reciente por updatedAt, a
   nivel de registro. Los borrados dejan lápidas (tombstones) para que un
   snapshot remoto no resucite un registro borrado en local. Un registro
   local que falta en el snapshot remoto se considera borrado remoto solo si
   su updatedAt no es posterior a la última sincronización completa. */
var IDB_NAME = 'controlgastos', IDB_VERSION = 1;
var idb = null, idbReady = false, idbOpenPromise = null;
var outboxCount = 0, syncing = false, flushing = false, flushAgain = false, lastSyncAt = 0;
var localLoaded = false, memOutbox = [];
var tombstones = {}; /* 'colección|id' -> fecha de borrado (ms) */
/* v32 (G2): la cola ya no se atasca en el primer fallo. Un ítem con error
   permanente (p. ej. PERMISSION_DENIED) va directo a cuarentena; uno con
   error transitorio reintenta hasta MAX_OUTBOX_ATTEMPTS y luego también se
   cuarentena. La cuarentena (deadLetter) vive en meta de IndexedDB y se
   puede ver y descartar desde la píldora de sincronización. */
var MAX_OUTBOX_ATTEMPTS = 3;
var MAX_OUTBOX_ITEMS = 500;
var deadLetter = []; /* [{entry, error, quarantinedAt}] */
var memberPendingWallets = {}; /* v32 (M10): wid -> true si hay una op de miembros pendiente */
function idbReq(req) {
  return new Promise(function (res, rej) {
    req.onsuccess = function () { res(req.result); };
    req.onerror = function () { rej(req.error || new Error('Error IndexedDB')); };
  });
}
function openLocalDB() {
  if (idbOpenPromise) return idbOpenPromise;
  idbOpenPromise = new Promise(function (resolve) {
    if (!('indexedDB' in window)) { console.warn('Sin IndexedDB: el modo offline no está disponible.'); resolve(null); return; }
    var rq = window.indexedDB.open(IDB_NAME, IDB_VERSION);
    rq.onupgradeneeded = function () {
      var d = rq.result;
      if (!d.objectStoreNames.contains('collections')) d.createObjectStore('collections', { keyPath: 'key' });
      if (!d.objectStoreNames.contains('outbox')) d.createObjectStore('outbox', { autoIncrement: true });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
    };
    rq.onsuccess = function () { idb = rq.result; idbReady = true; resolve(idb); };
    rq.onerror = function () { console.warn('No se pudo abrir IndexedDB:', rq.error); resolve(null); };
  });
  return idbOpenPromise;
}
function idbGet(store, key) {
  return openLocalDB().then(function (d) { if (!d) return undefined; return idbReq(d.transaction(store, 'readonly').objectStore(store).get(key)); });
}
function idbPut(store, value) {
  return openLocalDB().then(function (d) { if (!d) return undefined; return idbReq(d.transaction(store, 'readwrite').objectStore(store).put(value)); });
}
function idbDelete(store, key) {
  return openLocalDB().then(function (d) { if (!d) return undefined; return idbReq(d.transaction(store, 'readwrite').objectStore(store).delete(key)); });
}
function idbAll(store) {
  return openLocalDB().then(function (d) { if (!d) return []; return idbReq(d.transaction(store, 'readonly').objectStore(store).getAll()); });
}
function idbAllKeys(store) {
  return openLocalDB().then(function (d) { if (!d) return []; return idbReq(d.transaction(store, 'readonly').objectStore(store).getAllKeys()); });
}
function metaGet(key) { return idbGet('meta', key).then(function (r) { return r ? r.value : undefined; }); }
function metaPut(key, value) { return idbPut('meta', { key: key, value: value }).catch(function (e) { console.warn('No se pudo guardar meta:', key, e); }); }
function tombKey(coll, id) { return coll + '|' + id; }
function addTombstone(coll, id) {
  tombstones[tombKey(coll, id)] = Date.now();
  metaPut('tombstones', tombstones);
}
function recordUpdatedAt(rec) {
  if (!rec || typeof rec !== 'object') return 0;
  return rec.updatedAt || rec.createdAt || 0;
}
/* v32 (C7): poda segura de tombstones. Solo se podan los más viejos que el
   TTL de full sync (15 días) Y ya cubiertos por un full sync posterior
   (ts <= lastFullSyncAt): un full sync ya incorporó ese borrado, así que
   ningún snapshot puede resucitarlo. Los tombstones remotos en
   `deleted/` NO se tocan aquí: otro dispositivo aún puede necesitarlos. */
function pruneTombstones() {
  if (!lastFullSyncAt) return;
  var cutoff = Date.now() - FULL_SYNC_TTL_MS;
  var changed = false;
  Object.keys(tombstones).forEach(function (k) {
    var ts = tombstones[k] || 0;
    if (ts < cutoff && ts <= lastFullSyncAt) { delete tombstones[k]; changed = true; }
  });
  if (changed) metaPut('tombstones', tombstones);
}
/* v32 (G4): sello de tiempo del servidor para lo que se sube a Firebase.
   El conflicto entre dispositivos se decidía solo con Date.now() local:
   un reloj adelantado/atrasado podía perder deltas o ganar conflictos
   que no le tocaban. Donde el SDK lo permite, el updatedAt que viaja a
   Firebase es ServerValue.TIMESTAMP (el servidor pone su hora al
   escribir); el estado LOCAL sigue usando Date.now() para ordenar y
   comparar sin esperar a la red. LÍMITE QUE QUEDA: la comparación local
   (mergeCollection, deltas, lastSyncAt) sigue usando el reloj del
   dispositivo; la ventana delta de 120 s / 60 s absorbe desfases
   pequeños, pero un desfase mayor de minutos aún puede retrasar un delta
   hasta el próximo full sync (15 días). No se reescribió el sync. */
function serverTimestampOrNow() {
  try {
    if (fbDb && typeof fbDb.serverTimestamp === 'function') return fbDb.serverTimestamp();
  } catch (e) { /* noop */ }
  return Date.now();
}
function isServerTimestamp(v) {
  return !!(v && typeof v === 'object' && v['.sv'] === 'timestamp');
}
/* Quita las marcas internas (_id) antes de persistir: las vistas las ponen
   sobre los objetos en memoria y no deben guardarse ni subirse. */
function cleanForStore(obj) {
  var c = JSON.parse(JSON.stringify(obj || {}));
  var strip = function (map) {
    if (!map) return;
    Object.values(map).forEach(function (r) { if (r && typeof r === 'object') delete r._id; });
  };
  if (c.accounts || c.transactions || c.budgets || c.recurring || c.categories || c.favorites) {
    strip(c.accounts); strip(c.transactions); strip(c.budgets); strip(c.recurring); strip(c.categories); strip(c.favorites);
  } else {
    strip(c);
  }
  return c;
}
function stateForColl(collKey) {
  if (!currentUser) return undefined;
  var base = 'users/' + currentUser.uid + '/';
  if (collKey === base + 'profile') return profile;
  if (collKey === base + 'accounts') return accounts;
  if (collKey === base + 'transactions') return transactions;
  if (collKey === base + 'budgets') return budgets;
  if (collKey === base + 'categories') return categories;
  if (collKey === base + 'recurring') return recurring;
  if (collKey === base + 'favorites') return favorites;
  if (collKey === base + 'myWallets') return myWallets;
  if (collKey.indexOf('wallets/') === 0) return walletData[collKey.slice(8)];
  return undefined;
}
function setStateForColl(collKey, obj) {
  if (!currentUser) return;
  var base = 'users/' + currentUser.uid + '/';
  if (collKey === base + 'profile') profile = { name: '', email: '', currency: 'MXN', createdAt: 0, ...(obj || {}) };
  else if (collKey === base + 'accounts') accounts = obj || {};
  else if (collKey === base + 'transactions') transactions = obj || {};
  else if (collKey === base + 'budgets') budgets = obj || {};
  else if (collKey === base + 'categories') categories = obj || {};
  else if (collKey === base + 'recurring') recurring = obj || {};
  else if (collKey === base + 'favorites') favorites = obj || {};
  else if (collKey === base + 'myWallets') myWallets = obj || {};
  else if (collKey.indexOf('wallets/') === 0) walletData[collKey.slice(8)] = obj || { name: '', accounts: {}, transactions: {} };
}
function persistColl(collKey) {
  if (!currentUser) return Promise.resolve();
  var obj = stateForColl(collKey);
  if (obj === undefined) return Promise.resolve();
  return idbPut('collections', { key: collKey, data: cleanForStore(obj) })
    .catch(function (e) { console.warn('No se pudo guardar en local:', collKey, e); });
}
function persistAffected(affected) {
  var jobs = [];
  affected.forEach(function (k) { jobs.push(persistColl(k)); });
  return Promise.all(jobs).catch(function (e) { console.warn('No se pudo persistir en local:', e); });
}
/* Carga el estado local (colecciones + lápidas + cola) y lo pone en memoria.
   Se llama al entrar, antes de pintar y antes de conectar a Firebase. */
async function loadLocalState() {
  if (!currentUser) return;
  try {
    await openLocalDB();
    var rows = await idbAll('collections');
    rows.forEach(function (r) {
      if (!r || !r.key) return;
      if (r.key.indexOf('users/' + currentUser.uid + '/') === 0 || r.key.indexOf('wallets/') === 0) setStateForColl(r.key, r.data);
    });
    tombstones = (await metaGet('tombstones')) || {};
    lastSyncAt = (await metaGet('lastSyncAt')) || 0;
    lastFullSyncAt = (await metaGet('lastFullSyncAt')) || 0;
    pruneTombstones(); /* v32 (C7): lápidas viejas ya cubiertas por un full sync */
    deadLetter = (await metaGet('deadLetter')) || []; /* v32 (G2) */
    outboxCount = (await idbAllKeys('outbox')).length + memOutbox.length;
    /* v32 (M10): al arrancar, las ops de miembros que quedaron en cola
       vuelven a marcarse como pendientes (sin esto, tras reiniciar el
       remoto ganaría aunque la op de miembros aún no se hubiera enviado). */
    try {
      var obKeys = await idbAllKeys('outbox');
      for (var oi = 0; oi < obKeys.length; oi++) {
        var obEntry = await idbGet('outbox', obKeys[oi]);
        if (obEntry) markMemberPending(obEntry);
      }
    } catch (e) { /* noop */ }
    Object.keys(myWallets).forEach(function (wid) {
      if (!walletData[wid]) walletData[wid] = { name: '', accounts: {}, transactions: {}, budgets: {}, categories: {}, recurring: {}, favorites: {} };
    });
    /* Carteras guardadas de otra sesión que ya no son mías: fuera. */
    Object.keys(walletData).forEach(function (wid) {
      if (!myWallets[wid]) delete walletData[wid];
    });
    dataLoaded.accounts = true; dataLoaded.transactions = true; dataLoaded.categories = true; dataLoaded.recurring = true;
  } catch (e) { console.warn('No se pudo cargar el estado local:', e); }
  localLoaded = true;
  updateSyncUI();
}
/* ---------- Rutas: qué colección toca cada escritura ---------- */
function splitPath(path) { return String(path).split('/').filter(function (s) { return s !== ''; }); }
function collKeyForPath(p) {
  if (!currentUser) return null;
  if (p[0] === 'users' && p[1] === currentUser.uid) {
    if (p[2] === 'profile') return { collKey: 'users/' + p[1] + '/profile', kind: 'profile', id: null, field: p[3] || null };
    if (p[2] === 'myWallets') return { collKey: 'users/' + p[1] + '/myWallets', kind: 'map', id: p[3] || null, field: null };
    if (p[2]) return { collKey: 'users/' + p[1] + '/' + p[2], kind: 'map', sub: p[2], id: p[3] || null, field: p[4] || null };
    return null;
  }
  if (p[0] === 'wallets' && p[1]) {
    if (p.length === 2) return { collKey: 'wallets/' + p[1], kind: 'wallet', id: null, field: null };
    if (p[2] === 'members') return { collKey: 'wallets/' + p[1], kind: 'walletMembers', id: p[3] || null, field: null };
    return { collKey: 'wallets/' + p[1], kind: 'walletMap', sub: p[2], id: p[3] || null, field: p[4] || null };
  }
  return null; /* usersByEmail y demás: solo remoto, sin copia local */
}
/* Aplica una escritura al estado en memoria (y marca las colecciones
   afectadas para persistir). op: 'set' | 'update' | 'remove'. Con replace
   en true, un registro se sustituye entero; en false se fusionan campos
   (es el caso de dbUpdate de un solo path con campos parciales). */
function applyLocalChange(path, op, value, affected, replace) {
  var p = splitPath(path);
  var info = collKeyForPath(p);
  if (!info) return;
  var now = Date.now();
  if (info.kind === 'profile') {
    if (info.field) {
      if (op === 'remove') delete profile[info.field];
      else profile[info.field] = value;
    } else if (op === 'set') {
      profile = { name: '', email: '', currency: 'MXN', createdAt: 0, ...(value || {}) };
    } else {
      Object.assign(profile, value || {});
    }
    profile.updatedAt = now;
    affected.add(info.collKey);
    return;
  }
  if (info.kind === 'wallet') {
    if (op === 'remove') { delete walletData[p[1]]; }
    else {
      var prev = walletData[p[1]] || {};
      walletData[p[1]] = { name: '', accounts: {}, transactions: {}, ...prev, ...(value || {}) };
      if (op === 'set' && value && value.accounts === undefined) walletData[p[1]].accounts = prev.accounts || {};
      if (op === 'set' && value && value.transactions === undefined) walletData[p[1]].transactions = prev.transactions || {};
    }
    affected.add(info.collKey);
    return;
  }
  if (info.kind === 'walletMembers') {
    var w = walletData[p[1]] = walletData[p[1]] || { name: '', accounts: {}, transactions: {} };
    w.members = w.members || {};
    if (op === 'remove') delete w.members[info.id];
    else w.members[info.id] = value;
    affected.add(info.collKey);
    return;
  }
  var map, recColl;
  if (info.kind === 'walletMap') {
    var w2 = walletData[p[1]] = walletData[p[1]] || { name: '', accounts: {}, transactions: {} };
    map = w2[info.sub] = w2[info.sub] || {};
    recColl = info.collKey + '/' + info.sub;
  } else {
    map = stateForColl(info.collKey);
    if (!map) return;
    recColl = info.collKey;
  }
  if (!info.id) {
    if (op === 'remove') { Object.keys(map).forEach(function (k) { delete map[k]; }); }
    else if (value && typeof value === 'object') {
      Object.keys(map).forEach(function (k) { delete map[k]; });
      Object.keys(value).forEach(function (k) {
        var rec = value[k];
        map[k] = (rec && typeof rec === 'object') ? { ...rec } : rec;
        if (map[k] && typeof map[k] === 'object' && !map[k].updatedAt) map[k].updatedAt = now;
      });
    }
    affected.add(info.collKey);
    return;
  }
  if (op === 'remove') {
    if (map[info.id] !== undefined) { delete map[info.id]; addTombstone(recColl, info.id); }
    affected.add(info.collKey);
    return;
  }
  if (info.field) {
    var rec = map[info.id] = map[info.id] || {};
    rec[info.field] = value;
    if (typeof rec === 'object') rec.updatedAt = now;
  } else if (op === 'set' || replace || !map[info.id]) {
    map[info.id] = (value && typeof value === 'object') ? { ...value } : value;
    if (map[info.id] && typeof map[info.id] === 'object') map[info.id].updatedAt = now;
  } else {
    Object.assign(map[info.id], value || {});
    if (map[info.id] && typeof map[info.id] === 'object') map[info.id].updatedAt = now;
  }
  affected.add(info.collKey);
}
/* Añade el sello updatedAt a los valores que se van a subir, para que el
   otro dispositivo pueda aplicar la misma regla de conflicto. En los
   update() de varias rutas, cada ruta de registro lleva su sello y cada
   ruta de campo (p. ej. .../nextDate) añade un updatedAt hermano. */
function augmentWire(updates, now) {
  var out = {};
  /* v32 (G4): el updatedAt que viaja lleva el sello del servidor; `now`
     (reloj local) solo se usa como respaldo si el SDK no lo ofrece. */
  var srvTs = serverTimestampOrNow();
  Object.keys(updates).forEach(function (p) {
    var v = updates[p];
    var info = collKeyForPath(splitPath(p));
    out[p] = v;
    if (!info || v === null || v === undefined) return;
    if (info.id && !info.field) {
      if (v && typeof v === 'object') out[p] = { ...v, updatedAt: srvTs };
    } else if (info.field) {
      out[p.split('/').slice(0, -1).join('/') + '/updatedAt'] = srvTs;
    } else if (info.kind === 'profile') {
      out['users/' + currentUser.uid + '/profile/updatedAt'] = srvTs;
    }
  });
  return out;
}
/* ---------- Escrituras: dbSet / dbUpdate / dbRemove ----------
   Sustituyen a fbDb.set/update/remove en toda la app. Aplican el cambio en
   local, repintan, lo encolan y tratan de subir la cola. Nunca rechazan por
   falta de internet: sin conexión el cambio queda en la cola. */
/* v32 (G2): cuarentena (dead-letter) visible. Un ítem que no se puede
   enviar se saca de la cola, se guarda en meta y se muestra en la
   píldora; el usuario puede descartarlo (o reintentarlo) desde ahí. */
function persistDeadLetter() { return metaPut('deadLetter', deadLetter); }
function quarantineEntry(entry, err) {
  deadLetter.push({ entry: entry, error: String((err && (err.code || err.message)) || err || 'Error al sincronizar'), quarantinedAt: Date.now() });
  if (deadLetter.length > 50) deadLetter.splice(0, deadLetter.length - 50);
  persistDeadLetter();
  updateSyncUI();
}
function discardDeadLetter(i) {
  if (i < 0 || i >= deadLetter.length) return;
  deadLetter.splice(i, 1);
  persistDeadLetter();
  updateSyncUI();
  render();
}
function retryDeadLetter(i) {
  if (i < 0 || i >= deadLetter.length) return;
  var item = deadLetter.splice(i, 1)[0];
  persistDeadLetter();
  var entry = item.entry || {};
  entry.attempts = 0;
  enqueueOp(entry).then(function () { flushOutbox(); });
  updateSyncUI();
}
function entryTouchesMembers(entry) {
  if (!entry) return null;
  var paths = [];
  if (entry.path) paths.push(entry.path);
  if (entry.updates) paths = paths.concat(Object.keys(entry.updates));
  for (var i = 0; i < paths.length; i++) {
    var m = String(paths[i]).match(/^wallets\/([^\/]+)\/members(?:\/|$)/);
    if (m) return m[1];
  }
  return null;
}
function markMemberPending(entry) {
  var wid = entryTouchesMembers(entry);
  if (wid) memberPendingWallets[wid] = true;
}
function enqueueOp(entry) {
  if (entry) markMemberPending(entry);
  /* v32 (G2): tope de tamaño del outbox. Si la cola está llena, el ítem
     más viejo pasa a cuarentena (no se pierde sin rastro) antes de
     encolar el nuevo. */
  var doPut = function () {
    return idbPut('outbox', entry).then(function () {
      outboxCount++;
      updateSyncUI();
    }).catch(function (e) {
      console.warn('No se pudo encolar (se guarda solo en memoria):', e);
      if (memOutbox.length >= MAX_OUTBOX_ITEMS) {
        var dropped = memOutbox.shift();
        quarantineEntry(dropped, new Error('Cola llena: se descartó el cambio más viejo'));
        outboxCount = Math.max(0, outboxCount - 1);
      }
      memOutbox.push(entry);
      outboxCount++;
      updateSyncUI();
    });
  };
  if (outboxCount >= MAX_OUTBOX_ITEMS) {
    return idbAllKeys('outbox').then(function (keys) {
      keys.sort(function (a, b) { return a - b; });
      if (!keys.length) return doPut();
      return idbGet('outbox', keys[0]).then(function (old) {
        return idbDelete('outbox', keys[0]).then(function () {
          outboxCount = Math.max(0, outboxCount - 1);
          if (old) quarantineEntry(old, new Error('Cola llena: se descartó el cambio más viejo'));
          return doPut();
        });
      });
    }).catch(function () { return doPut(); });
  }
  return doPut();
}
function dbSet(path, value) {
  var now = Date.now();
  var affected = new Set();
  var wire = value;
  var remoteWire = value;
  var info = collKeyForPath(splitPath(path));
  if (info && info.id && !info.field && value && typeof value === 'object') {
    wire = { ...value, updatedAt: now };
    remoteWire = { ...value, updatedAt: serverTimestampOrNow() }; /* v32 (G4): el servidor sella lo que se sube */
  } else if (info && !info.id && info.kind === 'map' && value && typeof value === 'object') {
    wire = {};
    remoteWire = {};
    Object.keys(value).forEach(function (k) {
      wire[k] = (value[k] && typeof value[k] === 'object') ? { ...value[k], updatedAt: value[k].updatedAt || now } : value[k];
      remoteWire[k] = (value[k] && typeof value[k] === 'object') ? { ...value[k], updatedAt: value[k].updatedAt || serverTimestampOrNow() } : value[k];
    });
  } else if (info && info.kind === 'profile' && value && typeof value === 'object') {
    wire = { ...value, updatedAt: now };
    remoteWire = { ...value, updatedAt: serverTimestampOrNow() }; /* v32 (G4) */
  }
  applyLocalChange(path, 'set', wire, affected, true);
  render();
  return persistAffected(affected)
    .then(function () { return enqueueOp({ op: 'set', path: path, value: remoteWire, ts: now }); })
    .then(function () { flushOutbox(); });
}
function dbUpdate(pathOrUpdates, value) {
  var now = Date.now();
  var affected = new Set();
  var entry;
  if (typeof pathOrUpdates === 'string') {
    var path = pathOrUpdates;
    var info = collKeyForPath(splitPath(path));
    var wire = value;
    var remoteWire = value;
    if (info && info.id && !info.field && value && typeof value === 'object') {
      wire = { ...value, updatedAt: now };
      remoteWire = { ...value, updatedAt: serverTimestampOrNow() }; /* v32 (G4) */
    } else if (info && info.kind === 'profile' && value && typeof value === 'object') {
      wire = { ...value, updatedAt: now };
      remoteWire = { ...value, updatedAt: serverTimestampOrNow() }; /* v32 (G4) */
    } else if (info && info.field) {
      /* Actualización de un solo campo: se sube como update() de varias
         rutas para poder sellar también el updatedAt del registro. */
      var ups = {};
      ups[path] = value;
      ups[path.split('/').slice(0, -1).join('/') + '/updatedAt'] = serverTimestampOrNow(); /* v32 (G4) */
      applyLocalChange(path, 'update', value, affected, false);
      render();
      return persistAffected(affected)
        .then(function () { return enqueueOp({ op: 'update', updates: ups, ts: now }); })
        .then(function () { flushOutbox(); });
    }
    applyLocalChange(path, 'update', wire, affected, false);
    entry = { op: 'update', path: path, value: remoteWire, ts: now };
  } else {
    var updates = augmentWire(pathOrUpdates, now);
    Object.keys(pathOrUpdates).forEach(function (p) {
      var v = pathOrUpdates[p];
      applyLocalChange(p, v === null ? 'remove' : 'update', v, affected, false);
    });
    entry = { op: 'update', updates: updates, ts: now };
  }
  render();
  return persistAffected(affected)
    .then(function () { return enqueueOp(entry); })
    .then(function () { flushOutbox(); });
}
function dbRemove(path) {
  var affected = new Set();
  applyLocalChange(path, 'remove', null, affected, true);
  render();
  return persistAffected(affected)
    .then(function () { return enqueueOp({ op: 'remove', path: path, ts: Date.now() }); })
    .then(function () { flushOutbox(); });
}
function sendOp(entry) {
  if (!fbDb || !db) return Promise.reject(new Error('Firebase no listo'));
  if (entry.op === 'set') return fbDb.set(fbDb.ref(db, entry.path), entry.value);
  if (entry.op === 'remove') return fbDb.remove(fbDb.ref(db, entry.path));
  if (entry.op === 'update') {
    if (entry.updates) return fbDb.update(fbDb.ref(db), entry.updates);
    return fbDb.update(fbDb.ref(db, entry.path), entry.value);
  }
  return Promise.resolve();
}
/* ---------- v32 (G3): borrados remotos antes de vaciar la cola ----------
   Antes de enviar nada, se descargan los `deleted/` de la cartera personal
   y de las conjuntas y se aplican a las lápidas locales. Así un `set` en
   cola de un registro que otro dispositivo ya borró se detecta y se
   descarta en vez de resucitarlo. Si la descarga falla se sigue con las
   lápidas locales que ya haya (mejor enviar con ese filtro que bloquear
   toda la cola), y el fallo queda en consola. */
function applyRemoteDeleted(base, deletedMap) {
  if (!deletedMap || typeof deletedMap !== 'object') return;
  var isPersonal = currentUser && base === 'users/' + currentUser.uid;
  var txMap = null;
  if (isPersonal) txMap = transactions;
  else {
    var m = base.match(/^wallets\/([^\/]+)$/);
    if (m && walletData[m[1]]) txMap = walletData[m[1]].transactions || {};
  }
  if (!txMap) return;
  var changed = false;
  Object.keys(deletedMap).forEach(function (txId) {
    var delAt = +deletedMap[txId] || Date.now();
    var key = base + '/transactions|' + txId;
    if (!tombstones[key] || tombstones[key] < delAt) { tombstones[key] = delAt; changed = true; }
    var rec = txMap[txId];
    if (rec && recordUpdatedAt(rec) <= delAt) {
      delete txMap[txId];
      delete receiptCache[base + '/receipts/' + txId];
      changed = true;
    }
  });
  if (changed) {
    metaPut('tombstones', tombstones);
    if (isPersonal) persistColl(base + '/transactions');
    else persistColl(base);
  }
}
function refreshDeletedTombstones() {
  if (!fbDb || !db || !currentUser) return Promise.resolve();
  var bases = ['users/' + currentUser.uid].concat(Object.keys(myWallets || {}).map(function (wid) { return 'wallets/' + wid; }));
  var jobs = bases.map(function (base) {
    return fbDb.get(fbDb.ref(db, base + '/deleted')).then(function (snap) {
      applyRemoteDeleted(base, snap.val() || {});
    });
  });
  return Promise.all(jobs);
}
/* ¿Este ítem en cola re-crearía un registro ya borrado? Se mira cada
   ruta de registro que toca (set de un registro, update multirruta por
   registro o por campo) contra las lápidas locales. Un `remove` nunca
   resucita: refuerza el borrado y se deja pasar. */
function entryRecordTargets(entry) {
  var out = [];
  var pushPath = function (path, val) {
    /* v32 (integración G3+G5): un valor null es un BORRADO, nunca una
       resurrección. Sin este salto, el archivo anual —que anula sus
       movimientos con transactions/<id>=null en un update multirruta—
       era descartado entero por la guarda de tombstones (con su ajuste
       de initialBalance incluido) y los saldos quedaban descuadrados. */
    if (val === null || val === undefined) return;
    var parts = String(path).split('/').filter(function (x) { return x !== ''; });
    var ti = parts.indexOf('transactions');
    if (ti < 0 || !parts[ti + 1]) return;
    var coll = parts.slice(0, ti + 1).join('/');
    var upd = 0;
    if (val && typeof val === 'object' && typeof val.updatedAt === 'number') upd = val.updatedAt;
    out.push({ coll: coll, id: parts[ti + 1], updatedAt: upd, ts: entry.ts || 0 });
  };
  if (entry.op === 'set' && entry.path) pushPath(entry.path, entry.value);
  else if (entry.op === 'update') {
    if (entry.updates) Object.keys(entry.updates).forEach(function (p) { pushPath(p, entry.updates[p]); });
    else if (entry.path) pushPath(entry.path, entry.value);
  }
  return out;
}
function entryWouldResurrect(entry) {
  if (!entry || entry.op === 'remove') return false;
  return entryRecordTargets(entry).some(function (t) {
    var tomb = tombstones[tombKey(t.coll, t.id)] || 0;
    if (!tomb) return false;
    var recTs = t.updatedAt || t.ts || 0;
    return tomb >= recTs;
  });
}
function isPermanentSyncError(err) {
  if (!err) return false;
  var code = String(err.code || '');
  var msg = String(err.message || err);
  return code === 'PERMISSION_DENIED' || /permission_denied/i.test(code) || /permission_denied/i.test(msg);
}
/* Vacía la cola en orden. v32 (G2): un envío fallido YA NO bloquea la
   cola. Error permanente -> cuarentena inmediata; error transitorio ->
   reintento hasta MAX_OUTBOX_ATTEMPTS (el ítem vuelve al final de la
   cola) y luego cuarentena. v32 (G3): antes de enviar se refrescan las
   lápidas de borrados y se descartan los ítems que resucitarían un
   registro borrado. La píldora refleja el estado real (ver updateSyncUI). */
function flushOutbox() {
  if (!fbReady || !db || !navigator.onLine) return Promise.resolve();
  if (flushing) { flushAgain = true; return Promise.resolve(); }
  flushing = true; syncing = true; flushAgain = false; updateSyncUI();
  var droppedResurrections = 0;
  var sendOne = function (entry) { return sendOp(entry); };
  var chain = refreshDeletedTombstones().catch(function (e) {
    console.warn('No se pudieron leer los borrados antes de vaciar la cola:', e && (e.message || e));
  }).then(function () {
    return idbAllKeys('outbox');
  }).then(function (keys) {
    keys.sort(function (a, b) { return a - b; });
    var seq = Promise.resolve();
    keys.forEach(function (key) {
      seq = seq.then(function () {
        return idbGet('outbox', key).then(function (entry) {
          if (!entry) return idbDelete('outbox', key);
          if (entryWouldResurrect(entry)) {
            droppedResurrections++;
            return idbDelete('outbox', key).then(function () {
              outboxCount = Math.max(0, outboxCount - 1);
              updateSyncUI();
            });
          }
          return sendOne(entry).then(function () {
            return idbDelete('outbox', key).then(function () {
              outboxCount = Math.max(0, outboxCount - 1);
              updateSyncUI();
            });
          }).catch(function (err) {
            entry.attempts = (entry.attempts || 0) + 1;
            if (isPermanentSyncError(err) || entry.attempts >= MAX_OUTBOX_ATTEMPTS) {
              return idbDelete('outbox', key).then(function () {
                outboxCount = Math.max(0, outboxCount - 1);
                quarantineEntry(entry, err);
                updateSyncUI();
              });
            }
            /* Transitorio: el ítem vuelve al final de la cola para
               reintentarlo luego, sin bloquear los siguientes. */
            return idbDelete('outbox', key).then(function () {
              return idbPut('outbox', entry);
            });
          });
        });
      });
    });
    return seq;
  }).then(function () {
    var seq = Promise.resolve();
    memOutbox.slice().forEach(function (entry) {
      seq = seq.then(function () {
        if (entryWouldResurrect(entry)) {
          droppedResurrections++;
          var i0 = memOutbox.indexOf(entry);
          if (i0 >= 0) memOutbox.splice(i0, 1);
          outboxCount = Math.max(0, outboxCount - 1);
          updateSyncUI();
          return;
        }
        return sendOne(entry).then(function () {
          var i = memOutbox.indexOf(entry);
          if (i >= 0) memOutbox.splice(i, 1);
          outboxCount = Math.max(0, outboxCount - 1);
          updateSyncUI();
        }).catch(function (err) {
          entry.attempts = (entry.attempts || 0) + 1;
          if (isPermanentSyncError(err) || entry.attempts >= MAX_OUTBOX_ATTEMPTS) {
            var j = memOutbox.indexOf(entry);
            if (j >= 0) memOutbox.splice(j, 1);
            outboxCount = Math.max(0, outboxCount - 1);
            quarantineEntry(entry, err);
          } else {
            /* Transitorio en memoria: pasa al final de la cola. */
            var k = memOutbox.indexOf(entry);
            if (k >= 0) { memOutbox.splice(k, 1); memOutbox.push(entry); }
          }
          updateSyncUI();
        });
      });
    });
    return seq;
  });
  return chain.then(function () {
    flushing = false; syncing = false;
    lastSyncAt = Date.now();
    metaPut('lastSyncAt', lastSyncAt);
    pruneTombstones(); /* v32 (C7) */
    if (outboxCount === 0) memberPendingWallets = {}; /* v32 (M10): sin pendientes, el remoto manda en miembros */
    updateSyncUI();
    if (droppedResurrections > 0) {
      showToast('Se descartó ' + droppedResurrections + (droppedResurrections === 1 ? ' cambio' : ' cambios') + ' de un gasto ya borrado en otro dispositivo.', 'warn');
    } else if (deadLetter.length > 0) {
      showToast(deadLetter.length + (deadLetter.length === 1 ? ' cambio no se pudo sincronizar' : ' cambios no se pudieron sincronizar') + '. Toca la píldora para verlos.', 'warn');
    }
    if (flushAgain) {
      flushAgain = false;
      return flushOutbox();
    }
  }).catch(function (e) {
    flushing = false; syncing = false; flushAgain = false;
    console.warn('La cola quedó pendiente (se reintenta sola):', e && (e.message || e));
    updateSyncUI();
  });
}
/* ---------- Fusión con los snapshots remotos ---------- */
function mergeCollection(recColl, localMap, remoteMap) {
  var out = {};
  var remote = remoteMap || {};
  var local = localMap || {};
  Object.keys(remote).forEach(function (id) {
    var r = remote[id];
    if (r === null || typeof r !== 'object') { out[id] = r; return; } /* valores simples (myWallets): unión */
    var tomb = tombstones[tombKey(recColl, id)] || 0;
    if (tomb && tomb >= recordUpdatedAt(r)) return; /* borrado local más reciente: no resucita */
    var l = local[id];
    if (l !== undefined && typeof l === 'object' && recordUpdatedAt(l) > recordUpdatedAt(r)) { out[id] = l; return; }
    out[id] = r;
  });
  Object.keys(local).forEach(function (id) {
    if (remote[id] !== undefined) return;
    var l = local[id];
    if (l === null || typeof l !== 'object') {
      /* v16: solo conservar primitivos locales (ej. myWallets) si hay cambios sin sincronizar */
      if (outboxCount > 0) out[id] = l;
      return;
    }
    if (recordUpdatedAt(l) > lastSyncAt) { out[id] = l; return; } /* aún no sincronizado: se conserva */
    /* Falta en remoto y no es más reciente que la última sincronización:
       se considera borrado remoto y se quita localmente. */
  });
  return out;
}
function mergeProfile(remote) {
  var base = { name: '', email: '', currency: 'MXN', createdAt: 0 };
  var lAt = recordUpdatedAt(profile);
  var rAt = recordUpdatedAt(remote);
  if (rAt >= lAt) return { ...base, ...remote };
  return { ...base, ...profile };
}
function mergeWallet(wid, remote) {
  var local = walletData[wid] || { name: '', accounts: {}, transactions: {}, budgets: {}, categories: {}, recurring: {} };
  /* v32 (M10): los miembros solo se unen cuando hay una operación de
     MIEMBROS pendiente en esa cartera; con cualquier otra operación
     pendiente el remoto manda (antes, cualquier pendiente hacía que un
     miembro eliminado siguiera apareciendo). */
  var members = memberPendingWallets[wid]
    ? { ...(local.members || {}), ...(remote.members || {}) }
    : { ...(remote.members || {}) };
  var merged = {
    name: remote.name || local.name || 'Cartera conjunta',
    ownerUid: remote.ownerUid || local.ownerUid,
    members: members,
    accounts: mergeCollection('wallets/' + wid + '/accounts', local.accounts, remote.accounts),
    transactions: mergeCollection('wallets/' + wid + '/transactions', local.transactions, remote.transactions),
    budgets: mergeCollection('wallets/' + wid + '/budgets', local.budgets, remote.budgets),
    categories: mergeCollection('wallets/' + wid + '/categories', local.categories, remote.categories),
    recurring: mergeCollection('wallets/' + wid + '/recurring', local.recurring, remote.recurring),
    favorites: mergeCollection('wallets/' + wid + '/favorites', local.favorites, remote.favorites)
  };
  if (remote.createdAt) merged.createdAt = remote.createdAt;
  else if (local.createdAt) merged.createdAt = local.createdAt;
  return merged;
}
/* ---------- Indicador de sincronización ---------- */
function updateSyncUI() {
  var el = $('syncPill');
  if (!el) return;
  var n = outboxCount;
  var d = deadLetter.length;
  /* v32 (G2): la píldora refleja el estado real. Si hay ítems en
     cuarentena, eso manda sobre "Sincronizado": el usuario debe ver que
     algo no se envió y poder tocar la píldora para verlo/descartarlo. */
  if (d > 0) {
    el.textContent = '⚠ ' + d + (d === 1 ? ' sin sincronizar' : ' sin sincronizar') + (n > 0 ? ' · ' + n + ' pendientes' : '');
    el.className = 'syncpill deadletter';
    el.title = 'Toca para ver los cambios que no se pudieron sincronizar';
  } else if (syncing) {
    el.textContent = 'Sincronizando…';
    el.className = 'syncpill syncing';
  } else if (!navigator.onLine) {
    el.textContent = n > 0 ? 'Sin conexión · ' + n + (n === 1 ? ' pendiente' : ' pendientes') : 'Sin conexión';
    el.className = 'syncpill pending';
  } else if (n > 0) {
    el.textContent = n + (n === 1 ? ' cambio pendiente' : ' cambios pendientes');
    el.className = 'syncpill pending';
  } else {
    el.textContent = 'Sincronizado';
    el.className = 'syncpill';
  }
}
/* v32 (G2): vista de la cuarentena con el selector propio. Tocar un ítem
   lo descarta (el cambio local ya está guardado en el teléfono; solo se
   deja de intentar subirlo). "Reintentar" devuelve todos a la cola. */
function describeDeadLetter(item) {
  var e = (item && item.entry) || {};
  var where = e.path || (e.updates ? Object.keys(e.updates)[0] : '') || '';
  var what = e.op === 'remove' ? 'Borrar' : e.op === 'set' ? 'Crear' : 'Actualizar';
  return what + ' · ' + where;
}
function showDeadLetter() {
  if (!deadLetter.length) { forceFullSync(); return; }
  var opts = deadLetter.map(function (item, i) {
    return { value: 'drop:' + i, icon: '🗑', label: 'Descartar: ' + describeDeadLetter(item), sub: (item.error || '') + ' · ' + new Date(item.quarantinedAt || Date.now()).toLocaleString('es-MX') };
  });
  opts.push({ value: 'retry-all', icon: '↻', label: 'Reintentar todos', sub: 'Vuelve a ponerlos en la cola de sincronización' });
  opts.push({ value: 'drop-all', icon: '🗑', label: 'Descartar todos', sub: 'Se dejan de intentar subir' });
  openPicker({
    title: 'Cambios sin sincronizar (' + deadLetter.length + ')',
    options: opts,
    onPick: function (v) {
      if (v === 'retry-all') {
        var items = deadLetter.splice(0, deadLetter.length);
        persistDeadLetter();
        items.forEach(function (it) { var en = it.entry || {}; en.attempts = 0; enqueueOp(en); });
        updateSyncUI();
        flushOutbox();
      } else if (v === 'drop-all') {
        deadLetter.splice(0, deadLetter.length);
        persistDeadLetter();
        updateSyncUI();
        render();
      } else if (String(v).indexOf('drop:') === 0) {
        discardDeadLetter(+String(v).slice(5));
        if (deadLetter.length) showDeadLetter();
      }
    }
  });
}
function onReconnect() {
  if (!currentUser) return;
  updateSyncUI();
  if (!fbReady) { initFirebase(); return; }
  if (!listenersOn) attachListeners();
  flushOutbox();
}
/* Sin internet y sin SDK cargado (o con la autenticación atascada), entrar
   con la última sesión conocida y los datos locales. El login nuevo sin
   internet no es posible: Firebase Auth necesita red la primera vez. */
async function enterOfflineMode() {
  try {
    await openLocalDB();
    var lastUid = await metaGet('lastUid');
    if (!lastUid) return false;
    var lastEmail = await metaGet('lastEmail');
    currentUser = { uid: lastUid, email: lastEmail || '' };
    $('userChip').textContent = lastEmail || '';
    await loadLocalState();
    setLoggedIn(true);
    if (!recurringDone) { recurringDone = true; generateRecurring(); }
    updateSyncUI();
    return true;
  } catch (e) { return false; }
}

/* ---------- Datos: rutas y listeners ---------- */
function basePath() {
  return currentWalletId === 'personal' ? 'users/' + currentUser.uid : 'wallets/' + currentWalletId;
}
function curAccounts() {
  return currentWalletId === 'personal' ? accounts : ((walletData[currentWalletId] || {}).accounts || {});
}
function curTransactions() {
  return currentWalletId === 'personal' ? transactions : ((walletData[currentWalletId] || {}).transactions || {});
}
function curBudgets() { return currentWalletId === 'personal' ? budgets : ((walletData[currentWalletId] || {}).budgets || {}); }
function curCategories() { return currentWalletId === 'personal' ? categories : ((walletData[currentWalletId] || {}).categories || {}); }
function curRecurring() { return currentWalletId === 'personal' ? recurring : ((walletData[currentWalletId] || {}).recurring || {}); }
function curFavorites() { return currentWalletId === 'personal' ? favorites : ((walletData[currentWalletId] || {}).favorites || {}); }
function accountName(id) {
  var a = curAccounts()[id];
  return a ? a.name : 'Sin cuenta';
}
function accountTypeLabel(t) {
  return { cash: 'Efectivo', bank: 'Banco', credit: 'Tarjeta de crédito', savings: 'Ahorro', investment: 'Inversión', loan: 'Préstamos', emoney: 'Pago electrónico', other: 'Otra' }[t] || 'Otra';
}
/* Campos nuevos de cuenta (dic 2026): las cuentas viejas sin ellos se tratan como true/true/''. */
function accIncluded(a) { return !a || a.includeInTotal !== false; }
function accVisible(a) { return !a || a.visible !== false; }
function accDescription(a) { return (a && a.description) || ''; }
var ACCOUNT_ICONS = { cash: '💵', bank: '🏦', credit: '💳', savings: '🐷', investment: '📈', loan: '🤝', emoney: '📱', other: '📁' };
function accountTypeIcon(t) { return ACCOUNT_ICONS[t] || '📁'; }
/* Icono por categoría (ronda dic 2026 v7): se usa en el selector propio de
   categorías. Las que no están en la lista usan la etiqueta genérica. */
var CATEGORY_ICONS = {
  comida: '🍽️', transporte: '🚗', casa: '🏠', gim: '🏋️', gimnasio: '🏋️',
  ropa: '👕', vestimenta: '👕', entretenimiento: '🎬', salud: '💚',
  servicios: '🧾', familia: '👨‍👩‍👧', educacion: '🎓', hospedaje: '🏨',
  belleza: '💄', plataformas: '📺', perdidos: '❓', inversiones: '📈',
  morritas: '💕', despensa: '🛒', supermercado: '🛒', otro: '🏷️',
  general: '🏷️', transferencia: '↔️', 'modificar saldo': '✏️'
};
function categoryIcon(name) { return CATEGORY_ICONS[normText(name || '')] || '🏷️'; }
/* Texto sin acentos y en minúsculas, para la búsqueda rápida. */
function normText(s) {
  return String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
function balances() {
  var out = {};
  var accs = curAccounts();
  Object.keys(accs).forEach(function (id) { out[id] = Math.round(((+(accs[id] && accs[id].initialBalance)) || 0) * 100) / 100; });
  Object.values(curTransactions()).forEach(function (tx) {
    /* v32 (C2): redondeo a centavos en cada acumulación; sin esto la suma
       de floats binarios arrastra errores de céntimos. */
    if (tx.accountId && out[tx.accountId] !== undefined) out[tx.accountId] = Math.round((out[tx.accountId] + signed(tx)) * 100) / 100;
  });
  return out;
}
/* v17: optimización de tráfico Firebase RTDB:
   - transactions usa sincronización delta (orderByChild('updatedAt') + startAt) cuando ya hay caché local fresca (<24h),
     evitando descargar todo el historial en cada recarga.
   - carteras compartidas se cargan bajo demanda: solo se suscribe en vivo la cartera activa, y el resto consulta
     solo nombre/ownerUid ligero si no está en caché. */
function attachPersonalTxDelta(base) {
  if (txDeltaUnsub) { try { txDeltaUnsub(); } catch (e) { /* noop */ } txDeltaUnsub = null; }
  if (!fbDb || !db) return;
  var txRef = fbDb.ref(db, base + '/transactions');
  if (fbDb.query && fbDb.orderByChild && fbDb.startAt && fbDb.onChildAdded && fbDb.onChildChanged) {
    var since = Math.max(0, (lastSyncAt || lastFullSyncAt || Date.now()) - 120000);
    var q = fbDb.query(txRef, fbDb.orderByChild('updatedAt'), fbDb.startAt(since));
    var deltaFlushTimer = null;
    var flushDelta = function () {
      deltaFlushTimer = null;
      persistColl(base + '/transactions');
      render();
    };
    var applyDelta = function (snap) {
      var id = snap.key, r = snap.val();
      if (!id || !r || typeof r !== 'object') return;
      var tomb = tombstones[tombKey(base + '/transactions', id)] || 0;
      if (tomb && tomb >= recordUpdatedAt(r)) return;
      var l = transactions[id];
      if (l && recordUpdatedAt(l) > recordUpdatedAt(r)) return;
      transactions[id] = r;
      if (!deltaFlushTimer) deltaFlushTimer = setTimeout(flushDelta, 80);
    };
    var unsub1 = fbDb.onChildAdded(q, applyDelta);
    var unsub2 = fbDb.onChildChanged(q, applyDelta);
    txDeltaUnsub = function () {
      if (typeof unsub1 === 'function') unsub1();
      if (typeof unsub2 === 'function') unsub2();
    };
  } else {
    var unsub = fbDb.onValue(txRef, function (s) {
      transactions = mergeCollection(base + '/transactions', transactions, s.val() || {});
      dataLoaded.transactions = true;
      persistColl(base + '/transactions');
      ensureCategoriesSeeded();
      render();
      if (dataLoaded.recurring) generateRecurring('personal');
    });
    txDeltaUnsub = typeof unsub === 'function' ? unsub : null;
  }
}
async function syncPersonalTransactionsFull(base) {
  if (!fbDb || !db || !navigator.onLine) return;
  try {
    var snap = await fbDb.get(fbDb.ref(db, base + '/transactions'));
    transactions = mergeCollection(base + '/transactions', transactions, snap.val() || {});
    dataLoaded.transactions = true;
    lastFullSyncAt = Date.now();
    metaPut('lastFullSyncAt', lastFullSyncAt);
    persistColl(base + '/transactions');
    ensureCategoriesSeeded();
    render();
    if (dataLoaded.recurring) generateRecurring('personal');
  } catch (e) {
    console.warn('Error en sincronización completa de movimientos:', e);
  }
}
var toastTimer = null;
function showToast(msg, level) {
  var el = $('toastBanner');
  if (!el) return;
  el.textContent = msg;
  el.className = 'toast-banner' + (level ? ' ' + level : '');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { el.classList.add('hidden'); toastTimer = null; }, 4200);
}
function attachPersonalDeletedDelta(base) {
  if (typeof deletedDeltaUnsub === 'function') { try { deletedDeltaUnsub(); } catch (e) { /* noop */ } deletedDeltaUnsub = null; }
  if (!fbDb || !db || !fbDb.query || !fbDb.orderByValue || !fbDb.startAt || !fbDb.onChildAdded) return;
  var since = Math.max(0, (lastSyncAt || lastFullSyncAt || Date.now()) - 60000);
  var q = fbDb.query(fbDb.ref(db, base + '/deleted'), fbDb.orderByValue(), fbDb.startAt(since));
  var applyDel = function (snap) {
    var txId = snap.key;
    var delAt = +snap.val() || Date.now();
    if (!txId || !transactions[txId]) return;
    if (recordUpdatedAt(transactions[txId]) > delAt) return;
    delete transactions[txId];
    delete receiptCache[base + '/receipts/' + txId];
    tombstones[base + '/transactions|' + txId] = delAt;
    metaPut('tombstones', tombstones);
    persistColl(base + '/transactions');
    render();
  };
  var u1 = fbDb.onChildAdded(q, applyDel);
  var u2 = fbDb.onChildChanged ? fbDb.onChildChanged(q, applyDel) : null;
  deletedDeltaUnsub = function () {
    if (typeof u1 === 'function') u1();
    if (typeof u2 === 'function') u2();
  };
}
async function syncStaticCatalogs(base) {
  if (!fbDb || !db || !navigator.onLine) return;
  try {
    var snaps = await Promise.all([
      fbDb.get(fbDb.ref(db, base + '/profile')),
      fbDb.get(fbDb.ref(db, base + '/budgets')),
      fbDb.get(fbDb.ref(db, base + '/categories')),
      fbDb.get(fbDb.ref(db, base + '/recurring')),
      fbDb.get(fbDb.ref(db, base + '/favorites'))
    ]);
    var dProf = snaps[0].val();
    if (dProf) { profile = mergeProfile(dProf); persistColl(base + '/profile'); }
    budgets = mergeCollection(base + '/budgets', budgets, snaps[1].val() || {});
    persistColl(base + '/budgets');
    categories = mergeCollection(base + '/categories', categories, snaps[2].val() || {});
    dataLoaded.categories = true;
    ensureCategoriesSeeded();
    persistColl(base + '/categories');
    recurring = mergeCollection(base + '/recurring', recurring, snaps[3].val() || {});
    dataLoaded.recurring = true;
    persistColl(base + '/recurring');
    favorites = mergeCollection(base + '/favorites', favorites, snaps[4].val() || {});
    persistColl(base + '/favorites');
    if (dataLoaded.transactions) generateRecurring('personal');
    render();
  } catch (e) {
    console.warn('Error al sincronizar catálogos:', e);
  }
}
/* v32 (M3): los catálogos personales ya no son solo get() al entrar.
   Listeners en vivo (onValue) para budgets, categories, recurring,
   favorites y profile, con el mismo debounce de 80 ms que los
   movimientos: si la otra persona (o este usuario en otro dispositivo)
   cambia un presupuesto, se ve sin reiniciar. syncStaticCatalogs se
   conserva para la primera carga y para forceFullSync. */
var personalCatalogUnsubs = [];
function detachPersonalCatalogListeners() {
  personalCatalogUnsubs.forEach(function (u) { try { if (typeof u === 'function') u(); } catch (e) { /* noop */ } });
  personalCatalogUnsubs.length = 0;
}
function attachPersonalCatalogListeners(base) {
  detachPersonalCatalogListeners();
  if (!fbDb || !db || !fbDb.onValue) return;
  var flushTimer = null;
  var schedule = function () {
    if (flushTimer) return;
    flushTimer = setTimeout(function () {
      flushTimer = null;
      render();
      if (dataLoaded.transactions && dataLoaded.recurring) generateRecurring('personal');
    }, 80);
  };
  var listen = function (sub, apply) {
    var u = fbDb.onValue(fbDb.ref(db, base + '/' + sub), function (s) {
      apply(s.val());
      persistColl(base + '/' + sub);
      schedule();
    }, function (e) { console.warn('Sin acceso al catálogo ' + sub + ':', e && (e.message || e.code || e)); });
    if (typeof u === 'function') personalCatalogUnsubs.push(u);
  };
  listen('profile', function (v) { if (v) profile = mergeProfile(v); });
  listen('budgets', function (v) { budgets = mergeCollection(base + '/budgets', budgets, v || {}); });
  listen('categories', function (v) {
    categories = mergeCollection(base + '/categories', categories, v || {});
    dataLoaded.categories = true;
    ensureCategoriesSeeded();
  });
  listen('recurring', function (v) {
    recurring = mergeCollection(base + '/recurring', recurring, v || {});
    dataLoaded.recurring = true;
  });
  listen('favorites', function (v) { favorites = mergeCollection(base + '/favorites', favorites, v || {}); });
}
async function loadReceiptPhoto(txId) {
  var key = basePath() + '/receipts/' + txId;
  if (receiptCache[key]) return receiptCache[key];
  if (!fbReady || !fbDb || !db || !navigator.onLine) return null;
  try {
    var snap = await fbDb.get(fbDb.ref(db, key));
    var val = snap.val();
    var url = typeof val === 'string' ? val : (val && val.dataUrl) || null;
    if (url) receiptCache[key] = url;
    return url;
  } catch (e) { return null; }
}
async function forceFullSync() {
  if (!currentUser || !fbReady || !navigator.onLine) { updateSyncUI(); return; }
  syncing = true; updateSyncUI();
  try {
    await flushOutbox();
    var base = 'users/' + currentUser.uid;
    await Promise.all([
      syncStaticCatalogs(base),
      syncPersonalTransactionsFull(base)
    ]);
    attachPersonalTxDelta(base);
    attachPersonalDeletedDelta(base);
    if (currentWalletId !== 'personal') {
      detachWalletListener(currentWalletId);
      attachWalletListener(currentWalletId, true);
    }
    showToast('Todo sincronizado con Firebase', 'ok');
  } finally {
    syncing = false; updateSyncUI();
  }
}
function fetchWalletMetaLite(wid) {
  if (!fbDb || !db || !navigator.onLine) return;
  if (walletData[wid] && walletData[wid].name && walletData[wid].ownerUid) return;
  Promise.all([
    fbDb.get(fbDb.ref(db, 'wallets/' + wid + '/name')),
    fbDb.get(fbDb.ref(db, 'wallets/' + wid + '/ownerUid'))
  ]).then(function (snaps) {
    var name = snaps[0].val();
    var ownerUid = snaps[1].val();
    if (!name && !ownerUid) return;
    walletData[wid] = walletData[wid] || { name: '', accounts: {}, transactions: {}, budgets: {}, categories: {}, recurring: {} };
    if (name) walletData[wid].name = name;
    if (ownerUid) walletData[wid].ownerUid = ownerUid;
    persistColl('wallets/' + wid);
    renderWalletSelect();
    if (currentTab === 'more' && moreView === 'wallets') render();
  }).catch(function () { /* noop */ });
}
function detachWalletListener(wid) {
  if (!wid) return;
  if (typeof walletListeners[wid] === 'function') {
    try { walletListeners[wid](); } catch (e) { /* noop */ }
  }
  delete walletListeners[wid];
  if (activeWalletListenerId === wid) activeWalletListenerId = null;
}
function syncActiveWalletListener() {
  if (activeWalletListenerId && activeWalletListenerId !== currentWalletId) {
    detachWalletListener(activeWalletListenerId);
  }
  if (currentWalletId !== 'personal' && myWallets[currentWalletId]) {
    attachWalletListener(currentWalletId);
  }
}
function attachListeners() {
  if (listenersOn || !currentUser) return;
  listenersOn = true;
  var base = 'users/' + currentUser.uid;
  /* v19: lectura única (get) para catálogos que casi no cambian (profile, budgets, categories, recurring, favorites) */
  syncStaticCatalogs(base);
  /* v32 (M3): además, listeners en vivo para esos mismos catálogos. */
  attachPersonalCatalogListeners(base);
  fbDb.onValue(fbDb.ref(db, base + '/accounts'), function (s) { accounts = mergeCollection(base + '/accounts', accounts, s.val() || {}); dataLoaded.accounts = true; persistColl(base + '/accounts'); render(); });
  /* v19: caché local fresca (<15 días) usa solo delta de altas/ediciones + delta de borrados */
  var hasFreshCache = Object.keys(transactions).length > 0 && lastFullSyncAt > 0 && (Date.now() - lastFullSyncAt) < FULL_SYNC_TTL_MS;
  if (hasFreshCache) {
    dataLoaded.transactions = true;
    attachPersonalTxDelta(base);
    attachPersonalDeletedDelta(base);
  } else {
    syncPersonalTransactionsFull(base).then(function () {
      attachPersonalTxDelta(base);
      attachPersonalDeletedDelta(base);
    });
  }
  fbDb.onValue(fbDb.ref(db, base + '/myWallets'), function (s) {
    myWallets = mergeCollection(base + '/myWallets', myWallets, s.val() || {});
    persistColl(base + '/myWallets');
    Object.keys(walletData).forEach(function (wid) {
      if (!myWallets[wid]) {
        detachWalletListener(wid);
        delete walletData[wid];
        if (currentWalletId === wid) currentWalletId = 'personal';
      }
    });
    Object.keys(myWallets).forEach(function (wid) {
      if (wid === currentWalletId) attachWalletListener(wid);
      else fetchWalletMetaLite(wid);
    });
    renderWalletSelect(); render();
  });
}
var walletFullSyncMap = {};

function cleanupRemovedWallet(wid) {
  detachWalletListener(wid);
  delete walletData[wid];
  delete myWallets[wid];
  if (currentWalletId === wid) currentWalletId = 'personal';
  idbDelete('collections', 'wallets/' + wid);
  if (currentUser) persistColl('users/' + currentUser.uid + '/myWallets');
  renderWalletSelect();
  render();
}

function attachWalletListener(wid, forceFull) {
  if (walletListeners[wid]) return;
  if (!fbDb || !db) return;
  activeWalletListenerId = wid;
  var base = 'wallets/' + wid;
  walletData[wid] = walletData[wid] || { name: '', ownerUid: '', members: {}, accounts: {}, transactions: {}, budgets: {}, categories: {}, recurring: {}, favorites: {} };
  var unsubs = [];
  var disposed = false;
  var flushTimer = null;
  var scheduleWalletFlush = function () {
    if (disposed || flushTimer) return;
    flushTimer = setTimeout(function () {
      flushTimer = null;
      if (disposed || !walletData[wid]) return;
      persistColl(base);
      renderWalletSelect();
      render();
    }, 80);
  };
  var handlePermErr = function (err) {
    console.warn('Sin acceso a cartera ' + wid + ':', err && (err.message || err.code || err));
    if (err && (err.code === 'PERMISSION_DENIED' || /permission_denied/i.test(String(err)))) {
      cleanupRemovedWallet(wid);
    }
  };

  /* v31: 1) Catálogos y metadatos por lectura única get() (sin bajar receipts ni transactions_archive) */
  /* v32 (M3): nombre/ownerUid/miembros siguen por get(); budgets,
     categories, recurring y favorites pasan a listeners en vivo
     (onValue) con el debounce de 80 ms de scheduleWalletFlush, igual
     que las cuentas. Así un cambio de la otra persona se ve sin
     reiniciar. */
  Promise.all([
    fbDb.get(fbDb.ref(db, base + '/name')),
    fbDb.get(fbDb.ref(db, base + '/ownerUid')),
    fbDb.get(fbDb.ref(db, base + '/members'))
  ]).then(function (snaps) {
    if (disposed) return;
    var name = snaps[0].val();
    var ownerUid = snaps[1].val();
    if (!name && !ownerUid) {
      cleanupRemovedWallet(wid);
      return;
    }
    var cur = walletData[wid] || {};
    cur.name = name || cur.name || '';
    cur.ownerUid = ownerUid || cur.ownerUid || '';
    cur.members = snaps[2].val() || cur.members || {};
    walletData[wid] = cur;
    persistColl(base);
    ensureCategoriesSeeded();
    generateRecurring(wid);
    renderWalletSelect();
    render();
  }).catch(handlePermErr);
  ['budgets', 'categories', 'recurring', 'favorites'].forEach(function (sub) {
    var uCat = fbDb.onValue(fbDb.ref(db, base + '/' + sub), function (s) {
      if (disposed || !walletData[wid]) return;
      walletData[wid][sub] = mergeCollection(base + '/' + sub, walletData[wid][sub] || {}, s.val() || {});
      if (sub === 'recurring') generateRecurring(wid);
      scheduleWalletFlush();
    }, handlePermErr);
    if (typeof uCat === 'function') unsubs.push(uCat);
  });

  /* v31: 2) Cuentas en vivo (nodo pequeño, necesario para saldos inmediatos) */
  var uAcc = fbDb.onValue(fbDb.ref(db, base + '/accounts'), function (s) {
    if (disposed || !walletData[wid]) return;
    walletData[wid].accounts = mergeCollection(base + '/accounts', walletData[wid].accounts || {}, s.val() || {});
    scheduleWalletFlush();
  }, handlePermErr);
  if (typeof uAcc === 'function') unsubs.push(uAcc);

  /* v31: 3) Movimientos y borrados con sincronización delta (orderByChild('updatedAt') + startAt) */
  var attachTxAndDeletedDelta = function () {
    if (disposed) return;
    var txRef = fbDb.ref(db, base + '/transactions');
    if (fbDb.query && fbDb.orderByChild && fbDb.startAt && fbDb.onChildAdded && fbDb.onChildChanged) {
      var since = Math.max(0, (walletFullSyncMap[wid] || lastSyncAt || Date.now()) - 120000);
      var qTx = fbDb.query(txRef, fbDb.orderByChild('updatedAt'), fbDb.startAt(since));
      var applyWTx = function (snap) {
        if (disposed || !walletData[wid]) return;
        var id = snap.key, r = snap.val();
        if (!id || !r || typeof r !== 'object') return;
        var tomb = tombstones[tombKey(base + '/transactions', id)] || 0;
        if (tomb && tomb >= recordUpdatedAt(r)) return;
        walletData[wid].transactions = walletData[wid].transactions || {};
        var l = walletData[wid].transactions[id];
        if (l && recordUpdatedAt(l) > recordUpdatedAt(r)) return;
        walletData[wid].transactions[id] = r;
        scheduleWalletFlush();
      };
      var u1 = fbDb.onChildAdded(qTx, applyWTx, handlePermErr);
      var u2 = fbDb.onChildChanged(qTx, applyWTx, handlePermErr);
      if (typeof u1 === 'function') unsubs.push(u1);
      if (typeof u2 === 'function') unsubs.push(u2);
    } else {
      var uAll = fbDb.onValue(txRef, function (s) {
        if (disposed || !walletData[wid]) return;
        walletData[wid].transactions = mergeCollection(base + '/transactions', walletData[wid].transactions || {}, s.val() || {});
        scheduleWalletFlush();
      }, handlePermErr);
      if (typeof uAll === 'function') unsubs.push(uAll);
    }

    if (fbDb.query && fbDb.orderByValue && fbDb.startAt && fbDb.onChildAdded) {
      var sinceDel = Math.max(0, (walletFullSyncMap[wid] || lastSyncAt || Date.now()) - 60000);
      var qDel = fbDb.query(fbDb.ref(db, base + '/deleted'), fbDb.orderByValue(), fbDb.startAt(sinceDel));
      var applyWDel = function (snap) {
        if (disposed || !walletData[wid] || !walletData[wid].transactions) return;
        var txId = snap.key;
        var delAt = +snap.val() || Date.now();
        if (!txId || !walletData[wid].transactions[txId]) return;
        if (recordUpdatedAt(walletData[wid].transactions[txId]) > delAt) return;
        delete walletData[wid].transactions[txId];
        delete receiptCache[base + '/receipts/' + txId];
        tombstones[base + '/transactions|' + txId] = delAt;
        metaPut('tombstones', tombstones);
        scheduleWalletFlush();
      };
      var ud1 = fbDb.onChildAdded(qDel, applyWDel);
      var ud2 = fbDb.onChildChanged ? fbDb.onChildChanged(qDel, applyWDel) : null;
      if (typeof ud1 === 'function') unsubs.push(ud1);
      if (typeof ud2 === 'function') unsubs.push(ud2);
    }
  };

  var lastWFull = walletFullSyncMap[wid] || 0;
  var hasCachedTxs = walletData[wid] && walletData[wid].transactions && Object.keys(walletData[wid].transactions).length > 0;
  var isFresh = !forceFull && hasCachedTxs && lastWFull > 0 && (Date.now() - lastWFull) < FULL_SYNC_TTL_MS;
  if (isFresh) {
    attachTxAndDeletedDelta();
  } else {
    fbDb.get(fbDb.ref(db, base + '/transactions')).then(function (snap) {
      if (disposed || !walletData[wid]) return;
      walletData[wid].transactions = mergeCollection(base + '/transactions', walletData[wid].transactions || {}, snap.val() || {});
      walletFullSyncMap[wid] = Date.now();
      persistColl(base);
      generateRecurring(wid);
      render();
      attachTxAndDeletedDelta();
    }).catch(handlePermErr);
  }

  walletListeners[wid] = function () {
    disposed = true;
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    unsubs.forEach(function (u) { try { u(); } catch (e) { /* noop */ } });
    unsubs.length = 0;
  };
}

/* ---------- Categorías gestionadas (ronda dic 2026, punto 1) ----------
   Nodo users/{uid}/categories/{id} = {name, kind: 'expense'|'income',
   subcategories: [nombres], order: número}. Son del USUARIO (no por
   cartera): el formulario las usa tanto en su cartera como en una conjunta.
   'Modificar saldo' nunca es categoría gestionable. */
/* Siembra inicial (una sola vez): derivar categorías y subcategorías de los
   movimientos que el usuario YA tiene, en orden de primera aparición.
   Se excluyen transferencias y la categoría de sistema 'Modificar saldo'.
   Después se gestionan explícitamente: ya no se vuelve a sembrar solo. */
function deriveCategoriesFromTransactions(txs) {
  var byKind = { income: [], expense: [] };
  var seen = { income: {}, expense: {} };
  var sorted = Object.values(txs || {}).filter(function (t) { return t; })
    .sort(function (a, b) { return String(a.date).localeCompare(String(b.date)) || (a.createdAt || 0) - (b.createdAt || 0); });
  sorted.forEach(function (t) {
    if (t.type !== 'income' && t.type !== 'expense') return;
    var cat = (t.category || 'General').trim() || 'General';
    if (cat === 'Modificar saldo') return;
    var kind = t.type;
    var entry = seen[kind][cat];
    if (!entry) {
      entry = { name: cat, kind: kind, subcategories: [], order: byKind[kind].length };
      byKind[kind].push(entry);
      seen[kind][cat] = entry;
    }
    var sub = (t.subcategory || '').trim();
    if (sub && entry.subcategories.indexOf(sub) < 0) entry.subcategories.push(sub);
  });
  var out = {};
  ['income', 'expense'].forEach(function (kind) {
    byKind[kind].forEach(function (c) { out[uid()] = c; });
  });
  return out;
}
function ensureCategoriesSeeded() {
  if (!fbReady || !currentUser) return;
  var wid = currentWalletId;
  if (categoriesSeededWallets[wid]) return;
  if (wid === 'personal' && (!dataLoaded.transactions || !dataLoaded.categories)) return;
  categoriesSeededWallets[wid] = true;
  if (Object.keys(curCategories()).length > 0) return;
  var seeded = deriveCategoriesFromTransactions(curTransactions());
  if (!Object.keys(seeded).length) return;
  dbSet(basePath() + '/categories', seeded);
}
function sortedCategories(kind) {
  return Object.entries(curCategories()).map(function (kv) { var c = kv[1]; c._id = kv[0]; return c; })
    .filter(function (c) { return c && c.kind === kind && c.name !== 'Modificar saldo'; })
    .sort(function (a, b) { return (a.order || 0) - (b.order || 0) || String(a.name).localeCompare(String(b.name)); });
}
function managedCategoryNames(kind) { return sortedCategories(kind).map(function (c) { return c.name; }); }
function categoryByName(name, kind) {
  var list = sortedCategories(kind);
  for (var i = 0; i < list.length; i++) if (list[i].name === name) return list[i];
  return null;
}
function countCategoryTxs(name, kind) {
  var type = kind === 'income' ? 'income' : 'expense';
  return Object.values(curTransactions()).filter(function (t) { return t.type === type && (t.category || '') === name; }).length;
}

/* ---------- Recurrentes: generar instancias vencidas (idempotente) ---------- */
/* ---------- Recurrentes: generar instancias vencidas (idempotente) ----------
   v32 (M4): dos dispositivos podían generar el mismo mes a la vez y crear
   DOS movimientos con el mismo generatedKey pero distinto uid (el dedupe
   solo miraba el mapa local, que aún no tenía el del otro). Ahora el id
   del movimiento generado deriva del generatedKey
   (`rec_<plantilla>_<fecha>`): si dos dispositivos generan lo mismo,
   escriben LA MISMA ruta en Firebase y queda un solo movimiento, no dos.
   Además el update() ya no agrupa todas las carteras en uno solo: se
   escribe por cartera, así una ruta denegada (p. ej. ya no ser miembro)
   no impide generar los recurrentes de las demás. */
function recurringGeneratedId(tid, dateStr) {
  return 'rec_' + String(tid).replace(/[^A-Za-z0-9_-]/g, '_') + '_' + String(dateStr).slice(0, 10);
}
var _recRunning = {};
async function generateRecurring(targetWalletId) {
  if (!currentUser) return; /* v14: corre también sin internet (dbUpdate encola) */
  var targets = targetWalletId
    ? [targetWalletId]
    : ['personal'].concat(Object.keys(myWallets));
  var today = todayISO();
  for (var ti = 0; ti < targets.length; ti++) {
    var wid = targets[ti];
    if (_recRunning[wid]) continue;
    _recRunning[wid] = true;
    try {
    var isPersonal = wid === 'personal';
    var recMap = isPersonal ? recurring : ((walletData[wid] || {}).recurring || {});
    var txMap = isPersonal ? transactions : ((walletData[wid] || {}).transactions || {});
    var prefix = isPersonal ? 'users/' + currentUser.uid : 'wallets/' + wid;
    var updates = {};
    var changed = false;
    var seenGk = {};
    Object.values(txMap).forEach(function (t) { if (t && t.generatedKey) seenGk[t.generatedKey] = true; });
    Object.entries(recMap).forEach(function (kv) {
      var tpl = kv[1]; var tid = kv[0];
      if (!tpl || !tpl.active || !tpl.nextDate) return;
      var next = String(tpl.nextDate).slice(0, 10);
      var anchorDay = tpl.anchorDay || +next.slice(8, 10);
      var guard = 0;
      while (next <= today && guard < 366) {
        guard++;
        var gk = tid + '_' + next;
        /* Dedupe contra el mapa local (que ya incluye lo llegado por
           sync) y contra lo generado en este mismo lote. El id
           determinista cubre el caso que el mapa no puede: el otro
           dispositivo generó lo mismo antes de sincronizar. */
        if (!seenGk[gk]) {
          var id = recurringGeneratedId(tid, next);
          updates[prefix + '/transactions/' + id] = {
            date: next, accountId: tpl.accountId, category: tpl.category || 'General',
            subcategory: tpl.subcategory || '', note: tpl.note || '', amount: +tpl.amount || 0,
            type: tpl.kind, tag: tpl.tag || '', description: tpl.description || '',
            generatedKey: gk, createdAt: Date.now()
          };
          seenGk[gk] = true;
          changed = true;
        }
        next = advanceDate(next, tpl.frequency || 'monthly', anchorDay);
      }
      if (next !== String(tpl.nextDate).slice(0, 10)) {
        updates[prefix + '/recurring/' + tid + '/nextDate'] = next;
        changed = true;
      }
    });
    if (changed) {
      /* Por cartera: un fallo (ruta denegada) en una no tumba las demás. */
      try { await dbUpdate(updates); } catch (e) { console.warn('No se pudieron generar recurrentes en ' + wid + ':', e); }
    }
    } finally {
      _recRunning[wid] = false;
    }
  }
}

/* ---------- Vista general ---------- */
function setLoggedIn(on) {
  hideBootSplash(); /* v32 (C8) */
  $('loginScreen').classList.toggle('hidden', on);
  $('appScreen').classList.toggle('hidden', !on);
  /* Ronda dic 2026 (v6): al entrar, sincronizar la visibilidad de las
     secciones y el resaltado del menú con currentTab. El HTML estático
     puede quedar desincronizado (eso pasó con Trans./Cuentas en v5) y
     render() solo pinta el contenido de la sección activa, así que sin
     esto el contenido de Cuentas se pintaba dentro de una sección oculta. */
  if (on) { syncTabVisibility(); render(); }
}
/* Solo visibilidad de secciones + resaltado del menú, según currentTab.
   Es el cuerpo de showTab sin resetSectionHome: no resetea la vista de
   ninguna sección, solo pone el DOM en sincronía con el estado JS. */
function syncTabVisibility() {
  ['trans', 'budgets', 'stats', 'accounts', 'more'].forEach(function (t) {
    $('tab' + t.charAt(0).toUpperCase() + t.slice(1)).classList.toggle('hidden', t !== currentTab);
  });
  document.querySelectorAll('.bottomnav button').forEach(function (b) {
    b.classList.toggle('active', b.getAttribute('data-tab') === currentTab);
  });
}
/* Opciones del selector propio de cartera (v7). El valor real vive en el
   <input type="hidden" id="walletSelect"> y la etiqueta en walletSelectBtn. */
var walletOptions = [];
function renderWalletSelect() {
  var cur = $('walletSelect').value || currentWalletId;
  walletOptions = [{ value: 'personal', label: 'Mi cartera', icon: '💼' }];
  Object.keys(myWallets).forEach(function (wid) {
    var w = walletData[wid];
    walletOptions.push({ value: wid, label: (w && w.name) || 'Cartera conjunta', icon: '👥' });
  });
  if (Object.keys(myWallets).indexOf(cur) >= 0 || cur === 'personal') currentWalletId = cur; else currentWalletId = 'personal';
  $('walletSelect').value = currentWalletId;
  var curOpt = walletOptions.find(function (o) { return o.value === currentWalletId; });
  setSelectBtnLabel('walletSelectBtn', curOpt ? curOpt.icon + ' ' + curOpt.label : 'Mi cartera');
}
function openWalletPicker() {
  openPicker({
    title: 'Cartera', options: walletOptions, selected: currentWalletId,
    searchable: walletOptions.length > 6,
    onPick: function (v) {
      $('walletSelect').value = v;
      currentWalletId = v; accountsView = 'list'; detailAccId = null; openAccMenuId = null;
      syncActiveWalletListener();
      renderWalletSelect(); render();
    }
  });
}
/* Doble toque en la pestaña activa = "inicio" de esa sección: vuelve a su
   pantalla principal (Trans. → Diario, Estad. → Mensual, Cuentas → lista,
   Más → menú principal). Cambiar de pestaña conserva la vista de cada
   sección; solo tocar la ya activa resetea. */
function resetSectionHome(tab) {
  if (tab === 'trans') { transView = 'daily'; calDay = null; hideDaySheet(); }
  else if (tab === 'stats') { statsMode = 'month'; catDetail = null; repDetail = null; }
  else if (tab === 'accounts') { accountsView = 'list'; detailAccId = null; openAccMenuId = null; closeAccEdit(); }
  else if (tab === 'more') { moreView = 'main'; }
  else if (tab === 'budgets') { budgetMode = 'month'; budgetYear = String(new Date().getFullYear()); } /* v32 (M18): el doble toque en Presup. vuelve a Mensual */
}
function showTab(tab) {
  setTimeout(syncBackSentinel, 0);
  if (tab === currentTab) resetSectionHome(tab);
  else { currentTab = tab; if (calDay) closeDayDetail(); }
  syncTabVisibility();
  render();
}
function render() {
  if (!currentUser) return;
  scheduleDashboardSync();
  renderWalletSelect();
  $('monthLabel').textContent = monthLabel(currentMonth);
  document.querySelectorAll('#transSubnav button').forEach(function (b) {
    b.classList.toggle('active', b.getAttribute('data-view') === transView);
  });
  if ($('budgetMonthLabel')) $('budgetMonthLabel').textContent = budgetMode === 'year' ? String(budgetYear) : monthLabel(currentMonth);
  if (currentTab === 'trans') renderTrans();
  else if (currentTab === 'budgets') renderBudgets();
  else if (currentTab === 'stats') renderStats();
  else if (currentTab === 'accounts') renderAccounts();
  else if (currentTab === 'more') renderMore();
  maybeOfferImport();
  /* v15: cada pintado guarda dónde está la app (pestaña + vista interna),
     y si hay un scroll pendiente de una recarga, lo restaura ahora que el
     contenido ya está pintado. */
  saveUIState();
  restorePendingScroll();
}

/* Ofrecer importación en la primera sesión si no hay movimientos. */
var importOffered = false;
function maybeOfferImport() {
  if (importOffered || currentTab !== 'trans') return;
  if (!dataLoaded.accounts || !dataLoaded.transactions) return; /* esperar la primera carga: si no, el banner parpadea en cada login */
  if (Object.keys(transactions).length === 0 && Object.keys(accounts).length === 0) {
    importOffered = true;
    var el = $('transContent');
    var banner = document.createElement('div');
    banner.className = 'card';
    banner.innerHTML = '<h3>¿Tienes tu Excel de gastos?</h3>' +
      '<p class="muted">Puedes importar tus movimientos de dic 2019 a dic 2026 desde tu archivo Excel. Tus saldos quedarán iguales que en tu app actual.</p>' +
      '<button class="btn" type="button" onclick="openImport()">Importar Excel</button>';
    if (el.firstChild) el.insertBefore(banner, el.firstChild); else el.appendChild(banner);
  }
}

/* ---------- Transacciones: vistas ---------- */
function monthTxsFor(ym) {
  return Object.entries(curTransactions())
    .map(function (kv) { var t = kv[1]; t._id = kv[0]; return t; })
    .filter(function (t) { return monthOf(t.date) === ym; })
    .sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || (b.createdAt || 0) - (a.createdAt || 0); });
}
function monthTxs() { return monthTxsFor(currentMonth); }
function sums(list) {
  /* Respeta "Incluir en el Total": los movimientos de cuentas excluidas no suman.
     Ronda dic 2026 (v13): 'Modificar saldo' no es flujo real (ver isRealFlow):
     un ajuste mueve el saldo de la cuenta, pero no es un ingreso ni un gasto,
     así que no suma aquí. Antes sí sumaba y la comparativa de Estadísticas
     decía Ingresos $25,000 / Gastos $2,500 mientras el pastel de la misma
     pantalla decía $20,000 / $1,800 con los mismos datos. */
  var inc = 0, exp = 0;
  list.forEach(function (t) {
    if (!isRealFlow(t)) return;
    var a = t.accountId ? curAccounts()[t.accountId] : null;
    if (a && !accIncluded(a)) return;
    if (t.type === 'income') inc += +t.amount || 0;
    else if (t.type === 'expense') exp += +t.amount || 0;
  });
  return { inc: inc, exp: exp };
}
function summaryHTML(list) {
  var s = sums(list);
  return '<div class="summary">' +
    '<div class="box"><span>Ingresos</span><b class="pos">' + fmt(s.inc) + '</b></div>' +
    '<div class="box"><span>Gastos</span><b class="neg">' + fmt(s.exp) + '</b></div>' +
    '<div class="box"><span>Balance</span><b class="' + (s.inc - s.exp >= 0 ? 'pos' : 'neg') + '">' + fmt(s.inc - s.exp) + '</b></div>' +
    '</div>';
}
function txRowHTML(t) {
  var amt = t.type === 'income' ? '+' + fmt(t.amount) : t.type === 'expense' ? '−' + fmt(t.amount) : fmt(t.amount);
  var cls = t.type === 'income' ? 'income' : t.type === 'expense' ? 'expense' : '';
  var sub = esc(accountName(t.accountId)) +
    (t.subcategory ? ' · ' + esc(t.subcategory) : '') +
    (t.note ? ' · ' + esc(t.note) : '');
  var thumb = t.photoDataUrl ? '<img class="thumb" src="' + esc(t.photoDataUrl) + '" alt="">' : '';
  return '<button type="button" class="txrow" onclick="editTx(\'' + escJsAttr(t._id) + '\')">' + thumb +
    '<span class="cat"><b>' + esc(t.category || 'General') + '</b><span>' + sub + '</span>' +
    (t.description ? '<span>' + esc(t.description) + '</span>' : '') + '</span>' +
    '<span class="amt ' + cls + '">' + amt + '</span></button>';
}
function renderTrans() {
  var el = $('transContent');
  /* Si el mes cambió desde que se abrió un detalle de día, se cierra el sheet. */
  if (calDay && monthOf(calDay) !== currentMonth) { calDay = null; hideDaySheet(); }
  var list = monthTxs();
  renderTransFilters();
  /* Búsqueda rápida (extra 5) + filtros v10 por cuenta y categoría: filtran
     la lista del Diario y de Mensual por descripción, categoría, cuenta o
     nota. Calendario/Total/Nota ignoran el filtro (como la búsqueda). */
  var viewList = applyTransFilters(list);
  var q = normText(transSearchQuery.trim());
  if (transView === 'daily') {
    var html = summaryHTML(list);
    var byDay = {};
    viewList.forEach(function (t) { (byDay[dateOnly(t.date)] = byDay[dateOnly(t.date)] || []).push(t); });
    var days = Object.keys(byDay).sort().reverse();
    if (!days.length) html += '<div class="card muted">' + ((q || transFiltersActive()) ? 'Sin resultados para esta búsqueda o filtros en este mes.' : 'No hay movimientos en este mes. Toca + para agregar uno.') + '</div>';
    days.forEach(function (day) { html += dayGroupHTML(day, byDay[day]); });
    el.innerHTML = html;
  } else if (transView === 'calendar') {
    el.innerHTML = summaryHTML(list) + calendarHTML(list);
  } else if (transView === 'monthly') {
    el.innerHTML = summaryHTML(list) + monthlyHTML(viewList);
  } else if (transView === 'total') {
    el.innerHTML = summaryHTML(list) + totalHTML(list);
  } else if (transView === 'note') {
    el.innerHTML = noteHTML(list);
  }
  /* Si el sheet del día está abierto, su contenido se refresca con los datos
     actuales (por ejemplo tras guardar un movimiento desde el sheet). */
  if (calDay) renderDaySheet();
}
/* ---------- Transacciones: filtros por cuenta y categoría (v10) ----------
   Se combinan entre sí y con la búsqueda de texto (AND). Solo Diario y
   Mensual los aplican; Calendario, Total y Nota los ignoran. El filtro por
   cuenta es solo visualización: no aplica el filtro por tipo de movimiento
   del formulario. En transferencias también vale la cuenta de la otra pata
   (así una transferencia aparece filtrando por origen o por destino). */
function transFiltersActive() { return transFilterAccount !== '' || transFilterCategory !== ''; }
function applyTransFilters(list) {
  var q = normText(transSearchQuery.trim());
  return list.filter(function (t) {
    if (transFilterAccount && t.accountId !== transFilterAccount) {
      var cp = isTransfer(t) ? transferCounterpart(t) : null;
      if (!cp || cp.accountId !== transFilterAccount) return false;
    }
    if (transFilterCategory && (t.category || 'General') !== transFilterCategory) return false;
    if (q && normText([t.description, t.category, t.subcategory, accountName(t.accountId), t.note, t.tag].join(' ')).indexOf(q) < 0) return false;
    return true;
  });
}
function renderTransFilters() {
  var el = $('transFilters');
  if (!el) return;
  var accLabel = transFilterAccount ? accountName(transFilterAccount) : 'Todas';
  var catLabel = transFilterCategory || 'Todas';
  el.innerHTML = '<div class="filterbar">' +
    '<button type="button" class="filterbtn' + (transFilterAccount ? ' active' : '') + '" onclick="openTransAccountFilter()">Cuenta: ' + esc(accLabel) + ' ▾</button>' +
    '<button type="button" class="filterbtn' + (transFilterCategory ? ' active' : '') + '" onclick="openTransCategoryFilter()">Categoría: ' + esc(catLabel) + ' ▾</button>' +
    (transFiltersActive() ? '<button type="button" class="filterbtn clear" onclick="clearTransFilters()">Limpiar ✕</button>' : '') +
    '</div>';
}
function openTransAccountFilter() {
  var bals = balances();
  var opts = [{ value: '', label: 'Todas las cuentas' }];
  Object.entries(curAccounts()).filter(function (kv) { return accVisible(kv[1]); }).forEach(function (kv) {
    opts.push({ value: kv[0], label: kv[1].name, icon: accountTypeIcon(kv[1].type), sub: fmt(bals[kv[0]] || 0) });
  });
  openPicker({
    title: 'Filtrar por cuenta', options: opts, selected: transFilterAccount,
    searchable: opts.length > 6,
    onPick: function (v) { transFilterAccount = v; renderTrans(); saveUIState(); } /* v15: guardar el filtro */
  });
}
function openTransCategoryFilter() {
  var cats = {};
  Object.values(curTransactions()).forEach(function (t) { cats[t.category || 'General'] = true; });
  var opts = [{ value: '', label: 'Todas las categorías' }]
    .concat(Object.keys(cats).sort().map(function (c) { return { value: c, label: c, icon: categoryIcon(c) }; }));
  openPicker({
    title: 'Filtrar por categoría', options: opts, selected: transFilterCategory,
    searchable: opts.length > 6,
    onPick: function (v) { transFilterCategory = v; renderTrans(); saveUIState(); } /* v15: guardar el filtro */
  });
}
function clearTransFilters() { transFilterAccount = ''; transFilterCategory = ''; renderTrans(); saveUIState(); /* v15 */ }
/* Grupo de un día (encabezado con suma + filas), mismo estilo en el Diario
   y en el detalle de un día del Calendario. Las transferencias se muestran
   como una sola fila "Cuenta A → Cuenta B". */
function dayGroupHTML(day, dayTxs) {
  var shown = new Set();
  /* Encabezado tocable (ronda dic 2026 v7): abre el formulario en modo
     Gasto con la fecha de ese día ya precargada. El "+" lo sugiere. */
  var html = '<button type="button" class="dayhead dayhead-btn" onclick="openFormWithDate(\'' + escJsAttr(day) + '\')" aria-label="Agregar gasto el ' + esc(dayLabel(day)) + '">' + esc(dayLabel(day)) + '<span class="dayhead-plus" aria-hidden="true">+</span><span class="sum">' + fmt(dayTxs.reduce(function (a, t) {
    if (!isRealFlow(t)) return a; /* v16: excluye 'Modificar saldo' igual que sums() y Calendario */
    var acc = t.accountId ? curAccounts()[t.accountId] : null;
    if (acc && !accIncluded(acc)) return a; /* respeta "Incluir en el Total" */
    return a + (t.type === 'income' ? +t.amount : t.type === 'expense' ? -t.amount : 0);
  }, 0)) + '</span></button>';
  dayTxs.forEach(function (t) {
    if (isTransfer(t) && t.transferId) {
      if (shown.has(t.transferId)) return;
      shown.add(t.transferId);
      var outLeg = dayTxs.find(function (x) { return x.transferId === t.transferId && x.type === 'transfer_out'; });
      var inLeg = dayTxs.find(function (x) { return x.transferId === t.transferId && x.type === 'transfer_in'; });
      if (outLeg) {
        var dest = inLeg ? accountName(inLeg.accountId) : '¿?';
        html += '<button type="button" class="txrow" onclick="editTx(\'' + escJsAttr(outLeg._id) + '\')">' +
          '<span class="cat"><b>Transferencia</b><span>' + esc(accountName(outLeg.accountId)) + ' → ' + esc(dest) + '</span></span>' +
          '<span class="amt">' + fmt(outLeg.amount) + '</span></button>';
      } else if (inLeg) {
        html += txRowHTML({ ...inLeg, category: 'Transferencia recibida' });
      }
      return;
    }
    html += txRowHTML(t);
  });
  return html;
}
function calendarHTML(list) {
  var p = currentMonth.split('-'), y = +p[0], m = +p[1] - 1;
  var first = new Date(y, m, 1), daysIn = new Date(y, m + 1, 0).getDate();
  var startDow = (first.getDay() + 6) % 7; /* lunes = 0 */
  var perDay = {};
  list.forEach(function (t) {
    /* Ronda dic 2026 (v13): 'Modificar saldo' no es flujo real y no suma
       en las celdas del calendario (igual que en sums()). */
    if ((t.category || '') === 'Modificar saldo') return;
    var acc = t.accountId ? curAccounts()[t.accountId] : null;
    if (acc && !accIncluded(acc)) return;
    var d = dateOnly(t.date);
    perDay[d] = perDay[d] || { inc: 0, exp: 0 };
    if (t.type === 'income') perDay[d].inc += +t.amount || 0;
    else if (t.type === 'expense') perDay[d].exp += +t.amount || 0;
  });
  var html = '<div class="card"><div class="cal">' +
    ['L', 'M', 'X', 'J', 'V', 'S', 'D'].map(function (d) { return '<div class="dow">' + d + '</div>'; }).join('');
  for (var i = 0; i < startDow; i++) html += '<div class="day empty"></div>';
  for (var day = 1; day <= daysIn; day++) {
    var iso = y + '-' + String(m + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
    var d = perDay[iso];
    /* Hoy: borde naranja. Día tocado/seleccionado: relleno azul (clase
       'selected'); si el seleccionado ES hoy se ven ambos marcadores. */
    var cls = 'day' + (iso === todayISO() ? ' today' : '') + (iso === calDay ? ' selected' : '');
    html += '<button type="button" class="' + cls + '" onclick="openDayDetail(\'' + iso + '\')"><span class="n">' + day + '</span>' +
      (d && d.inc ? '<span class="inc">+' + Math.round(d.inc).toLocaleString('es-MX') + '</span>' : '') +
      (d && d.exp ? '<span class="exp">−' + Math.round(d.exp).toLocaleString('es-MX') + '</span>' : '') + '</button>';
  }
  return html + '</div></div>';
}
/* Detalle de un día del Calendario como bottom sheet (ronda dic 2026 v5):
   se abre aunque el día no tenga movimientos. Las flechas ‹ › cruzan meses
   (actualizan currentMonth y el calendario de detrás). Se cierra con ✕,
   con "Cerrar" o tocando el fondo oscurecido. */
function openDayDetail(iso) {
  setTimeout(syncBackSentinel, 0);
  calDay = iso;
  renderTrans(); /* marca el día como 'selected' en el calendario y rellena el sheet */
  $('daySheet').classList.remove('hidden');
}
function closeDayDetail() {
  setTimeout(syncBackSentinel, 0);
  calDay = null;
  hideDaySheet();
  if (currentTab === 'trans') renderTrans(); /* quita la marca 'selected' */
}
function hideDaySheet() { $('daySheet').classList.add('hidden'); setTimeout(syncBackSentinel, 0); }
function shiftDayDetail(n) {
  if (!calDay) return;
  calDay = addDaysISO(calDay, n);
  if (monthOf(calDay) !== currentMonth) currentMonth = monthOf(calDay);
  renderTrans(); /* mueve la marca 'selected' y refresca el sheet */
}
function dayTxs(iso) {
  return Object.entries(curTransactions())
    .map(function (kv) { var t = kv[1]; t._id = kv[0]; return t; })
    .filter(function (t) { return dateOnly(t.date) === iso; })
    .sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || (b.createdAt || 0) - (a.createdAt || 0); });
}
function renderDaySheet() {
  if (!calDay) return;
  var txs = dayTxs(calDay);
  var s = sums(txs);
  var p = calDay.split('-');
  var d = new Date(+p[0], +p[1] - 1, +p[2]);
  var weekday = d.toLocaleDateString('es-MX', { weekday: 'long' });
  weekday = weekday.charAt(0).toUpperCase() + weekday.slice(1);
  var full = d.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  full = full.charAt(0).toUpperCase() + full.slice(1);
  var html = '<div class="daysheet-head">' +
    '<button class="sheet-nav" type="button" aria-label="Día anterior" onclick="shiftDayDetail(-1)">‹</button>' +
    '<div class="daysheet-title"><span class="daynum">' + (+p[2]) + '</span>' +
    '<span class="daysheet-date"><b>' + esc(weekday) + '</b><span>' + esc(full) + '</span>' +
    '<span class="daysheet-sums"><span class="pos">+' + fmt(s.inc) + '</span> · <span class="neg">−' + fmt(s.exp) + '</span></span></span></div>' +
    '<button class="sheet-nav" type="button" aria-label="Día siguiente" onclick="shiftDayDetail(1)">›</button>' +
    '<button class="backbtn" type="button" aria-label="Cerrar detalle del día" onclick="closeDayDetail()">✕</button></div>' +
    '<button class="btn" type="button" onclick="openFormWithDate(\'' + esc(calDay) + '\')">+ Agregar gasto</button>';
  if (!txs.length) html += '<p class="muted">Sin movimientos este día.</p>';
  else html += dayGroupHTML(calDay, txs);
  html += '<button class="btn ghost" type="button" onclick="closeDayDetail()">Cerrar</button>';
  $('daySheetContent').innerHTML = html;
}
function monthlyHTML(list) {
  var byCat = {};
  list.forEach(function (t) {
    if (t.type !== 'income' && t.type !== 'expense') return;
    /* Ronda dic 2026 (v13): 'Modificar saldo' no es flujo real y no sale
       como categoría en el resumen mensual. */
    if ((t.category || '') === 'Modificar saldo') return;
    var acc = t.accountId ? curAccounts()[t.accountId] : null;
    if (acc && !accIncluded(acc)) return;
    var k = (t.type === 'income' ? 'I|' : 'G|') + (t.category || 'General');
    byCat[k] = (byCat[k] || 0) + (+t.amount || 0);
  });
  var html = '<div class="card"><h3>Resumen del mes por categoría</h3>';
  var keys = Object.keys(byCat).sort();
  if (!keys.length) html += '<p class="muted">Sin ingresos ni gastos este mes.</p>';
  keys.forEach(function (k) {
    var parts = k.split('|');
    html += '<div class="budget"><div class="bhead"><span>' + esc(parts[1]) + '</span>' +
      '<span class="' + (parts[0] === 'I' ? 'pos' : 'neg') + '">' + fmt(byCat[k]) + '</span></div></div>';
  });
  return html + '</div>';
}
function budgetBarClass(lim, used) {
  if (!(lim > 0)) return '';
  var pct = used / lim * 100;
  if (pct >= 100) return ' over';
  if (pct >= 80) return ' warn';
  return ' ok';
}
function monthProjectionHTML(list, totalBudget) {
  var nowIso = todayISO();
  if (currentMonth !== nowIso.slice(0, 7)) return '';
  var parts = currentMonth.split('-');
  var yr = +parts[0], mo = +parts[1];
  var daysInMonth = new Date(yr, mo, 0).getDate();
  var dayNow = Math.max(1, Math.min(daysInMonth, +nowIso.slice(8, 10) || 1));
  var spentTotal = 0, spentBudgeted = 0, incTotal = 0;
  list.forEach(function (t) {
    if ((t.category || '') === 'Modificar saldo') return;
    var acc = t.accountId ? curAccounts()[t.accountId] : null;
    if (acc && !accIncluded(acc)) return;
    if (t.type === 'expense') {
      var amt = +t.amount || 0;
      spentTotal += amt;
      /* v32 (M2): la proyección se compara contra el presupuesto total,
         que solo suma categorías CON límite; el gasto de categorías sin
         límite no entra en el numerador (igual que el Resumen global). */
      if (getBudgetLimit(t.category || 'General') > 0) spentBudgeted += amt;
    }
    else if (t.type === 'income') incTotal += (+t.amount || 0);
  });
  /* Con presupuesto, la proyección usa solo el gasto presupuestado; sin
     presupuesto, se compara el gasto total contra los ingresos del mes. */
  var spentBase = totalBudget > 0 ? spentBudgeted : spentTotal;
  var dailyAvg = spentBase / dayNow;
  var projected = dailyAvg * daysInMonth;
  var daysLeft = Math.max(0, daysInMonth - dayNow);
  var refLabel = '';
  if (totalBudget > 0) {
    var diffB = totalBudget - projected;
    refLabel = diffB >= 0
      ? 'A este ritmo cerrarías <b>' + fmt(diffB) + '</b> debajo de tu presupuesto total.'
      : '<span class="over-text">A este ritmo rebasarías tu presupuesto por ' + fmt(-diffB) + '.</span>';
    if (spentTotal > spentBudgeted) {
      refLabel += ' Gasto total del mes: ' + fmt(spentTotal) + ' (incluye ' + fmt(spentTotal - spentBudgeted) + ' en categorías sin límite, fuera de esta proyección).';
    }
  } else if (incTotal > 0) {
    var diffI = incTotal - projected;
    refLabel = diffI >= 0
      ? 'A este ritmo te quedarían <b>' + fmt(diffI) + '</b> libres respecto a tus ingresos del mes.'
      : '<span class="over-text">A este ritmo gastarías ' + fmt(-diffI) + ' más que tus ingresos del mes.</span>';
  } else {
    refLabel = 'Basado en ' + dayNow + ' de ' + daysInMonth + ' días (' + daysLeft + ' días restantes).';
  }
  return '<div class="card"><h3>Proyección de fin de mes</h3>' +
    '<div class="proj-grid">' +
    '<div class="proj-box"><span>' + (totalBudget > 0 ? 'Gastado con presup. (día ' + dayNow + ')' : 'Gastado (día ' + dayNow + ')') + '</span><b class="neg">' + fmt(spentBase) + '</b></div>' +
    '<div class="proj-box"><span>Ritmo diario</span><b>' + fmt(dailyAvg) + '/d</b></div>' +
    '<div class="proj-box"><span>Proyección cierre</span><b class="' + (totalBudget > 0 && projected > totalBudget ? 'neg' : '') + '">' + fmt(projected) + '</b></div>' +
    '</div><p class="small" style="margin-top:8px">' + refLabel + '</p></div>';
}
function getWalletSplitPct(wid) {
  try {
    var raw = localStorage.getItem('cg_split_' + wid);
    var v = raw ? parseFloat(raw) : 50;
    return (!isNaN(v) && v > 0 && v < 100) ? v : 50;
  } catch (e) { return 50; }
}
function editWalletSplit() {
  if (currentWalletId === 'personal') return;
  var cur = getWalletSplitPct(currentWalletId);
  var inp = prompt('¿Qué porcentaje de los gastos te corresponde pagar en esta cartera? (ej. 50 para 50/50, 60 para 60/40)', String(cur));
  if (inp === null || inp === '') return;
  var n = parseFloat(inp);
  if (isNaN(n) || n <= 0 || n >= 100) { alert('Escribe un porcentaje entre 1 y 99.'); return; }
  try { localStorage.setItem('cg_split_' + currentWalletId, String(Math.round(n))); } catch (e) { /* noop */ }
  render();
}
function startSettlementTransfer(amount, noteText) {
  openForm('transfer');
  $('fAmount').value = formatCurrencyValue(amount);
  $('fNote').value = noteText || 'Liquidación mensual';
}
function walletSettlementHTML(list) {
  if (currentWalletId === 'personal') return '';
  var w = walletData[currentWalletId] || {};
  var myUid = currentUser ? currentUser.uid : '';
  var paidBy = {};
  var labelBy = {};
  if (myUid) { paidBy[myUid] = 0; labelBy[myUid] = 'Tú'; }
  Object.keys(w.members || {}).forEach(function (uid) {
    if (paidBy[uid] === undefined) paidBy[uid] = 0;
    if (!labelBy[uid]) labelBy[uid] = uid === myUid ? 'Tú' : ('Miembro ' + uid.slice(0, 5));
  });
  var totalShared = 0, unattributed = 0;
  list.forEach(function (t) {
    if (t.type !== 'expense') return;
    if ((t.category || '') === 'Modificar saldo') return;
    var acc = t.accountId ? curAccounts()[t.accountId] : null;
    if (acc && !accIncluded(acc)) return;
    var amt = +t.amount || 0;
    if (t.createdBy) {
      paidBy[t.createdBy] = (paidBy[t.createdBy] || 0) + amt;
      if (t.createdBy !== myUid && t.createdByEmail) labelBy[t.createdBy] = t.createdByEmail.split('@')[0];
      totalShared += amt;
    } else {
      unattributed += amt;
    }
  });
  var uids = Object.keys(paidBy);
  var html = '<div class="card"><div class="budget-head-row"><h3>Liquidación del mes</h3>' +
    '<button class="linkbtn" type="button" onclick="editWalletSplit()">Reparto: ' + (uids.length === 2 ? (getWalletSplitPct(currentWalletId) + '/' + (100 - getWalletSplitPct(currentWalletId))) : 'Partes iguales') + '</button></div>';
  if (totalShared <= 0) {
    html += '<p class="muted">Los gastos nuevos que registren en esta cartera se asignarán automáticamente a quien los pagó para calcular la liquidación.</p>';
    if (unattributed > 0) html += '<p class="small">Hay ' + fmt(unattributed) + ' en gastos anteriores sin pagador registrado.</p>';
    return html + '</div>';
  }
  uids.forEach(function (uid) {
    html += '<div class="settle-row"><span>' + esc(labelBy[uid] || uid) + '</span><b>' + fmt(paidBy[uid] || 0) + '</b></div>';
  });
  if (uids.length === 2 && myUid && paidBy[myUid] !== undefined) {
    var otherUid = uids.find(function (u) { return u !== myUid; });
    var myPct = getWalletSplitPct(currentWalletId) / 100;
    var myShare = totalShared * myPct;
    var diff = (paidBy[myUid] || 0) - myShare;
    var otherName = labelBy[otherUid] || 'la otra persona';
    if (Math.abs(diff) < 0.01) {
      html += '<div class="settle-result">Están <b>tablas</b> este mes (' + fmt(totalShared) + ' total).</div>';
    } else if (diff > 0) {
      html += '<div class="settle-result"><b>' + esc(otherName) + '</b> te debe <b>' + fmt(diff) + '</b> para quedar tablas. ' +
        '<button class="linkbtn" type="button" onclick="startSettlementTransfer(' + (Math.round(diff * 100) / 100) + ', \'Liquidación ' + escJsAttr(currentMonth) + '\')">Registrar pago</button></div>';
    } else {
      html += '<div class="settle-result">Le debes <b>' + fmt(-diff) + '</b> a <b>' + esc(otherName) + '</b> para quedar tablas. ' +
        '<button class="linkbtn" type="button" onclick="startSettlementTransfer(' + (Math.round(-diff * 100) / 100) + ', \'Liquidación ' + escJsAttr(currentMonth) + '\')">Registrar pago</button></div>';
    }
  } else if (uids.length > 2) {
    var each = totalShared / uids.length;
    html += '<p class="small" style="margin-top:8px">Total atribuido: <b>' + fmt(totalShared) + '</b> (' + fmt(each) + ' por persona).</p>';
  }
  if (unattributed > 0) html += '<p class="small" style="margin-top:6px">Nota: ' + fmt(unattributed) + ' en gastos previos no tienen pagador asignado.</p>';
  return html + '</div>';
}
function openAddBudgetPicker() {
  ensureCategoriesSeeded();
  var cats = sortedCategories('expense').map(function (c) { return c.name; });
  Object.keys(curBudgets()).map(decodeBudgetKey).forEach(function (n) {
    if (n && n !== 'Modificar saldo' && cats.indexOf(n) < 0) cats.push(n);
  });
  var opts = cats.map(function (name) {
    var lim = getBudgetLimit(name);
    return { value: name, label: name + (lim > 0 ? ' (actual: ' + fmt(lim) + ')' : '') };
  });
  if (!opts.length) { alert('Primero crea al menos una categoría de gasto en Más → Categorías.'); return; }
  openPicker({
    title: 'Configurar presupuesto',
    options: opts,
    selected: '',
    searchable: opts.length > 6,
    onPick: function (catName) { setTimeout(function () { editBudget(catName); }, 60); }
  });
}
function yearTxsFor(yr) {
  return Object.entries(curTransactions())
    .map(function (kv) { var t = kv[1]; t._id = kv[0]; return t; })
    .filter(function (t) { return String(t.date || '').slice(0, 4) === String(yr); });
}
function annualBudgetHTML(yr) {
  var list = yearTxsFor(yr);
  var spent = {};
  var totalSpentAll = 0;
  list.forEach(function (t) {
    if (t.type !== 'expense') return;
    if ((t.category || '') === 'Modificar saldo') return;
    var acc = t.accountId ? curAccounts()[t.accountId] : null;
    if (acc && !accIncluded(acc)) return;
    var cat = t.category || 'General';
    var amt = +t.amount || 0;
    spent[cat] = (spent[cat] || 0) + amt;
    totalSpentAll += amt;
  });
  var cats = new Set(Object.keys(spent).concat(Object.keys(curBudgets()).map(decodeBudgetKey)));
  cats.delete('Modificar saldo');
  var totalAnnualBudget = 0, totalBudgetedSpent = 0;
  cats.forEach(function (cat) {
    var mLim = getBudgetLimit(cat);
    if (mLim > 0) {
      totalAnnualBudget += mLim * 12;
      totalBudgetedSpent += (spent[cat] || 0);
    }
  });
  var html = '';
  var nowIso = todayISO();
  if (String(yr) === nowIso.slice(0, 4)) {
    var curM = Math.max(1, Math.min(12, +nowIso.slice(5, 7) || 1));
    /* v32 (M2): mismo denominador que el Resumen anual global: con
       presupuesto, la proyección usa solo el gasto de categorías con
       límite; sin presupuesto, el gasto total del año. */
    var spentBase = totalAnnualBudget > 0 ? totalBudgetedSpent : totalSpentAll;
    var monthlyAvg = spentBase / curM;
    var projectedYr = monthlyAvg * 12;
    var refMsg = totalAnnualBudget > 0
      ? (projectedYr <= totalAnnualBudget
          ? 'A este ritmo cerrarías el año <b>' + fmt(totalAnnualBudget - projectedYr) + '</b> debajo de tu presupuesto anual.'
          : '<span class="over-text">A este ritmo rebasarías tu presupuesto anual por ' + fmt(projectedYr - totalAnnualBudget) + '.</span>')
      : 'Promedio calculado sobre ' + curM + (curM === 1 ? ' mes' : ' meses') + ' transcurridos de ' + yr + '.';
    if (totalAnnualBudget > 0 && totalSpentAll > totalBudgetedSpent) {
      refMsg += ' Gasto total del año: ' + fmt(totalSpentAll) + ' (incluye ' + fmt(totalSpentAll - totalBudgetedSpent) + ' en categorías sin límite, fuera de esta proyección).';
    }
    html += '<div class="card"><h3>Proyección anual ' + esc(yr) + '</h3>' +
      '<div class="proj-grid">' +
      '<div class="proj-box"><span>' + (totalAnnualBudget > 0 ? 'Gastado con presup. YTD' : 'Gastado YTD') + '</span><b class="neg">' + fmt(spentBase) + '</b></div>' +
      '<div class="proj-box"><span>Promedio / mes</span><b>' + fmt(monthlyAvg) + '</b></div>' +
      '<div class="proj-box"><span>Proyección año</span><b class="' + (totalAnnualBudget > 0 && projectedYr > totalAnnualBudget ? 'neg' : '') + '">' + fmt(projectedYr) + '</b></div>' +
      '</div><p class="small" style="margin-top:8px">' + refMsg + '</p></div>';
  }
  html += '<div class="card"><div class="budget-head-row"><h3>Presupuesto anual ' + esc(yr) + '</h3>' +
    '<button class="btn small secondary" type="button" onclick="openAddBudgetPicker()">+ Presupuesto</button></div>' +
    '<p class="small">Suma de los 12 límites mensuales (límite mensual × 12) frente al gasto acumulado del año.</p>';
  if (totalAnnualBudget > 0) {
    var gPct = Math.round(totalBudgetedSpent / totalAnnualBudget * 100);
    var gOver = totalBudgetedSpent > totalAnnualBudget;
    var gWarn = !gOver && gPct >= 80;
    html += '<div class="budget-summary"><div class="bhead"><b>Resumen anual global</b><span>' + fmt(totalBudgetedSpent) + ' / ' + fmt(totalAnnualBudget) + '</span></div>' +
      '<div class="bar' + budgetBarClass(totalAnnualBudget, totalBudgetedSpent) + '"><div style="width:' + Math.min(100, gPct) + '%"></div></div>' +
      '<div class="small">' + gPct + '% usado' +
      (gOver ? ' · <span class="over-text">Exceso ' + fmt(totalBudgetedSpent - totalAnnualBudget) + '</span>' :
        (gWarn ? ' · <span class="warn-text">Cerca del límite · Quedan ' + fmt(totalAnnualBudget - totalBudgetedSpent) + '</span>' :
          ' · Disponible ' + fmt(totalAnnualBudget - totalBudgetedSpent))) +
      '</div></div>';
  }
  if (!cats.size) html += '<p class="muted">Aún no hay presupuestos ni gastos en ' + esc(yr) + '. Toca "+ Presupuesto" para fijar límites.</p>';
  var sortedCats = Array.from(cats).sort(function (a, b) {
    var la = getBudgetLimit(a) > 0 ? 1 : 0, lb = getBudgetLimit(b) > 0 ? 1 : 0;
    if (la !== lb) return lb - la;
    return (spent[b] || 0) - (spent[a] || 0);
  });
  sortedCats.forEach(function (cat) {
    var mLim = getBudgetLimit(cat);
    var yLim = mLim * 12;
    var used = spent[cat] || 0;
    var pct = yLim > 0 ? Math.round(used / yLim * 100) : 0;
    var over = yLim > 0 && used > yLim;
    var warn = yLim > 0 && !over && pct >= 80;
    html += '<div class="budget"><div class="bhead"><span>' + esc(cat) + '</span><span>' + fmt(used) + (yLim > 0 ? ' / ' + fmt(yLim) : '') + '</span></div>' +
      '<div class="bar' + budgetBarClass(yLim, used) + '"><div style="width:' + Math.min(100, pct) + '%"></div></div>' +
      (yLim > 0
        ? '<div class="small">' + pct + '% usado (' + fmt(mLim) + '/mes × 12)' +
          (over ? ' · <span class="over-text">Exceso ' + fmt(used - yLim) + '</span>' :
            (warn ? ' · <span class="warn-text">Cerca del límite</span>' : '')) + '</div>'
        : '<div class="small">Sin límite</div>') +
      '<button class="linkbtn" type="button" onclick="editBudget(\'' + escJsAttr(cat) + '\')">' + (mLim > 0 ? 'Cambiar límite mensual' : 'Poner límite') + '</button></div>';
  });
  return html + '</div>';
}
function renderBudgets() {
  var el = $('budgetsContent');
  if (!el) return;
  document.querySelectorAll('#budgetSubnav button').forEach(function (b) {
    b.classList.toggle('active', b.getAttribute('data-bmode') === budgetMode);
  });
  if ($('budgetMonthLabel')) {
    $('budgetMonthLabel').textContent = budgetMode === 'year' ? String(budgetYear) : monthLabel(currentMonth);
  }
  el.innerHTML = budgetMode === 'year' ? annualBudgetHTML(budgetYear) : totalHTML(monthTxs());
}
function totalHTML(list) {
  var spent = {};
  list.forEach(function (t) {
    if (t.type !== 'expense') return;
    if ((t.category || '') === 'Modificar saldo') return;
    var acc = t.accountId ? curAccounts()[t.accountId] : null;
    if (acc && !accIncluded(acc)) return;
    spent[t.category || 'General'] = (spent[t.category || 'General'] || 0) + (+t.amount || 0);
  });
  var cats = new Set(Object.keys(spent).concat(Object.keys(curBudgets()).map(decodeBudgetKey)));
  cats.delete('Modificar saldo');
  var totalBudget = 0, totalBudgetSpent = 0;
  cats.forEach(function (cat) {
    var lim = getBudgetLimit(cat);
    if (lim > 0) { totalBudget += lim; totalBudgetSpent += (spent[cat] || 0); }
  });
  var html = '';
  html += monthProjectionHTML(list, totalBudget);
  html += walletSettlementHTML(list);
  html += '<div class="card"><div class="budget-head-row"><h3>Presupuestos del mes</h3>' +
    '<button class="btn small secondary" type="button" onclick="openAddBudgetPicker()">+ Presupuesto</button></div>';
  if (totalBudget > 0) {
    var gPct = Math.round(totalBudgetSpent / totalBudget * 100);
    var gOver = totalBudgetSpent > totalBudget;
    var gWarn = !gOver && gPct >= 80;
    html += '<div class="budget-summary"><div class="bhead"><b>Resumen global</b><span>' + fmt(totalBudgetSpent) + ' / ' + fmt(totalBudget) + '</span></div>' +
      '<div class="bar' + budgetBarClass(totalBudget, totalBudgetSpent) + '"><div style="width:' + Math.min(100, gPct) + '%"></div></div>' +
      '<div class="small">' + gPct + '% usado' +
      (gOver ? ' · <span class="over-text">Exceso ' + fmt(totalBudgetSpent - totalBudget) + '</span>' :
        (gWarn ? ' · <span class="warn-text">Cerca del límite · Quedan ' + fmt(totalBudget - totalBudgetSpent) + '</span>' :
          ' · Disponible ' + fmt(totalBudget - totalBudgetSpent))) +
      '</div></div>';
  }
  if (!cats.size) html += '<p class="muted">Aún no hay presupuestos. Toca "+ Presupuesto" para fijar un límite mensual a cualquier categoría.</p>';
  var sortedCats = Array.from(cats).sort(function (a, b) {
    var la = getBudgetLimit(a) > 0 ? 1 : 0, lb = getBudgetLimit(b) > 0 ? 1 : 0;
    if (la !== lb) return lb - la;
    return (spent[b] || 0) - (spent[a] || 0);
  });
  sortedCats.forEach(function (cat) {
    var lim = getBudgetLimit(cat);
    var used = spent[cat] || 0;
    var pct = lim > 0 ? Math.round(used / lim * 100) : 0;
    var over = lim > 0 && used > lim;
    var warn = lim > 0 && !over && pct >= 80;
    html += '<div class="budget"><div class="bhead"><span>' + esc(cat) + '</span><span>' + fmt(used) + (lim > 0 ? ' / ' + fmt(lim) : '') + '</span></div>' +
      '<div class="bar' + budgetBarClass(lim, used) + '"><div style="width:' + Math.min(100, pct) + '%"></div></div>' +
      (lim > 0
        ? '<div class="small">' + pct + '% usado' +
          (over ? ' · <span class="over-text">Exceso ' + fmt(used - lim) + '</span>' :
            (warn ? ' · <span class="warn-text">Cerca del límite</span>' : '')) + '</div>'
        : '<div class="small">Sin límite</div>') +
      '<button class="linkbtn" type="button" onclick="editBudget(\'' + escJsAttr(cat) + '\')">' + (lim > 0 ? 'Cambiar límite' : 'Poner límite') + '</button></div>';
  });
  return html + '</div>';
}
function noteHTML(list) {
  var q = searchQuery.trim().toLowerCase();
  var filtered = list.filter(function (t) {
    if (!q) return true;
    return [t.note, t.tag, t.description, t.category, t.subcategory].join(' ').toLowerCase().indexOf(q) >= 0;
  });
  var html = '<input id="noteSearch" class="searchbar" type="search" placeholder="Buscar por nota, etiqueta o descripción..." value="' + esc(searchQuery) + '" oninput="onSearch(this.value)">';
  if (!filtered.length) html += '<div class="card muted">Sin resultados para esta búsqueda.</div>';
  filtered.forEach(function (t) { html += txRowHTML(t); });
  return html;
}
function onSearch(v) { searchQuery = v; renderTrans(); var inp = $('noteSearch'); if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } }

/* ---------- Estadísticas (pastel SVG sin librerías) ---------- */
var PIE_COLORS = ['#1976d2', '#e64a19', '#43a047', '#fdd835', '#8e24aa', '#00897b', '#fb8c00', '#5e35b1', '#7cb342', '#d81b60', '#00acc1', '#6d4c41'];
/* Ronda dic 2026 (v12): las porciones del pastel son tocables y abren el
   detalle de esa categoría (openCatDetail). kind = 'expense' | 'income'. */
function pieSVG(entries, kind) {
  var total = entries.reduce(function (a, e) { return a + e.value; }, 0);
  if (!total) return '<p class="muted">Sin datos en este periodo.</p>';
  var cx = 80, cy = 80, r = 70, start = -Math.PI / 2, paths = '';
  entries.forEach(function (e, i) {
    var frac = e.value / total;
    var fill = PIE_COLORS[i % PIE_COLORS.length];
    var clickAttr = ' style="cursor:pointer" onclick="openCatDetail(\'' + escJsAttr(e.name) + '\', \'' + escJsAttr(kind) + '\')"';
    if (frac >= 0.9999) {
      paths += '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="' + fill + '"' + clickAttr + '/>';
      return;
    }
    var end = start + frac * Math.PI * 2;
    var x1 = cx + r * Math.cos(start), y1 = cy + r * Math.sin(start);
    var x2 = cx + r * Math.cos(end), y2 = cy + r * Math.sin(end);
    var large = frac > 0.5 ? 1 : 0;
    paths += '<path d="M ' + cx + ' ' + cy + ' L ' + x1.toFixed(2) + ' ' + y1.toFixed(2) +
      ' A ' + r + ' ' + r + ' 0 ' + large + ' 1 ' + x2.toFixed(2) + ' ' + y2.toFixed(2) + ' Z" fill="' + fill + '"' + clickAttr + '/>';
    start = end;
  });
  return '<svg width="160" height="160" viewBox="0 0 160 160" role="img" aria-label="Gráfico circular">' + paths + '</svg>';
}
/* ---------- Estadísticas: selector de periodo (ronda dic 2026, punto 2) ----------
   Semanal / Mensual / Anual / Según un período. El periodo aplica a los dos
   pasteles y a la lista por categoría. La comparativa es contra el periodo
   anterior (semana, mes o año); en "Según un período" se oculta. */
function weekStartISO(iso) {
  var p = String(iso).split('-'), d = new Date(+p[0], +p[1] - 1, +p[2]);
  var dow = (d.getDay() + 6) % 7; /* lunes = 0 */
  d.setDate(d.getDate() - dow);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function monthStartEnd(ym) {
  var p = ym.split('-'), y = +p[0], m = +p[1] - 1;
  var last = new Date(y, m + 1, 0).getDate();
  return { from: ym + '-01', to: ym + '-' + String(last).padStart(2, '0') };
}
function shortDate(iso) {
  var p = String(iso).split('-');
  var d = new Date(+p[0], +p[1] - 1, +p[2]);
  return d.toLocaleDateString('es-MX', { day: 'numeric', month: 'short' });
}
function statsRange() {
  if (statsMode === 'week') {
    var ws = statsWeekStart || weekStartISO(todayISO());
    return { from: ws, to: addDaysISO(ws, 6), label: 'Semana ' + shortDate(ws) + ' – ' + shortDate(addDaysISO(ws, 6)), prevFrom: addDaysISO(ws, -7), prevTo: addDaysISO(ws, -1), prevLabel: 'la semana anterior' };
  }
  if (statsMode === 'year') {
    return { from: statsYear + '-01-01', to: statsYear + '-12-31', label: String(statsYear), prevFrom: (statsYear - 1) + '-01-01', prevTo: (statsYear - 1) + '-12-31', prevLabel: 'el año anterior' };
  }
  if (statsMode === 'custom') {
    var me = monthStartEnd(currentMonth);
    var from = statsCustomFrom || me.from;
    var to = statsCustomTo || me.to;
    return { from: from, to: to, label: shortDate(from) + ' – ' + shortDate(to), prevFrom: null, prevTo: null, prevLabel: null };
  }
  var cur = monthStartEnd(currentMonth);
  var pm = monthStartEnd(shiftMonth(currentMonth, -1));
  return { from: cur.from, to: cur.to, label: monthLabel(currentMonth), prevFrom: pm.from, prevTo: pm.to, prevLabel: monthLabel(shiftMonth(currentMonth, -1)) };
}
function txsInRange(from, to) {
  return Object.entries(curTransactions())
    .map(function (kv) { var t = kv[1]; t._id = kv[0]; return t; })
    .filter(function (t) { var d = dateOnly(t.date); return d >= from && d <= to; })
    .sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || (b.createdAt || 0) - (a.createdAt || 0); });
}
function setStatsMode(mode) {
  statsMode = mode;
  if (mode === 'week' && !statsWeekStart) statsWeekStart = weekStartISO(todayISO());
  if (mode === 'custom' && (!statsCustomFrom || !statsCustomTo)) {
    var me = monthStartEnd(currentMonth);
    statsCustomFrom = me.from; statsCustomTo = me.to;
  }
  render();
}
function statsShift(n) {
  if (statsMode === 'week') {
    var ws = statsWeekStart || weekStartISO(todayISO());
    statsWeekStart = addDaysISO(ws, 7 * n);
  } else if (statsMode === 'year') {
    statsYear += n;
  } else {
    currentMonth = shiftMonth(currentMonth, n);
  }
  render();
}
function onStatsCustomChange() {
  var f = $('statsFrom'), t = $('statsTo');
  if (f && f.value) statsCustomFrom = f.value;
  if (t && t.value) statsCustomTo = t.value;
  render();
}
/* ---------- Estadísticas v10: barras, top 5, repetidos, patrimonio ----------
   SVG hechos a mano, mismo estilo que los pasteles (sin librerías).
   Flujo real = solo Ingreso y Gastos, sin transferencias
   (Dinero ingresado / Dinero gastado) ni ajustes 'Modificar saldo'.
   Todo respeta "Incluir en el Total". */
var MES_CORTO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
function fmtShort(n) {
  var v = Math.round(Number(n || 0));
  return currencySymbol() + ' ' + v.toLocaleString('es-MX');
}
function isRealFlow(t) {
  return (t.type === 'income' || t.type === 'expense') && (t.category || '') !== 'Modificar saldo';
}
function realFlowInRange(from, to) {
  return txsInRange(from, to).filter(function (t) {
    if (!isRealFlow(t)) return false;
    var a = t.accountId ? curAccounts()[t.accountId] : null;
    return !a || accIncluded(a);
  });
}
/* 1. Barras mensuales ingresos vs gastos, últimos 6 meses terminando en el
   mes mostrado en Estadísticas (no ligada al selector de periodo: es más
   simple y siempre muestra la misma ventana de 6 meses). */
function last6MonthsHTML() {
  var months = [];
  for (var i = 5; i >= 0; i--) months.push(shiftMonth(currentMonth, -i));
  var data = months.map(function (ym) {
    var me = monthStartEnd(ym);
    var inc = 0, exp = 0;
    realFlowInRange(me.from, me.to).forEach(function (t) {
      if (t.type === 'income') inc += +t.amount || 0; else exp += +t.amount || 0;
    });
    return { ym: ym, inc: inc, exp: exp };
  });
  var max = 0;
  data.forEach(function (d) { max = Math.max(max, d.inc, d.exp); });
  if (!max) return '<div class="card"><h3>Últimos 6 meses</h3><p class="muted">Sin ingresos ni gastos en los últimos 6 meses.</p></div>';
  var W = 360, H = 200, padT = 24, padB = 22, plotH = H - padT - padB, baseY = padT + plotH;
  var slot = W / 6, barW = Math.min(24, (slot - 18) / 2);
  var svg = '<svg class="chart bars" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Ingresos y gastos de los últimos 6 meses">';
  svg += '<line class="axis" x1="0" y1="' + baseY + '" x2="' + W + '" y2="' + baseY + '"/>';
  data.forEach(function (d, i) {
    var cx = slot * i + slot / 2;
    var hI = Math.max(d.inc > 0 ? 2 : 0, d.inc / max * plotH);
    var hE = Math.max(d.exp > 0 ? 2 : 0, d.exp / max * plotH);
    var xI = cx - barW - 1, xE = cx + 1;
    svg += '<rect class="bar-inc" x="' + xI.toFixed(1) + '" y="' + (baseY - hI).toFixed(1) + '" width="' + barW + '" height="' + hI.toFixed(1) + '" rx="2"/>';
    svg += '<rect class="bar-exp" x="' + xE.toFixed(1) + '" y="' + (baseY - hE).toFixed(1) + '" width="' + barW + '" height="' + hE.toFixed(1) + '" rx="2"/>';
    if (d.inc > 0) svg += '<text class="vlab" x="' + (xI + barW / 2).toFixed(1) + '" y="' + Math.max(10, baseY - hI - 4).toFixed(1) + '" text-anchor="middle">' + esc(fmtShort(d.inc)) + '</text>';
    if (d.exp > 0) svg += '<text class="vlab" x="' + (xE + barW / 2).toFixed(1) + '" y="' + Math.max(10, baseY - hE - 4).toFixed(1) + '" text-anchor="middle">' + esc(fmtShort(d.exp)) + '</text>';
    var p = d.ym.split('-');
    svg += '<text class="mlab" x="' + cx.toFixed(1) + '" y="' + (H - 6) + '" text-anchor="middle">' + MES_CORTO[+p[1] - 1] + ' ' + p[0].slice(2) + '</text>';
  });
  svg += '</svg>';
  return '<div class="card"><h3>Últimos 6 meses</h3>' +
    '<p class="legend-inline"><span><span class="sw sw-inc"></span>Ingresos</span><span><span class="sw sw-exp"></span>Gastos</span></p>' +
    svg + '<p class="small">Ingresos y gastos reales por mes (sin transferencias ni ajustes de saldo).</p></div>';
}
/* 2a. Top 5 gastos del periodo seleccionado: los 5 movimientos tipo Gastos
   más grandes. Los ajustes 'Modificar saldo' no son gastos reales y se
   excluyen (aunque su tipo sea expense). Tocar uno abre su edición. */
function topExpensesHTML(list) {
  var top = list.filter(function (t) {
    if (t.type !== 'expense' || (t.category || '') === 'Modificar saldo') return false;
    var a = t.accountId ? curAccounts()[t.accountId] : null;
    return !a || accIncluded(a);
  }).sort(function (a, b) { return (+b.amount || 0) - (+a.amount || 0); }).slice(0, 5);
  if (!top.length) return '<div class="card"><h3>Top 5 gastos del periodo</h3><p class="muted">Sin gastos en este periodo.</p></div>';
  var html = '<div class="card"><h3>Top 5 gastos del periodo</h3>';
  top.forEach(function (t, i) {
    html += '<button type="button" class="txrow" onclick="editTx(\'' + escJsAttr(t._id) + '\')">' +
      '<span class="cat"><b>' + (i + 1) + '. ' + esc(t.description || t.category || 'General') + '</b>' +
      '<span>' + esc(t.category || 'General') + ' · ' + esc(shortDate(dateOnly(t.date))) + ' · ' + esc(accountName(t.accountId)) + '</span></span>' +
      '<span class="amt expense">' + fmt(t.amount) + '</span></button>';
  });
  return html + '</div>';
}
/* 2b. Gastos repetidos del periodo. Definición simple: misma descripción
   normalizada (minúsculas, sin acentos, sin espacios extra) que aparece
   2 o más veces. Si la descripción está vacía, se agrupa por categoría +
   importe igual. */
function normDesc(s) {
  return normText(s || '').replace(/\s+/g, ' ').trim();
}
/* Grupos de gastos repetidos de una lista (la del periodo de Estadísticas),
   de mayor a menor total, con sus movimientos (más recientes primero).
   Lo usan la tarjeta "Gastos que se repiten" y el detalle del grupo
   (openRepDetail), así la lista del detalle es exactamente la que suma
   el total de la fila. */
function repeatedGroups(list) {
  var groups = {};
  list.forEach(function (t) {
    if (t.type !== 'expense' || (t.category || '') === 'Modificar saldo') return;
    var a = t.accountId ? curAccounts()[t.accountId] : null;
    if (a && !accIncluded(a)) return;
    var d = normDesc(t.description);
    var key = d ? 'D|' + d : 'C|' + (t.category || 'General') + '|' + (+t.amount || 0).toFixed(2);
    var g = groups[key];
    if (!g) {
      g = groups[key] = {
        key: key,
        label: d ? (t.description || '').trim() : (t.category || 'General') + ' · ' + fmt(t.amount),
        count: 0, total: 0, latest: null, txs: []
      };
    }
    g.count++;
    g.total += +t.amount || 0;
    g.txs.push(t);
    if (!g.latest || String(t.date) >= String(g.latest.date)) g.latest = t;
  });
  return Object.keys(groups).map(function (k) { return groups[k]; })
    .filter(function (g) { return g.count >= 2; })
    .sort(function (a, b) { return b.total - a.total; })
    .slice(0, 10);
}
function repeatedExpensesHTML(list) {
  var arr = repeatedGroups(list);
  if (!arr.length) return '<div class="card"><h3>Gastos que se repiten</h3><p class="muted">Ningún gasto se repite en este periodo.</p></div>';
  /* Ronda dic 2026 (v13): tocar un grupo ya no abre la edición del
     movimiento más reciente, sino el detalle del grupo con sus
     movimientos individuales (openRepDetail). */
  var html = '<div class="card"><h3>Gastos que se repiten</h3><p class="small">Misma descripción 2 o más veces en el periodo (sin descripción, misma categoría e importe). Toca un grupo para ver sus movimientos.</p>';
  arr.forEach(function (g) {
    html += '<button type="button" class="txrow" onclick="openRepDetail(\'' + escJsAttr(encodeURIComponent(g.key)) + '\')">' +
      '<span class="cat"><b>' + esc(g.label) + '</b>' +
      '<span>' + g.count + (g.count === 1 ? ' vez' : ' veces') + ' en el periodo · último: ' + esc(shortDate(dateOnly(g.latest.date))) + '</span></span>' +
      '<span class="amt expense">' + fmt(g.total) + '</span></button>';
  });
  return html + '</div>';
}
/* ---------- Detalle de un gasto repetido (ronda dic 2026, v13) ----------
   Como el detalle de categoría (v12): tocar un grupo de "Gastos que se
   repiten" abre esta vista con sus movimientos individuales (cada
   ocurrencia con su fecha, cuenta e importe); tocar uno abre su edición
   (txRowHTML → editTx), como en el resto de la app. Al final hay un
   hueco (.fab-clear) para que el botón + flotante no tape la última
   fila. Si el grupo ya no existe en el periodo (p. ej. se borró un
   movimiento desde otra vista), se avisa y se puede volver. */
function openRepDetail(key) {
  setTimeout(syncBackSentinel, 0);
  repDetail = { key: decodeURIComponent(key) };
  renderStats();
}
function closeRepDetail() { repDetail = null; renderStats(); syncBackSentinel(); }
function repDetailHTML() {
  var r = statsRange();
  var list = txsInRange(r.from, r.to);
  var g = null;
  repeatedGroups(list).forEach(function (x) { if (x.key === repDetail.key) g = x; });
  var head = '<div class="acchead"><button class="backbtn" type="button" aria-label="Volver" onclick="closeRepDetail()">' + BACK_ICON_SVG + '</button><h2>Gasto repetido</h2></div>';
  if (!g) return head + '<div class="card"><h3>Gasto repetido</h3><p class="muted">Este grupo ya no tiene movimientos repetidos en este periodo.</p></div>';
  var html = head + '<div class="card"><h3>' + esc(g.label) + '</h3>' +
    '<p class="small">' + g.count + (g.count === 1 ? ' vez' : ' veces') + ' en ' + esc(r.label) + '</p>' +
    '<p class="catdetail-total neg">' + fmt(g.total) + '</p>' +
    '<p class="small">Solo flujo real (sin transferencias ni ajustes de saldo) · cuentas con "Incluir en el Total".</p></div>';
  /* Ocurrencias agrupadas por día (como catTxsHTML): el encabezado de día
     da la fecha y cada fila (txRowHTML) muestra cuenta e importe; al
     tocarla se abre su edición. */
  var byDay = {};
  g.txs.forEach(function (t) { var day = dateOnly(t.date); (byDay[day] = byDay[day] || []).push(t); });
  html += '<div class="card"><h3>Movimientos</h3>';
  Object.keys(byDay).sort().reverse().forEach(function (day) {
    var dayTxs = byDay[day];
    var net = dayTxs.reduce(function (a, t) { return a - (+t.amount || 0); }, 0);
    html += '<div class="dayhead">' + esc(dayLabel(day)) + '<span class="sum">' + fmt(net) + '</span></div>';
    dayTxs.forEach(function (t) { html += txRowHTML(t); });
  });
  return html + '</div><div class="fab-clear" aria-hidden="true"></div>';
}
/* 3. Evolución del patrimonio: Balance (Capital − A deber) mes a mes,
   últimos 12 meses, caminando hacia atrás desde los saldos actuales.
   Capital = suma de saldos de cuentas no-tarjeta; A deber = suma de
   max(0, −saldo) por tarjeta; solo cuentas visibles y con "Incluir en el
   Total" (igual que el resumen de Cuentas). El saldo de fin de mes M de
   una cuenta = saldo actual − movimientos netos de esa cuenta posteriores
   a M. APROXIMACIÓN: las filas 'Modificar saldo' son saltos de saldo, no
   flujo real; si al caminar hacia atrás se cruza una, los meses anteriores
   a ella son una estimación (puntos huecos en la gráfica). La gráfica es
   una ESTIMACIÓN basada en tus movimientos. */
function netWorthFromBalances(bals) {
  var cap = 0, owe = 0;
  Object.keys(curAccounts()).forEach(function (id) {
    var a = curAccounts()[id];
    if (!accVisible(a) || !accIncluded(a)) return;
    var b = bals[id] || 0;
    /* v32 (C1): una tarjeta sobrepagada (saldo positivo) SÍ es capital,
       como hace el Dashboard (disponible = liquidez + saldo TC, que suma
       el saldo completo). La deuda sigue siendo solo max(0, -saldo). */
    if (a.type === 'credit') { owe += Math.max(0, -b); cap += Math.max(0, b); }
    else cap += b;
  });
  return { cap: cap, owe: owe, balance: cap - owe };
}
function netWorthHistory() {
  var months = [];
  for (var i = 11; i >= 0; i--) months.push(shiftMonth(currentMonth, -i));
  var balsNow = balances();
  var allTxs = Object.values(curTransactions());
  return months.map(function (ym) {
    var end = monthStartEnd(ym).to;
    var bals = {};
    var estimated = false;
    Object.keys(curAccounts()).forEach(function (id) {
      var a = curAccounts()[id];
      if (!accVisible(a) || !accIncluded(a)) return;
      var after = 0;
      allTxs.forEach(function (t) {
        if (t.accountId !== id) return;
        if (String(dateOnly(t.date)) <= end) return;
        after += signed(t);
        if ((t.category || '') === 'Modificar saldo') estimated = true;
      });
      bals[id] = (balsNow[id] || 0) - after;
    });
    var nw = netWorthFromBalances(bals);
    return { ym: ym, balance: nw.balance, estimated: estimated };
  });
}
function netWorthHistoryHTML() {
  var pts = netWorthHistory();
  var vals = pts.map(function (p) { return p.balance; });
  var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
  if (min === max) { min -= 1; max += 1; }
  var pad = Math.max(1, (max - min) * 0.15);
  min -= pad; max += pad;
  var W = 360, H = 200, padL = 58, padR = 10, padT = 26, padB = 22;
  var plotW = W - padL - padR, plotH = H - padT - padB;
  function X(i) { return padL + (pts.length === 1 ? plotW / 2 : i / (pts.length - 1) * plotW); }
  function Y(v) { return padT + (1 - (v - min) / (max - min)) * plotH; }
  var svg = '<svg class="chart line" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Evolución del patrimonio en los últimos 12 meses">';
  [0, 1, 2].forEach(function (g) {
    var v = min + (max - min) * g / 2;
    var y = Y(v);
    svg += '<line class="grid" x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '"/>';
    svg += '<text class="ylab" x="' + (padL - 4) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="end">' + esc(fmtShort(v)) + '</text>';
  });
  svg += '<polyline class="nw-line" points="' + pts.map(function (p, i) { return X(i).toFixed(1) + ',' + Y(p.balance).toFixed(1); }).join(' ') + '"/>';
  pts.forEach(function (p, i) {
    var last = i === pts.length - 1;
    var cls = last ? 'pt-last' : (p.estimated ? 'pt-est' : 'pt');
    svg += '<circle class="' + cls + '" cx="' + X(i).toFixed(1) + '" cy="' + Y(p.balance).toFixed(1) + '" r="' + (last ? 5 : 3.5) + '" data-ym="' + esc(p.ym) + '" data-balance="' + Math.round(p.balance * 100) / 100 + '"/>';
    if (last) svg += '<text class="vlab lastval" x="' + X(i).toFixed(1) + '" y="' + Math.max(12, Y(p.balance) - 10).toFixed(1) + '" text-anchor="end">' + esc(fmtShort(p.balance)) + '</text>';
    /* Ronda dic 2026 (v13): la última etiqueta iba centrada sobre el
       último punto (x = W - padR) y se cortaba por el borde derecho del
       SVG, leyéndose "nov 26dic 26". Ahora va anclada al final, y se
       salta la etiqueta par anterior (i = nº de puntos - 2) para que no
       se solape con ella: dos etiquetas vecinas quedan a ~26px y cada
       una mide ~30px. */
    if ((i % 2 === 0 && i !== pts.length - 2) || last) {
      var mp = p.ym.split('-');
      svg += '<text class="mlab" x="' + X(i).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="' + (last ? 'end' : 'middle') + '">' + MES_CORTO[+mp[1] - 1] + ' ' + mp[0].slice(2) + '</text>';
    }
  });
  svg += '</svg>';
  var now = netWorthFromBalances(balances());
  var anyEst = pts.some(function (p) { return p.estimated; });
  return '<div class="card wide"><h3>Patrimonio</h3>' +
    '<p class="small">Balance actual: <b>' + fmt(now.balance) + '</b> (Capital ' + fmt(now.cap) + ' − A deber ' + fmt(now.owe) + ').</p>' +
    svg +
    '<p class="small">Estimación basada en tus movimientos: se reconstruye mes a mes desde tus saldos actuales.' +
    (anyEst ? ' Los puntos huecos son aproximados: hay ajustes de saldo ("Modificar saldo") después de esos meses, y un ajuste rompe la reconstrucción exacta hacia atrás.' : '') +
    ' El punto más reciente (●) es tu Balance actual.</p></div>';
}
function renderStats() {
  /* v15: renderStats se llama directo (sin pasar por render) al abrir/cerrar
     el detalle de categoría o de gasto repetido y al cambiar su mes, así
     que aquí también se guarda el estado. */
  saveUIState();
  /* Ronda dic 2026 (v12/v13): si hay un detalle de categoría o de gasto
     repetido abierto, la pestaña muestra solo el detalle (sin selector
     de periodo); ← Volver o el doble toque en Estad. lo cierran. */
  if (catDetail) {
    $('statsNav').innerHTML = '';
    $('statsContent').innerHTML = catDetailHTML();
    return;
  }
  if (repDetail) {
    $('statsNav').innerHTML = '';
    $('statsContent').innerHTML = repDetailHTML();
    return;
  }
  var r = statsRange();
  var list = txsInRange(r.from, r.to);
  var nav = '<div class="statsnav">' +
    '<button type="button" class="' + (statsMode === 'week' ? 'active' : '') + '" onclick="setStatsMode(\'week\')">Semanal</button>' +
    '<button type="button" class="' + (statsMode === 'month' ? 'active' : '') + '" onclick="setStatsMode(\'month\')">Mensual</button>' +
    '<button type="button" class="' + (statsMode === 'year' ? 'active' : '') + '" onclick="setStatsMode(\'year\')">Anual</button>' +
    '<button type="button" class="' + (statsMode === 'custom' ? 'active' : '') + '" onclick="setStatsMode(\'custom\')">Según un período</button>' +
    '</div>';
  if (statsMode === 'custom') {
    nav += '<div class="card customrange"><div class="field"><label for="statsFrom">Desde</label><input id="statsFrom" type="date" value="' + esc(r.from) + '" onchange="onStatsCustomChange()"></div>' +
      '<div class="field"><label for="statsTo">Hasta</label><input id="statsTo" type="date" value="' + esc(r.to) + '" onchange="onStatsCustomChange()"></div></div>';
  } else {
    nav += '<div class="monthnav"><button type="button" aria-label="Periodo anterior" onclick="statsShift(-1)">&#8249;</button>' +
      '<span class="label">' + esc(r.label) + '</span>' +
      '<button type="button" aria-label="Periodo siguiente" onclick="statsShift(1)">&#8250;</button></div>';
  }
  $('statsNav').innerHTML = nav;
  function byCat(type) {
    var m = {};
    list.forEach(function (t) {
      if (t.type !== type) return;
      /* v12: 'Modificar saldo' no es flujo real y no sale en el pastel ni
         en la lista (igual que en las gráficas v10). Antes sí salía aquí,
         así que el total del pastel no cuadraba con el detalle, que lo
         excluye. Las transferencias ya quedaban fuera por su tipo. */
      if ((t.category || '') === 'Modificar saldo') return;
      var acc = t.accountId ? curAccounts()[t.accountId] : null;
      if (acc && !accIncluded(acc)) return; /* respeta "Incluir en el Total" */
      m[t.category || 'General'] = (m[t.category || 'General'] || 0) + (+t.amount || 0);
    });
    return Object.entries(m).map(function (kv) { return { name: kv[0], value: kv[1] }; }).sort(function (a, b) { return b.value - a.value; });
  }
  /* v12: cada fila de la lista es un botón que abre el detalle de esa
     categoría; el pastel también es tocable (ver pieSVG). */
  function section(title, entries, cls, kind) {
    var total = entries.reduce(function (a, e) { return a + e.value; }, 0);
    var html = '<div class="card"><h3>' + title + ' — ' + fmt(total) + '</h3><div class="pie-wrap">' + pieSVG(entries, kind) + '<ul class="legend">';
    entries.forEach(function (e, i) {
      html += '<li><button type="button" class="catrow" onclick="openCatDetail(\'' + escJsAttr(e.name) + '\', \'' + escJsAttr(kind) + '\')">' +
        '<span><span class="dot" style="background:' + PIE_COLORS[i % PIE_COLORS.length] + '"></span>' + esc(e.name) + '</span><b class="' + cls + '">' + fmt(e.value) + '</b></button></li>';
    });
    return html + '</ul></div></div>';
  }
  var prevList = r.prevFrom ? txsInRange(r.prevFrom, r.prevTo) : null;
  $('statsContent').innerHTML = section('Gastos por categoría', byCat('expense'), 'neg', 'expense') + section('Ingresos por categoría', byCat('income'), 'pos', 'income') +
    (prevList ? comparisonHTML(sums(list), sums(prevList), r.prevLabel) : '') +
    last6MonthsHTML() + topExpensesHTML(list) + repeatedExpensesHTML(list) + netWorthHistoryHTML();
}
/* Comparativa periodo actual vs periodo anterior (extra 4, adaptado a la
   ronda dic 2026: semanal/mensual/anual; en periodo personalizado no hay). */
function comparisonHTML(cur, prev, prevLabel) {
  function row(label, c, p, goodWhenUp) {
    var diff = c - p;
    var pct = p !== 0 ? (diff / Math.abs(p) * 100) : null;
    var up = diff > 0.005, down = diff < -0.005;
    var arrow = up ? '▲' : down ? '▼' : '—';
    var good = up ? goodWhenUp : down ? !goodWhenUp : true;
    var cls = up || down ? (good ? 'pos' : 'neg') : '';
    var pctTxt = pct === null ? (c > 0 ? 'nuevo' : '—') : (pct >= 0 ? '+' : '') + pct.toFixed(0) + '%';
    return '<div class="cmp-row"><span>' + label + '</span><span>' + fmt(p) + ' → <b>' + fmt(c) + '</b></span>' +
      '<span class="' + cls + '">' + arrow + ' ' + fmt(diff) + ' (' + pctTxt + ')</span></div>';
  }
  return '<div class="card"><h3>Comparativa con ' + esc(prevLabel) + '</h3>' +
    row('Ingresos', cur.inc, prev.inc, true) +
    row('Gastos', cur.exp, prev.exp, false) +
    row('Balance', cur.inc - cur.exp, prev.inc - prev.exp, true) +
    '<p class="small">Solo cuentas con "Incluir en el Total" activado.</p></div>';
}

/* ---------- Detalle de categoría en Estadísticas (ronda dic 2026, v12) ----------
   Como la app original de Victor (Money Manager): tocar una categoría en
   la lista o en el pastel abre su detalle para un MES (no para el periodo
   del selector). Mes inicial: el mes que se está viendo en Estadísticas
   si el selector está en Mensual; si está en Semanal, Anual o Según un
   período, el mes de la fecha inicial de ese periodo (p. ej. enero del año
   en Anual, el mes de "Desde" en periodo personalizado). Con ‹ › se cambia
   de mes dentro del detalle.
   Solo flujo real: realFlowInRange ya excluye transferencias (Dinero
   ingresado / Dinero gastado) y 'Modificar saldo', y respeta "Incluir en
   el Total" de las cuentas. Sirve para gastos e ingresos (kind = el tipo
   del movimiento). La subcategoría vacía sale como "Sin subcategoría".
   Mejoras aprobadas por Victor en la misma ronda:
   1. Comparativa con el mes anterior (importe y %; verde si bajó el gasto
      o subió el ingreso, rojo al revés; "Sin datos del mes anterior" si el
      mes anterior no tiene movimientos de esa categoría).
   2. Presupuesto contra lo gastado (solo gastos y solo si la categoría
      tiene presupuesto; si no tiene, no se muestra nada).
   3. Promedio mensual de los últimos 6 meses (incluyendo el mes mostrado)
      y si ese mes va arriba o abajo del promedio (importe y %). */
function openCatDetail(name, kind) {
  setTimeout(syncBackSentinel, 0);
  var month;
  if (statsMode === 'month') month = currentMonth;
  else month = monthOf(statsRange().from);
  catDetail = { name: name, kind: (kind === 'income' ? 'income' : 'expense'), month: month };
  renderStats();
}
function closeCatDetail() { catDetail = null; renderStats(); syncBackSentinel(); }
function shiftCatDetailMonth(n) {
  if (!catDetail) return;
  catDetail.month = shiftMonth(catDetail.month, n);
  renderStats();
}
/* Total de flujo real de una categoría en un mes (gastos o ingresos). */
function catMonthTotal(name, kind, ym) {
  var me = monthStartEnd(ym), s = 0;
  realFlowInRange(me.from, me.to).forEach(function (t) {
    if (t.type === kind && (t.category || 'General') === name) s += +t.amount || 0;
  });
  return s;
}
/* Movimientos de flujo real de la categoría en un mes, más recientes primero. */
function catMonthTxs(name, kind, ym) {
  var me = monthStartEnd(ym);
  return realFlowInRange(me.from, me.to)
    .filter(function (t) { return t.type === kind && (t.category || 'General') === name; });
}
function catDetailHTML() {
  var d = catDetail, ym = d.month;
  var txs = catMonthTxs(d.name, d.kind, ym);
  var total = txs.reduce(function (a, t) { return a + (+t.amount || 0); }, 0);
  var cls = d.kind === 'income' ? 'pos' : 'neg';
  var kindLabel = d.kind === 'income' ? 'Ingreso' : 'Gasto';
  var html = '<div class="acchead"><button class="backbtn" type="button" aria-label="Volver" onclick="closeCatDetail()">' + BACK_ICON_SVG + '</button><h2>' + esc(d.name) + '</h2></div>' +
    '<div class="card"><h3>' + esc(d.name) + ' <span class="muted">· ' + kindLabel + '</span></h3>' +
    '<div class="monthnav"><button type="button" aria-label="Mes anterior" onclick="shiftCatDetailMonth(-1)">&#8249;</button>' +
    '<span class="label">' + esc(monthLabel(ym)) + '</span>' +
    '<button type="button" aria-label="Mes siguiente" onclick="shiftCatDetailMonth(1)">&#8250;</button></div>' +
    '<p class="small">Balance total</p>' +
    '<p class="catdetail-total ' + cls + '">' + fmt(total) + '</p>' +
    '<p class="small">Solo flujo real (sin transferencias ni ajustes de saldo) · cuentas con "Incluir en el Total".</p></div>' +
    catComparisonHTML(d, total) +
    catBudgetHTML(d, total) +
    catAverageHTML(d, total) +
    catSubHTML(d, txs, total) +
    catLineChartHTML(d) +
    catTxsHTML(d, txs);
  return html;
}
/* 1. Comparativa con el mes anterior. Verde = bueno (bajó el gasto o subió
   el ingreso); rojo = malo (subió el gasto o bajó el ingreso). Sin
   movimientos el mes anterior no hay con qué comparar. */
function catComparisonHTML(d, cur) {
  var prevYm = shiftMonth(d.month, -1);
  var prev = catMonthTotal(d.name, d.kind, prevYm);
  var h = '<div class="card"><h3>Comparativa con ' + esc(monthLabel(prevYm)) + '</h3>';
  if (!(prev > 0)) return h + '<p class="muted">Sin datos del mes anterior.</p></div>';
  var diff = cur - prev;
  var pct = diff / prev * 100;
  var good = d.kind === 'expense' ? diff < -0.005 : diff > 0.005;
  var bad = d.kind === 'expense' ? diff > 0.005 : diff < -0.005;
  var cls = good ? 'pos' : bad ? 'neg' : '';
  var arrow = diff > 0.005 ? '▲' : diff < -0.005 ? '▼' : '—';
  var pctTxt = (pct >= 0 ? '+' : '') + pct.toFixed(0) + '%';
  h += '<div class="cmp-row"><span>' + (d.kind === 'expense' ? 'Gasto' : 'Ingreso') + '</span><span>' + fmt(prev) + ' → <b>' + fmt(cur) + '</b></span>' +
    '<span class="' + cls + '">' + arrow + ' ' + fmt(diff) + ' (' + pctTxt + ')</span></div>';
  h += '<p class="small">' + (good ? (d.kind === 'expense' ? 'Bajó el gasto respecto al mes anterior.' : 'Subió el ingreso respecto al mes anterior.')
    : bad ? (d.kind === 'expense' ? 'Subió el gasto respecto al mes anterior.' : 'Bajó el ingreso respecto al mes anterior.')
    : 'Igual que el mes anterior.') + '</p></div>';
  return h;
}
/* 2. Presupuesto contra lo gastado. Solo gastos y solo si la categoría
   tiene presupuesto definido (curBudgets()[cat].limit); si no tiene, no se
   muestra nada (no se inventa uno). Barra azul hasta el 100% y en rojo con
   "Exceso" si se pasó (mismas clases que Total/Presupuestos). */
function catBudgetHTML(d, spent) {
  if (d.kind !== 'expense') return '';
  var lim = getBudgetLimit(d.name);
  if (!(lim > 0)) return '';
  var pct = Math.round(spent / lim * 100);
  var over = spent > lim;
  var warn = !over && pct >= 80;
  return '<div class="card"><h3>Presupuesto</h3><div class="budget"><div class="bhead"><span>' + esc(d.name) + '</span><span>' + fmt(spent) + ' / ' + fmt(lim) + '</span></div>' +
    '<div class="bar' + budgetBarClass(lim, spent) + '"><div style="width:' + Math.min(100, pct) + '%"></div></div>' +
    '<div class="small">' + pct + '% usado' + (over ? ' · <span class="over-text">Exceso ' + fmt(spent - lim) + '</span>' : (warn ? ' · <span class="warn-text">Cerca del límite</span>' : '')) + '</div></div></div>';
}
/* 3. Promedio mensual de los últimos 6 meses (incluyendo el mes mostrado)
   y si ese mes va arriba o abajo del promedio. El color sigue la misma
   lógica que la comparativa: para gastos, ir arriba del promedio es malo
   (rojo) y abajo es bueno (verde); para ingresos, al revés. */
function catAverageHTML(d, cur) {
  var months = [];
  for (var i = 5; i >= 0; i--) months.push(shiftMonth(d.month, -i));
  var sum = 0;
  months.forEach(function (ym) { sum += catMonthTotal(d.name, d.kind, ym); });
  var avg = sum / 6;
  var h = '<div class="card"><h3>Promedio mensual · últimos 6 meses</h3>';
  if (!(avg > 0)) return h + '<p class="muted">Sin movimientos en los últimos 6 meses.</p></div>';
  var diff = cur - avg;
  var pct = diff / avg * 100;
  var good = d.kind === 'expense' ? diff < -0.005 : diff > 0.005;
  var bad = d.kind === 'expense' ? diff > 0.005 : diff < -0.005;
  var cls = good ? 'pos' : bad ? 'neg' : '';
  var arrow = diff > 0.005 ? '▲' : diff < -0.005 ? '▼' : '—';
  var pctTxt = (pct >= 0 ? '+' : '') + pct.toFixed(0) + '%';
  h += '<div class="cmp-row"><span>Promedio</span><span>' + fmt(avg) + ' → <b>' + fmt(cur) + '</b></span>' +
    '<span class="' + cls + '">' + arrow + ' ' + fmt(diff) + ' (' + pctTxt + ')</span></div>';
  h += '<p class="small">' + (good ? (d.kind === 'expense' ? 'Este mes va abajo del promedio.' : 'Este mes va arriba del promedio.')
    : bad ? (d.kind === 'expense' ? 'Este mes va arriba del promedio.' : 'Este mes va abajo del promedio.')
    : 'Este mes va igual que el promedio.') + '</p></div>';
  return h;
}
/* Desglose por subcategoría: primero "Todas" (100% con el total) y luego
   cada subcategoría con su % e importe, de mayor a menor. */
function catSubHTML(d, txs, total) {
  var h = '<div class="card"><h3>Por subcategoría</h3>';
  if (!(total > 0)) return h + '<p class="muted">Sin movimientos este mes.</p></div>';
  var bySub = {};
  txs.forEach(function (t) {
    var s = (t.subcategory || '').trim() || 'Sin subcategoría';
    bySub[s] = (bySub[s] || 0) + (+t.amount || 0);
  });
  var rows = Object.keys(bySub).map(function (k) { return { name: k, value: bySub[k] }; })
    .sort(function (a, b) { return b.value - a.value; });
  function subRow(name, value) {
    var pct = Math.round(value / total * 100);
    return '<div class="budget"><div class="bhead"><span>' + esc(name) + ' · ' + pct + '%</span><span>' + fmt(value) + '</span></div>' +
      '<div class="bar' + (d.kind === 'expense' ? ' exp' : '') + '"><div style="width:' + Math.min(100, pct) + '%"></div></div></div>';
  }
  h += subRow('Todas', total);
  rows.forEach(function (r) { h += subRow(r.name, r.value); });
  return h + '</div>';
}
/* Gráfica de línea SVG con el total de la categoría en los últimos 8 meses;
   el mes mostrado es el último punto. Mismo estilo que la línea de
   Patrimonio (v10): rejilla, etiquetas de mes y valor en el último punto.
   Línea y puntos azules en ingresos, rojos en gastos. */
function catLineChartHTML(d) {
  var months = [];
  for (var i = 7; i >= 0; i--) months.push(shiftMonth(d.month, -i));
  var pts = months.map(function (ym) { return { ym: ym, total: catMonthTotal(d.name, d.kind, ym) }; });
  var h = '<div class="card"><h3>Últimos 8 meses</h3>';
  var max = 0;
  pts.forEach(function (p) { max = Math.max(max, p.total); });
  if (!max) return h + '<p class="muted">Sin movimientos en los últimos 8 meses.</p></div>';
  max = max * 1.15;
  var W = 360, H = 200, padL = 58, padR = 10, padT = 26, padB = 22;
  var plotW = W - padL - padR, plotH = H - padT - padB;
  function X(i) { return padL + (pts.length === 1 ? plotW / 2 : i / (pts.length - 1) * plotW); }
  function Y(v) { return padT + (1 - v / max) * plotH; }
  var lineCls = d.kind === 'income' ? 'nw-line' : 'cat-line-exp';
  var svg = '<svg class="chart line" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Total mensual de ' + esc(d.name) + ' en los últimos 8 meses">';
  [0, 1, 2].forEach(function (g) {
    var v = max * g / 2;
    var y = Y(v);
    svg += '<line class="grid" x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '"/>';
    svg += '<text class="ylab" x="' + (padL - 4) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="end">' + esc(fmtShort(v)) + '</text>';
  });
  svg += '<polyline class="' + lineCls + '" points="' + pts.map(function (p, i) { return X(i).toFixed(1) + ',' + Y(p.total).toFixed(1); }).join(' ') + '"/>';
  pts.forEach(function (p, i) {
    var last = i === pts.length - 1;
    var cls = last ? (d.kind === 'income' ? 'pt-last' : 'pt-last-exp') : (d.kind === 'income' ? 'pt' : 'pt-exp');
    svg += '<circle class="' + cls + '" cx="' + X(i).toFixed(1) + '" cy="' + Y(p.total).toFixed(1) + '" r="' + (last ? 5 : 3.5) + '" data-ym="' + esc(p.ym) + '" data-total="' + Math.round(p.total * 100) / 100 + '"/>';
    if (last) svg += '<text class="vlab lastval" x="' + X(i).toFixed(1) + '" y="' + Math.max(12, Y(p.total) - 10).toFixed(1) + '" text-anchor="end">' + esc(fmtShort(p.total)) + '</text>';
    /* Ronda dic 2026 (v13): igual que en Patrimonio — la última etiqueta
       va anclada al final para no cortarse, y se salta la etiqueta par
       anterior para que no se solape con ella. */
    if ((i % 2 === 0 && i !== pts.length - 2) || last) {
      var mp = p.ym.split('-');
      svg += '<text class="mlab" x="' + X(i).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="' + (last ? 'end' : 'middle') + '">' + MES_CORTO[+mp[1] - 1] + ' ' + mp[0].slice(2) + '</text>';
    }
  });
  svg += '</svg>';
  return h + svg + '<p class="small">Total de ' + esc(d.name) + ' por mes (solo flujo real). El punto más reciente (●) es ' + esc(monthLabel(d.month)) + '.</p></div>';
}
/* Lista de movimientos de la categoría en el mes, agrupados por día (más
   reciente primero). Reutiliza txRowHTML: al tocar un movimiento se abre
   su edición, como en el resto de la app; el importe va en azul si es
   ingreso y en rojo si es gasto. */
function catTxsHTML(d, txs) {
  var h = '<div class="card"><h3>Movimientos · ' + esc(monthLabel(d.month)) + '</h3>';
  if (!txs.length) return h + '<p class="muted">Sin movimientos este mes.</p></div>';
  var byDay = {};
  txs.forEach(function (t) {
    var day = dateOnly(t.date);
    (byDay[day] = byDay[day] || []).push(t);
  });
  Object.keys(byDay).sort().reverse().forEach(function (day) {
    var dayTxs = byDay[day];
    var net = dayTxs.reduce(function (a, t) { return a + (t.type === 'income' ? +t.amount : -(+t.amount || 0)); }, 0);
    h += '<div class="dayhead">' + esc(dayLabel(day)) + '<span class="sum">' + fmt(net) + '</span></div>';
    dayTxs.forEach(function (t) { h += txRowHTML(t); });
  });
  return h + '</div>';
}

/* ---------- Cuentas ---------- */
function renderAccounts() {
  /* v15: igual que renderStats: se llama directo al abrir el detalle de
     cuenta, cambiar su pestaña/mes/año o gestionar cuentas. */
  saveUIState();
  if (accountsView === 'detail' && detailAccId && curAccounts()[detailAccId]) { renderAccountDetail(); return; }
  if (accountsView === 'manage') { renderManageAccounts(); return; }
  renderAccountsList();
}
function accMenuHTML(id, a) {
  if (openAccMenuId !== id) return '';
  var jid = escJsAttr(id);
  return '<div class="accmenu">' +
    '<button type="button" onclick="event.stopPropagation(); openAccountDetail(\'' + jid + '\')">Ver detalle</button>' +
    '<button type="button" onclick="event.stopPropagation(); openEditAccount(\'' + jid + '\')">Editar</button>' +
    '<button type="button" onclick="event.stopPropagation(); reconcileAccount(\'' + jid + '\')">✓ Marcar saldo verificado</button>' +
    '<button type="button" onclick="event.stopPropagation(); adjustBalance(\'' + jid + '\')">Modificar saldo</button>' +
    '<button type="button" onclick="event.stopPropagation(); toggleAccountVisible(\'' + jid + '\')">' + (accVisible(a) ? 'Ocultar' : 'Mostrar') + '</button>' +
    '<button type="button" class="danger-item" onclick="event.stopPropagation(); deleteAccount(\'' + jid + '\')">Eliminar</button>' +
    '</div>';
}
function toggleAccGroup(t) { collapsedGroups[t] = !collapsedGroups[t]; renderAccounts(); }
function renderAccountsList() {
  var bals = balances();
  var accs = curAccounts();
  var grouped = {};
  Object.entries(accs).forEach(function (kv) {
    var a = kv[1]; a._id = kv[0];
    if (!accVisible(a)) return; /* las ocultas no salen aquí (sí en Gestionar cuentas) */
    (grouped[a.type || 'other'] = grouped[a.type || 'other'] || []).push(a);
  });
  var html = '<div class="acchead"><h2>Cuentas</h2><div class="acchead-btns">' +
    '<button class="btn small ghost" type="button" onclick="exportExcel()">Descargar Excel</button>' +
    '<button class="btn small ghost" type="button" onclick="showManageAccounts()">Gestionar cuentas</button>' +
    '</div></div>';
  html += '<p class="small">Los saldos de tarjetas son una aproximación; verificar en el teléfono.</p>';
  /* Resumen Capital / A deber / Balance (ronda dic 2026 v6, como la app
     original de Victor): solo cuentas visibles en esta lista y con
     "Incluir en el Total". Capital = saldos de las cuentas que NO son
     tarjeta de crédito; A deber = deudas de tarjetas (positivo,
     max(0, -saldo) por tarjeta); Balance = Capital − A deber. */
  var cap = 0, owe = 0;
  Object.keys(grouped).forEach(function (t) {
    grouped[t].forEach(function (a) {
      if (!accIncluded(a)) return;
      var b = bals[a._id] || 0;
      /* v32 (C1): saldo positivo en tarjeta suma a Capital (como el
         Dashboard); la deuda sigue siendo solo el saldo negativo. */
      if (t === 'credit') { owe += (b < 0 ? -b : 0); cap += (b > 0 ? b : 0); }
      else cap += b;
    });
  });
  html += '<div class="summary">' +
    '<div class="box"><span>Capital</span><b class="pos">' + fmt(cap) + '</b></div>' +
    '<div class="box"><span>A deber</span><b class="neg">' + fmt(owe) + '</b></div>' +
    '<div class="box"><span>Balance</span><b>' + fmt(cap - owe) + '</b></div>' +
    '</div>';
  var types = Object.keys(grouped).sort();
  if (!types.length) html += '<div class="card muted">Aún no tienes cuentas visibles. Crea una en "Gestionar cuentas" o importa tu Excel.</div>';
  types.forEach(function (t) {
    var list = grouped[t];
    /* Total del grupo: solo cuentas con "Incluir en el Total". En tarjetas
       de crédito se muestra como "Saldo a pagar: $ X" (positivo), no como
       un total negativo (ronda dic 2026, punto 3 nuevo). */
    var groupTotal = list.reduce(function (s, a) { return s + (accIncluded(a) ? (bals[a._id] || 0) : 0); }, 0);
    var groupTotalHTML;
    if (t === 'credit') {
      var groupPay = list.reduce(function (s, a) {
        if (!accIncluded(a)) return s;
        var b = bals[a._id] || 0;
        return s + (b < 0 ? -b : 0);
      }, 0);
      groupTotalHTML = '<b class="accgroup-total neg">Saldo a pagar: ' + fmt(groupPay) + '</b>';
    } else {
      groupTotalHTML = '<b class="accgroup-total">' + fmt(groupTotal) + '</b>';
    }
    html += '<div class="accgroup"><div class="accgroup-head" onclick="toggleAccGroup(\'' + escJsAttr(t) + '\')"><span class="accgroup-ic">' + accountTypeIcon(t) + '</span>' +
      '<span class="accgroup-name">' + esc(accountTypeLabel(t)) + '</span>' +
      '<span class="accgroup-meta">' + list.length + (list.length === 1 ? ' cuenta' : ' cuentas') + '</span>' +
      groupTotalHTML + '<span class="collapse-chev">' + (collapsedGroups[t] ? '▸' : '▾') + '</span></div>' +
      '<div class="accgroup-rows' + (collapsedGroups[t] ? ' collapsed' : '') + '">';
    list.forEach(function (a) {
      var bal = bals[a._id] || 0;
      var balHTML = t === 'credit'
        ? '<div class="bal"><span class="credit-only">Saldo a pagar: ' + fmt(bal < 0 ? -bal : 0) + '</span></div>'
        : '<div class="bal">' + fmt(bal) + '</div>';
      var aid = escJsAttr(a._id);
      var recTag = reconciledTagHTML(a, false);
      html += '<div class="accrow" onclick="openAccountDetail(\'' + aid + '\')"><div class="accinfo"><b>' + esc(a.name) + '</b>' +
        (accDescription(a) ? '<span class="sub">' + esc(accDescription(a)) + '</span>' : '') + recTag + '</div>' +
        balHTML +
        '<div class="accmenu-wrap"><button class="kebab" type="button" aria-label="Opciones de la cuenta" onclick="event.stopPropagation(); toggleAccMenu(\'' + aid + '\')">⋯</button>' +
        accMenuHTML(a._id, a) + '</div></div>';
    });
    html += '</div></div>';
  });
  $('accountsContent').innerHTML = html;
}
function showManageAccounts() { accountsView = 'manage'; openAccMenuId = null; renderAccounts(); syncBackSentinel(); }
function showAccountsList() { accountsView = 'list'; detailAccId = null; openAccMenuId = null; renderAccounts(); syncBackSentinel(); }
function toggleAccMenu(id) {
  openAccMenuId = openAccMenuId === id ? null : id;
  renderAccounts();
}
function closeAccMenu() {
  if (!openAccMenuId) return;
  openAccMenuId = null;
  if (currentTab === 'accounts' && accountsView === 'list') renderAccounts();
}
function reconciledDaysAgo(a) {
  if (!a || !a.reconciledAt) return null;
  var diff = Date.now() - (+a.reconciledAt || 0);
  return Math.max(0, Math.floor(diff / 86400000));
}
function reconciledTagHTML(a) {
  var d = reconciledDaysAgo(a);
  if (d === null) return '';
  if (d === 0) return '<span class="reconcile-tag fresh">✓ Verificado hoy</span>';
  if (d === 1) return '<span class="reconcile-tag">✓ Hace 1 día</span>';
  return '<span class="reconcile-tag">✓ Hace ' + d + ' d</span>';
}
function reconciledStatusText(a) {
  var d = reconciledDaysAgo(a);
  if (d === null) return 'Saldo sin conciliar aún';
  if (d === 0) return '✓ Saldo verificado hoy';
  if (d === 1) return '✓ Verificado hace 1 día';
  return '✓ Verificado hace ' + d + ' días';
}
function reconcileAccount(id) {
  var a = curAccounts()[id];
  if (!a) return;
  openAccMenuId = null;
  dbUpdate(basePath() + '/accounts/' + id, { reconciledAt: Date.now() }).then(function () {
    showToast('Saldo de "' + a.name + '" verificado hoy', 'ok');
  });
}
function toggleAccountVisible(id) {
  var a = curAccounts()[id];
  if (!a) return;
  openAccMenuId = null;
  dbUpdate(basePath() + '/accounts/' + id, { visible: !accVisible(a) });
}
function countAccountTxs(id) {
  return Object.values(curTransactions()).filter(function (t) { return t.accountId === id; }).length;
}
function deleteAccount(id) {
  var a = curAccounts()[id];
  if (!a) return;
  openAccMenuId = null;
  var n = countAccountTxs(id);
  if (n > 0) { alert('No se puede eliminar "' + a.name + '" porque tiene ' + n + ' movimiento' + (n === 1 ? '' : 's') + '. Elimina primero sus movimientos.'); return; }
  if (!confirm('¿Eliminar la cuenta "' + a.name + '"? No tiene movimientos.')) return;
  dbRemove(basePath() + '/accounts/' + id);
}

/* ----- Gestión de cuentas (punto 8): todas, incluidas las ocultas ----- */
function renderManageAccounts() {
  var bals = balances();
  var accs = Object.entries(curAccounts()).map(function (kv) { var a = kv[1]; a._id = kv[0]; return a; })
    .sort(function (x, y) { return (x.type || '').localeCompare(y.type || '') || (x.name || '').localeCompare(y.name || ''); });
  var html = '<div class="acchead"><button class="backbtn" type="button" aria-label="Volver" onclick="showAccountsList()">' + BACK_ICON_SVG + '</button><h2>Gestionar cuentas</h2></div>';
  if (!accs.length) html += '<div class="card muted">Aún no tienes cuentas.</div>';
  accs.forEach(function (a) {
    html += '<div class="accrow manage-row"><div class="accinfo"><b>' + esc(a.name) + ' ' +
      (accVisible(a) ? '' : '<span class="badge-hidden">Oculta</span>') + '</b>' +
      '<span class="sub">' + esc(accountTypeLabel(a.type)) + (accIncluded(a) ? '' : ' · No incluida en el Total') + '</span></div>' +
      '<div class="bal">' + fmt(bals[a._id] || 0) + '</div>' +
      '<div class="manage-btns">' +
      '<button class="btn small ghost" type="button" onclick="openEditAccount(\'' + escJsAttr(a._id) + '\')">Editar</button>' +
      '<button class="btn small ghost" type="button" onclick="toggleAccountVisible(\'' + escJsAttr(a._id) + '\')">' + (accVisible(a) ? 'Ocultar' : 'Mostrar') + '</button>' +
      '<button class="btn small danger" type="button" onclick="deleteAccount(\'' + escJsAttr(a._id) + '\')">Eliminar</button>' +
      '</div></div>';
  });
  html += '<div class="card"><h3>Crear cuenta</h3>' +
    '<div class="field"><label for="mgAccName">Nombre</label><input id="mgAccName" type="text" placeholder="Ej. Santander débito"></div>' +
    '<div class="field"><label for="mgAccTypeBtn">Tipo</label>' +
    '<input type="hidden" id="mgAccType" value="cash">' +
    '<button type="button" id="mgAccTypeBtn" class="selectbtn" onclick="openMgAccTypePicker()"><span class="selectbtn-label">' + esc(accountTypeIcon('cash') + ' ' + accountTypeLabel('cash')) + '</span><span class="chev">▾</span></button></div>' +
    '<button class="btn" type="button" onclick="createAccount()">Crear cuenta</button></div>';
  $('accountsContent').innerHTML = html;
}

/* ----- Detalle / extracto por cuenta (punto 5) ----- */
function openAccountDetail(id) {
  setTimeout(syncBackSentinel, 0);
  if (!curAccounts()[id]) return;
  accountsView = 'detail'; detailAccId = id; detailTab = 'daily';
  detailMonth = currentMonth; detailYear = String(new Date().getFullYear());
  openAccMenuId = null;
  renderAccounts();
}
function accountTxList(id) {
  return Object.entries(curTransactions())
    .map(function (kv) { var t = kv[1]; t._id = kv[0]; return t; })
    .filter(function (t) { return t.accountId === id; })
    .sort(function (a, b) { return String(a.date).localeCompare(String(b.date)) || (a.createdAt || 0) - (b.createdAt || 0); });
}
function runningBalances(list, startBal) {
  var bal = +startBal || 0, map = {};
  list.forEach(function (t) { bal += signed(t); map[t._id] = bal; });
  return map;
}
function transferCounterpart(t) {
  if (!t || !t.transferId || !isTransfer(t)) return null;
  var wantType = t.type === 'transfer_out' ? 'transfer_in' : 'transfer_out';
  var found = null;
  Object.entries(curTransactions()).forEach(function (kv) {
    var x = kv[1];
    if (x && x.transferId === t.transferId && x.type === wantType && kv[0] !== t._id) found = { ...x, _id: kv[0] };
  });
  return found;
}
function renderAccountDetail() {
  var a = curAccounts()[detailAccId];
  if (!a) { showAccountsList(); return; }
  var bals = balances();
  var all = accountTxList(detailAccId);
  var runMap = runningBalances(all, a.initialBalance);
  var html = '<div class="acchead"><button class="backbtn" type="button" aria-label="Volver" onclick="showAccountsList()">' + BACK_ICON_SVG + '</button>' +
    '<h2>' + esc(a.name) + '</h2>' +
    '<button class="pencil" type="button" aria-label="Editar cuenta" onclick="openEditAccount(\'' + escJsAttr(detailAccId) + '\')">✎</button></div>';
  html += '<p class="small">' + esc(accountTypeLabel(a.type)) + (accDescription(a) ? ' · ' + esc(accDescription(a)) : '') + (accIncluded(a) ? '' : ' · No incluida en el Total') + '</p>';
  html += '<div class="reconcile-bar"><span>' + reconciledStatusText(a) + '</span>' +
    '<button class="btn small secondary" type="button" onclick="reconcileAccount(\'' + escJsAttr(detailAccId) + '\')">✓ Verificar hoy</button></div>';
  html += '<div class="subnav">' +
    '<button type="button" class="' + (detailTab === 'daily' ? 'active' : '') + '" onclick="setDetailTab(\'daily\')">Diario</button>' +
    '<button type="button" class="' + (detailTab === 'monthly' ? 'active' : '') + '" onclick="setDetailTab(\'monthly\')">Mensual</button>' +
    '<button type="button" class="' + (detailTab === 'yearly' ? 'active' : '') + '" onclick="setDetailTab(\'yearly\')">Anual</button>' +
    '</div>';
  if (detailTab === 'daily') {
    html += '<div class="monthnav"><button type="button" onclick="detailShiftMonth(-1)">&#8249;</button>' +
      '<span class="label">' + esc(monthLabel(detailMonth)) + '</span>' +
      '<button type="button" onclick="detailShiftMonth(1)">&#8250;</button></div>';
    var period = all.filter(function (t) { return monthOf(t.date) === detailMonth; });
    html += detailSummaryHTML(period, bals[detailAccId] || 0);
    var byDay = {};
    period.forEach(function (t) { (byDay[dateOnly(t.date)] = byDay[dateOnly(t.date)] || []).push(t); });
    var days = Object.keys(byDay).sort().reverse();
    if (!days.length) html += '<div class="card muted">Sin movimientos en este mes.</div>';
    days.forEach(function (day) {
      /* Encabezado tocable (ronda dic 2026 v7): abre el formulario con la
         fecha de ese día y esta cuenta ya precargadas. */
      html += '<button type="button" class="dayhead dayhead-btn" onclick="openFormWithDate(\'' + escJsAttr(day) + '\', \'' + escJsAttr(detailAccId) + '\')" aria-label="Agregar gasto el ' + esc(dayLabel(day)) + ' en ' + esc(a.name) + '">' + esc(dayLabel(day)) + '<span class="dayhead-plus" aria-hidden="true">+</span></button>';
      byDay[day].slice().reverse().forEach(function (t) { html += detailRowHTML(t, runMap); });
    });
  } else if (detailTab === 'monthly') {
    html += '<div class="monthnav"><button type="button" onclick="detailShiftYear(-1)">&#8249;</button>' +
      '<span class="label">' + esc(detailYear) + '</span>' +
      '<button type="button" onclick="detailShiftYear(1)">&#8250;</button></div>';
    html += aggregateListHTML(all, 'month', detailYear);
  } else {
    html += aggregateListHTML(all, 'year', null);
  }
  $('accountsContent').innerHTML = html;
}
function setDetailTab(tab) { detailTab = tab; renderAccounts(); }
function detailShiftMonth(n) { detailMonth = shiftMonth(detailMonth, n); renderAccounts(); }
function detailShiftYear(n) { detailYear = String(+detailYear + n); renderAccounts(); }
function detailSummaryHTML(period, currentBal) {
  var dep = 0, ret = 0;
  period.forEach(function (t) {
    var s = signed(t);
    if (s >= 0) dep += s; else ret += -s;
  });
  return '<div class="summary">' +
    '<div class="box"><span>Depósito</span><b class="pos">' + fmt(dep) + '</b></div>' +
    '<div class="box"><span>Retiro</span><b class="neg">' + fmt(ret) + '</b></div>' +
    '<div class="box"><span>Flujo neto</span><b class="' + (dep - ret >= 0 ? 'pos' : 'neg') + '">' + fmt(dep - ret) + '</b></div>' +
    '<div class="box"><span>Saldo</span><b>' + fmt(currentBal) + '</b></div>' +
    '</div>';
}
function detailRowHTML(t, runMap) {
  var s = signed(t);
  var cls = s >= 0 ? 'income' : 'expense';
  var amt = (s >= 0 ? '+' : '−') + fmt(Math.abs(s));
  var title, sub;
  if (isTransfer(t)) {
    var other = transferCounterpart(t);
    var otherName = other ? accountName(other.accountId) : '¿?';
    var from = t.type === 'transfer_out' ? accountName(t.accountId) : otherName;
    var to = t.type === 'transfer_out' ? otherName : accountName(t.accountId);
    title = 'Transferencia';
    sub = esc(from) + ' → ' + esc(to);
  } else {
    title = t.category || 'General';
    sub = esc(accountName(t.accountId)) + (t.subcategory ? ' · ' + esc(t.subcategory) : '') + (t.note ? ' · ' + esc(t.note) : '');
  }
  return '<button type="button" class="txrow" onclick="editTx(\'' + escJsAttr(t._id) + '\')">' +
    '<span class="cat"><b>' + esc(title) + '</b><span>' + sub + '</span></span>' +
    '<span class="amtcol"><span class="amt ' + cls + '">' + amt + '</span>' +
    '<span class="runbal">Saldo ' + fmt(runMap[t._id] || 0) + '</span></span></button>';
}
function aggregateListHTML(all, level, year) {
  var groups = {};
  all.forEach(function (t) {
    var key = level === 'month' ? monthOf(t.date) : String(t.date).slice(0, 4);
    if (level === 'month' && year && !key.startsWith(year + '-')) return;
    groups[key] = groups[key] || { dep: 0, ret: 0 };
    var s = signed(t);
    if (s >= 0) groups[key].dep += s; else groups[key].ret += -s;
  });
  var keys = Object.keys(groups).sort().reverse();
  if (!keys.length) return '<div class="card muted">Sin movimientos.</div>';
  var html = '';
  keys.forEach(function (k) {
    var g = groups[k];
    var label = level === 'month' ? monthLabel(k) : k;
    var go = level === 'month'
      ? 'onclick="goDetailMonth(\'' + esc(k) + '\')"'
      : 'onclick="goDetailYear(\'' + esc(k) + '\')"';
    html += '<button type="button" class="txrow" ' + go + '>' +
      '<span class="cat"><b>' + esc(label) + '</b><span>Depósito ' + fmt(g.dep) + ' · Retiro ' + fmt(g.ret) + '</span></span>' +
      '<span class="amt ' + (g.dep - g.ret >= 0 ? 'income' : 'expense') + '">' + fmt(g.dep - g.ret) + '</span></button>';
  });
  return html;
}
function goDetailMonth(ym) { detailMonth = ym; detailTab = 'daily'; renderAccounts(); }
function goDetailYear(y) { detailYear = y; detailTab = 'monthly'; renderAccounts(); }

/* ----- Editar cuenta (punto 6) ----- */
function openEditAccount(id) {
  setTimeout(syncBackSentinel, 0);
  var a = curAccounts()[id];
  if (!a) return;
  editingAccId = id;
  openAccMenuId = null;
  $('accEditTitle').textContent = 'Editar cuenta';
  $('aeType').value = a.type || 'other';
  syncAeTypeBtn();
  $('aeName').value = a.name || '';
  $('aeInitial').value = String(Math.round((balances()[id] || 0) * 100) / 100);
  $('aeDesc').value = accDescription(a);
  $('aeInclude').checked = accIncluded(a);
  $('aeVisible').checked = accVisible(a);
  $('accEditMsg').textContent = '';
  $('accEditModal').classList.remove('hidden');
}
function closeAccEdit() { $('accEditModal').classList.add('hidden'); editingAccId = null; syncBackSentinel(); }
async function saveAccountEdit() {
  if (!editingAccId) return;
  var id = editingAccId;
  var name = ($('aeName').value || '').trim();
  if (!name) { $('accEditMsg').textContent = 'Escribe el nombre de la cuenta.'; return; }
  var target = parseAmount($('aeInitial').value);
  if (isNaN(target)) { $('accEditMsg').textContent = 'Escribe un número válido en Dinero inicial.'; return; }
  var cur = balances()[id] || 0;
  var diff = Math.round((target - cur) * 100) / 100;
  try {
    var bp = basePath();
    var updates = {};
    updates[bp + '/accounts/' + id + '/name'] = name;
    updates[bp + '/accounts/' + id + '/type'] = $('aeType').value;
    updates[bp + '/accounts/' + id + '/description'] = ($('aeDesc').value || '').trim();
    updates[bp + '/accounts/' + id + '/includeInTotal'] = $('aeInclude').checked;
    updates[bp + '/accounts/' + id + '/visible'] = $('aeVisible').checked;
    if (diff !== 0) {
      /* El saldo siempre se calcula por suma de movimientos: el cambio se
         registra como un ajuste "Modificar saldo" por la diferencia. */
      updates[bp + '/transactions/' + uid()] = {
        date: todayISO(), accountId: id, category: 'Modificar saldo', subcategory: '',
        note: 'Ajuste de saldo inicial', amount: Math.abs(diff),
        type: diff > 0 ? 'income' : 'expense', tag: '', description: '', createdAt: Date.now()
      };
    }
    await dbUpdate(updates);
    closeAccEdit();
  } catch (e) { $('accEditMsg').textContent = 'No se pudo guardar: ' + (e.message || e); }
}
function createAccount() {
  var nameEl = $('mgAccName') || $('newAccName');
  var typeEl = $('mgAccType') || $('newAccType');
  var name = (nameEl && nameEl.value || '').trim();
  var type = (typeEl && typeEl.value) || 'other';
  if (!name) { alert('Escribe el nombre de la cuenta.'); return; }
  var id = uid();
  dbSet(basePath() + '/accounts/' + id, { name: name, type: type, includeInTotal: true, visible: true, description: '', createdAt: Date.now() });
}
function adjustBalance(accId) {
  openAccMenuId = null;
  var bals = balances();
  var cur = bals[accId] || 0;
  var input = prompt('Saldo nuevo deseado para ' + accountName(accId) + ' (saldo actual: ' + fmt(cur) + ')', String(Math.round(cur * 100) / 100));
  if (input === null || input === '') return;
  var target = parseAmount(input);
  if (isNaN(target)) { alert('Escribe un número válido.'); return; }
  var diff = Math.round((target - cur) * 100) / 100;
  if (diff === 0) return;
  var tx = {
    date: todayISO(), accountId: accId, category: 'Modificar saldo', subcategory: '',
    note: 'Ajuste de saldo', amount: Math.abs(diff),
    type: diff > 0 ? 'income' : 'expense', tag: '', description: '', createdAt: Date.now()
  };
  dbSet(basePath() + '/transactions/' + uid(), tx);
}
function editBudget(cat) {
  var cur = getBudgetLimit(cat);
  var input = prompt('Límite mensual para "' + cat + '" (0 = sin límite)', String(cur));
  if (input === null || input === '') return;
  var lim = parseAmount(input);
  if (isNaN(lim) || lim < 0) { alert('Escribe un número válido.'); return; }
  var key = encodeBudgetKey(cat);
  if (lim === 0) dbRemove(basePath() + '/budgets/' + key);
  else dbSet(basePath() + '/budgets/' + key, { limit: lim });
}

/* ---------- Exportar a Excel (punto 7) ---------- */
var EXPORT_HEADERS = ['Según un período', 'Cuentas', 'Categoría', 'Subcategorías', 'Nota', 'MXN', 'Ingreso/Gasto', 'Etiqueta', 'Descripción', 'Importe', 'Moneda', 'Cuentas'];
var EXPORT_TYPE_LABELS = { income: 'Ingreso', expense: 'Gastos', transfer_in: 'Dinero ingresado', transfer_out: 'Dinero gastado' };
function txDateTime(t) {
  var d = String(t.date || '').slice(0, 10);
  if (!d) return '';
  var m = String(t.date || '').match(/T(\d{2}:\d{2}:\d{2})/);
  return d + ' ' + (m ? m[1] : '00:00:00');
}
function buildExportRows(txs, accs, currency) {
  /* Función pura y comprobable: encabezados exactos + 1 fila por movimiento
     (las transferencias ya son 2 movimientos espejo en los datos). */
  var rows = [EXPORT_HEADERS.slice()];
  var sorted = txs.slice().sort(function (a, b) {
    return String(b.date).localeCompare(String(a.date)) || (b.createdAt || 0) - (a.createdAt || 0);
  });
  sorted.forEach(function (t) {
    var amt = Math.round((+t.amount || 0) * 100) / 100;
    rows.push([
      txDateTime(t),
      (accs[t.accountId] && accs[t.accountId].name) || 'Sin cuenta',
      t.category || '', t.subcategory || '', t.note || '',
      amt,
      EXPORT_TYPE_LABELS[t.type] || '',
      t.tag || '', t.description || '',
      amt,
      currency || 'MXN',
      amt
    ]);
  });
  return rows;
}
async function exportExcel() {
  try {
    await loadXLSX();
    var txs = Object.entries(curTransactions()).map(function (kv) { var t = kv[1]; t._id = kv[0]; return t; });
    var rows = buildExportRows(txs, curAccounts(), profile.currency);
    var ws = XLSX.utils.aoa_to_sheet(rows);
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Movimientos');
    XLSX.writeFile(wb, 'ControlGastos.xlsx');
  } catch (e) { alert('No se pudo descargar el Excel: ' + (e.message || e)); }
}


/* ---------- Recurrentes (v39): gestionar plantillas ---------- */
function showRecurring() { moreView = 'recurring'; render(); syncBackSentinel(); }
function recFreqLabel(f) { return { daily: 'Diario', weekly: 'Semanal', monthly: 'Mensual' }[f] || 'Mensual'; }
function renderRecurring() {
  var recMap = curRecurring();
  var curWName = currentWalletId === 'personal' ? 'Mi cartera' : ((walletData[currentWalletId] && walletData[currentWalletId].name) || 'Cartera conjunta');
  var html = '<div class="acchead"><button class="backbtn" type="button" aria-label="Volver" onclick="showMoreMain()">' + BACK_ICON_SVG + '</button><h2>Recurrentes</h2></div>';
  html += '<p class="small">Cartera activa: <b>' + esc(curWName) + '</b>. Al crear o reactivar un recurrente, la próxima fecha siempre queda en el futuro: nunca se generan movimientos hacia atrás. Eliminar una plantilla no borra los movimientos ya generados.</p>';
  var ids = Object.keys(recMap).sort(function (a, b) {
    var ta = recMap[a] || {}, tb = recMap[b] || {};
    if (!!ta.active !== !!tb.active) return ta.active ? -1 : 1;
    return String(ta.nextDate || '') < String(tb.nextDate || '') ? -1 : 1;
  });
  if (!ids.length) html += '<div class="card muted">Aún no hay recurrentes en esta cartera. Crea uno al capturar un ingreso o gasto con la opción "Repetir cada".</div>';
  ids.forEach(function (id) {
    var t = recMap[id] || {};
    var isInc = t.kind === 'income';
    var title = (t.description || t.note || t.category || 'Recurrente');
    html += '<div class="card">' +
      '<div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline">' +
      '<b>' + esc(title) + '</b>' +
      '<span style="font-weight:700;color:' + (isInc ? '#42a5f5' : '#ef5350') + '">' + (isInc ? '+' : '−') + fmt(t.amount || 0) + '</span></div>' +
      '<p class="small" style="margin:6px 0">' + esc(t.category || 'General') + (t.subcategory ? ' · ' + esc(t.subcategory) : '') +
      ' · ' + esc(accountName(t.accountId)) + '<br>' + recFreqLabel(t.frequency) +
      ' · Próxima fecha: <b>' + esc(String(t.nextDate || '—').slice(0, 10)) + '</b>' +
      ' · ' + (t.active ? 'Activa' : 'Pausada') + '</p>' +
      '<div class="btnrow">' +
      '<button class="btn secondary" type="button" onclick="toggleRecurring(\'' + escJsAttr(id) + '\')">' + (t.active ? 'Pausar' : 'Reactivar') + '</button>' +
      '<button class="btn ghost" type="button" onclick="editRecurring(\'' + escJsAttr(id) + '\')">Editar</button>' +
      '<button class="btn danger" type="button" onclick="deleteRecurring(\'' + escJsAttr(id) + '\')">Eliminar</button>' +
      '</div></div>';
  });
  $('moreContent').innerHTML = html;
}
async function toggleRecurring(id) {
  var t = curRecurring()[id]; if (!t) return;
  var updates = {};
  var path = basePath() + '/recurring/' + id;
  if (t.active) {
    updates[path + '/active'] = false;
  } else {
    updates[path + '/active'] = true;
    /* Reactivar nunca rellena el pasado: si la fecha quedó atrás, salta a la primera futura. */
    if (String(t.nextDate || '') <= todayISO()) {
      var anchor = t.anchorDay || +String(t.nextDate || todayISO()).slice(8, 10) || 1;
      updates[path + '/nextDate'] = nextRecurringDate(String(t.nextDate || todayISO()).slice(0, 10), t.frequency || 'monthly', anchor);
    }
  }
  try { await dbUpdate(updates); render(); } catch (e) { alert('No se pudo actualizar: ' + (e.message || e)); }
}
async function editRecurring(id) {
  var t = curRecurring()[id]; if (!t) return;
  var amtStr = prompt('Monto del recurrente:', String(t.amount || ''));
  if (amtStr === null) return;
  var amt = parseFloat(String(amtStr).replace(/[$,\s]/g, ''));
  if (!isFinite(amt) || amt <= 0) { alert('Monto no válido.'); return; }
  var dateStr = prompt('Próxima fecha (AAAA-MM-DD):', String(t.nextDate || '').slice(0, 10));
  if (dateStr === null) return;
  dateStr = String(dateStr).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) { alert('Fecha no válida. Usa AAAA-MM-DD.'); return; }
  var dp = dateStr.split('-'), dy = +dp[0], dm = +dp[1], dd = +dp[2];
  var chkD = new Date(dy, dm - 1, dd);
  if (chkD.getFullYear() !== dy || chkD.getMonth() !== dm - 1 || chkD.getDate() !== dd) {
    alert('Esa fecha no existe en el calendario. Revisa mes y día.'); return;
  }
  var anchor = +dateStr.slice(8, 10) || t.anchorDay || 1;
  var next = dateStr;
  if (next <= todayISO()) next = nextRecurringDate(dateStr, t.frequency || 'monthly', anchor);
  var path = basePath() + '/recurring/' + id;
  var updates = {};
  updates[path + '/amount'] = amt;
  updates[path + '/nextDate'] = next;
  updates[path + '/anchorDay'] = anchor;
  try { await dbUpdate(updates); render(); } catch (e) { alert('No se pudo guardar: ' + (e.message || e)); }
}
async function deleteRecurring(id) {
  var t = curRecurring()[id]; if (!t) return;
  if (!confirm('¿Eliminar esta plantilla recurrente? Los movimientos ya generados NO se borran; solo deja de repetirse.')) return;
  try { await dbRemove(basePath() + '/recurring/' + id); render(); } catch (e) { alert('No se pudo eliminar: ' + (e.message || e)); }
}

/* ---------- Más (ajustes, respaldo, carteras) ---------- */
function renderMore() {
  if (moreView === 'categories') { renderCategories(); return; }
  if (moreView === 'wallets') { renderWalletsManager(); return; }
  if (moreView === 'recurring') { renderRecurring(); return; }
  var html = '';
  html += '<div class="card"><h3>Moneda</h3>' +
    '<div class="field"><label for="currencySelBtn">Moneda de la cartera</label>' +
    '<input type="hidden" id="currencySel" value="' + esc(profile.currency || 'MXN') + '">' +
    '<button type="button" id="currencySelBtn" class="selectbtn" onclick="openCurrencyPicker()"><span class="selectbtn-label">' + esc(profile.currency || 'MXN') + '</span><span class="chev">▾</span></button></div>' +
    '<p class="small">En esta versión solo cambia el símbolo y la etiqueta: no convierte los montos.</p>' +
    '<button class="btn secondary" type="button" onclick="saveCurrency()">Guardar moneda</button></div>';

  html += '<div class="card"><h3>Categorías</h3>' +
    '<p class="muted">Gestiona las categorías y subcategorías de tus ingresos y gastos. Son las que aparecen en el formulario de movimientos.</p>' +
    '<button class="btn secondary" type="button" onclick="showCategories()">Gestionar categorías</button></div>';


  var recCount = Object.keys(curRecurring()).length;
  html += '<div class="card"><h3>Recurrentes</h3>' +
    '<p class="muted">Movimientos que se repiten solos (diario, semanal o mensual) en esta cartera (' + recCount + (recCount === 1 ? ' plantilla' : ' plantillas') + '). Pausa, reactiva, edita o elimina plantillas; los movimientos ya generados no se borran.</p>' +
    '<button class="btn secondary" type="button" onclick="showRecurring()">Gestionar recurrentes</button></div>';

  var sharedCount = Object.keys(myWallets).length;
  html += '<div class="card"><h3>Carteras conjuntas</h3>' +
    '<p class="muted">Crea, renombra, elimina o sal de tus carteras compartidas (' + sharedCount + (sharedCount === 1 ? ' cartera compartida' : ' carteras compartidas') + ').</p>' +
    '<button class="btn" type="button" onclick="showWalletsManager()">Gestionar carteras</button></div>';

  html += '<div class="card"><h3>Archivo histórico (ahorro Firebase)</h3>' +
    '<p class="muted">Mueve años cerrados a un archivo separado sin cambiar ningún saldo, para que la app sincronice menos datos cada vez.</p>' +
    '<div class="btnrow"><button class="btn secondary" type="button" onclick="openArchiveYearPicker()">Archivar año cerrado</button>' +
    '<button class="btn ghost" type="button" onclick="openRestoreArchivePicker()">Restaurar año</button></div></div>';

  html += '<div class="card"><h3>Respaldo</h3>' +
    '<button class="btn" type="button" onclick="exportBackup()">Exportar respaldo (JSON)</button>' +
    '<button class="btn secondary" type="button" onclick="exportExcel()">Descargar Excel</button>' +
    '<div class="field"><label for="backupFile">Restaurar desde un respaldo JSON</label><input id="backupFile" type="file" accept=".json,application/json"></div>' +
    '<button class="btn secondary" type="button" onclick="openImport()">Importar Excel</button></div>';

  html += '<div class="card"><h3>Apariencia</h3>' +
    '<button class="btn ghost" type="button" onclick="toggleTheme()">Cambiar a modo ' + (theme === 'dark' ? 'claro' : 'oscuro') + '</button></div>';

  html += '<div class="card"><h3>Ayuda</h3>' +
    '<p class="muted">Toca + para agregar un ingreso, un gasto o una transferencia. En Trans. cambia de mes con las flechas y usa la búsqueda de arriba para filtrar la lista; los botones "Cuenta" y "Categoría" filtran el Diario y el Mensual (se combinan con la búsqueda) y "Limpiar" quita los filtros. Toca un movimiento para editarlo o eliminarlo. En Total toca una categoría para ponerle límite mensual. En Cuentas toca una cuenta para ver su detalle y su saldo por movimiento; el botón ⋯ abre sus opciones y "Gestionar cuentas" permite crear, editar, ocultar y eliminar cuentas. En Estad. elige el periodo (Semanal, Mensual, Anual o Según un período) y ves los pasteles con la comparativa con el periodo anterior; abajo están los "Últimos 6 meses" (ingresos vs gastos por mes), el "Top 5 gastos del periodo" y los "Gastos que se repiten", y al final "Patrimonio", la evolución de tu Balance mes a mes en los últimos 12 meses (es una estimación basada en tus movimientos). En el Calendario toca un día para ver sus movimientos y agregar un gasto ese día. En Más → Categorías gestionas tus categorías y subcategorías. Tocar la pestaña que ya está activa te regresa al inicio de esa sección. Todo se guarda en tu cuenta y se sincroniza entre dispositivos.</p></div>';

  html += '<div class="card"><button class="btn danger" type="button" onclick="logout()">Cerrar sesión</button></div>';
  $('moreContent').innerHTML = html;
  var bf = $('backupFile');
  if (bf) bf.addEventListener('change', importBackup);
}
/* ---------- Gestión de categorías (ronda dic 2026, punto 1) ---------- */
function showCategories() { moreView = 'categories'; editingCatNameId = null; ensureCategoriesSeeded(); render(); syncBackSentinel(); }
function showMoreMain() { moreView = 'main'; editingCatNameId = null; render(); syncBackSentinel(); }
function setCatKindView(kind) { catKindView = kind; render(); }
function toggleCatCollapse(id) { collapsedCats[id] = !collapsedCats[id]; render(); }
function catPath(id) { return basePath() + '/categories/' + id; }
function renderCategories() {
  ensureCategoriesSeeded();
  var list = sortedCategories(catKindView);
  var curWName = currentWalletId === 'personal' ? 'Mi cartera' : ((walletData[currentWalletId] && walletData[currentWalletId].name) || 'Cartera conjunta');
  var html = '<div class="acchead"><button class="backbtn" type="button" aria-label="Volver" onclick="showMoreMain()">' + BACK_ICON_SVG + '</button><h2>Categorías</h2></div>';
  html += '<p class="small">Cartera activa: <b>' + esc(curWName) + '</b>. Las categorías y subcategorías son independientes para cada cartera.</p>';
  html += '<div class="subnav">' +
    '<button type="button" class="' + (catKindView === 'expense' ? 'active' : '') + '" onclick="setCatKindView(\'expense\')">Gastos</button>' +
    '<button type="button" class="' + (catKindView === 'income' ? 'active' : '') + '" onclick="setCatKindView(\'income\')">Ingresos</button>' +
    '</div>';
  if (!list.length) html += '<div class="card muted">Aún no hay categorías de ' + (catKindView === 'expense' ? 'gasto' : 'ingreso') + '. Agrega una abajo.</div>';
  list.forEach(function (c, idx) {
    var n = countCategoryTxs(c.name, c.kind);
    var collapsed = !!collapsedCats[c._id];
    var subs = c.subcategories || [];
    html += '<div class="card catcard"><div class="cathead">' +
      '<button class="collapsebtn" type="button" aria-label="' + (collapsed ? 'Mostrar' : 'Ocultar') + ' subcategorías" onclick="toggleCatCollapse(\'' + esc(c._id) + '\')">' + (collapsed ? '▸' : '▾') + '</button>';
    if (editingCatNameId === c._id) {
      html += '<input id="catNameEdit" type="text" value="' + esc(c.name) + '">' +
        '<button class="btn small" type="button" onclick="saveCatName(\'' + esc(c._id) + '\')">Guardar</button>' +
        '<button class="btn small ghost" type="button" onclick="cancelCatNameEdit()">Cancelar</button>';
    } else {
      html += '<b class="catname">' + esc(c.name) + '</b>' +
        '<span class="small">' + subs.length + (subs.length === 1 ? ' subcategoría' : ' subcategorías') +
        (n > 0 ? ' · ' + n + (n === 1 ? ' movimiento' : ' movimientos') : '') + '</span>' +
        '<span class="catbtns">' +
        '<button type="button" aria-label="Subir" ' + (idx === 0 ? 'disabled' : '') + ' onclick="moveCategory(\'' + esc(c._id) + '\', -1)">↑</button>' +
        '<button type="button" aria-label="Bajar" ' + (idx === list.length - 1 ? 'disabled' : '') + ' onclick="moveCategory(\'' + esc(c._id) + '\', 1)">↓</button>' +
        '<button type="button" aria-label="Editar nombre" onclick="editCatName(\'' + esc(c._id) + '\')">✎</button>' +
        '<button type="button" class="danger-item" aria-label="Eliminar categoría" onclick="deleteCategory(\'' + esc(c._id) + '\')">🗑</button>' +
        '</span>';
    }
    html += '</div>';
    if (!collapsed) {
      html += '<div class="subchips">';
      subs.forEach(function (s) {
        html += '<span class="subchip">' + esc(s) + '<button type="button" aria-label="Quitar subcategoría" onclick="removeSubcategory(\'' + escJsAttr(c._id) + '\', \'' + escJsAttr(s) + '\')">×</button></span>';
      });
      html += '</div><div class="subadd"><input id="subInput-' + esc(c._id) + '" type="text" placeholder="Nueva subcategoría">' +
        '<button class="btn small secondary" type="button" onclick="addSubcategory(\'' + esc(c._id) + '\')">Agregar</button></div>';
    }
    html += '</div>';
  });
  html += '<div class="card"><h3>Agregar categoría</h3>' +
    '<div class="field"><label for="newCatName">Nombre</label><input id="newCatName" type="text" placeholder="Ej. Comida"></div>' +
    '<div class="field"><label for="newCatKindBtn">Tipo</label>' +
    '<input type="hidden" id="newCatKind" value="' + (catKindView === 'income' ? 'income' : 'expense') + '">' +
    '<button type="button" id="newCatKindBtn" class="selectbtn" onclick="openNewCatKindPicker()"><span class="selectbtn-label">' + (catKindView === 'income' ? 'Ingreso' : 'Gasto') + '</span><span class="chev">▾</span></button></div>' +
    '<div class="field"><label for="newCatSubs">Subcategorías (opcional, separadas por coma)</label><input id="newCatSubs" type="text" placeholder="Ej. Súper, Restaurante"></div>' +
    '<button class="btn" type="button" onclick="addCategory()">Agregar categoría</button></div>';
  $('moreContent').innerHTML = html;
}
/* Opciones de tipo de categoría nueva (antes era un <select> estático). */
var CAT_KIND_OPTIONS = [
  { value: 'expense', label: 'Gasto', icon: '💸' },
  { value: 'income', label: 'Ingreso', icon: '💰' }
];
function catKindLabel(v) { var o = CAT_KIND_OPTIONS.find(function (x) { return x.value === v; }); return o ? o.label : 'Gasto'; }
function openNewCatKindPicker() {
  openPicker({
    title: 'Tipo de categoría', options: CAT_KIND_OPTIONS, selected: $('newCatKind').value || 'expense', searchable: false,
    onPick: function (v) { $('newCatKind').value = v; setSelectBtnLabel('newCatKindBtn', catKindLabel(v)); }
  });
}
function addCategory() {
  var name = ($('newCatName').value || '').trim();
  var kind = $('newCatKind').value;
  if (!name) { alert('Escribe el nombre de la categoría.'); return; }
  if (name === 'Modificar saldo') { alert('"Modificar saldo" es una categoría del sistema y no se puede gestionar.'); return; }
  if (categoryByName(name, kind)) { alert('Ya existe una categoría de ' + (kind === 'expense' ? 'gasto' : 'ingreso') + ' con ese nombre.'); return; }
  var subs = ($('newCatSubs').value || '').split(',').map(function (s) { return s.trim(); }).filter(function (s) { return s; });
  subs = subs.filter(function (s, i) { return subs.indexOf(s) === i; });
  var order = sortedCategories(kind).reduce(function (m, c) { return Math.max(m, c.order || 0); }, -1) + 1;
  dbSet(catPath(uid()), { name: name, kind: kind, subcategories: subs, order: order });
}
function editCatName(id) { editingCatNameId = id; render(); }
function cancelCatNameEdit() { editingCatNameId = null; render(); }
function saveCatName(id) {
  var c = curCategories()[id];
  if (!c) return;
  var oldName = c.name;
  var name = ($('catNameEdit').value || '').trim();
  if (!name) { alert('Escribe el nombre de la categoría.'); return; }
  if (name === 'Modificar saldo') { alert('"Modificar saldo" es una categoría del sistema y no se puede gestionar.'); return; }
  var other = categoryByName(name, c.kind);
  if (other && other._id !== id) { alert('Ya existe una categoría de ' + (c.kind === 'expense' ? 'gasto' : 'ingreso') + ' con ese nombre.'); return; }
  editingCatNameId = null;
  if (oldName === name) { render(); return; }
  var bp = basePath();
  var updates = {};
  updates[catPath(id) + '/name'] = name;
  /* v16/v17: migrar movimientos, recurrentes y presupuesto dentro de la cartera activa */
  Object.entries(curTransactions()).forEach(function (kv) {
    var t = kv[1];
    if (t && t.type === c.kind && t.category === oldName) updates[bp + '/transactions/' + kv[0] + '/category'] = name;
  });
  Object.entries(curRecurring()).forEach(function (kv) {
    var r = kv[1];
    if (r && r.kind === c.kind && r.category === oldName) updates[bp + '/recurring/' + kv[0] + '/category'] = name;
  });
  if (c.kind === 'expense') {
    var curB = curBudgets();
    var oldKey = encodeBudgetKey(oldName);
    var newKey = encodeBudgetKey(name);
    var oldBudget = curB[oldKey] || curB[oldName];
    if (oldBudget) {
      /* v32 (C5): si el nombre nuevo ya tiene límite (fila de presupuesto
         sin categoría), se fusiona sumando ambos en vez de dejar dos
         filas: la vieja huérfana y la nueva. */
      var newExisting = curB[newKey] || curB[name];
      var mergedLimit = Math.round((((newExisting ? +newExisting.limit : 0) || 0) + (+oldBudget.limit || 0)) * 100) / 100;
      updates[bp + '/budgets/' + newKey] = { limit: mergedLimit };
      if (curB[name] && name !== newKey) updates[bp + '/budgets/' + name] = null;
      var oldPathKey = curB[oldKey] ? oldKey : oldName;
      if (oldPathKey !== newKey) updates[bp + '/budgets/' + oldPathKey] = null;
    }
  }
  dbUpdate(updates);
}
function deleteCategory(id) {
  var c = curCategories()[id];
  if (!c) return;
  var n = countCategoryTxs(c.name, c.kind);
  if (n > 0) { alert('No se puede eliminar "' + c.name + '" porque tiene ' + n + ' movimiento' + (n === 1 ? '' : 's') + '. Elimina primero sus movimientos.'); return; }
  if (!confirm('¿Eliminar la categoría "' + c.name + '"?')) return;
  dbRemove(catPath(id));
}
function moveCategory(id, dir) {
  var c = curCategories()[id];
  if (!c) return;
  var list = sortedCategories(c.kind);
  var idx = list.findIndex(function (x) { return x._id === id; });
  var targetIdx = idx + dir;
  if (idx < 0 || targetIdx < 0 || targetIdx >= list.length) return;
  var tmp = list[idx];
  list[idx] = list[targetIdx];
  list[targetIdx] = tmp;
  var updates = {};
  list.forEach(function (item, i) { updates[catPath(item._id) + '/order'] = i; });
  dbUpdate(updates);
}
function addSubcategory(id) {
  var c = curCategories()[id];
  if (!c) return;
  var input = $('subInput-' + id);
  var sub = (input && input.value || '').trim();
  if (!sub) { alert('Escribe la subcategoría.'); return; }
  var subs = (c.subcategories || []).slice();
  if (subs.indexOf(sub) >= 0) { alert('Esa subcategoría ya existe en "' + c.name + '".'); return; }
  subs.push(sub);
  dbUpdate(catPath(id), { subcategories: subs });
}
function removeSubcategory(id, sub) {
  var c = curCategories()[id];
  if (!c) return;
  var subs = (c.subcategories || []).filter(function (s) { return s !== sub; });
  dbUpdate(catPath(id), { subcategories: subs });
}

/* Opciones de moneda (antes era un <select> estático). */
var CURRENCY_OPTIONS = [
  { value: 'MXN', label: 'MXN' },
  { value: 'USD', label: 'USD' },
  { value: 'EUR', label: 'EUR' }
];
function openCurrencyPicker() {
  openPicker({
    title: 'Moneda de la cartera', options: CURRENCY_OPTIONS, selected: $('currencySel').value || 'MXN', searchable: false,
    onPick: function (v) { $('currencySel').value = v; setSelectBtnLabel('currencySelBtn', v); }
  });
}
function saveCurrency() {
  var c = $('currencySel').value;
  dbUpdate('users/' + currentUser.uid + '/profile', { currency: c })
    .then(function () { profile.currency = c; render(); });
}
function toggleTheme() {
  theme = theme === 'dark' ? 'light' : 'dark';
  document.body.classList.toggle('dark', theme === 'dark');
  try { localStorage.setItem('cg_theme', theme); } catch (e) { /* noop */ }
  render();
}
/* ---------- Archivo anual (v32, G5) ----------
   Archivo y restauración idempotentes y con verificación posterior:
   - Se lee SIEMPRE desde Firebase (movimientos y cuentas), no solo de la
     caché local: si la caché tiene movimientos del año que aún no están en
     Firebase (cola sin sincronizar), se aborta y se pide esperar.
   - Solo se mueven los movimientos que aún no están en el otro lado y el
     delta solo suma/resta lo efectivamente movido: reintentar no duplica.
   - El toast de éxito solo sale tras releer Firebase y comprobar que el
     año quedó donde debe y que cada initialBalance quedó como se esperaba.
   - restoreArchivedYear solo borra el nodo del archivo cuando la
     restauración ya está confirmada en Firebase. */
/* Espera a que la cola se vacíe de verdad: flushOutbox() devuelve
   enseguida si ya hay un flush en curso (pone flushAgain y el flush
   activo se re-ejecuta al final), así que un solo await no garantiza
   nada. Devuelve true si se vació antes del tope; si un ítem falla
   siempre (ver G2), expira y la verificación posterior lo detecta. */
function waitOutboxDrained(timeoutMs) {
  var deadline = Date.now() + (timeoutMs || 10000);
  return new Promise(function (resolve) {
    (function tick() {
      if (!flushing && outboxCount <= 0 && !memOutbox.length) return resolve(true);
      if (Date.now() > deadline) return resolve(false);
      setTimeout(tick, 60);
    })();
  });
}
async function openArchiveYearPicker() {
  var curYr = String(new Date().getFullYear());
  var counts = {};
  var fromFirebase = false;
  if (fbReady && fbDb && db && navigator.onLine) {
    try {
      var snap = await fbDb.get(fbDb.ref(db, basePath() + '/transactions'));
      Object.values(snap.val() || {}).forEach(function (t) {
        var y = String(t.date || '').slice(0, 4);
        if (/^\d{4}$/.test(y) && y < curYr) counts[y] = (counts[y] || 0) + 1;
      });
      fromFirebase = true;
    } catch (e) { /* cae a la caché local */ }
  }
  if (!fromFirebase) {
    Object.values(curTransactions()).forEach(function (t) {
      var y = String(t.date || '').slice(0, 4);
      if (/^\d{4}$/.test(y) && y < curYr) counts[y] = (counts[y] || 0) + 1;
    });
  }
  var yrs = Object.keys(counts).sort();
  if (!yrs.length) { alert('No hay años cerrados anteriores a ' + curYr + ' con movimientos activos para archivar.'); return; }
  openPicker({
    title: 'Archivar año cerrado',
    options: yrs.map(function (y) { return { value: y, label: y + ' (' + counts[y] + ' movimientos)' }; }),
    selected: '',
    searchable: false,
    onPick: function (yr) { archiveClosedYear(yr); }
  });
}
async function archiveClosedYear(yr) {
  if (!fbReady || !fbDb || !db || !navigator.onLine) {
    alert('Necesitas conexión a internet para archivar un año en Firebase de forma segura.');
    return;
  }
  if (!confirm('¿Archivar todos los movimientos de ' + yr + '?\n\nDejarán de aparecer en las vistas activas (para ahorrar tráfico de Firebase), pero se guardan en Firebase y tus saldos actuales no cambian ni un centavo. Puedes restaurar ese año cuando quieras en "Restaurar año".')) return;
  var bp = basePath();
  try {
    /* 1) Vaciar la cola pendiente y leer la verdad desde Firebase. */
    try { await flushOutbox(); await waitOutboxDrained(); } catch (e) { /* se sigue; la comprobación de abajo protege */ }
    var txSnap = await fbDb.get(fbDb.ref(db, bp + '/transactions'));
    var accSnap = await fbDb.get(fbDb.ref(db, bp + '/accounts'));
    var fbTxs = txSnap.val() || {};
    var fbAccs = accSnap.val() || {};
    /* Si la caché local tiene movimientos del año que aún no están en
       Firebase, archivar ahora los dejaría fuera del archivo y del delta:
       abortar y pedir que se sincronice primero. */
    var missing = [];
    Object.entries(curTransactions()).forEach(function (kv) {
      if (String(kv[1].date || '').slice(0, 4) === yr && !fbTxs[kv[0]]) missing.push(kv[0]);
    });
    if (missing.length) {
      alert('Hay ' + missing.length + ' movimiento(s) de ' + yr + ' en este dispositivo que aún no se sincronizaron con Firebase. Espera a que la píldora de sincronización se ponga al día e inténtalo de nuevo.');
      return;
    }
    var yearTxs = {};
    Object.entries(fbTxs).forEach(function (kv) {
      if (String(kv[1].date || '').slice(0, 4) === yr) yearTxs[kv[0]] = kv[1];
    });
    var archRef = fbDb.ref(db, bp + '/transactions_archive/' + yr);
    var prev = (await fbDb.get(archRef)).val() || {};
    var prevTxs = prev.transactions || {};
    /* 2) Idempotencia: solo se mueven los movimientos que aún no están
       archivados; el delta solo suma esos. Los que ya están archivados
       pero siguen activos (fallo anterior entre las dos escrituras) se
       quitan de activos SIN volver a sumar su delta. */
    var freshIds = Object.keys(yearTxs).filter(function (id) { return !prevTxs[id]; });
    var dupActiveIds = Object.keys(yearTxs).filter(function (id) { return !!prevTxs[id]; });
    if (!freshIds.length && !dupActiveIds.length) {
      if (Object.keys(prevTxs).length) {
        showToast('El año ' + yr + ' ya estaba archivado (' + Object.keys(prevTxs).length + ' movimientos). Nada que hacer.', 'ok');
      } else {
        alert('No hay movimientos de ' + yr + ' para archivar.');
      }
      return;
    }
    var accDelta = {};
    var archiveMap = {};
    freshIds.forEach(function (id) {
      var t = yearTxs[id];
      if (t.accountId) accDelta[t.accountId] = (accDelta[t.accountId] || 0) + signed(t);
      var clean = { ...t }; delete clean._id;
      archiveMap[id] = clean;
    });
    var mergedTxs = { ...prevTxs, ...archiveMap };
    var mergedDeltas = { ...(prev.accountDeltas || {}) };
    Object.entries(accDelta).forEach(function (kv) {
      mergedDeltas[kv[0]] = Math.round(((+mergedDeltas[kv[0]] || 0) + kv[1]) * 100) / 100;
    });
    var expectedInit = {};
    /* v32 (integración G2+G5): el ajuste de initialBalance debe cubrir
       TODOS los movimientos que se limpian ahora (frescos + duplicados
       aún activos), no solo los frescos. El update multirruta es atómico
       (nulos + initialBalance juntos): si un movimiento sigue activo, su
       delta NUNCA se aplicó — ni aunque un intento anterior ya guardara
       el archivo. Con solo freshIds, tras un fallo con cuarentena (G2: el
       ítem fallido se descarta, ya no queda en cola para reintentarse
       solo) el reintento anulaba los movimientos sin ajustar el saldo. */
    var cleanDelta = {};
    freshIds.concat(dupActiveIds).forEach(function (id) {
      var t = yearTxs[id];
      if (t && t.accountId) cleanDelta[t.accountId] = (cleanDelta[t.accountId] || 0) + signed(t);
    });
    Object.entries(cleanDelta).forEach(function (kv) {
      var a = fbAccs[kv[0]];
      if (!a) return;
      expectedInit[kv[0]] = Math.round(((+a.initialBalance || 0) + kv[1]) * 100) / 100;
    });
    /* 3) Escribir el archivo (solo si hay algo nuevo) y luego limpiar lo activo. */
    if (freshIds.length) {
      await fbDb.set(archRef, {
        archivedAt: Date.now(),
        accountDeltas: mergedDeltas,
        transactions: mergedTxs
      });
    }
    var updates = {};
    var now = Date.now();
    freshIds.concat(dupActiveIds).forEach(function (id) {
      updates[bp + '/transactions/' + id] = null;
      updates[bp + '/deleted/' + id] = now;
    });
    Object.entries(expectedInit).forEach(function (kv) {
      updates[bp + '/accounts/' + kv[0] + '/initialBalance'] = kv[1];
    });
    await dbUpdate(updates);
    await flushOutbox(); await waitOutboxDrained();
    /* 4) Verificación posterior en Firebase antes del toast de éxito. */
    var checkTx = (await fbDb.get(fbDb.ref(db, bp + '/transactions'))).val() || {};
    var checkAcc = (await fbDb.get(fbDb.ref(db, bp + '/accounts'))).val() || {};
    var toDelete = freshIds.concat(dupActiveIds);
    var stillActive = toDelete.filter(function (id) { return checkTx[id]; });
    var badInit = Object.entries(expectedInit).filter(function (kv) {
      return Math.abs((+((checkAcc[kv[0]] || {}).initialBalance) || 0) - kv[1]) > 0.009;
    });
    if (stillActive.length || badInit.length) {
      alert('El año ' + yr + ' quedó guardado en el archivo, pero la limpieza de los movimientos activos no se confirmó en Firebase' +
        (stillActive.length ? ' (' + stillActive.length + ' movimiento(s) siguen activos)' : '') +
        '. No se perdió nada: vuelve a intentarlo; el reintento solo mueve lo que falte y no duplica el delta.');
      render();
      return;
    }
    showToast('Año ' + yr + ' archivado (' + toDelete.length + ' movimientos). Saldos intactos.', 'ok');
  } catch (e) {
    var msg = (e && (e.message || e.code)) || String(e);
    if (/permission/i.test(msg)) {
      alert('Firebase rechazó el archivo por permisos. Publica el archivo database.rules.json actualizado en Firebase Console → Realtime Database → Reglas.');
    } else {
      alert('No se pudo archivar ' + yr + ': ' + msg);
    }
  }
}
async function openRestoreArchivePicker() {
  if (!fbReady || !fbDb || !db || !navigator.onLine) { alert('Necesitas conexión a internet para consultar años archivados.'); return; }
  try {
    var bp = basePath();
    var snap = await fbDb.get(fbDb.ref(db, bp + '/transactions_archive'));
    var val = snap.val() || {};
    var yrs = Object.keys(val).sort();
    if (!yrs.length) { alert('No hay años archivados en esta cartera.'); return; }
    openPicker({
      title: 'Restaurar año archivado',
      options: yrs.map(function (y) {
        var n = Object.keys((val[y] && val[y].transactions) || {}).length;
        return { value: y, label: y + ' (' + n + ' movimientos)' };
      }),
      selected: '',
      searchable: false,
      onPick: function (yr) { restoreArchivedYear(yr, val[yr]); }
    });
  } catch (e) { alert('No se pudo leer el archivo: ' + (e.message || e)); }
}
async function restoreArchivedYear(yr, bundle) {
  if (!bundle || !bundle.transactions) return;
  if (!confirm('¿Restaurar los movimientos de ' + yr + ' a la cartera activa?')) return;
  var bp = basePath();
  try {
    if (!fbReady || !fbDb || !db || !navigator.onLine) { alert('Necesitas conexión a internet para restaurar un año de forma segura.'); return; }
    /* 1) Vaciar la cola y leer la verdad desde Firebase. */
    try { await flushOutbox(); await waitOutboxDrained(); } catch (e) { /* se sigue; la verificación protege */ }
    var txSnap = await fbDb.get(fbDb.ref(db, bp + '/transactions'));
    var accSnap = await fbDb.get(fbDb.ref(db, bp + '/accounts'));
    var fbTxs = txSnap.val() || {};
    var fbAccs = accSnap.val() || {};
    /* 2) Idempotencia: solo se restauran los movimientos que aún no están
       activos, y el delta solo resta lo efectivamente restaurado. */
    var toRestore = Object.entries(bundle.transactions).filter(function (kv) { return !fbTxs[kv[0]]; });
    var restoreDelta = {};
    toRestore.forEach(function (kv) {
      var t = kv[1];
      if (t.accountId) restoreDelta[t.accountId] = (restoreDelta[t.accountId] || 0) + signed(t);
    });
    var expectedInit = {};
    Object.entries(restoreDelta).forEach(function (kv) {
      var a = fbAccs[kv[0]];
      if (!a) return;
      expectedInit[kv[0]] = Math.round(((+a.initialBalance || 0) - kv[1]) * 100) / 100;
    });
    if (toRestore.length) {
      var updates = {};
      var now = Date.now();
      toRestore.forEach(function (kv) {
        updates[bp + '/transactions/' + kv[0]] = { ...kv[1], updatedAt: now };
        updates[bp + '/deleted/' + kv[0]] = null;
      });
      Object.entries(expectedInit).forEach(function (kv) {
        updates[bp + '/accounts/' + kv[0] + '/initialBalance'] = kv[1];
      });
      await dbUpdate(updates);
      await flushOutbox(); await waitOutboxDrained();
      /* 3) Verificación: todo debe estar activo y con el saldo esperado
         ANTES de borrar el nodo del archivo. */
      var checkTx = (await fbDb.get(fbDb.ref(db, bp + '/transactions'))).val() || {};
      var checkAcc = (await fbDb.get(fbDb.ref(db, bp + '/accounts'))).val() || {};
      var missingAfter = toRestore.filter(function (kv) { return !checkTx[kv[0]]; });
      var badInit = Object.entries(expectedInit).filter(function (kv) {
        return Math.abs((+((checkAcc[kv[0]] || {}).initialBalance) || 0) - kv[1]) > 0.009;
      });
      if (missingAfter.length || badInit.length) {
        alert('No se pudo confirmar la restauración de ' + yr + ' en Firebase' +
          (missingAfter.length ? ' (' + missingAfter.length + ' movimiento(s) no llegaron a activos)' : '') +
          '. El archivo sigue intacto: vuelve a intentarlo; el reintento solo restaura lo que falte y no vuelve a restar el delta.');
        render();
        return;
      }
    }
    /* 4) El archivo solo se borra cuando la restauración está confirmada. */
    await fbDb.set(fbDb.ref(db, bp + '/transactions_archive/' + yr), null);
    showToast('Año ' + yr + ' restaurado' + (toRestore.length ? ' (' + toRestore.length + ' movimientos)' : ' (ya estaba restaurado)'), 'ok');
  } catch (e) { alert('No se pudo restaurar ' + yr + ': ' + (e.message || e)); }
}
/* v32 (M11): el respaldo incluye también favoritos, archivo anual y
   recibos. Favoritos salen del estado local; archivo y recibos se leen de
   Firebase cuando hay conexión (la app no guarda copia local del archivo
   y los recibos solo viven en caché bajo demanda). Si no se pueden leer,
   el JSON lo indica en `warnings` en vez de parecer completo. */
async function exportBackup() {
  var isPersonal = currentWalletId === 'personal';
  var recMap = isPersonal ? recurring : ((walletData[currentWalletId] || {}).recurring || {});
  var bp = basePath();
  var warnings = [];
  var archiveData = {};
  var receiptData = {};
  if (fbReady && fbDb && db && navigator.onLine) {
    try {
      var aSnap = await fbDb.get(fbDb.ref(db, bp + '/transactions_archive'));
      archiveData = aSnap.val() || {};
    } catch (e) { warnings.push('No se pudo leer el archivo anual; el respaldo no incluye años archivados.'); }
    try {
      var rSnap = await fbDb.get(fbDb.ref(db, bp + '/receipts'));
      receiptData = rSnap.val() || {};
    } catch (e) { warnings.push('No se pudieron leer los recibos; el respaldo solo incluye los recibos cargados en esta sesión.'); }
  } else {
    warnings.push('Sin conexión a Firebase: el respaldo no incluye años archivados y solo incluye los recibos cargados en esta sesión.');
  }
  /* Recibos en caché de esta sesión (pueden no estar en Firebase si se
     subieron desde otro dispositivo y aún no se abrieron aquí). */
  Object.keys(receiptCache).forEach(function (key) {
    var prefix = bp + '/receipts/';
    if (key.indexOf(prefix) === 0) receiptData[key.slice(prefix.length)] = receiptCache[key];
  });
  var data = {
    exportedAt: new Date().toISOString(),
    wallet: currentWalletId,
    currency: profile.currency || 'MXN',
    accounts: cleanForStore(curAccounts()),
    transactions: cleanForStore(curTransactions()),
    budgets: cleanForStore(curBudgets()),
    categories: cleanForStore(curCategories()),
    recurring: cleanForStore(recMap),
    favorites: cleanForStore(curFavorites()),
    transactions_archive: cleanForStore(archiveData),
    receipts: receiptData
  };
  if (warnings.length) data.warnings = warnings;
  var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'controlgastos-respaldo-' + todayISO() + '.json';
  a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  if (warnings.length) alert('Respaldo exportado con advertencias:\n\n' + warnings.join('\n'));
}
function importBackup(ev) {
  var input = ev.target;
  var file = input && input.files && input.files[0];
  if (!file) return;
  var reader = new FileReader();
  reader.onload = function () {
    try {
      var data = JSON.parse(reader.result);
      if (!data || typeof data !== 'object' || (!data.accounts && !data.transactions)) { alert('Ese archivo no es un respaldo válido de ControlGastos.'); return; }
      if (!confirm('Esto agregará las cuentas, movimientos, favoritos, años archivados y recibos del respaldo a la cartera actual, con sus IDs originales. ¿Continuar?')) return;
      var bp = basePath();
      var updates = {};
      Object.entries(data.accounts || {}).forEach(function (kv) { if (kv[1] && typeof kv[1] === 'object') { var rec = { ...kv[1] }; delete rec._id; updates[bp + '/accounts/' + kv[0]] = rec; } });
      Object.entries(data.transactions || {}).forEach(function (kv) { if (kv[1] && typeof kv[1] === 'object') { var rec = { ...kv[1] }; delete rec._id; updates[bp + '/transactions/' + kv[0]] = rec; } });
      Object.entries(data.budgets || {}).forEach(function (kv) { if (kv[1] && typeof kv[1] === 'object') { updates[bp + '/budgets/' + encodeBudgetKey(decodeBudgetKey(kv[0]))] = { limit: +kv[1].limit || 0 }; } });
      Object.entries(data.recurring || {}).forEach(function (kv) { if (kv[1] && typeof kv[1] === 'object') { var rec = { ...kv[1] }; delete rec._id; updates[bp + '/recurring/' + kv[0]] = rec; } });
      if (data.categories && typeof data.categories === 'object') {
        Object.entries(data.categories).forEach(function (kv) { if (kv[1] && typeof kv[1] === 'object') { var rec = { ...kv[1] }; delete rec._id; updates[bp + '/categories/' + kv[0]] = rec; } });
      }
      /* v32 (M11): favoritos, archivo anual y recibos, con sus IDs
         originales y los recibos tal como se guardaron (data URL o
         referencia). Los respaldos viejos sin estas claves simplemente
         no aportan nada en estas tres colecciones. */
      if (data.favorites && typeof data.favorites === 'object') {
        Object.entries(data.favorites).forEach(function (kv) { if (kv[1] && typeof kv[1] === 'object') { var rec = { ...kv[1] }; delete rec._id; updates[bp + '/favorites/' + kv[0]] = rec; } });
      }
      if (data.transactions_archive && typeof data.transactions_archive === 'object') {
        Object.entries(data.transactions_archive).forEach(function (kv) {
          if (kv[1] && typeof kv[1] === 'object') updates[bp + '/transactions_archive/' + kv[0]] = JSON.parse(JSON.stringify(kv[1]));
        });
      }
      if (data.receipts && typeof data.receipts === 'object') {
        Object.entries(data.receipts).forEach(function (kv) {
          if (kv[1] !== undefined && kv[1] !== null) updates[bp + '/receipts/' + kv[0]] = kv[1];
        });
      }
      dbUpdate(updates).then(function () { alert('Respaldo restaurado.'); });
    } catch (e) { alert('No se pudo leer el archivo: ' + e.message); }
    finally { input.value = ''; }
  };
  reader.onerror = function () { input.value = ''; alert('No se pudo leer el archivo.'); };
  reader.readAsText(file);
}

/* ---------- Carteras conjuntas (v17: gestión completa) ---------- */
function showWalletsManager() { moreView = 'wallets'; render(); syncBackSentinel(); }
function renderWalletsManager() {
  var wids = Object.keys(myWallets);
  var html = '<div class="acchead"><button class="backbtn" type="button" aria-label="Volver" onclick="showMoreMain()">' + BACK_ICON_SVG + '</button><h2>Carteras</h2></div>';
  html += '<div class="card wallet-card"><div class="wallet-card-head"><b>💼 Mi cartera</b><span class="wallet-role owner">Personal</span></div>' +
    '<p class="small">Tu cartera privada principal (' + Object.keys(accounts).length + ' cuentas · ' + Object.keys(transactions).length + ' movimientos). No se puede eliminar.</p></div>';
  if (!wids.length) {
    html += '<div class="card muted">Aún no tienes carteras conjuntas. Crea una abajo para compartir gastos con otra persona.</div>';
  }
  wids.forEach(function (wid) {
    var w = walletData[wid] || { name: 'Cartera conjunta', accounts: {}, transactions: {}, members: {} };
    var isOwner = !w.ownerUid || w.ownerUid === currentUser.uid;
    var nAcc = Object.keys(w.accounts || {}).length;
    var nTx = Object.keys(w.transactions || {}).length;
    var nMem = Object.keys(w.members || {}).length;
    var jw = escJsAttr(wid);
    html += '<div class="card wallet-card"><div class="wallet-card-head"><b>👥 ' + esc(w.name || 'Cartera conjunta') + '</b>' +
      '<span class="wallet-role' + (isOwner ? ' owner' : '') + '">' + (isOwner ? 'Propietario' : 'Miembro') + '</span></div>' +
      '<p class="small">' + (currentWalletId === wid ? 'Activa ahora · ' : '') +
      (nAcc || nTx ? (nAcc + ' cuentas · ' + nTx + ' movimientos · ') : '') +
      nMem + (nMem === 1 ? ' invitado' : ' invitados') + '</p>' +
      '<div class="manage-btns">' +
      (currentWalletId !== wid ? '<button class="btn small ghost" type="button" onclick="selectWalletById(\'' + jw + '\')">Abrir</button>' : '') +
      (isOwner ? '<button class="btn small ghost" type="button" onclick="renameWallet(\'' + jw + '\')">Renombrar</button>' : '') +
      (isOwner ? '<button class="btn small ghost" type="button" onclick="inviteToSpecificWallet(\'' + jw + '\')">Invitar</button>' : '') +
      (isOwner
        ? '<button class="btn small danger" type="button" onclick="deleteWallet(\'' + jw + '\')">Eliminar</button>'
        : '<button class="btn small danger" type="button" onclick="leaveWallet(\'' + jw + '\')">Salir</button>') +
      '</div></div>';
  });
  html += '<div class="card"><h3>Crear cartera conjunta</h3>' +
    '<p class="muted">Cada cartera tiene sus propias cuentas, movimientos, categorías y presupuestos.</p>' +
    '<div class="field"><label for="walletName">Nombre de la cartera</label><input id="walletName" type="text" placeholder="Ej. Gastos con Ana"></div>' +
    '<button class="btn" type="button" onclick="createWallet()">Crear cartera conjunta</button></div>';
  $('moreContent').innerHTML = html;
}
function selectWalletById(wid) {
  currentWalletId = wid;
  $('walletSelect').value = wid;
  accountsView = 'list'; detailAccId = null; openAccMenuId = null;
  syncActiveWalletListener();
  renderWalletSelect();
  render();
}
function renameWallet(wid) {
  var w = walletData[wid];
  if (!w) return;
  if (w.ownerUid && w.ownerUid !== currentUser.uid) { alert('Solo el propietario puede renombrar esta cartera.'); return; }
  var input = prompt('Nuevo nombre para la cartera:', w.name || '');
  if (input === null) return;
  var name = input.trim();
  if (!name) { alert('Escribe un nombre válido.'); return; }
  /* v32 (G1): dbUpdate con un solo path exige un objeto como valor; pasar
     el string directo hacía que fbDb.update(ref, string) rechazara y el
     renombre quedara atascado en el outbox. Se sube {name} sobre el nodo
     de la cartera (update() fusiona) y applyLocalChange ya actualiza el
     nombre en memoria para esa ruta, así se ve sin recargar. */
  dbUpdate('wallets/' + wid, { name: name });
}
async function deleteWallet(wid) {
  var w = walletData[wid] || {};
  if (w.ownerUid && w.ownerUid !== currentUser.uid) { alert('Solo el propietario puede eliminar esta cartera.'); return; }
  var nTx = Object.keys(w.transactions || {}).length;
  var msg = '¿Eliminar la cartera "' + (w.name || 'Cartera conjunta') + '"?';
  if (nTx > 0) msg += ' Se perderán sus ' + nTx + ' movimientos y sus cuentas.';
  if (!confirm(msg)) return;
  var updates = {};
  updates['users/' + currentUser.uid + '/myWallets/' + wid] = null;
  Object.keys(w.members || {}).forEach(function (mUid) {
    updates['users/' + mUid + '/myWallets/' + wid] = null;
  });
  updates['wallets/' + wid] = null;
  detachWalletListener(wid);
  if (currentWalletId === wid) {
    currentWalletId = 'personal';
    $('walletSelect').value = 'personal';
  }
  await dbUpdate(updates);
  delete walletData[wid];
  idbDelete('collections', 'wallets/' + wid);
  renderWalletSelect();
  render();
}
async function leaveWallet(wid) {
  var w = walletData[wid] || {};
  if (!confirm('¿Salir de la cartera "' + (w.name || 'Cartera conjunta') + '"? Dejarás de ver sus movimientos.')) return;
  var updates = {};
  updates['wallets/' + wid + '/members/' + currentUser.uid] = null;
  updates['users/' + currentUser.uid + '/myWallets/' + wid] = null;
  detachWalletListener(wid);
  if (currentWalletId === wid) {
    currentWalletId = 'personal';
    $('walletSelect').value = 'personal';
  }
  await dbUpdate(updates);
  delete walletData[wid];
  idbDelete('collections', 'wallets/' + wid);
  renderWalletSelect();
  render();
}
async function inviteToSpecificWallet(wid) {
  var email = prompt('Correo de la persona a invitar (debe tener cuenta en ControlGastos):', '');
  if (!email) return;
  email = email.trim().toLowerCase();
  if (!email) return;
  /* v32 (M16): única implementación de invitar. La rama antigua que
     dependía del input #inviteEmail (que nunca existió en el HTML) y la
     función duplicada inviteToWallet() eran código muerto y se eliminaron:
     nada las referenciaba salvo esa rama inalcanzable. */
  var w = walletData[wid];
  if (w && w.ownerUid && w.ownerUid !== currentUser.uid) { alert('Solo el propietario de esta cartera conjunta puede invitar a otras personas.'); return; }
  if (!navigator.onLine || !fbReady) { alert('Para invitar a alguien necesitas internet. Inténtalo cuando vuelvas a tener conexión.'); return; }
  try {
    var key = email.replace(/\./g, ',');
    var snap = await fbDb.get(fbDb.ref(db, 'usersByEmail/' + key));
    if (!snap.exists()) { alert('No encontramos una cuenta de ControlGastos con ese correo. La persona debe entrar primero a la app con Google o correo.'); return; }
    var inviteeUid = snap.val();
    if (inviteeUid === currentUser.uid) { alert('Ese es tu propio correo.'); return; }
    var updates = {};
    updates['wallets/' + wid + '/members/' + inviteeUid] = true;
    updates['users/' + inviteeUid + '/myWallets/' + wid] = true;
    await dbUpdate(updates);
    alert('Invitación enviada: ' + email + ' ya puede ver esta cartera conjunta.');
  } catch (e) { alert('No se pudo invitar: ' + (e.message || e)); }
}
function createWallet() {
  var name = ($('walletName').value || '').trim();
  if (!name) { alert('Escribe el nombre de la cartera conjunta.'); return; }
  var wid = uid();
  var updates = {};
  updates['wallets/' + wid] = { name: name, ownerUid: currentUser.uid, members: {}, createdAt: Date.now() };
  updates['users/' + currentUser.uid + '/myWallets/' + wid] = true;
  dbUpdate(updates).then(function () {
    currentWalletId = wid;
    syncActiveWalletListener();
    render();
    alert('Cartera "' + name + '" creada. Ahora puedes invitar personas desde aquí.');
  });
}
/* ---------- Formulario de movimiento ---------- */
var formKind = 'expense', formEditId = null, formEditTransferId = null, formAccountId = null, photoDataUrl = null;
var DEFAULT_CATS = {
  income: ['Salario', 'Ventas', 'Reembolso', 'Otro ingreso'],
  expense: ['Comida', 'Transporte', 'Casa', 'Gim', 'Ropa', 'Entretenimiento', 'Salud', 'Servicios', 'Otro gasto']
};
function categoriesFor(kind) {
  /* Primero las gestionadas; si aún no hay (antes de la siembra o si el
     usuario las borró todas), derivar de los movimientos como antes. */
  var managed = managedCategoryNames(kind);
  if (managed.length) return managed;
  var set = {};
  DEFAULT_CATS[kind].forEach(function (c) { set[c] = true; });
  Object.values(curTransactions()).forEach(function (t) {
    if (kind === 'income' && t.type === 'income') set[t.category || 'General'] = true;
    if (kind === 'expense' && t.type === 'expense') set[t.category || 'General'] = true;
  });
  return Object.keys(set).sort();
}
/* ---------- Selector propio (bottom sheet, v7) ----------
   Reemplaza los <select> nativos, que el sistema dibuja como una lista fea
   con bolitas de radio. Una sola hoja inferior reutilizable, con el mismo
   estilo que el bottom sheet del detalle de día del Calendario (esquinas
   redondeadas, tipografía y acento de la app): icono por opción cuando
   aplica, opción seleccionada con fondo de acento y ✓, y búsqueda para
   listas largas. Los valores se guardan en los <input type="hidden"> con
   el mismo id que tenía cada <select>, así el resto del código (que lee
   .value) no cambia. */
var pickerCfg = null;      /* {title, options, selected, searchable, onPick} */
var pickerFiltered = [];   /* opciones visibles tras el filtro de búsqueda */
function openPicker(cfg) {
  setTimeout(syncBackSentinel, 0);
  pickerCfg = cfg;
  $('pickerTitle').textContent = cfg.title || 'Elige una opción';
  $('pickerSearch').classList.toggle('hidden', !cfg.searchable);
  $('pickerSearch').value = '';
  renderPickerList('');
  $('pickerSheet').classList.remove('hidden');
}
function closePicker() { $('pickerSheet').classList.add('hidden'); pickerCfg = null; pickerFiltered = []; syncBackSentinel(); }
function renderPickerList(q) {
  if (!pickerCfg) return;
  var query = normText(q || '');
  pickerFiltered = (pickerCfg.options || []).filter(function (o) {
    if (!query) return true;
    return normText((o.label || '') + ' ' + (o.sub || '')).indexOf(query) >= 0;
  });
  $('pickerOptions').innerHTML = pickerFiltered.map(function (o, i) {
    var sel = o.value === pickerCfg.selected;
    return '<button type="button" class="pickopt' + (sel ? ' sel' : '') + '" onclick="pickOption(' + i + ')">' +
      (o.icon ? '<span class="pickopt-ic">' + esc(o.icon) + '</span>' : '') +
      '<span class="pickopt-label"><span class="pickopt-text">' + esc(o.label) + '</span>' + (o.sub ? '<span class="pickopt-sub">' + esc(o.sub) + '</span>' : '') + '</span>' +
      '<span class="pickopt-check" aria-hidden="true">' + (sel ? '✓' : '') + '</span></button>';
  }).join('') || '<p class="muted">Sin resultados para esa búsqueda.</p>';
}
function pickOption(i) {
  var o = pickerFiltered[i];
  if (!o || !pickerCfg) return;
  var cb = pickerCfg.onPick;
  closePicker();
  if (cb) cb(o.value);
}
/* Pone la etiqueta visible de un botón-selector (el valor real vive en el
   <input type="hidden"> con el mismo nombre base). */
function setSelectBtnLabel(btnId, label) {
  var b = $(btnId);
  if (!b) return;
  var span = b.querySelector('.selectbtn-label');
  if (span) span.textContent = label;
  else b.textContent = label;
}
/* Opciones fijas de "Repetir cada" (antes era un <select> estático). */
var REPEAT_OPTIONS = [
  { value: 'none', label: 'Ninguna' },
  { value: 'daily', label: 'Diaria' },
  { value: 'weekly', label: 'Semanal' },
  { value: 'monthly', label: 'Mensual' }
];
function repeatLabel(v) { var o = REPEAT_OPTIONS.find(function (x) { return x.value === v; }); return o ? o.label : 'Ninguna'; }
function syncRepeatBtn() { setSelectBtnLabel('fRepeatBtn', repeatLabel($('fRepeat').value)); }
function openRepeatPicker() {
  openPicker({
    title: 'Repetir cada', options: REPEAT_OPTIONS, selected: $('fRepeat').value || 'none', searchable: false,
    onPick: function (v) { $('fRepeat').value = v; syncRepeatBtn(); }
  });
}
/* Opciones de tipo de cuenta (antes eran dos <select> estáticos: aeType y
   mgAccType). Se reutilizan en el modal de editar cuenta y en "Crear cuenta". */
var ACC_TYPE_OPTIONS = ['cash', 'bank', 'credit', 'savings', 'investment', 'loan', 'emoney', 'other'].map(function (t) {
  return { value: t, label: accountTypeLabel(t), icon: accountTypeIcon(t) };
});
function syncAeTypeBtn() { setSelectBtnLabel('aeTypeBtn', accountTypeLabel($('aeType').value || 'other')); }
function openAeTypePicker() {
  openPicker({
    title: 'Tipo de cuenta', options: ACC_TYPE_OPTIONS, selected: $('aeType').value || 'other', searchable: false,
    onPick: function (v) { $('aeType').value = v; syncAeTypeBtn(); }
  });
}
function openMgAccTypePicker() {
  openPicker({
    title: 'Tipo de cuenta', options: ACC_TYPE_OPTIONS, selected: ($('mgAccType') && $('mgAccType').value) || 'cash', searchable: false,
    onPick: function (v) {
      var h = $('mgAccType'); if (!h) return;
      h.value = v;
      setSelectBtnLabel('mgAccTypeBtn', accountTypeIcon(v) + ' ' + accountTypeLabel(v));
    }
  });
}
function openForm(kind, editId, dateISO) {
  setTimeout(syncBackSentinel, 0);
  /* v17: cerrar el bottom sheet del calendario si estaba abierto para no tapar el formulario */
  hideDaySheet();
  formKind = kind || 'expense';
  formEditId = editId || null;
  formEditTransferId = null;
  formAccountId = null;
  photoDataUrl = null;
  $('formMsg').textContent = '';
  $('fPhoto').value = '';
  $('fPhotoPreview').classList.add('hidden');
  $('fPhotoPreview').removeAttribute('src');
  $('btnDeleteTx').classList.add('hidden');
  if ($('btnCloneTx')) $('btnCloneTx').classList.add('hidden');
  $('formTitle').textContent = editId ? 'Editar movimiento' : 'Nuevo movimiento';
  $('fDate').value = dateISO || todayISO();
  $('fSubcategory').value = ''; $('fSubNew').value = ''; $('fAmount').value = ''; $('fNote').value = '';
  $('fTag').value = ''; $('fTagNew').value = ''; $('fTagNew').classList.add('hidden'); $('fDescription').value = ''; $('fFee').value = '';
  $('fRepeat').value = 'none';
  syncRepeatBtn();
  $('fNewCategory').value = ''; $('fNewCategory').classList.add('hidden');
  if (editId) fillFormForEdit(editId);
  setFormKind(formKind);
  var fm = $('formModal');
  fm.classList.remove('hidden');
  var fmCard = fm.querySelector('.modal');
  fm.scrollTop = 0;
  if (fmCard) fmCard.scrollTop = 0;
  requestAnimationFrame(function () {
    fm.scrollTop = 0;
    if (fmCard) fmCard.scrollTop = 0;
  });
}
/* Abrir el formulario en modo Gasto con fecha (y opcionalmente cuenta) ya
   precargadas (ronda dic 2026 v7). Reutiliza el mecanismo del Calendario
   (openForm con dateISO): lo usan el encabezado de día del Diario, el del
   detalle de cuenta y el botón "+ Agregar gasto" del detalle de día.
   La cuenta precargada queda seleccionada en el grid de cuentas y como
   origen ("De") si se cambia a Transferencia; al cambiar el tipo, el
   filtro normal del formulario decide (p. ej. Ingreso excluye tarjetas de
   crédito y el grid vuelve a la primera cuenta válida). */
function openFormWithDate(dateISO, accountId) {
  openForm('expense', null, dateISO);
  if (accountId && curAccounts()[accountId] && accVisible(curAccounts()[accountId])) {
    formAccountId = accountId;
    renderAccountGrid();
    $('fFrom').value = accountId;
    refreshTransferSelects();
  }
}
function closeForm() { $('formModal').classList.add('hidden'); formEditId = null; formEditTransferId = null; syncBackSentinel(); }
function fillFormForEdit(id) {
  var t = curTransactions()[id];
  if (!t) return;
  if (isTransfer(t) && t.transferId) {
    formEditTransferId = t.transferId;
    var legs = Object.values(curTransactions()).filter(function (x) { return x.transferId === t.transferId; });
    var out = legs.find(function (x) { return x.type === 'transfer_out'; }) || t;
    var inn = legs.find(function (x) { return x.type === 'transfer_in'; });
    /* v32 (M1): la comisión es una pata más con el mismo transferId
       (categoría 'Comisión'); si no se pre-rellena, al guardar se borra
       (bug conocido desde v15). */
    var feeLeg = legs.find(function (x) { return x.type === 'expense' && x.category === 'Comisión'; });
    formKind = 'transfer';
    $('fDate').value = dateOnly(out.date);
    $('fFrom').value = out.accountId || '';
    if (inn) $('fTo').value = inn.accountId || '';
    $('fAmount').value = formatCurrencyValue(out.amount);
    $('fFee').value = feeLeg ? formatCurrencyValue(feeLeg.amount) : '';
    $('fNote').value = out.note || ''; $('fTag').value = out.tag || ''; $('fDescription').value = out.description || '';
    $('btnDeleteTx').classList.remove('hidden');
    if ($('btnCloneTx')) $('btnCloneTx').classList.remove('hidden');
    return;
  }
  formKind = t.type === 'income' ? 'income' : 'expense';
  $('fDate').value = dateOnly(t.date);
  formAccountId = t.accountId || null;
  $('fSubcategory').value = t.subcategory || '';
  $('fAmount').value = formatCurrencyValue(t.amount);
  $('fNote').value = t.note || ''; $('fTag').value = t.tag || ''; $('fDescription').value = t.description || '';
  if (t.photoDataUrl) {
    photoDataUrl = t.photoDataUrl; $('fPhotoPreview').src = t.photoDataUrl; $('fPhotoPreview').classList.remove('hidden');
  } else if (t.hasPhoto) {
    loadReceiptPhoto(id).then(function (url) {
      if (url && formEditId === id) {
        photoDataUrl = url; $('fPhotoPreview').src = url; $('fPhotoPreview').classList.remove('hidden');
      }
    });
  }
  /* v40: si ya existe plantilla equivalente (o este movimiento fue
     generado por una), el selector muestra esa frecuencia. */
  var existingFreq = ['daily', 'weekly', 'monthly'].find(function (fr) {
    return recurringTemplateDecision(curRecurring(), t, fr, dateOnly(t.date), todayISO(), null).action === 'exists';
  });
  if (!existingFreq && t.generatedKey) {
    var genTpl = curRecurring()[String(t.generatedKey).split('_').slice(0, -1).join('_')];
    if (genTpl && genTpl.frequency) existingFreq = genTpl.frequency;
  }
  if (existingFreq) { $('fRepeat').value = existingFreq; syncRepeatBtn(); }
  $('btnDeleteTx').classList.remove('hidden');
  if ($('btnCloneTx')) $('btnCloneTx').classList.remove('hidden');
}
function setFormKind(kind) {
  formKind = kind;
  $('ftIncome').classList.toggle('active', kind === 'income');
  $('ftExpense').classList.toggle('active', kind === 'expense');
  $('ftTransfer').classList.toggle('active', kind === 'transfer');
  var isTr = kind === 'transfer';
  $('fAccountField').classList.toggle('hidden', isTr);
  $('fFromField').classList.toggle('hidden', !isTr);
  $('fToField').classList.toggle('hidden', !isTr);
  $('fFeeField').classList.toggle('hidden', !isTr);
  $('fSubField').classList.toggle('hidden', isTr);
  var tagField = $('fTagField');
  if (tagField) tagField.classList.toggle('hidden', isTr || kind === 'income');
  refreshCategorySelect();
  refreshSubcategoryField(true);
  refreshTagField(true);
  renderAccountGrid();
  refreshTransferSelects();
}
/* Opciones del selector propio de categoría (v7): el valor real vive en el
   <input type="hidden" id="fCategory"> y la etiqueta visible en fCategoryBtn. */
var formCategoryOptions = [];
function refreshCategorySelect() {
  if (formKind === 'transfer') {
    formCategoryOptions = [{ value: 'Transferencia', label: 'Transferencia', icon: categoryIcon('Transferencia') }];
    $('fCategory').value = 'Transferencia';
    setSelectBtnLabel('fCategoryBtn', 'Transferencia');
    return;
  }
  var cats = categoriesFor(formKind);
  var editCat = null;
  if (formEditId && !formEditTransferId) {
    var t = curTransactions()[formEditId];
    if (t && t.category) editCat = t.category;
  }
  /* En edición, si la categoría guardada ya no está en la lista gestionada
     se agrega como opción, así queda seleccionada y visible. */
  if (editCat && cats.indexOf(editCat) < 0) cats = cats.concat([editCat]);
  formCategoryOptions = cats.map(function (c) { return { value: c, label: c, icon: categoryIcon(c) }; });
  formCategoryOptions.push({ value: '__new__', label: 'Nueva categoría…', icon: '➕' });
  var val = editCat || cats[0] || '__new__';
  $('fCategory').value = val;
  setSelectBtnLabel('fCategoryBtn', val === '__new__' ? 'Nueva categoría…' : val);
}
function openCategoryPicker() {
  openPicker({
    title: formKind === 'income' ? 'Categoría de ingreso' : formKind === 'transfer' ? 'Categoría' : 'Categoría de gasto',
    options: formCategoryOptions,
    selected: $('fCategory').value,
    searchable: true,
    onPick: function (v) {
      $('fCategory').value = v;
      setSelectBtnLabel('fCategoryBtn', v === '__new__' ? 'Nueva categoría…' : v);
      onCategoryChange();
    }
  });
}
/* Candidatas del formulario (punto 2): las ocultas nunca aparecen.
   Ingreso: solo cuentas que pueden recibir ingresos (sin tarjetas de crédito,
   que son pasivos). Gasto: todas las visibles. Transferencia: se filtra en
   refreshTransferSelects (De = todas; A = todas menos la de De). */
function formAccountCandidates() {
  var all = Object.entries(curAccounts()).filter(function (kv) { return accVisible(kv[1]); });
  if (formKind === 'income') return all.filter(function (kv) { return kv[1].type !== 'credit'; });
  return all;
}
function accountUsageScores(kind) {
  var scores = {};
  var cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 90);
  var cutoffISO = cutoff.toISOString().slice(0, 10);
  Object.values(curTransactions()).forEach(function (t) {
    if (!t || !t.accountId) return;
    if ((t.category || '') === 'Modificar saldo') return;
    if (kind === 'expense' && t.type !== 'expense') return;
    if (kind === 'income' && t.type !== 'income') return;
    var w = String(t.date || '').slice(0, 10) >= cutoffISO ? 3 : 1;
    scores[t.accountId] = (scores[t.accountId] || 0) + w;
  });
  return scores;
}
function groupAccountsByUsage(entries, kind) {
  var scores = accountUsageScores(kind);
  var groups = {};
  entries.forEach(function (kv) {
    var t = (kv[1] && kv[1].type) || 'other';
    (groups[t] = groups[t] || []).push(kv);
  });
  var types = Object.keys(groups).map(function (t) {
    var list = groups[t].sort(function (a, b) {
      var diff = (scores[b[0]] || 0) - (scores[a[0]] || 0);
      return diff !== 0 ? diff : String(a[1].name || '').localeCompare(String(b[1].name || ''));
    });
    var totalScore = list.reduce(function (s, kv) { return s + (scores[kv[0]] || 0); }, 0);
    return { type: t, list: list, score: totalScore };
  });
  types.sort(function (a, b) {
    if (b.score !== a.score) return b.score - a.score;
    return accountTypeLabel(a.type).localeCompare(accountTypeLabel(b.type));
  });
  return types;
}
function renderAccountGrid() {
  var grid = $('fAccountGrid');
  var accs = formAccountCandidates();
  var bals = balances();
  grid.classList.add('acc-compact');
  if (!accs.length) {
    grid.innerHTML = '<p class="muted">No hay cuentas disponibles para este tipo de movimiento.</p>';
    formAccountId = null;
    return;
  }
  var grouped = groupAccountsByUsage(accs, formKind);
  var usage = accountUsageScores(formKind);
  var byUsage = accs.slice().sort(function (a, b) {
    var d = (usage[b[0]] || 0) - (usage[a[0]] || 0);
    if (d !== 0) return d;
    return (a[1].name || '').localeCompare(b[1].name || '');
  });
  var ordered = [];
  grouped.forEach(function (g) { g.list.forEach(function (kv) { ordered.push(kv); }); });
  if (!formAccountId || !ordered.some(function (kv) { return kv[0] === formAccountId; })) {
    formAccountId = byUsage[0][0];
  }
  var topChips = byUsage.slice(0, 4);
  var html = '<div class="acc-picker-wrap">';
  if (topChips.length > 1) {
    html += '<div class="acc-quick-row">';
    topChips.forEach(function (kv) {
      var isSel = kv[0] === formAccountId;
      html += '<button type="button" class="acc-quick-chip' + (isSel ? ' sel' : '') + '" onclick="pickFormAccount(\'' + escJsAttr(kv[0]) + '\')">' +
        '<span class="acc-chip-ic">' + accountTypeIcon(kv[1].type) + '</span>' +
        '<span class="acc-chip-name">' + esc(kv[1].name) + '</span></button>';
    });
    html += '</div>';
  }
  html += '<select id="fAccountSelect" class="acc-picker-select" aria-label="Cuenta" onchange="pickFormAccount(this.value)">';
  grouped.forEach(function (g) {
    html += '<optgroup label="' + esc(accountTypeIcon(g.type) + ' ' + accountTypeLabel(g.type)) + '">';
    g.list.forEach(function (kv) {
      var selAttr = kv[0] === formAccountId ? ' selected' : '';
      html += '<option value="' + esc(kv[0]) + '"' + selAttr + '>' + esc(kv[1].name) + ' (' + esc(fmt(bals[kv[0]] || 0)) + ')</option>';
    });
    html += '</optgroup>';
  });
  html += '</select></div>';
  grid.innerHTML = html;
}
function pickFormAccount(id) { formAccountId = id; renderAccountGrid(); }
/* Opciones de los selectores propios De/A (v7): el valor real vive en los
   <input type="hidden" id="fFrom"> / id="fTo"> y la etiqueta en sus botones. */
var formFromOptions = [], formToOptions = [];
function refreshTransferSelects() {
  var _trRaw = Object.entries(curAccounts()).filter(function (kv) { return accVisible(kv[1]); });
  var _trScores = accountUsageScores('all');
  var visible = _trRaw.sort(function (a, b) {
    var d = (_trScores[b[0]] || 0) - (_trScores[a[0]] || 0);
    return d !== 0 ? d : String(a[1].name || '').localeCompare(String(b[1].name || ''));
  });
  var bals = balances();
  var prevFrom = $('fFrom').value, prevTo = $('fTo').value;
  var from = visible.some(function (kv) { return kv[0] === prevFrom; }) ? prevFrom : (visible[0] && visible[0][0]);
  var toCands = visible.filter(function (kv) { return kv[0] !== from; });
  var to = toCands.some(function (kv) { return kv[0] === prevTo; }) ? prevTo : (toCands[0] && toCands[0][0]);
  formFromOptions = visible.map(function (kv) { return { value: kv[0], label: kv[1].name, icon: accountTypeIcon(kv[1].type), sub: fmt(bals[kv[0]] || 0) }; });
  formToOptions = toCands.map(function (kv) { return { value: kv[0], label: kv[1].name, icon: accountTypeIcon(kv[1].type), sub: fmt(bals[kv[0]] || 0) }; });
  if (from) $('fFrom').value = from;
  if (to) $('fTo').value = to;
  setSelectBtnLabel('fFromBtn', from ? accountName(from) : 'Elige una cuenta');
  setSelectBtnLabel('fToBtn', to ? accountName(to) : 'Elige una cuenta');
}
function openFromPicker() {
  openPicker({
    title: 'De (origen)', options: formFromOptions, selected: $('fFrom').value,
    searchable: formFromOptions.length > 6,
    onPick: function (v) { $('fFrom').value = v; refreshTransferSelects(); }
  });
}
function openToPicker() {
  openPicker({
    title: 'A (destino)', options: formToOptions, selected: $('fTo').value,
    searchable: formToOptions.length > 6,
    onPick: function (v) { $('fTo').value = v; refreshTransferSelects(); }
  });
}
function onCategoryChange() {
  $('fNewCategory').classList.toggle('hidden', $('fCategory').value !== '__new__');
  refreshSubcategoryField(false);
}
/* Subcategoría (ronda dic 2026, punto 1): si la categoría gestionada tiene
   subcategorías, selector con ellas + "Escribir otra…" (texto libre); si no
   tiene, campo de texto libre. Una subcategoría escrita en el formulario NO
   se agrega a la lista gestionada: solo se guarda en el movimiento. */
/* Opciones del selector propio de subcategoría (v7). El <input type="hidden"
   id="fSubSelect"> conserva su clase 'hidden' como marca de modo: si la
   tiene, la subcategoría es texto libre (fSubcategory); si no, es el
   selector propio (fSubSelectBtn). chosenSubcategory() no cambia. */
var formSubOptions = [];
function refreshSubcategoryField(keepValue) {
  var sel = $('fSubSelect'), free = $('fSubcategory'), other = $('fSubNew'), btn = $('fSubSelectBtn');
  var managed = formKind === 'transfer' ? null : categoryByName(chosenCategory(), formKind);
  var subs = managed ? (managed.subcategories || []) : [];
  if (subs.length) {
    var prev = keepValue ? (sel.value || free.value || '') : '';
    sel.classList.remove('hidden'); btn.classList.remove('hidden'); free.classList.add('hidden');
    formSubOptions = [{ value: '', label: 'Sin subcategoría' }]
      .concat(subs.map(function (s) { return { value: s, label: s }; }))
      .concat([{ value: '__other__', label: 'Escribir otra…', icon: '✏️' }]);
    var val;
    if (prev && subs.indexOf(prev) >= 0) { val = prev; other.value = ''; other.classList.add('hidden'); }
    else if (prev) { val = '__other__'; other.value = prev; other.classList.remove('hidden'); }
    else { val = ''; other.value = ''; other.classList.add('hidden'); }
    sel.value = val;
    setSelectBtnLabel('fSubSelectBtn', val === '' ? 'Sin subcategoría' : val === '__other__' ? 'Escribir otra…' : val);
  } else {
    sel.classList.add('hidden'); btn.classList.add('hidden'); other.classList.add('hidden');
    free.classList.remove('hidden');
    if (!keepValue) free.value = '';
  }
}
function openSubcategoryPicker() {
  openPicker({
    title: 'Subcategoría', options: formSubOptions, selected: $('fSubSelect').value,
    searchable: formSubOptions.length > 6,
    onPick: function (v) {
      $('fSubSelect').value = v;
      setSelectBtnLabel('fSubSelectBtn', v === '' ? 'Sin subcategoría' : v === '__other__' ? 'Escribir otra…' : v);
      onSubSelectChange();
    }
  });
}
function onSubSelectChange() {
  var other = $('fSubNew');
  if ($('fSubSelect').value === '__other__') { other.classList.remove('hidden'); other.focus(); }
  else { other.value = ''; other.classList.add('hidden'); }
}
function chosenSubcategory() {
  var sel = $('fSubSelect');
  if (!sel.classList.contains('hidden')) {
    if (sel.value === '__other__') return ($('fSubNew').value || '').trim();
    return sel.value || '';
  }
  return ($('fSubcategory').value || '').trim();
}
/* Etiqueta (ronda dic 2026 v9): selector propio como la subcategoría.
   Opciones = etiquetas distintas ya usadas en los movimientos de la
   cartera actual, ordenadas por frecuencia de uso (las más usadas
   primero; a igual frecuencia, alfabético). "Sin etiqueta" arriba y
   "✏️ Escribir otra…" al final, que muestra el texto libre para una
   etiqueta nueva: se guarda con el movimiento y aparece como opción en
   aperturas futuras (sale de curTransactions()). El valor real vive en
   el <input type="hidden" id="fTag">; chosenTag() resuelve "__other__"
   al texto libre, así saveForm guarda el mismo formato de siempre
   (tag: string). En edición, si la etiqueta guardada ya no está en la
   lista se agrega como opción, como con las categorías. */
var formTagOptions = [];
function tagCounts() {
  var counts = {};
  Object.values(curTransactions()).forEach(function (t) {
    var tag = (t.tag || '').trim();
    if (tag) counts[tag] = (counts[tag] || 0) + 1;
  });
  return Object.keys(counts).sort(function (a, b) {
    if (counts[b] !== counts[a]) return counts[b] - counts[a];
    return a.localeCompare(b, 'es');
  });
}
function tagLabel(v) {
  if (v === '') return 'Sin etiqueta';
  if (v === '__other__') return 'Escribir otra…';
  return v;
}
function refreshTagField(keepValue) {
  var sel = $('fTag'), other = $('fTagNew');
  var tags = tagCounts();
  var prev = keepValue ? (sel.value === '__other__' ? (other.value || '').trim() : (sel.value || '')) : '';
  /* En edición, la etiqueta guardada que ya no está en la lista se
     agrega como opción para que siga visible y seleccionada. */
  if (prev && tags.indexOf(prev) < 0) tags = tags.concat([prev]);
  formTagOptions = [{ value: '', label: 'Sin etiqueta' }]
    .concat(tags.map(function (t) { return { value: t, label: t }; }))
    .concat([{ value: '__other__', label: 'Escribir otra…', icon: '✏️' }]);
  sel.value = prev || '';
  other.value = '';
  other.classList.add('hidden');
  setSelectBtnLabel('fTagBtn', tagLabel(sel.value));
}
function openTagPicker() {
  openPicker({
    title: 'Etiqueta', options: formTagOptions, selected: $('fTag').value,
    searchable: formTagOptions.length > 6,
    onPick: function (v) {
      $('fTag').value = v;
      setSelectBtnLabel('fTagBtn', tagLabel(v));
      onTagSelectChange();
    }
  });
}
function onTagSelectChange() {
  var other = $('fTagNew');
  if ($('fTag').value === '__other__') { other.classList.remove('hidden'); other.focus(); }
  else { other.value = ''; other.classList.add('hidden'); }
}
function chosenTag() {
  if ($('fTag').value === '__other__') return ($('fTagNew').value || '').trim();
  return ($('fTag').value || '').trim();
}
function onPhotoChange(ev) {
  var file = ev.target.files && ev.target.files[0];
  if (!file) return;
  var reader = new FileReader();
  reader.onload = function () {
    var img = new Image();
    img.onload = function () {
      var scale = Math.min(1, 600 / Math.max(img.width, img.height));
      var w = Math.round(img.width * scale), h = Math.round(img.height * scale);
      var canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      photoDataUrl = canvas.toDataURL('image/jpeg', 0.6);
      $('fPhotoPreview').src = photoDataUrl;
      $('fPhotoPreview').classList.remove('hidden');
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}
function chosenCategory() {
  if (formKind === 'transfer') return 'Transferencia';
  if ($('fCategory').value === '__new__') return ($('fNewCategory').value || '').trim() || 'General';
  return $('fCategory').value || 'General';
}
/* Aviso de posible duplicado (extra 3): mismo día, misma cuenta, mismo importe
   y misma categoría. Solo avisa, no bloquea. En transferencias se comprueba
   la pata de salida (categoría "Transferencia"). */
function isDuplicateTx(kind, date, accountId, amount, category) {
  var day = dateOnly(date);
  var cents = Math.round((+amount || 0) * 100);
  return Object.values(curTransactions()).some(function (t) {
    if (dateOnly(t.date) !== day) return false;
    if (t.accountId !== accountId) return false;
    if (Math.round((+t.amount || 0) * 100) !== cents) return false;
    if ((t.category || '') !== (category || '')) return false;
    if (kind === 'transfer') return t.type === 'transfer_out';
    return t.type === (kind === 'income' ? 'income' : 'expense');
  });
}
async function saveForm(keepOpen) {
  var recurringToast = '';
  var amount = parseAmount($('fAmount').value);
  if (isNaN(amount) || amount <= 0) { $('formMsg').textContent = 'Escribe un importe mayor que cero.'; return; }
  var date = $('fDate').value || todayISO();
  var repeat = $('fRepeat').value;
  var common = {
    date: date,
    category: chosenCategory(),
    subcategory: formKind === 'transfer' ? '' : chosenSubcategory(),
    note: ($('fNote').value || '').trim(),
    amount: Math.round(amount * 100) / 100,
    tag: (formKind === 'transfer' || formKind === 'income') ? '' : chosenTag(),
    description: ($('fDescription').value || '').trim(),
    createdAt: Date.now()
  };
  if (currentUser) {
    common.createdBy = currentUser.uid;
    if (currentUser.email) common.createdByEmail = currentUser.email;
  }
  /* v19: fotos de recibo van en receipts/{txId} para no engordar transactions */
  var pendingPhoto = photoDataUrl || null;
  if (pendingPhoto) common.hasPhoto = true;
  /* Solo al crear (no al editar): avisar si ya existe uno igual hoy. */
  if (!formEditId && !formEditTransferId) {
    var dupAccount = formKind === 'transfer' ? $('fFrom').value : formAccountId;
    var dupCat = chosenCategory();
    if (isDuplicateTx(formKind, date, dupAccount, common.amount, dupCat)) {
      if (!confirm('Ya existe un movimiento igual hoy (misma cuenta, importe y categoría). ¿Guardar de todos modos?')) return;
    }
  }
  try {
    if (formKind === 'transfer') {
      var fromId = $('fFrom').value, toId = $('fTo').value;
      if (!fromId || !toId) { $('formMsg').textContent = 'Elige las dos cuentas.'; return; }
      if (fromId === toId) { $('formMsg').textContent = 'La cuenta de origen y destino deben ser distintas.'; return; }
      var feeRaw = String($('fFee').value || '').trim();
      var fee = feeRaw ? parseAmount(feeRaw) : 0;
      if (isNaN(fee) || fee < 0) { $('formMsg').textContent = 'La comisión debe ser un número mayor o igual a cero.'; return; }
      var transferId = formEditTransferId || uid();
      var updates = {};
      if (formEditTransferId) {
        Object.entries(curTransactions()).forEach(function (kv) {
          if (kv[1].transferId === formEditTransferId) updates[basePath() + '/transactions/' + kv[0]] = null;
        });
      }
      var outId = uid(), inId = uid();
      updates[basePath() + '/transactions/' + outId] = { ...common, accountId: fromId, type: 'transfer_out', transferId: transferId };
      updates[basePath() + '/transactions/' + inId] = { ...common, accountId: toId, type: 'transfer_in', transferId: transferId };
      if (fee > 0) {
        updates[basePath() + '/transactions/' + uid()] = {
          date: date, accountId: fromId, category: 'Comisión', subcategory: '',
          note: 'Comisión por transferencia', amount: Math.round(fee * 100) / 100,
          type: 'expense', tag: '', description: '', transferId: transferId, createdAt: Date.now()
        };
      }
      await dbUpdate(updates);
      /* v32 (M9): el recibo también se sube en transferencias (a la pata
         de salida, que es la que lo origina). Antes se marcaba hasPhoto
         pero nunca se subía. */
      if (pendingPhoto) {
        var rPath = basePath() + '/receipts/' + outId;
        receiptCache[rPath] = pendingPhoto;
        if (fbReady && fbDb && db && navigator.onLine) {
          fbDb.set(fbDb.ref(db, rPath), pendingPhoto).catch(function (e) { console.warn('No se pudo subir recibo:', e); });
        }
      }
      /* v32 (M12): la comisión es un gasto de categoría 'Comisión' y debe
         disparar la alerta de presupuesto como cualquier otro gasto. */
      if (fee > 0) checkBudgetAlertAfterSave('Comisión', date);
    } else {
      if (!formAccountId) { $('formMsg').textContent = 'Elige una cuenta.'; return; }
      var tx = { ...common, accountId: formAccountId, type: formKind === 'income' ? 'income' : 'expense' };
      var id = formEditId || uid();
      if (formEditId) {
        var old = curTransactions()[formEditId] || {};
        tx.createdAt = old.createdAt || Date.now();
        if (old.generatedKey) tx.generatedKey = old.generatedKey;
        if (old.createdBy) { tx.createdBy = old.createdBy; if (old.createdByEmail) tx.createdByEmail = old.createdByEmail; }
        if (!pendingPhoto && old.hasPhoto) tx.hasPhoto = true;
      }
      await dbSet(basePath() + '/transactions/' + id, tx);
      if (pendingPhoto) {
        var rPath = basePath() + '/receipts/' + id;
        receiptCache[rPath] = pendingPhoto;
        if (fbReady && fbDb && db && navigator.onLine) {
          fbDb.set(fbDb.ref(db, rPath), pendingPhoto).catch(function (e) { console.warn('No se pudo subir recibo:', e); });
        }
      }
      /* v40: Recurrente al crear Y al editar (solo ingreso/gasto), sin
         duplicar plantilla equivalente ni una ya generadora. */
      if (repeat !== 'none') {
        var decision = recurringTemplateDecision(curRecurring(), tx, repeat, date, todayISO(), tx.generatedKey);
        var freqLabel = repeatLabel(repeat).toLowerCase();
        if (decision.action === 'create') {
          await dbSet(basePath() + '/recurring/' + uid(), {
            kind: tx.type, amount: tx.amount, accountId: tx.accountId, category: tx.category,
            subcategory: tx.subcategory, note: tx.note, tag: tx.tag, description: tx.description,
            frequency: repeat, anchorDay: decision.anchorDay, nextDate: decision.nextDate, active: true, createdAt: Date.now()
          });
          recurringToast = 'Recurrente ' + freqLabel + ' creado: próxima fecha ' +
            decision.nextDate.split('-').reverse().join('/');
        } else if (decision.action === 'exists' || decision.action === 'generated') {
          recurringToast = 'Ya existe este recurrente ' + freqLabel + '; no se creó otro.';
        }
      }
    }
  } catch (e) {
    $('formMsg').textContent = 'No se pudo guardar: ' + (e.message || e);
    return;
  }
  if (formKind === 'expense') checkBudgetAlertAfterSave(common.category, date);
  if (recurringToast) showToast(recurringToast, 'ok');
  if (keepOpen) {
    $('fAmount').value = ''; $('fNote').value = ''; $('fDescription').value = ''; $('fFee').value = '';
    photoDataUrl = null; $('fPhoto').value = ''; $('fPhotoPreview').classList.add('hidden');
    $('formMsg').textContent = 'Guardado. Puedes agregar otro movimiento.';
    formEditId = null; formEditTransferId = null;
    $('btnDeleteTx').classList.add('hidden');
    if ($('btnCloneTx')) $('btnCloneTx').classList.add('hidden');
    $('formTitle').textContent = 'Nuevo movimiento';
  } else closeForm();
}
function editTx(id) { openForm(null, id); var t = curTransactions()[id]; if (t) setFormKind(isTransfer(t) ? 'transfer' : (t.type === 'income' ? 'income' : 'expense')); }
function checkBudgetAlertAfterSave(cat, dateISO) {
  if (!cat || cat === 'Modificar saldo') return;
  var lim = getBudgetLimit(cat);
  if (!(lim > 0)) return;
  var ym = String(dateISO || todayISO()).slice(0, 7);
  var used = 0;
  Object.values(curTransactions()).forEach(function (t) {
    if (t.type !== 'expense' || (t.category || 'General') !== cat) return;
    if (monthOf(t.date) !== ym) return;
    var acc = t.accountId ? curAccounts()[t.accountId] : null;
    if (acc && !accIncluded(acc)) return;
    used += (+t.amount || 0);
  });
  var pct = Math.round(used / lim * 100);
  if (used > lim) {
    showToast('Presupuesto superado en ' + cat + ': ' + fmt(used) + ' / ' + fmt(lim) + ' (exceso ' + fmt(used - lim) + ')', 'over');
  } else if (pct >= 80) {
    showToast(cat + ' llegó al ' + pct + '% de tu presupuesto (' + fmt(used) + ' / ' + fmt(lim) + ')', 'warn');
  }
}
function cloneCurrentTx() {
  formEditId = null;
  formEditTransferId = null;
  $('fDate').value = todayISO();
  $('formTitle').textContent = 'Nuevo movimiento (copia)';
  $('btnDeleteTx').classList.add('hidden');
  if ($('btnCloneTx')) $('btnCloneTx').classList.add('hidden');
  showToast('Movimiento clonado con fecha de hoy. Toca Guardar.', 'ok');
}
function openFavoritesPicker() {
  var favs = curFavorites();
  var list = Object.entries(favs).map(function (kv) { return { id: kv[0], ...kv[1] }; })
    .sort(function (a, b) { return String(a.label || '').localeCompare(String(b.label || '')); });
  var opts = [
    { value: '__save__', label: '★ Guardar formulario actual como frecuente' }
  ];
  list.forEach(function (f) {
    var acc = f.accountId && curAccounts()[f.accountId] ? curAccounts()[f.accountId].name : '';
    var sub = [f.category, acc, f.amount ? fmt(f.amount) : ''].filter(Boolean).join(' · ');
    opts.push({ value: 'use:' + f.id, label: (f.label || f.note || f.category || 'Frecuente') + (sub ? ' — ' + sub : '') });
  });
  if (list.length) opts.push({ value: '__manage__', label: '🗑 Eliminar un frecuente...' });
  openPicker({
    title: 'Movimientos frecuentes',
    options: opts,
    selected: '',
    searchable: list.length > 6,
    onPick: function (v) {
      if (v === '__save__') saveCurrentAsFavorite();
      else if (v === '__manage__') setTimeout(openDeleteFavoritePicker, 60);
      else if (v.indexOf('use:') === 0) applyFavorite(v.slice(4));
    }
  });
}
function saveCurrentAsFavorite() {
  var defaultName = ($('fNote').value || '').trim() || chosenCategory() || 'Mi frecuente';
  var label = prompt('Nombre para este movimiento frecuente:', defaultName);
  if (label === null) return;
  label = label.trim();
  if (!label) return;
  var amt = parseAmount($('fAmount').value);
  var fav = {
    label: label,
    kind: formKind,
    accountId: formKind === 'transfer' ? '' : (formAccountId || ''),
    fromId: formKind === 'transfer' ? ($('fFrom').value || '') : '',
    toId: formKind === 'transfer' ? ($('fTo').value || '') : '',
    category: chosenCategory(),
    subcategory: formKind === 'transfer' ? '' : chosenSubcategory(),
    amount: (!isNaN(amt) && amt > 0) ? Math.round(amt * 100) / 100 : 0,
    note: ($('fNote').value || '').trim(),
    tag: (formKind === 'transfer' || formKind === 'income') ? '' : chosenTag(),
    description: ($('fDescription').value || '').trim(),
    updatedAt: Date.now()
  };
  dbSet(basePath() + '/favorites/' + uid(), fav).then(function () {
    showToast('Frecuente "' + label + '" guardado', 'ok');
  });
}
function applyFavorite(id) {
  var f = curFavorites()[id];
  if (!f) return;
  formKind = f.kind || 'expense';
  if (formKind === 'transfer') {
    if (f.fromId) $('fFrom').value = f.fromId;
    if (f.toId) $('fTo').value = f.toId;
  } else if (f.accountId && curAccounts()[f.accountId]) {
    formAccountId = f.accountId;
  }
  $('fCategory').value = f.category || '';
  $('fSubcategory').value = f.subcategory || '';
  $('fAmount').value = f.amount > 0 ? formatCurrencyValue(f.amount) : '';
  $('fNote').value = f.note || '';
  $('fTag').value = f.tag || '';
  $('fDescription').value = f.description || '';
  setFormKind(formKind);
  if (f.category) { $('fCategory').value = f.category; setSelectBtnLabel('fCategoryBtn', f.category); refreshSubcategoryField(true); }
  showToast('Plantilla "' + (f.label || 'frecuente') + '" aplicada', 'ok');
}
function openDeleteFavoritePicker() {
  var list = Object.entries(curFavorites()).map(function (kv) { return { id: kv[0], ...kv[1] }; });
  if (!list.length) return;
  openPicker({
    title: 'Eliminar frecuente',
    options: list.map(function (f) { return { value: f.id, label: f.label || f.category || 'Frecuente' }; }),
    selected: '',
    searchable: false,
    onPick: function (id) {
      var f = curFavorites()[id];
      if (!f || !confirm('¿Eliminar el frecuente "' + (f.label || '') + '"?')) return;
      dbRemove(basePath() + '/favorites/' + id).then(function () { showToast('Frecuente eliminado'); });
    }
  });
}
async function deleteCurrentTx() {
  if (!formEditId && !formEditTransferId) return;
  if (!confirm('¿Eliminar este movimiento?')) return;
  var bp = basePath();
  var now = Date.now();
  try {
    var updates = {};
    if (formEditTransferId) {
      /* v32 (M9): al borrar la transferencia también se borran sus recibos
         en Firebase (antes solo se limpiaba la caché local y quedaban
         huérfanos). Se recogen los ids para borrarlos tras confirmar el
         borrado de las patas. */
      var receiptIds = [];
      Object.entries(curTransactions()).forEach(function (kv) {
        if (kv[1].transferId === formEditTransferId) {
          updates[bp + '/transactions/' + kv[0]] = null;
          updates[bp + '/deleted/' + kv[0]] = now;
          delete receiptCache[bp + '/receipts/' + kv[0]];
          receiptIds.push(kv[0]);
        }
      });
      await dbUpdate(updates);
      if (fbReady && fbDb && db && navigator.onLine) {
        receiptIds.forEach(function (id) {
          fbDb.set(fbDb.ref(db, bp + '/receipts/' + id), null).catch(function () { /* noop */ });
        });
      }
    } else {
      updates[bp + '/transactions/' + formEditId] = null;
      updates[bp + '/deleted/' + formEditId] = now;
      delete receiptCache[bp + '/receipts/' + formEditId];
      await dbUpdate(updates);
      if (fbReady && fbDb && db && navigator.onLine) {
        fbDb.set(fbDb.ref(db, bp + '/receipts/' + formEditId), null).catch(function () { /* noop */ });
      }
    }
    closeForm();
  } catch (e) { $('formMsg').textContent = 'No se pudo eliminar: ' + (e.message || e); }
}


/* ---------- v22: Captura rápida en tabla (solo escritorio) ---------- */
var qtRows = [];
/* v32 (C18): tope de filas por pegado y proceso por lotes para no congelar
   la pestaña. */
var QT_PASTE_MAX_ROWS = 500;
var QT_PASTE_CHUNK = 100;
/* v32 (M25): fechas pegadas — acepta ISO (AAAA-MM-DD) y formato mexicano
   DD/MM/AAAA o DD-MM-AAAA. Devuelve ISO o null si no se reconoce: nunca
   se adivina "hoy" en silencio. */
function qtParseDate(str) {
  var s = String(str || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    var p = s.split('-');
    var d0 = new Date(+p[0], +p[1] - 1, +p[2]);
    if (d0.getFullYear() === +p[0] && d0.getMonth() === +p[1] - 1 && d0.getDate() === +p[2]) return s;
    return null;
  }
  var m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (!m) return null;
  var day = +m[1], mo = +m[2], y = +m[3];
  if (y < 100) y += 2000;
  if (mo < 1 || mo > 12 || day < 1 || day > 31) return null;
  var d = new Date(y, mo - 1, day);
  if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== day) return null;
  return y + '-' + String(mo).padStart(2, '0') + '-' + String(day).padStart(2, '0');
}
function qtAccountsFor(kind) {
  var entries = Object.entries(curAccounts()).filter(function (kv) {
    if (!accVisible(kv[1])) return false;
    if (kind === 'income' && kv[1].type === 'credit') return false;
    return true;
  });
  var grouped = groupAccountsByUsage(entries, kind === 'transfer' ? 'all' : kind);
  var out = [];
  grouped.forEach(function (g) {
    g.list.forEach(function (kv) {
      var a = { ...kv[1], _id: kv[0] };
      out.push(a);
    });
  });
  return out;
}
function qtAccountOptionsHTML(accs, selectedId) {
  var byType = [];
  var map = {};
  accs.forEach(function (a) {
    var t = a.type || 'other';
    if (!map[t]) { map[t] = []; byType.push(t); }
    map[t].push(a);
  });
  return byType.map(function (t) {
    var opts = map[t].map(function (a) {
      return '<option value="' + esc(a._id) + '"' + (a._id === selectedId ? ' selected' : '') + '>' + esc(a.name) + '</option>';
    }).join('');
    return '<optgroup label="' + esc(accountTypeLabel(t)) + '">' + opts + '</optgroup>';
  }).join('');
}
function qtCategoriesFor(kind) {
  if (kind === 'transfer') return ['Transferencia'];
  ensureCategoriesSeeded();
  var list = sortedCategories(kind === 'income' ? 'income' : 'expense').map(function (c) { return c.name; });
  return list.length ? list : ['General'];
}
function qtSubcategoriesFor(kind, catName) {
  if (kind === 'transfer') return [];
  var found = sortedCategories(kind === 'income' ? 'income' : 'expense').find(function (c) { return c.name === catName; });
  return (found && Array.isArray(found.subcategories)) ? found.subcategories : [];
}
function qtMakeRow(seed) {
  var s = seed || {};
  var kind = s.kind || 'expense';
  var accs = qtAccountsFor(kind);
  var cats = qtCategoriesFor(kind);
  var firstAcc = accs[0] ? accs[0]._id : '';
  var secondAcc = accs[1] ? accs[1]._id : firstAcc;
  return {
    date: s.date || todayISO(),
    kind: kind,
    accountId: (s.accountId && accs.some(function (a) { return a._id === s.accountId; })) ? s.accountId : firstAcc,
    toAccountId: (s.toAccountId && accs.some(function (a) { return a._id === s.toAccountId; })) ? s.toAccountId : secondAcc,
    /* v32 (M26): transferencia pegada sin destino explícito — queda
       marcada "destino por confirmar" hasta que se elige el destino. */
    toConfirm: kind === 'transfer' && !!s.toConfirm,
    category: (s.category && cats.indexOf(s.category) >= 0) ? s.category : (cats[0] || 'General'),
    subcategory: s.subcategory || '',
    amount: s.amount || '',
    note: s.note || ''
  };
}
var _cgDashWin = null;
var _cgDashSyncTimer = null;
var _cgDashLastFingerprint = null;
/* v32 (M22): huella barata de los datos que van al Dashboard (conteos +
   hash de id/updatedAt/importe/fecha por movimiento, presupuestos y
   saldos). Es O(n) en lectura, pero evita re-serializar todo el historial
   y reescribir localStorage en cada pintado: el payload solo se escribe
   cuando la huella cambia. */
function dashFingerprint() {
  var h = 2166136261;
  var mix = function (str) {
    str = String(str);
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    h ^= 124; h = Math.imul(h, 16777619);
  };
  mix(currentWalletId);
  var txs = curTransactions();
  mix(Object.keys(txs).length);
  Object.keys(txs).sort().forEach(function (id) {
    var t = txs[id] || {};
    mix(id); mix(t.updatedAt || t.createdAt || 0); mix(t.amount || 0); mix(t.date || '');
  });
  var accs = curAccounts();
  mix(Object.keys(accs).length);
  Object.keys(accs).sort().forEach(function (id) { mix(id); mix((accs[id] || {}).name || ''); });
  var b = curBudgets();
  Object.keys(b).sort().forEach(function (k) { mix(k); mix((b[k] || {}).limit || 0); });
  var bals = balances();
  Object.keys(bals).sort().forEach(function (k) { mix(k); mix(bals[k]); });
  return (h >>> 0).toString(36) + ':' + Object.keys(txs).length;
}

function syncDashboardPayload() {
  if (!currentUser) return false;
  var wName = currentWalletId === 'personal'
    ? 'Mi cartera'
    : ((walletData[currentWalletId] && walletData[currentWalletId].name) || 'Cartera conjunta');
  var rawAccs = curAccounts();
  var slimAccs = {};
  Object.keys(rawAccs).forEach(function (id) {
    var a = rawAccs[id];
    if (!a) return;
    slimAccs[id] = {
      name: a.name || id,
      type: a.type || 'other',
      visible: a.visible !== false,
      includeInTotal: a.includeInTotal !== false
    };
  });
  var rawTxs = curTransactions();
  var slimTxs = {};
  Object.keys(rawTxs).forEach(function (id) {
    var t = rawTxs[id];
    if (!t || !t.date) return;
    var row = {
      date: String(t.date).slice(0, 10),
      type: t.type || 'expense',
      category: t.category || 'General',
      amount: +t.amount || 0,
      accountId: t.accountId || ''
    };
    if (t.subcategory) row.subcategory = t.subcategory;
    if (t.description) row.description = t.description;
    if (t.note) row.note = t.note;
    slimTxs[id] = row;
  });
  var payload = {
    generatedAt: Date.now(),
    walletId: currentWalletId,
    walletName: wName,
    currency: profile.currency || 'MXN',
    accounts: slimAccs,
    transactions: slimTxs,
    budgets: cleanForStore(curBudgets()),
    balances: balances()
  };
  try {
    var json = JSON.stringify(payload);
    /* v32 (M22): avisar si el payload supera la cuota de localStorage
       (~5 MB) en vez de fallar en silencio. */
    if (json.length > 4500000) {
      showToast('El tablero no se actualizó: hay demasiados datos para el almacenamiento del navegador (' + (json.length / 1048576).toFixed(1) + ' MB).', 'warn');
      return false;
    }
    localStorage.setItem('cg_dashboard_payload', json);
    _cgDashLastFingerprint = dashFingerprint();
    return true;
  } catch (e) {
    if (e && (e.name === 'QuotaExceededError' || /quota/i.test(String(e.message || e)))) {
      showToast('El tablero no se actualizó: se acabó el almacenamiento del navegador.', 'warn');
    }
    return false;
  }
}
window.cgRefreshDashboardPayload = syncDashboardPayload;

function scheduleDashboardSync() {
  if (typeof window === 'undefined' || window.innerWidth < 900) return;
  var hasDash = (_cgDashWin && !_cgDashWin.closed);
  if (!hasDash) {
    try { hasDash = !!localStorage.getItem('cg_dashboard_payload'); } catch (e) {}
  }
  if (!hasDash) return;
  /* v32 (M22): no re-serializar en cada pintado. Si la huella no cambió
     desde el último payload escrito, no hay nada que sincronizar. */
  if (_cgDashLastFingerprint !== null && _cgDashLastFingerprint === dashFingerprint()) return;
  if (_cgDashSyncTimer) clearTimeout(_cgDashSyncTimer);
  _cgDashSyncTimer = setTimeout(function () {
    _cgDashSyncTimer = null;
    if (_cgDashLastFingerprint !== null && _cgDashLastFingerprint === dashFingerprint()) return;
    syncDashboardPayload();
  }, 350);
}

function openDesktopDashboard() {
  if (!syncDashboardPayload()) {
    alert('No se pudo preparar el tablero en el navegador.');
    return;
  }
  _cgDashWin = window.open('./dashboard.html?v=45', 'cg_dashboard');
  if (_cgDashWin) {
    try { _cgDashWin.focus(); } catch (e) {}
  } else {
    /* v32 (M20): window.open devuelve null si el navegador bloquea el
       popup — avisar cómo permitirlo en vez de no hacer nada. */
    alert('El navegador bloqueó la ventana del tablero.\n\nPermite las ventanas emergentes para este sitio (suele haber un icono en la barra de direcciones) y vuelve a tocar "Dashboard".');
  }
}
function openQuickTable() {
  setTimeout(syncBackSentinel, 0);
  if ($('qtMsg')) $('qtMsg').textContent = '';
  if (!qtRows.length) {
    qtRows = [];
    for (var i = 0; i < 5; i++) qtRows.push(qtMakeRow());
  }
  qtRenderRows();
  $('quickTableModal').classList.remove('hidden');
  setTimeout(function () {
    var firstAmt = document.querySelector('#qtBody .qt-amt');
    if (firstAmt) firstAmt.focus();
  }, 40);
}
function closeQuickTable() {
  if ($('quickTableModal')) $('quickTableModal').classList.add('hidden');
  if ($('qtMsg')) $('qtMsg').textContent = '';
  syncBackSentinel();
}
function qtRenderRows() {
  var tbody = $('qtBody');
  if (!tbody) return;
  var html = '';
  qtRows.forEach(function (r, idx) {
    var accs = qtAccountsFor(r.kind);
    var cats = qtCategoriesFor(r.kind);
    var subs = qtSubcategoriesFor(r.kind, r.category);
    var accOpts = qtAccountOptionsHTML(accs, r.accountId);
    var accCell;
    if (r.kind === 'transfer') {
      var toOpts = qtAccountOptionsHTML(accs, r.toAccountId);
      accCell = '<div class="qt-acc-pair"><select onchange="qtSetField(' + idx + ',\'accountId\',this.value)">' + accOpts + '</select>' +
        '<span>→</span><select onchange="qtSetField(' + idx + ',\'toAccountId\',this.value)">' + toOpts + '</select></div>' +
        /* v32 (M26): destino sin confirmar en una transferencia pegada. */
        (r.toConfirm ? '<div class="qt-warn" title="Elige la cuenta destino para confirmar esta transferencia">⚠ destino por confirmar</div>' : '');
    } else {
      accCell = '<select onchange="qtSetField(' + idx + ',\'accountId\',this.value)">' + accOpts + '</select>';
    }
    var catOpts = cats.map(function (c) {
      return '<option value="' + esc(c) + '"' + (c === r.category ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    var subCell;
    if (r.kind === 'transfer') {
      subCell = '<input type="text" value="" disabled placeholder="—">';
    } else if (subs.length) {
      var subOpts = '<option value="">—</option>' + subs.map(function (s) {
        return '<option value="' + esc(s) + '"' + (s === r.subcategory ? ' selected' : '') + '>' + esc(s) + '</option>';
      }).join('');
      subCell = '<select onchange="qtSetField(' + idx + ',\'subcategory\',this.value)">' + subOpts + '</select>';
    } else {
      subCell = '<input type="text" value="' + esc(r.subcategory) + '" placeholder="Opcional" oninput="qtSetField(' + idx + ',\'subcategory\',this.value)">';
    }
    html += '<tr>' +
      '<td><input class="qt-date" type="date" value="' + esc(r.date) + '" onchange="qtSetField(' + idx + ',\'date\',this.value)"></td>' +
      '<td><select class="qt-kind" onchange="qtSetKind(' + idx + ',this.value)">' +
        '<option value="expense"' + (r.kind === 'expense' ? ' selected' : '') + '>Gasto</option>' +
        '<option value="income"' + (r.kind === 'income' ? ' selected' : '') + '>Ingreso</option>' +
        '<option value="transfer"' + (r.kind === 'transfer' ? ' selected' : '') + '>Transferencia</option>' +
      '</select></td>' +
      '<td>' + accCell + '</td>' +
      '<td><select onchange="qtSetCat(' + idx + ',this.value)"' + (r.kind === 'transfer' ? ' disabled' : '') + '>' + catOpts + '</select></td>' +
      '<td>' + subCell + '</td>' +
      '<td><input class="qt-amt" type="text" inputmode="decimal" placeholder="0.00" value="' + esc(r.amount) + '" oninput="qtSetField(' + idx + ',\'amount\',this.value)"></td>' +
      '<td><input type="text" placeholder="Opcional" value="' + esc(r.note) + '" oninput="qtSetField(' + idx + ',\'note\',this.value)" onkeydown="qtNoteKeydown(event,' + idx + ')"></td>' +
      '<td><div class="qt-row-acts">' +
        '<button type="button" class="qt-icon-btn" title="Duplicar fila" aria-label="Duplicar fila" onclick="qtAddRow(' + idx + ')">⧉</button>' +
        '<button type="button" class="qt-icon-btn del" title="Quitar fila" aria-label="Quitar fila" onclick="qtRemoveRow(' + idx + ')">✕</button>' +
      '</div></td>' +
      '</tr>';
  });
  tbody.innerHTML = html;
  qtUpdateSummary();
}
function qtSetField(idx, key, val) {
  if (!qtRows[idx]) return;
  qtRows[idx][key] = val;
  if (key === 'toAccountId' && qtRows[idx].toConfirm) {
    /* v32 (M26): elegir el destino confirma la transferencia pegada. */
    qtRows[idx].toConfirm = false;
    var tr = document.querySelectorAll('#qtBody tr')[idx];
    var w = tr && tr.querySelector('.qt-warn');
    if (w) w.remove();
  }
  if (key === 'amount') qtUpdateSummary();
}
function qtSetKind(idx, kind) {
  if (!qtRows[idx]) return;
  var prev = qtRows[idx];
  qtRows[idx] = qtMakeRow({ date: prev.date, kind: kind, accountId: prev.accountId, toAccountId: prev.toAccountId, toConfirm: prev.toConfirm, amount: prev.amount, note: prev.note });
  qtRenderRows();
}
function qtSetCat(idx, cat) {
  if (!qtRows[idx]) return;
  qtRows[idx].category = cat;
  qtRows[idx].subcategory = '';
  qtRenderRows();
}
function qtAddRow(copyFromIdx) {
  var base = typeof copyFromIdx === 'number' && qtRows[copyFromIdx]
    ? { ...qtRows[copyFromIdx] }
    : (qtRows.length ? { date: qtRows[qtRows.length - 1].date, kind: qtRows[qtRows.length - 1].kind, accountId: qtRows[qtRows.length - 1].accountId, toAccountId: qtRows[qtRows.length - 1].toAccountId } : {});
  qtRows.push(qtMakeRow(base));
  qtRenderRows();
  setTimeout(function () {
    var rows = document.querySelectorAll('#qtBody tr');
    var last = rows[rows.length - 1];
    var inp = last && last.querySelector('.qt-amt');
    if (inp) inp.focus();
  }, 20);
}
function qtRemoveRow(idx) {
  if (qtRows.length <= 1) { qtRows = [qtMakeRow()]; }
  else { qtRows.splice(idx, 1); }
  qtRenderRows();
}
function qtNoteKeydown(ev, idx) {
  if (ev.key === 'Enter') {
    ev.preventDefault();
    if (idx === qtRows.length - 1) qtAddRow();
    else {
      var rows = document.querySelectorAll('#qtBody tr');
      var nxt = rows[idx + 1] && rows[idx + 1].querySelector('.qt-amt');
      if (nxt) nxt.focus();
    }
  }
}
/* v32 (M25/M26/C18): devuelve { rows, discarded, truncated, totalLines }.
   - Fechas ISO o mexicanas (DD/MM/AAAA, DD-MM-AAAA); una fecha con
     formato de fecha que no se reconoce descarta la fila (nunca "hoy").
   - Filas inválidas se listan en `discarded` con su motivo, no se tiran
     en silencio.
   - La cuenta por nombre exige coincidencia exacta o única por subcadena;
     si hay varias o ninguna, la fila se marca "cuenta no reconocida".
   - El formato de 7 columnas no trae cuenta destino: la transferencia
     pegada queda marcada "destino por confirmar" (M26).
   - Tope de QT_PASTE_MAX_ROWS filas por pegado, procesadas por lotes. */
async function qtParsePastedText(text, onProgress) {
  var allLines = String(text || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
  var totalLines = allLines.length;
  var truncated = false;
  var lines = allLines;
  if (lines.length > QT_PASTE_MAX_ROWS) { lines = lines.slice(0, QT_PASTE_MAX_ROWS); truncated = true; }
  var out = [], discarded = [];
  /* v32 (M26): la cuenta se busca entre TODAS las visibles (incluidas
     tarjetas, válidas como destino de transferencia). */
  var allAccs = qtAccountsFor('transfer');
  var findAccId = function (name) {
    var q = normText(name || '');
    if (!q) return { id: '', status: 'empty' };
    var exact = allAccs.filter(function (a) { return normText(a.name) === q; });
    if (exact.length === 1) return { id: exact[0]._id, status: 'ok' };
    if (exact.length > 1) return { id: '', status: 'ambiguous' };
    var sub = allAccs.filter(function (a) { return normText(a.name).indexOf(q) >= 0; });
    if (sub.length === 1) return { id: sub[0]._id, status: 'ok' };
    if (sub.length > 1) return { id: '', status: 'ambiguous' };
    return { id: '', status: 'unknown' };
  };
  var dateLike = function (s) { return /^\d{1,4}[\/\-]\d{1,2}[\/\-]\d{1,4}$/.test(String(s || '').trim()); };
  var parseOne = function (line) {
    var cols = line.indexOf('\t') >= 0 ? line.split('\t') : line.split(';');
    if (cols.length < 2) cols = line.split(',');
    cols = cols.map(function (c) { return c.trim(); });
    /* Saltar encabezados típicos */
    if (/^(fecha|date)$/i.test(cols[0])) return null;
    var rowSeed = {};
    if (cols.length >= 6) {
      /* Fecha | Tipo | Cuenta | Categoría | Subcategoría | Importe | Nota */
      var d0 = qtParseDate(cols[0]);
      if (d0) rowSeed.date = d0;
      else if (String(cols[0] || '').trim() !== '') return { discard: 'Fecha no reconocida: "' + cols[0] + '" (usa AAAA-MM-DD o DD/MM/AAAA)' };
      var kt = normText(cols[1]);
      rowSeed.kind = kt.indexOf('ingr') >= 0 ? 'income' : (kt.indexOf('trans') >= 0 ? 'transfer' : 'expense');
      var acc = findAccId(cols[2]);
      if (acc.status === 'ok') rowSeed.accountId = acc.id;
      else if (acc.status === 'empty') { /* sin cuenta: usa la primera visible (como antes) */ }
      else return { discard: 'Cuenta no reconocida: "' + cols[2] + '"' + (acc.status === 'ambiguous' ? ' (varias cuentas coinciden)' : '') };
      if (rowSeed.kind === 'transfer') rowSeed.toConfirm = true;
      if (cols[3]) rowSeed.category = cols[3];
      if (cols[4]) rowSeed.subcategory = cols[4];
      rowSeed.amount = cols[5];
      if (cols[6]) rowSeed.note = cols[6];
    } else if (cols.length >= 3) {
      /* Formato compacto: Fecha | Categoría | Importe | Nota (opcional),
         o sin fecha: Categoría | Importe | Nota. */
      var d1 = qtParseDate(cols[0]);
      if (d1) {
        rowSeed.date = d1;
        rowSeed.category = cols[1];
        rowSeed.amount = cols[2];
        if (cols[3]) rowSeed.note = cols[3];
      } else if (dateLike(cols[0])) {
        return { discard: 'Fecha no reconocida: "' + cols[0] + '" (usa AAAA-MM-DD o DD/MM/AAAA)' };
      } else {
        rowSeed.category = cols[0];
        rowSeed.amount = cols[1];
        if (cols[2]) rowSeed.note = cols[2];
      }
    } else if (cols.length === 2) {
      /* 2 columnas: Nota | Importe (la primera columna es la NOTA, no la
         categoría — ver ayuda de la tabla). Sin fecha: hoy. */
      rowSeed.note = cols[0];
      rowSeed.amount = cols[1];
    }
    var n = parseAmount(rowSeed.amount);
    if (isNaN(n) || n <= 0) return { discard: 'Importe no válido: "' + (rowSeed.amount == null ? '' : rowSeed.amount) + '"' };
    rowSeed.amount = String(Math.round(n * 100) / 100);
    return { row: qtMakeRow(rowSeed) };
  };
  for (var start = 0; start < lines.length; start += QT_PASTE_CHUNK) {
    var end = Math.min(start + QT_PASTE_CHUNK, lines.length);
    for (var i = start; i < end; i++) {
      var res = parseOne(lines[i]);
      if (!res) continue;
      if (res.discard) discarded.push({ line: i + 1, reason: res.discard });
      else if (res.row) out.push(res.row);
    }
    if (onProgress) onProgress(end, lines.length);
    if (end < lines.length) await new Promise(function (r) { setTimeout(r, 0); });
  }
  return { rows: out, discarded: discarded, truncated: truncated, totalLines: totalLines };
}
async function qtPasteFromClipboard() {
  var text = '';
  try {
    if (navigator.clipboard && navigator.clipboard.readText) {
      text = await navigator.clipboard.readText();
    }
  } catch (e) { text = ''; }
  if (!text) {
    text = prompt('Pega aquí las filas copiadas de Excel (columnas separadas por Tab o coma):') || '';
  }
  if (!text.trim()) return;
  $('qtMsg').textContent = 'Procesando pegado…';
  var parsed = await qtParsePastedText(text, function (done, total) {
    $('qtMsg').textContent = 'Procesando pegado… ' + done + '/' + total + ' filas';
  });
  /* v32 (M25): lista de filas descartadas con su motivo. */
  var discardedText = '';
  if (parsed.discarded.length) {
    var shown = parsed.discarded.slice(0, 10).map(function (d) { return 'Fila ' + d.line + ': ' + d.reason; });
    discardedText = 'Filas descartadas (' + parsed.discarded.length + '): ' + shown.join(' | ') +
      (parsed.discarded.length > 10 ? ' | …y ' + (parsed.discarded.length - 10) + ' más.' : '');
  }
  if (!parsed.rows.length) {
    $('qtMsg').textContent = 'No se detectaron filas válidas con importe. Usa formato: Fecha, Categoría, Importe, Nota (o 7 columnas).' +
      (discardedText ? ' ' + discardedText : '');
    return;
  }
  /* Reemplaza filas vacías iniciales si no se ha capturado nada */
  var nonEmpty = qtRows.filter(function (r) { return String(r.amount || '').trim() !== ''; });
  qtRows = nonEmpty.concat(parsed.rows);
  qtRenderRows();
  var msg = parsed.rows.length + (parsed.rows.length === 1 ? ' fila pegada' : ' filas pegadas');
  if (parsed.truncated) msg += ' (límite de ' + QT_PASTE_MAX_ROWS + ' filas por pegado; se ignoraron ' + (parsed.totalLines - QT_PASTE_MAX_ROWS) + ' filas)';
  if (parsed.discarded.length) msg += ' · ' + parsed.discarded.length + (parsed.discarded.length === 1 ? ' fila descartada' : ' filas descartadas') + ' (ver detalle abajo)';
  showToast(msg, 'ok');
  $('qtMsg').textContent = discardedText;
}
function qtUpdateSummary() {
  var valid = 0, inc = 0, exp = 0, tr = 0;
  qtRows.forEach(function (r) {
    var amt = parseAmount(r.amount);
    if (isNaN(amt) || amt <= 0) return;
    valid++;
    if (r.kind === 'income') inc += amt;
    else if (r.kind === 'transfer') tr += amt;
    else exp += amt;
  });
  var el = $('qtSummary');
  if (el) {
    el.innerHTML = '<span>Listas: <b>' + valid + '</b></span>' +
      (exp > 0 ? '<span>Gastos: <b class="neg">' + fmt(exp) + '</b></span>' : '') +
      (inc > 0 ? '<span>Ingresos: <b class="pos">' + fmt(inc) + '</b></span>' : '') +
      (tr > 0 ? '<span>Transf.: <b>' + fmt(tr) + '</b></span>' : '');
  }
  var btn = $('btnQtSave');
  if (btn) btn.textContent = valid > 0 ? ('Guardar ' + valid + (valid === 1 ? ' movimiento' : ' movimientos')) : 'Guardar movimientos';
}
async function saveQuickTable() {
  $('qtMsg').textContent = '';
  var filled = [];
  for (var i = 0; i < qtRows.length; i++) {
    var r = qtRows[i];
    if (String(r.amount || '').trim() === '') continue;
    var amt = parseAmount(r.amount);
    if (isNaN(amt) || amt <= 0) {
      $('qtMsg').textContent = 'Fila ' + (i + 1) + ': escribe un importe válido mayor que cero.';
      return;
    }
    if (!r.accountId) {
      $('qtMsg').textContent = 'Fila ' + (i + 1) + ': elige una cuenta.';
      return;
    }
    if (r.kind === 'transfer') {
      /* v32 (M26): una transferencia pegada sin destino confirmado no se
         guarda con la segunda cuenta visible en silencio. */
      if (r.toConfirm) {
        $('qtMsg').textContent = 'Fila ' + (i + 1) + ': confirma la cuenta destino de la transferencia (elige el destino en la lista).';
        return;
      }
      if (!r.toAccountId || r.accountId === r.toAccountId) {
        $('qtMsg').textContent = 'Fila ' + (i + 1) + ': en transferencia las cuentas origen y destino deben ser distintas.';
        return;
      }
    }
    filled.push({ row: r, amount: Math.round(amt * 100) / 100 });
  }
  if (!filled.length) {
    $('qtMsg').textContent = 'Escribe al menos un importe para guardar.';
    return;
  }
  var bp = basePath();
  var now = Date.now();
  var updates = {};
  var touchedExpenseCats = [];
  filled.forEach(function (item, idx) {
    var r = item.row;
    var baseRec = {
      date: r.date || todayISO(),
      category: r.kind === 'transfer' ? 'Transferencia' : (r.category || 'General'),
      subcategory: r.kind === 'transfer' ? '' : (r.subcategory || '').trim(),
      note: (r.note || '').trim(),
      amount: item.amount,
      tag: '',
      description: '',
      createdAt: now + idx
    };
    if (currentUser) {
      baseRec.createdBy = currentUser.uid;
      if (currentUser.email) baseRec.createdByEmail = currentUser.email;
    }
    if (r.kind === 'transfer') {
      var tid = uid();
      updates[bp + '/transactions/' + uid()] = { ...baseRec, accountId: r.accountId, type: 'transfer_out', transferId: tid };
      updates[bp + '/transactions/' + uid()] = { ...baseRec, accountId: r.toAccountId, type: 'transfer_in', transferId: tid };
    } else {
      var type = r.kind === 'income' ? 'income' : 'expense';
      updates[bp + '/transactions/' + uid()] = { ...baseRec, accountId: r.accountId, type: type };
      if (type === 'expense') touchedExpenseCats.push({ cat: baseRec.category, date: baseRec.date });
    }
  });
  /* v32 (M24): foto del estado antes del pintado optimista de dbUpdate,
     para poder revertirlo si la persistencia falla. */
  var prevTxs = {};
  Object.entries(curTransactions()).forEach(function (kv) { prevTxs[kv[0]] = { ...kv[1] }; });
  try {
    await dbUpdate(updates);
    qtRows = [];
    closeQuickTable();
    showToast(filled.length + (filled.length === 1 ? ' movimiento guardado' : ' movimientos guardados'), 'ok');
    if (touchedExpenseCats.length) {
      /* v32 (M12): alertar por TODAS las categorías de gasto guardadas,
         no solo la última; escalonadas para que cada aviso se vea. */
      var seenCats = {};
      var toCheck = touchedExpenseCats.filter(function (c) {
        var k = c.cat + '|' + String(c.date || '').slice(0, 7);
        if (seenCats[k]) return false;
        seenCats[k] = true;
        return true;
      });
      toCheck.forEach(function (c, i) {
        setTimeout(function () { checkBudgetAlertAfterSave(c.cat, c.date); }, 1800 + i * 4500);
      });
    }
  } catch (e) {
    /* v32 (M24): revertir el pintado optimista — restaurar en memoria el
       estado previo y re-renderizar, para no dejar filas fantasma. */
    var live = curTransactions();
    Object.keys(live).forEach(function (k) { if (!prevTxs.hasOwnProperty(k)) delete live[k]; });
    Object.keys(prevTxs).forEach(function (k) { live[k] = prevTxs[k]; });
    render();
    $('qtMsg').textContent = 'No se pudieron guardar: ' + (e.message || e) + ' Se restauró la vista anterior; ningún movimiento se guardó.';
  }
}

/* ---------- Importar Excel ---------- */
var ACCOUNT_TYPE_MAP = {
  cash: ['Dinero en efectivo'],
  bank: ['Cuentas bancarias'],
  credit: ['U', 'Free', 'Mercado pago'],
  investment: ['GBM', 'Cetes Bonos', 'Mercado Pago débito', 'Nu', 'Terreno Villa Norte', 'Terreno Veracruz', 'Afore', 'IA maestría', 'Casa Villanorte', 'Hilux'],
  loan: ['Préstamos'],
  emoney: ['Vales de despensa'],
  other: ['Amex', 'Caja Chica', 'Fiesta', 'Light', 'Plazo']
};
var TYPE_MAP = { 'Ingreso': 'income', 'Gastos': 'expense', 'Dinero ingresado': 'transfer_in', 'Dinero gastado': 'transfer_out' };
var importParsed = null; /* {txs:[...], newAccounts:{name:{id,type}}, previewText} */

function accountTypeFor(name) {
  var found = 'other';
  Object.entries(ACCOUNT_TYPE_MAP).forEach(function (kv) {
    if (kv[1].indexOf(name) >= 0) found = kv[0];
  });
  return found;
}
function excelDateToISO(v) {
  if (v instanceof Date && !isNaN(v)) {
    return v.getFullYear() + '-' + String(v.getMonth() + 1).padStart(2, '0') + '-' + String(v.getDate()).padStart(2, '0');
  }
  if (typeof v === 'number' && isFinite(v)) {
    /* v16: los seriales de Excel son medianoche UTC; usar getters UTC evita el desfase de -1 día en UTC-6 */
    var d = new Date(Math.round((v - 25569) * 86400 * 1000));
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
  if (typeof v === 'string' && v.trim()) {
    var datePart = v.trim().split(/[T\s]/)[0];
    var p = datePart.split(/[\/\-]/);
    if (p.length === 3) {
      var y, m, day;
      if (p[0].length === 4) {
        y = +p[0]; m = +p[1]; day = +p[2];
      } else {
        y = +p[2] < 100 ? 2000 + +p[2] : +p[2];
        m = +p[1]; day = +p[0];
      }
      if (!isNaN(y) && !isNaN(m) && !isNaN(day) && m >= 1 && m <= 12 && day >= 1 && day <= 31) {
        return y + '-' + String(m).padStart(2, '0') + '-' + String(day).padStart(2, '0');
      }
    }
  }
  return null;
}
function loadXLSX() {
  if (window.XLSX) return Promise.resolve();
  return new Promise(function (resolve, reject) {
    var s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
    s.onload = resolve;
    s.onerror = function () { reject(new Error('No se pudo cargar la librería para leer Excel. Revisa tu conexión.')); };
    document.head.appendChild(s);
  });
}
function openImport() {
  setTimeout(syncBackSentinel, 0);
  if (!dataLoaded.accounts || !dataLoaded.transactions) {
    $('importModal').classList.remove('hidden');
    $('importMsg').textContent = 'Cargando tus datos, espera un momento e inténtalo de nuevo.';
    return;
  }
  importParsed = null;
  $('importFile').value = '';
  $('importPreview').innerHTML = '';
  $('importMsg').textContent = '';
  $('btnConfirmImport').classList.add('hidden');
  $('importModal').classList.remove('hidden');
}
function closeImport() { $('importModal').classList.add('hidden'); syncBackSentinel(); }
async function onImportFile(ev) {
  var file = ev.target.files && ev.target.files[0];
  if (!file) return;
  $('importMsg').textContent = 'Leyendo archivo...';
  try {
    await loadXLSX();
    var buf = await file.arrayBuffer();
    var wb = XLSX.read(buf, { type: 'array', cellDates: true });
    var ws = wb.Sheets[wb.SheetNames[0]];
    var rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null });
    importParsed = parseExcelRows(rows);
    if (!importParsed.txs.length) { $('importMsg').textContent = 'No se encontraron movimientos válidos en el archivo.'; return; }
    $('importPreview').innerHTML = '<h3>Vista previa</h3><pre class="preview">' + esc(importParsed.previewText) + '</pre>' +
      /* v32 (G6): los duplicados exactos no se importan por defecto; se
         pueden incluir marcando esta casilla. */
      (importParsed.dupCount > 0 ? '<label class="small"><input type="checkbox" id="importIncludeDup"> Importar también los ' + importParsed.dupCount + ' duplicados exactos</label>' : '') +
      '<p class="small">Se importará a "Mi cartera" (cartera personal).</p>';
    $('btnConfirmImport').classList.remove('hidden');
    $('importMsg').textContent = '';
  } catch (e) { $('importMsg').textContent = 'No se pudo leer el Excel: ' + (e.message || e); }
}
/* Mapeo exacto de las 12 columnas del Excel real:
   0 fecha, 1 cuenta, 2 categoría, 3 subcategoría, 4 nota, 5 importe,
   6 tipo, 7 etiqueta, 8 descripción, 9 importe duplicado (ignorar),
   10 moneda, 11 duplicado (ignorar). */
function parseExcelRows(rows) {
  var txs = [], skipped = 0;
  rows.forEach(function (r, idx) {
    if (!r || idx === 0) return; /* fila 0 = encabezados */
    var type = TYPE_MAP[String(r[6] || '').trim()];
    if (!type) { skipped++; return; } /* p. ej. 'Saldo de Receitas' (1 fila, importe 0) */
    var iso = excelDateToISO(r[0]);
    if (!iso) { skipped++; return; }
    var amt = parseFloat(r[5]);
    if (isNaN(amt)) { skipped++; return; }
    txs.push({
      date: iso,
      account: String(r[1] == null ? '' : r[1]).trim(),
      category: String(r[2] == null ? 'General' : r[2]).trim() || 'General',
      subcategory: String(r[3] == null ? '' : r[3]).trim(),
      note: String(r[4] == null ? '' : r[4]).trim(),
      amount: Math.round(Math.abs(amt) * 100) / 100,
      type: type,
      tag: String(r[7] == null ? '' : r[7]).trim(),
      description: String(r[8] == null ? '' : r[8]).trim()
    });
  });
  /* Cuentas nuevas (las existentes se reutilizan por nombre). */
  var newAccounts = {};
  var existingByName = {};
  Object.values(accounts).forEach(function (a) { existingByName[a.name] = true; });
  txs.forEach(function (t) {
    if (t.account && !existingByName[t.account] && !newAccounts[t.account]) {
      newAccounts[t.account] = { id: uid(), type: accountTypeFor(t.account) };
    }
  });
  var nameToId = {};
  Object.entries(accounts).forEach(function (kv) { nameToId[kv[1].name] = kv[0]; });
  Object.entries(newAccounts).forEach(function (kv) { nameToId[kv[0]] = kv[1].id; });
  /* v32 (G6): detectar duplicados exactos contra los movimientos que ya
     existen (misma fecha + importe a centavos + cuenta + tipo + categoría
     + nota + descripción). El tipo es parte de la clave: las dos patas de
     una transferencia (salida y entrada) comparten fecha, importe y
     categoría pero son movimientos distintos. Los duplicados se marcan y
     NO se importan por defecto; también se detectan duplicados dentro
     del propio archivo. */
  var dupKeyOf = function (date, amount, accountId, type, category, note, description) {
    return [String(date).slice(0, 10), (+amount || 0).toFixed(2), accountId || '', type || '', normText(category || ''), normText(note || ''), normText(description || '')].join('|');
  };
  var seenKeys = {};
  Object.values(transactions).forEach(function (tx) {
    if (!tx || !tx.date) return;
    seenKeys[dupKeyOf(tx.date, tx.amount, tx.accountId, tx.type, tx.category, tx.note, tx.description)] = true;
  });
  var dupCount = 0, dupList = [];
  txs.forEach(function (t) {
    t.accountId = nameToId[t.account] || '';
    var k = dupKeyOf(t.date, t.amount, t.accountId, t.type, t.category, t.note, t.description);
    if (seenKeys[k]) {
      t.duplicate = true;
      dupCount++;
      if (dupList.length < 10) dupList.push(t);
    } else {
      seenKeys[k] = true;
    }
  });
  var importable = txs.filter(function (t) { return !t.duplicate; });
  var counts = { income: 0, expense: 0, transfer_in: 0, transfer_out: 0 };
  importable.forEach(function (t) { counts[t.type]++; });
  /* Emparejar transferencias por misma fecha + importe + tipos opuestos.
     v32 (G6): si hay varias patas candidatas, se prefiere emparejar
     cuentas DISTINTAS (una transferencia real nunca va de una cuenta a
     sí misma); si la cuenta se desconoce (vacía) también vale. Las que
     quedan sin pareja se listan como "sin contraparte". Antes solo se
     recorrían las claves con salida: las entradas huérfanas sin salida
     no se contaban como sueltas. */
  var outs = {}, ins = {};
  importable.forEach(function (t) {
    var key = t.date + '|' + t.amount.toFixed(2);
    if (t.type === 'transfer_out') (outs[key] = outs[key] || []).push(t);
    if (t.type === 'transfer_in') (ins[key] = ins[key] || []).push(t);
  });
  var paired = 0, unpaired = 0, unpairedList = [];
  var allKeys = {};
  Object.keys(outs).forEach(function (k) { allKeys[k] = true; });
  Object.keys(ins).forEach(function (k) { allKeys[k] = true; });
  Object.keys(allKeys).forEach(function (key) {
    var oList = outs[key] || [], iList = ins[key] || [];
    var usedIn = {};
    oList.forEach(function (o) {
      var pick = -1;
      var j;
      for (j = 0; j < iList.length; j++) {
        if (usedIn[j]) continue;
        if (o.account !== iList[j].account) { pick = j; break; }
      }
      if (pick < 0) {
        for (j = 0; j < iList.length; j++) {
          if (usedIn[j]) continue;
          if (!o.account || !iList[j].account) { pick = j; break; }
        }
      }
      if (pick >= 0) {
        usedIn[pick] = true;
        var tid = uid();
        o.transferId = tid; iList[pick].transferId = tid; paired++;
      } else {
        unpaired++;
        if (unpairedList.length < 10) unpairedList.push(o);
      }
    });
    iList.forEach(function (t, j) {
      if (!usedIn[j]) {
        unpaired++;
        if (unpairedList.length < 10) unpairedList.push(t);
      }
    });
  });
  /* Saldos resultantes = saldos actuales (cartera personal) + movimientos importados.
     v32 (M5): incluye el initialBalance de cada cuenta (antes arrancaba en 0). */
  var bals = {};
  Object.keys(accounts).forEach(function (id) { bals[id] = +(accounts[id].initialBalance || 0); });
  Object.values(transactions).forEach(function (tx) {
    if (tx.accountId && bals[tx.accountId] !== undefined) bals[tx.accountId] += signed(tx);
  });
  Object.entries(newAccounts).forEach(function (kv) { if (bals[kv[1].id] === undefined) bals[kv[1].id] = 0; });
  importable.forEach(function (t) {
    var id = nameToId[t.account];
    if (id) bals[id] = (bals[id] || 0) + (t.type === 'income' || t.type === 'transfer_in' ? t.amount : -t.amount);
  });
  var newNames = [];
  importable.forEach(function (t) {
    if (t.account && newAccounts[t.account] && newNames.indexOf(t.account) < 0) newNames.push(t.account);
  });
  var lines = [];
  lines.push('Movimientos a importar: ' + importable.length + (dupCount ? ' (de ' + txs.length + ' leídos; ' + dupCount + ' duplicados exactos no se importarán)' : ''));
  lines.push('Ingresos: ' + counts.income + ' · Gastos: ' + counts.expense);
  lines.push('Transferencias de salida: ' + counts.transfer_out + ' · de entrada: ' + counts.transfer_in);
  lines.push('Transferencias emparejadas: ' + paired + ' · sueltas (sin contraparte): ' + unpaired);
  unpairedList.forEach(function (t) {
    lines.push('  · sin contraparte: ' + t.date + ' · ' + (t.type === 'transfer_out' ? 'Salida' : 'Entrada') + ' ' + fmt(t.amount) + ' · ' + (t.account || 'Sin cuenta'));
  });
  if (unpaired > unpairedList.length) lines.push('  · …y ' + (unpaired - unpairedList.length) + ' sueltas más.');
  if (dupCount) {
    lines.push('Duplicados exactos (ya existen, no se importarán): ' + dupCount);
    dupList.forEach(function (t) {
      lines.push('  · duplicado: ' + t.date + ' · ' + fmt(t.amount) + ' · ' + (t.account || 'Sin cuenta') + ' · ' + t.category);
    });
    if (dupCount > dupList.length) lines.push('  · …y ' + (dupCount - dupList.length) + ' duplicados más.');
  }
  lines.push('Filas saltadas: ' + skipped);
  lines.push('Cuentas nuevas: ' + newNames.length + (newNames.length ? ' (' + newNames.join(', ') + ')' : ''));
  lines.push('');
  lines.push('Saldos resultantes por cuenta:');
  Object.keys(bals).sort().forEach(function (id) {
    var name = (accounts[id] && accounts[id].name) || Object.keys(newAccounts).find(function (n) { return newAccounts[n].id === id; }) || id;
    lines.push('  ' + name + ': ' + fmt(bals[id]));
  });
  return { txs: txs, newAccounts: newAccounts, previewText: lines.join('\n'), dupCount: dupCount };
}
async function confirmImport() {
  if (!importParsed) return;
  $('importMsg').textContent = 'Importando...';
  try {
    /* v32 (G6): por defecto NO se importan los duplicados exactos. */
    var includeDup = !!($('importIncludeDup') && $('importIncludeDup').checked);
    var updates = {};
    var nameToId = {};
    Object.entries(accounts).forEach(function (kv) { nameToId[kv[1].name] = kv[0]; });
    var imported = 0;
    var usedNewAccounts = {};
    importParsed.txs.forEach(function (t) {
      if (t.duplicate && !includeDup) return;
      imported++;
      if (importParsed.newAccounts[t.account]) usedNewAccounts[t.account] = true;
    });
    /* Solo se crean las cuentas nuevas que realmente se van a usar. */
    Object.entries(importParsed.newAccounts).forEach(function (kv) {
      if (!usedNewAccounts[kv[0]]) return;
      nameToId[kv[0]] = kv[1].id;
      updates['users/' + currentUser.uid + '/accounts/' + kv[1].id] = { name: kv[0], type: kv[1].type, createdAt: Date.now() };
    });
    if (!imported) {
      $('importMsg').textContent = 'No se importó nada: todos los movimientos ya existían (duplicados). Marca "Importar también los duplicados" si quieres importarlos igualmente.';
      return;
    }
    importParsed.txs.forEach(function (t) {
      if (t.duplicate && !includeDup) return;
      var tx = {
        date: t.date, accountId: nameToId[t.account] || '', category: t.category,
        subcategory: t.subcategory, note: t.note, amount: t.amount, type: t.type,
        tag: t.tag, description: t.description, createdAt: Date.now()
      };
      if (t.transferId) tx.transferId = t.transferId;
      updates['users/' + currentUser.uid + '/transactions/' + uid()] = tx;
    });
    await dbUpdate(updates);
    closeImport();
    alert('Importación completa: ' + imported + ' movimientos importados a Mi cartera.');
    importParsed = null;
  } catch (e) { $('importMsg').textContent = 'No se pudo importar: ' + (e.message || e); }
}

/* ---------- Arranque y PWA ---------- */
function wireUp() {
  $('btnGoogle').addEventListener('click', loginGoogle);
  $('btnEmail').addEventListener('click', loginEmail);
  $('btnRegister').addEventListener('click', registerEmail);
  $('btnReset').addEventListener('click', resetPassword);
  $('walletSelectBtn').addEventListener('click', openWalletPicker);
  $('monthPrev').addEventListener('click', function () { currentMonth = shiftMonth(currentMonth, -1); render(); });
  if ($('budgetMonthPrev')) $('budgetMonthPrev').addEventListener('click', function () {
    if (budgetMode === 'year') budgetYear = String((+budgetYear || new Date().getFullYear()) - 1);
    else currentMonth = shiftMonth(currentMonth, -1);
    render();
  });
  if ($('budgetMonthNext')) $('budgetMonthNext').addEventListener('click', function () {
    if (budgetMode === 'year') budgetYear = String((+budgetYear || new Date().getFullYear()) + 1);
    else currentMonth = shiftMonth(currentMonth, 1);
    render();
  });
  if ($('budgetSubnav')) $('budgetSubnav').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-bmode]');
    if (!b) return;
    budgetMode = b.getAttribute('data-bmode') === 'year' ? 'year' : 'month';
    if (budgetMode === 'year') budgetYear = currentMonth.slice(0, 4);
    render();
  });
  $('monthNext').addEventListener('click', function () { currentMonth = shiftMonth(currentMonth, 1); render(); });
  document.querySelectorAll('#transSubnav button').forEach(function (b) {
    b.addEventListener('click', function () { transView = b.getAttribute('data-view'); render(); });
  });
  document.querySelectorAll('.bottomnav button').forEach(function (b) {
    b.addEventListener('click', function () { showTab(b.getAttribute('data-tab')); });
  });
  /* FAB: si el sheet del día está abierto, el formulario usa la fecha de ese
     día; si no, el comportamiento actual (gasto, fecha de hoy). */
  $('fabBtn').addEventListener('click', function () { openForm('expense', null, calDay || undefined); });
  /* Cerrar el sheet del día tocando el fondo oscurecido. */
  $('daySheet').addEventListener('click', function (e) { if (e.target === $('daySheet')) closeDayDetail(); });
  $('ftIncome').addEventListener('click', function () { setFormKind('income'); });
  $('ftExpense').addEventListener('click', function () { setFormKind('expense'); });
  $('ftTransfer').addEventListener('click', function () { setFormKind('transfer'); });
  /* Selector propio (v7): los botones abren la hoja; el fondo y la ✕ la cierran. */
  $('pickerSheet').addEventListener('click', function (e) { if (e.target === $('pickerSheet')) closePicker(); });
  $('pickerClose').addEventListener('click', closePicker);
  $('pickerSearch').addEventListener('input', function (e) { renderPickerList(e.target.value); });
  $('fCategoryBtn').addEventListener('click', openCategoryPicker);
  $('fSubSelectBtn').addEventListener('click', openSubcategoryPicker);
  $('fTagBtn').addEventListener('click', openTagPicker);
  $('fFromBtn').addEventListener('click', openFromPicker);
  $('fToBtn').addEventListener('click', openToPicker);
  $('fRepeatBtn').addEventListener('click', openRepeatPicker);
  $('aeTypeBtn').addEventListener('click', openAeTypePicker);
  $('fAmount').addEventListener('input', function () { formatCurrencyInput(this, false); });
  $('fAmount').addEventListener('blur', function () { formatCurrencyInput(this, true); });
  $('fFee').addEventListener('input', function () { formatCurrencyInput(this, false); });
  $('fFee').addEventListener('blur', function () { formatCurrencyInput(this, true); });
  $('syncPill').addEventListener('click', function () { if (deadLetter.length) showDeadLetter(); else forceFullSync(); });
  $('fPhoto').addEventListener('change', onPhotoChange);
  $('btnSave').addEventListener('click', function () { saveForm(false); });
  $('btnSaveContinue').addEventListener('click', function () { saveForm(true); });
  $('btnCancelForm').addEventListener('click', closeForm);
  $('btnCloseForm').addEventListener('click', closeForm);
  /* v32 (C10): referencia muerta eliminada — no existe ningún elemento
     #transSearch en index.html; la búsqueda real es #noteSearch con
     onSearch (y transSearchQuery queda siempre en ''). */
  $('btnCloseAccEdit').addEventListener('click', closeAccEdit);
  $('btnSaveAccEdit').addEventListener('click', saveAccountEdit);
  $('btnDeleteAccEdit').addEventListener('click', function () {
    if (!editingAccId) return;
    /* v32 (C11): deleteAccount ya avisa y no borra si la cuenta tiene
       movimientos (el modal queda abierto); sin movimientos pide
       confirmación y borra. Una sola llamada, sin ramas duplicadas. */
    deleteAccount(editingAccId);
    if (countAccountTxs(editingAccId) === 0) closeAccEdit();
  });
  /* Cerrar el menú ⋯ de cuenta al tocar fuera de él. */
  document.addEventListener('click', function (e) {
    if (openAccMenuId && !e.target.closest('.accmenu-wrap')) closeAccMenu();
  });
  $('btnDeleteTx').addEventListener('click', deleteCurrentTx);
  if ($('btnCloneTx')) $('btnCloneTx').addEventListener('click', cloneCurrentTx);
  if ($('btnFavForm')) $('btnFavForm').addEventListener('click', openFavoritesPicker);
  /* v14: al volver la conexión se reintenta la cola y se reconectan los
     listeners; al perderla solo cambia la píldora (nada debe fallar). */
  window.addEventListener('online', onReconnect);
  window.addEventListener('offline', updateSyncUI);
  $('importFile').addEventListener('change', onImportFile);
  $('btnConfirmImport').addEventListener('click', confirmImport);
  $('btnCancelImport').addEventListener('click', closeImport);
  if ($('btnQuickTable')) $('btnQuickTable').addEventListener('click', openQuickTable);
  if ($('btnOpenDashboard')) $('btnOpenDashboard').addEventListener('click', openDesktopDashboard);
  if ($('btnCloseQuickTable')) $('btnCloseQuickTable').addEventListener('click', closeQuickTable);
  if ($('btnQtCancel')) $('btnQtCancel').addEventListener('click', closeQuickTable);
  if ($('btnQtAddRow')) $('btnQtAddRow').addEventListener('click', function () { qtAddRow(); });
  if ($('btnQtPaste')) $('btnQtPaste').addEventListener('click', qtPasteFromClipboard);
  if ($('btnQtSave')) $('btnQtSave').addEventListener('click', saveQuickTable);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && isVisibleEl('quickTableModal')) closeQuickTable();
  });
  /* v15: guardar la posición de scroll (con pausa de 500 ms para no
     escribir en cada píxel) y guardar el estado al salir u ocultar la
     app, por si la recarga llega sin pasar por render(). */
  var scrollSaveTimer = null;
  window.addEventListener('scroll', function () {
    if (scrollSaveTimer) return;
    scrollSaveTimer = setTimeout(function () { scrollSaveTimer = null; saveUIState(); }, 500);
  }, { passive: true });
  window.addEventListener('beforeunload', saveUIState);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      saveUIState();
      /* v17: cerrar conexión RTDB tras 30s en segundo plano para ahorrar conexiones/tráfico */
      if (fbReady && fbDb && db && fbDb.goOffline && !bgOfflineTimer) {
        bgOfflineTimer = setTimeout(function () {
          bgOfflineTimer = null;
          if (document.hidden && fbDb && db && fbDb.goOffline) fbDb.goOffline(db);
        }, 30000);
      }
    } else {
      if (bgOfflineTimer) { clearTimeout(bgOfflineTimer); bgOfflineTimer = null; }
      if (fbReady && fbDb && db && fbDb.goOnline && navigator.onLine) {
        fbDb.goOnline(db);
        flushOutbox();
      }
    }
  });
/* Aviso de actualización: cuando se publica una versión nueva, el SW nuevo
   se activa solo y la app muestra un aviso para recargar. Antes el caché
   viejo podía quedarse para siempre porque sw.js no cambiaba y el navegador
   no detectaba la actualización (eso pasó con v2). */
function showUpdateBanner() {
  if (document.getElementById('updateBanner')) return;
  var b = document.createElement('div');
  b.id = 'updateBanner';
  b.className = 'update-banner';
  b.innerHTML = '<span>Hay una nueva versión de ControlGastos.</span><button type="button">Actualizar ahora</button>';
  b.querySelector('button').addEventListener('click', function () { location.reload(); });
  document.body.appendChild(b);
}
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').then(function (reg) {
      reg.update();
      reg.addEventListener('updatefound', function () {
        var nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', function () {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner();
        });
      });
      setInterval(function () { reg.update(); }, 60 * 60 * 1000);
      /* v11: comprobar actualizaciones también al volver a la app. Una
         PWA en segundo plano no recarga la página, así que sin esto el
         teléfono podía quedarse con el SW viejo aunque ya hubiera una
         versión nueva publicada (eso dejó a Victor con la mezcla
         vieja/nueva de v9+v10). */
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden) reg.update();
      });
    }).catch(function (e) { console.warn('SW no registrado:', e); });
    navigator.serviceWorker.addEventListener('controllerchange', function () { showUpdateBanner(); });
  }
}
/* v15: restaurar la pestaña y la vista guardadas ANTES del primer pintado
   (setLoggedIn → syncTabVisibility/render las aplican al entrar). */
/* ---------- v18: soporte para botón Atrás de Android (popstate) ---------- */
var ignoreNextPop = false;
function isVisibleEl(id) {
  var el = $(id);
  return !!(el && !el.classList.contains('hidden'));
}
function hasBackTarget() {
  if (isVisibleEl('pickerSheet')) return true;
  if (isVisibleEl('daySheet')) return true;
  if (isVisibleEl('formModal')) return true;
  if (isVisibleEl('accEditModal')) return true;
  if (isVisibleEl('importModal')) return true;
  if (isVisibleEl('quickTableModal')) return true;
  if (openAccMenuId) return true;
  if (currentTab === 'stats' && (repDetail || catDetail)) return true;
  if (currentTab === 'accounts' && accountsView !== 'list') return true;
  if (currentTab === 'more' && moreView !== 'main') return true;
  if (currentTab !== 'accounts') return true;
  return false;
}
function goBackOneLevel() {
  if (isVisibleEl('pickerSheet')) { closePicker(); return true; }
  if (isVisibleEl('daySheet')) { closeDayDetail(); return true; }
  if (isVisibleEl('formModal')) { closeForm(); return true; }
  if (isVisibleEl('accEditModal')) { closeAccEdit(); return true; }
  if (isVisibleEl('importModal')) { closeImport(); return true; }
  if (isVisibleEl('quickTableModal')) { closeQuickTable(); return true; }
  if (openAccMenuId) { closeAccMenu(); return true; }
  if (currentTab === 'stats' && repDetail) { closeRepDetail(); return true; }
  if (currentTab === 'stats' && catDetail) { closeCatDetail(); return true; }
  if (currentTab === 'accounts' && accountsView !== 'list') { showAccountsList(); return true; }
  if (currentTab === 'more' && moreView !== 'main') { showMoreMain(); return true; }
  if (currentTab !== 'accounts') { showTab('accounts'); return true; }
  return false;
}
function syncBackSentinel() {
  if (inPopState || typeof window === 'undefined' || !window.history || !window.history.pushState) return;
  var need = hasBackTarget();
  var onSentinel = !!(window.history.state && window.history.state.cgSentinel);
  if (need && !onSentinel) {
    try { window.history.pushState({ cgSentinel: true }, ''); } catch (e) { /* noop */ }
  } else if (!need && onSentinel) {
    ignoreNextPop = true;
    try { window.history.back(); } catch (e) { ignoreNextPop = false; }
  }
}
var inPopState = false;
function initBackNavigation() {
  if (typeof window === 'undefined' || !window.addEventListener) return;
  window.addEventListener('popstate', function () {
    if (ignoreNextPop) { ignoreNextPop = false; return; }
    if (hasBackTarget()) {
      inPopState = true;
      try { goBackOneLevel(); } finally { inPopState = false; }
      if (hasBackTarget() && !(window.history.state && window.history.state.cgSentinel)) {
        try { window.history.pushState({ cgSentinel: true }, ''); } catch (e) { /* noop */ }
      }
    }
  });
}

restoreUIState();
wireUp();
initBackNavigation();
/* v32 (M13): arranque coordinado en una sola decisión de sesión.
   Antes corrían en paralelo enterOfflineMode() e initFirebase() y
   onAuthStateChanged podía pintar el login antes de que lo local
   resolviera (flash). Ahora: primero se decide la sesión local y
   DESPUÉS arranca Firebase; initFirebase ya no compite con el pintado
   inicial. Si no hay sesión guardada, se muestra el login y Firebase
   arranca igual para poder entrar. */
var bootStarted = false;
function bootApp() {
  if (bootStarted) return;
  bootStarted = true;
  if (getSavedSessionFlag() === '0') {
    setLoggedIn(false);
    initFirebase();
    return;
  }
  enterOfflineMode().then(function (ok) {
    if (ok) {
      setSavedSessionFlag(true);
      syncBackSentinel();
    } else if (!currentUser) {
      setLoggedIn(false);
    }
    initFirebase();
  }).catch(function () {
    if (!currentUser) setLoggedIn(false);
    initFirebase();
  });
}
bootApp();
