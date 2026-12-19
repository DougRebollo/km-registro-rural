{
// ---------- armazenamento ----------
const K = { trips: 'kmrr.trips', cur: 'kmrr.current', conf: 'kmrr.conf' };
const load = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

let conf = Object.assign({ nome: '', rate: 3, acc: 40 }, load(K.conf, {}));
let trips = load(K.trips, []);
let cur = load(K.cur, null); // deslocamento em andamento

const MOTIVOS = ['Reunião', 'Visita a cliente', 'Prospecção', 'Evento / feira', 'Cartório / órgão', 'Outro'];

// ---------- utilitários ----------
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = v => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const km1 = v => v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const pad = n => String(n).padStart(2, '0');
const dur = ms => { const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? `${h}h${pad(m)}` : `${pad(m)}:${pad(s % 60)}`; };
const localDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtDate = ts => new Date(ts).toLocaleDateString('pt-BR');
const fmtTime = ts => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
function hav(a, b) {
  const R = 6371000, r = x => x * Math.PI / 180;
  const dLat = r(b[0] - a[0]), dLon = r(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
let toastT;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600); }
function ask(title, msg, yes = 'Confirmar') {
  return new Promise(res => {
    $('cfTitle').textContent = title; $('cfMsg').textContent = msg; $('cfYes').textContent = yes;
    const d = $('dConf');
    const done = v => { d.close(); $('cfYes').onclick = $('cfNo').onclick = null; res(v); };
    $('cfYes').onclick = () => done(true); $('cfNo').onclick = () => done(false);
    d.showModal();
  });
}

// ---------- abas ----------
document.querySelectorAll('nav button').forEach(b => b.addEventListener('click', () => show(b.dataset.v)));
function show(v) {
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  document.querySelectorAll('.view').forEach(s => s.classList.toggle('on', s.id === 'v-' + v));
  if (v === 'rodar') setTimeout(() => map.invalidateSize(), 50);
  if (v === 'hist') renderHist();
  if (v === 'conf') { $('cNome').value = conf.nome; $('cRate').value = conf.rate; $('cAcc').value = conf.acc; }
}

// ---------- mapa ----------
const map = L.map('map', { zoomControl: true }).setView([-15.78, -47.93], 4);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
const line = L.polyline([], { color: '#1d6b4f', weight: 6, opacity: .9 }).addTo(map);
const pin = (c) => L.divIcon({ className: '', html: `<div style="width:18px;height:18px;border-radius:50%;background:${c};border:3px solid #fff;box-shadow:0 1px 4px #0006"></div>`, iconSize: [18, 18], iconAnchor: [9, 9] });
const meMk = L.marker([0, 0], { icon: pin('#2980ff') });
const startMk = L.marker([0, 0], { icon: pin('#1d6b4f') });
let follow = true;
map.on('dragstart', () => follow = false);

// ---------- GPS ----------
let watchId = null, wake = null, tick = null, lastFix = null;
function gpsStart() {
  if (!('geolocation' in navigator)) { warn('Este navegador não oferece GPS.'); return false; }
  watchId = navigator.geolocation.watchPosition(onPos, onErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  keepAwake();
  return true;
}
function gpsStop() { if (watchId != null) navigator.geolocation.clearWatch(watchId); watchId = null; releaseWake(); }
function onErr(e) {
  const m = { 1: 'Permissão de localização negada. Libere o acesso à localização para este site nas configurações do navegador.', 2: 'Sinal de GPS indisponível no momento.', 3: 'GPS demorando para responder…' };
  warn(m[e.code] || 'Erro no GPS.');
}
function warn(msg) { const w = $('gpsWarn'); w.hidden = !msg; w.textContent = msg || ''; }
function onPos(p) {
  const { latitude: la, longitude: lo, accuracy: acc } = p.coords;
  const t = p.timestamp || Date.now();
  lastFix = { la, lo, acc, t };
  meMk.setLatLng([la, lo]); if (!map.hasLayer(meMk)) meMk.addTo(map);
  if (follow) map.setView([la, lo], Math.max(map.getZoom(), 15));
  if (!cur) return;
  if (acc > conf.acc) { status(`Aguardando sinal melhor (±${Math.round(acc)} m)`); return; }
  warn('');
  const pts = cur.pts;
  if (!pts.length) {
    pts.push([la, lo, t]);
    startMk.setLatLng([la, lo]).addTo(map);
  } else {
    const prev = pts[pts.length - 1];
    const d = hav(prev, [la, lo]);
    const dt = Math.max(1, (t - prev[2]) / 1000);
    // ignora ruído parado e saltos impossíveis (> 220 km/h)
    if (d < Math.max(12, acc * 0.6)) { status('Gravando trajeto'); return; }
    if (d / dt > 61) { status('Ponto de GPS descartado (salto)'); return; }
    cur.m += d;
    const np = [la, lo, t];
    if (d > GAP_M) np[3] = 'g'; // buraco no GPS: completar pela estrada
    pts.push(np);
    if (np[3]) fillPending();
  }
  line.addLatLng([la, lo]);
  save(K.cur, cur);
  status('Gravando trajeto');
  paint();
}
// ---------- buracos do GPS → rota pelas estradas ----------
// Quando o celular pausa o GPS (tela apagada, outro app), o próximo ponto chega longe do anterior.
// Em vez de ligar os dois em linha reta, pede a rota de carro ao OSRM (OpenStreetMap) e usa a distância real.
const GAP_M = 500;
let fillP = null;
async function routeBetween(a, b) {
  const url = `https://router.project-osrm.org/route/v1/driving/${a[1]},${a[0]};${b[1]},${b[0]}?overview=full&geometries=geojson`;
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 12000);
  try {
    const j = await (await fetch(url, { signal: ctl.signal })).json();
    if (j.code !== 'Ok' || !j.routes?.length) throw new Error('sem rota');
    return j.routes[0];
  } finally { clearTimeout(to); }
}
function fillPending() {
  if (!cur) return Promise.resolve();
  return fillP ||= fillRun(cur).finally(() => { fillP = null; });
}
async function fillRun(trip) {
    for (let i = 1; i < trip.pts.length; i++) {
      const b = trip.pts[i];
      if (b[3] !== 'g') continue;
      const a = trip.pts[i - 1], reta = hav(a, b);
      let rt;
      try { rt = await routeBetween(a, b); } catch { continue; } // sem internet: tenta de novo depois
      const j = trip.pts.indexOf(b);
      if (j < 0) continue;
      b.length = 3;
      if (rt.distance >= reta && rt.distance <= reta * 2.5) {
        const mid = rt.geometry.coordinates.slice(1, -1).map(([lo, la]) => [la, lo, b[2]]);
        trip.pts.splice(j, 0, ...mid);
        trip.m += rt.distance - reta;
        trip.trechosEstrada = (trip.trechosEstrada || 0) + 1;
        i = j + mid.length;
      }
      if (trip === cur) { save(K.cur, cur); line.setLatLngs(cur.pts.map(p => [p[0], p[1]])); paint(); }
  }
}
const pendentes = trip => trip.pts.filter(p => p[3] === 'g').length;

let hiddenAt = 0;
async function keepAwake() { try { wake = await navigator.wakeLock?.request('screen'); } catch {} }
function releaseWake() { try { wake?.release(); } catch {} wake = null; }
document.addEventListener('visibilitychange', () => {
  if (!cur) return;
  if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
  if (watchId != null) keepAwake();
  const fora = hiddenAt ? Date.now() - hiddenAt : 0;
  hiddenAt = 0;
  if (fora > 20000) warn(`O app ficou fechado por ${dur(fora)} e o GPS pausou nesse tempo. O trecho perdido será completado pela rota das estradas. Para mais precisão, deixe o app aberto na tela.`);
  fillPending();
});
addEventListener('online', () => cur && fillPending());

// ---------- tela principal ----------
function status(t) { $('statusTxt').textContent = t; }
function paint() {
  const live = !!cur;
  $('dot').classList.toggle('live', live);
  $('bStart').hidden = live; $('bManual').hidden = live;
  $('bStop').hidden = $('bDetails').hidden = $('bCancel').hidden = !live;
  const mult = live && cur.idaVolta ? 2 : 1, km = live ? cur.m / 1000 * mult : 0;
  $('sKm').textContent = km1(km);
  $('sVal').textContent = brl(km * conf.rate);
  $('sTime').textContent = live ? dur(Date.now() - cur.start) : '00:00';
  const info = $('tripInfo');
  if (live) {
    info.hidden = false;
    info.innerHTML = `<span class="tag">${esc(cur.motivo)}</span>${esc(cur.cliente || 'sem cliente')}${cur.destino ? ' → ' + esc(cur.destino) : ''} · início ${fmtTime(cur.start)}${cur.idaVolta ? ` · <b>ida e volta</b> (ida ${km1(cur.m / 1000)} km × 2)` : ''}`;
  } else { info.hidden = true; status('Pronto para iniciar'); }
  $('hdrRate').textContent = brl(conf.rate) + '/km';
}

// ---------- diálogo de detalhes ----------
let dlgMode = 'start', motivoSel = MOTIVOS[0], editId = null;
$('chips').innerHTML = MOTIVOS.map(m => `<button type="button" data-m="${esc(m)}">${esc(m)}</button>`).join('');
$('chips').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; motivoSel = b.dataset.m; markChips(); });
const markChips = () => $('chips').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.m === motivoSel));
function openDlg(mode, data = {}) {
  dlgMode = mode;
  motivoSel = data.motivo || MOTIVOS[0]; markChips();
  $('dCliente').value = data.cliente || ''; $('dDestino').value = data.destino || ''; $('dObs').value = data.obs || '';
  const manual = mode === 'manual' || mode === 'edit';
  $('manualFields').hidden = !manual;
  $('dData').value = data.start ? localDate(new Date(data.start)) : localDate(new Date());
  const kIda = data.kmIda ?? data.km;
  $('dKm').value = kIda != null ? (+kIda).toFixed(1) : '';
  $('dIV').checked = !!data.idaVolta; kmLbl();
  $('dTitle').textContent = { start: 'Novo deslocamento', cur: 'Detalhes do deslocamento', manual: 'Lançamento manual', edit: 'Editar deslocamento' }[mode];
  $('dOk').textContent = { start: 'Iniciar', cur: 'Salvar', manual: 'Salvar', edit: 'Salvar' }[mode];
  $('clientesList').innerHTML = [...new Set(trips.map(t => t.cliente).filter(Boolean))].map(c => `<option value="${esc(c)}">`).join('');
  $('dDet').showModal();
}
const kmLbl = () => { $('dKmLbl').textContent = $('dIV').checked ? 'Km da ida (será × 2)' : 'Km rodados'; };
$('dIV').addEventListener('change', kmLbl);
$('dCancel').onclick = () => $('dDet').close();
$('fDet').addEventListener('submit', e => {
  e.preventDefault();
  const d = { motivo: motivoSel, cliente: $('dCliente').value.trim(), destino: $('dDestino').value.trim(), obs: $('dObs').value.trim(), idaVolta: $('dIV').checked };
  if (dlgMode === 'start') {
    cur = { id: uid(), start: Date.now(), m: 0, pts: [], ...d };
    line.setLatLngs([]); map.removeLayer(startMk); follow = true;
    save(K.cur, cur);
    if (gpsStart()) status('Buscando sinal de GPS…');
    tick = setInterval(paint, 1000);
    if (lastFix && lastFix.acc <= conf.acc && Date.now() - lastFix.t < 30000) onPos({ coords: { latitude: lastFix.la, longitude: lastFix.lo, accuracy: lastFix.acc }, timestamp: Date.now() });
  } else if (dlgMode === 'cur') {
    Object.assign(cur, d); save(K.cur, cur);
  } else {
    const km = parseFloat(String($('dKm').value).replace(',', '.'));
    if (!(km > 0)) { toast('Informe os km rodados'); return; }
    const [y, mo, da] = $('dData').value.split('-').map(Number);
    if (dlgMode === 'manual') {
      const start = new Date(y, mo - 1, da, 12).getTime();
      trips.unshift({ id: uid(), start, end: start, kmIda: km, km: km * (d.idaVolta ? 2 : 1), rate: conf.rate, manual: true, ...d });
    } else {
      const t = trips.find(x => x.id === editId);
      const old = new Date(t.start);
      Object.assign(t, d, { kmIda: km, km: Math.round(km * (d.idaVolta ? 2 : 1) * 10) / 10, start: new Date(y, mo - 1, da, old.getHours(), old.getMinutes()).getTime() });
      t.ajustado = t.kmGps != null && t.kmIda !== t.kmGps;
    }
    trips.sort((a, b) => b.start - a.start);
    save(K.trips, trips);
    renderHist();
    toast('Deslocamento salvo');
  }
  $('dDet').close();
  paint();
});

$('bStart').onclick = () => openDlg('start');
$('bManual').onclick = () => openDlg('manual');
$('bDetails').onclick = () => openDlg('cur', cur);
$('bStop').onclick = async () => {
  if (pendentes(cur)) { status('Calculando trechos pela estrada…'); await fillPending(); }
  const mult = cur.idaVolta ? 2 : 1, km = cur.m / 1000 * mult;
  const ok = await ask('Finalizar deslocamento?', `${cur.idaVolta ? `Ida ${km1(cur.m / 1000)} km × 2 (ida e volta) = ` : ''}${km1(km)} km · ${brl(km * conf.rate)} · ${dur(Date.now() - cur.start)} de trajeto.`, 'Finalizar e salvar');
  if (!ok) return;
  gpsStop(); clearInterval(tick);
  const estimado = pendentes(cur) > 0;
  const kmIda = Math.round(cur.m / 100) / 10, kmR = Math.round(kmIda * mult * 10) / 10;
  trips.unshift({ id: cur.id, start: cur.start, end: Date.now(), kmIda, km: kmR, kmGps: kmIda, idaVolta: !!cur.idaVolta, rate: conf.rate, motivo: cur.motivo, cliente: cur.cliente, destino: cur.destino, obs: cur.obs, rota: simplify(cur.pts), trechosEstrada: cur.trechosEstrada || 0, estimado });
  save(K.trips, trips);
  cur = null; save(K.cur, null);
  paint(); toast(`Salvo: ${km1(kmR)} km · ${brl(kmR * conf.rate)}`);
  if (estimado) warn('Sem internet para completar alguns trechos pela estrada: confira os km e corrija em Editar, se precisar.');
  if (startMk) map.removeLayer(startMk);
};
$('bCancel').onclick = async () => {
  if (!await ask('Descartar deslocamento?', 'O trajeto em andamento não será salvo.', 'Descartar')) return;
  gpsStop(); clearInterval(tick); cur = null; save(K.cur, null); line.setLatLngs([]); map.removeLayer(startMk); paint();
};
// guarda no máximo ~300 pontos da rota para ver depois
function simplify(pts) { const step = Math.ceil(pts.length / 300) || 1; return pts.filter((_, i) => i % step === 0 || i === pts.length - 1).map(p => [+p[0].toFixed(5), +p[1].toFixed(5)]); }

// ---------- histórico ----------
function monthsList() {
  const set = new Set(trips.map(t => localDate(new Date(t.start)).slice(0, 7)));
  set.add(localDate(new Date()).slice(0, 7));
  return [...set].sort().reverse();
}
const mesNome = ym => { const [y, m] = ym.split('-'); return new Date(+y, +m - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }); };
function fillMeses() {
  const sel = $('fMes'), keep = sel.value;
  sel.innerHTML = monthsList().map(m => `<option value="${m}">${mesNome(m)}</option>`).join('') + '<option value="all">Tudo</option>';
  if ([...sel.options].some(o => o.value === keep)) sel.value = keep;
}
$('fMes').addEventListener('change', renderHist);
const filtered = () => { const m = $('fMes').value; return trips.filter(t => m === 'all' || localDate(new Date(t.start)).startsWith(m)); };
const val = t => t.km * (t.rate ?? conf.rate);
function renderHist() {
  fillMeses();
  const list = filtered();
  const km = list.reduce((s, t) => s + t.km, 0), tot = list.reduce((s, t) => s + val(t), 0);
  $('hTotal').textContent = brl(tot);
  $('hKm').textContent = km1(km) + ' km';
  $('hQt').textContent = list.length + (list.length === 1 ? ' deslocamento' : ' deslocamentos');
  $('list').innerHTML = list.length ? list.map(t => `
    <article class="trip">
      <div><h3>${esc(t.cliente || t.motivo)}</h3>
        <div class="meta"><span class="tag">${esc(t.motivo)}</span>${t.idaVolta ? '<span class="tag">Ida e volta</span>' : ''}${fmtDate(t.start)}${t.manual ? ' · manual' : ' · ' + fmtTime(t.start) + '–' + fmtTime(t.end)}${t.ajustado ? ' · km ajustado' : ''}${t.trechosEstrada ? ' · ' + t.trechosEstrada + ' trecho(s) completado(s) pela estrada' : ''}${t.estimado ? ' · trecho em linha reta, confira' : ''}</div>
        ${t.destino ? `<div class="meta">Destino: ${esc(t.destino)}</div>` : ''}
        ${t.obs ? `<div class="meta">${esc(t.obs)}</div>` : ''}
      </div>
      <div><div class="val">${brl(val(t))}</div><div class="meta" style="text-align:right">${t.idaVolta ? km1(t.kmIda ?? t.km / 2) + ' × 2 = ' : ''}${km1(t.km)} km</div></div>
      <div class="acts">${t.rota?.length > 1 ? `<button data-a="map" data-id="${t.id}">Ver rota</button>` : ''}<button data-a="edit" data-id="${t.id}">Editar</button><button class="del" data-a="del" data-id="${t.id}">Excluir</button></div>
    </article>`).join('') : '<div class="empty">Nenhum deslocamento neste período.</div>';
}
$('list').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const t = trips.find(x => x.id === b.dataset.id); if (!t) return;
  if (b.dataset.a === 'del') {
    if (!await ask('Excluir deslocamento?', `${fmtDate(t.start)} · ${t.cliente || t.motivo} · ${km1(t.km)} km`, 'Excluir')) return;
    trips = trips.filter(x => x.id !== t.id); save(K.trips, trips); renderHist();
  } else if (b.dataset.a === 'edit') { editId = t.id; openDlg('edit', t); }
  else if (b.dataset.a === 'map') {
    if (cur) { toast('Finalize o deslocamento atual para ver rotas antigas'); return; }
    show('rodar'); follow = false;
    line.setLatLngs(t.rota); map.fitBounds(line.getBounds(), { padding: [30, 30] });
    status(`Rota de ${fmtDate(t.start)} · ${t.cliente || t.motivo}`);
  }
});

// ---------- exportação ----------
function download(name, text, type) {
  const blob = new Blob([text], { type }), a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const num = v => v.toFixed(2).replace('.', ',');
const csvCell = s => { s = String(s ?? ''); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
$('bCsv').onclick = () => {
  const list = filtered().slice().reverse();
  if (!list.length) { toast('Nada para exportar neste período'); return; }
  const head = ['Data', 'Início', 'Fim', 'Motivo', 'Cliente', 'Destino', 'Observações', 'Ida e volta', 'Km ida', 'Km total', 'R$/km', 'Valor (R$)', 'Origem do km'];
  const rows = list.map(t => [fmtDate(t.start), t.manual ? '' : fmtTime(t.start), t.manual ? '' : fmtTime(t.end), t.motivo, t.cliente, t.destino, t.obs, t.idaVolta ? 'Sim' : 'Não', num(t.kmIda ?? t.km), num(t.km), num(t.rate ?? conf.rate), num(val(t)), t.manual ? 'Manual' : t.ajustado ? 'GPS ajustado' : 'GPS']);
  const tot = ['TOTAL', '', '', '', '', '', '', '', '', num(list.reduce((s, t) => s + t.km, 0)), '', num(list.reduce((s, t) => s + val(t), 0)), ''];
  const csv = '\ufeff' + [head, ...rows, tot].map(r => r.map(csvCell).join(';')).join('\r\n');
  const m = $('fMes').value;
  download(`km-registro-rural-${(conf.nome || 'colaborador').replace(/\s+/g, '-').toLowerCase()}-${m}.csv`, csv, 'text/csv;charset=utf-8');
};
$('bCopy').onclick = async () => {
  const list = filtered().slice().reverse();
  if (!list.length) { toast('Nada para copiar neste período'); return; }
  const m = $('fMes').value;
  const txt = [`Relatório de deslocamentos – ${m === 'all' ? 'todos' : mesNome(m)}`, conf.nome ? `Colaborador: ${conf.nome}` : '', '',
    ...list.map(t => `${fmtDate(t.start)} · ${t.motivo}${t.cliente ? ' · ' + t.cliente : ''}${t.destino ? ' (' + t.destino + ')' : ''}${t.idaVolta ? ' · ida e volta' : ''} · ${km1(t.km)} km · ${brl(val(t))}`),
    '', `Total: ${km1(list.reduce((s, t) => s + t.km, 0))} km · ${brl(list.reduce((s, t) => s + val(t), 0))}`].filter((l, i) => l !== '' || i > 1).join('\n');
  try { await navigator.clipboard.writeText(txt); toast('Relatório copiado'); } catch { toast('Não foi possível copiar'); }
};

// ---------- ajustes ----------
$('bSaveConf').onclick = () => {
  const r = parseFloat(String($('cRate').value).replace(',', '.')), a = parseInt($('cAcc').value, 10);
  conf = { nome: $('cNome').value.trim(), rate: r >= 0 ? r : 3, acc: a >= 10 ? a : 40 };
  save(K.conf, conf); paint(); toast('Ajustes salvos');
};
$('bBackup').onclick = () => download(`km-rr-backup-${localDate(new Date())}.json`, JSON.stringify({ v: 1, conf, trips }, null, 1), 'application/json');
$('fImport').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (!Array.isArray(d.trips)) throw 0;
    const ids = new Set(trips.map(t => t.id));
    const novos = d.trips.filter(t => t && t.id && typeof t.km === 'number' && !ids.has(t.id));
    trips = [...trips, ...novos].sort((a, b) => b.start - a.start); save(K.trips, trips);
    toast(`${novos.length} deslocamento(s) importado(s)`);
  } catch { toast('Arquivo de backup inválido'); }
  e.target.value = '';
});

// ---------- inicialização ----------
if (cur) {
  // retoma deslocamento interrompido (recarga da página)
  line.setLatLngs(cur.pts.map(p => [p[0], p[1]]));
  if (cur.pts.length) { startMk.setLatLng([cur.pts[0][0], cur.pts[0][1]]).addTo(map); map.fitBounds(line.getBounds().pad(.2)); }
  gpsStart(); tick = setInterval(paint, 1000); status('Deslocamento retomado'); fillPending();
} else if ('geolocation' in navigator) {
  navigator.geolocation.getCurrentPosition(onPos, () => {}, { enableHighAccuracy: true, timeout: 15000 });
}
paint();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
window.__kmrr = { onPos, get cur() { return cur; } }; // usado em testes
}
