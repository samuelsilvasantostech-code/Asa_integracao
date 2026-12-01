/* ClinFy em tela cheia — agenda por profissional (dia, semana ou profissionais lado a lado), busca de
 * paciente, marcar, remarcar, confirmar presença, marcar falta e cancelar. Mesma lógica de negócio do painel (core.js/api.js). */
(function (root) {
  'use strict';

  var C = root.AsaCore, B = root.AsaBridge, omni = root.omni;
  var cfg = {}, api = null, userLabel = '';
  var userType = null, fin = null;          // perfil do usuário (0 = administrador) e financeiro da clínica
  var sched = null;                         // especialidades e prestadores
  var sel = { esp: '', prest: '', day: C.todayIso(), view: 'dia' };
  // Colunas na tela: {prest, day, data: {data, agendados, livres} | null, erro}. Dia = 1 coluna,
  // semana = 7 (um profissional), lado a lado = os profissionais da especialidade num dia.
  var cols = [], viewSeq = 0;
  var MAX_LADO = 8;                        // colunas no lado a lado (um pedido só ao Conector)
  var pac = null;                           // paciente buscado: {paciente, consultas, busca}
  var pacSeq = 0, notFound = null;          // busca em andamento; a busca que não achou (preenche o cadastro)
  var newPatientKey = null;                 // idempotência do cadastro sem consulta
  var rescheduling = null;                  // {consulta, paciente, busca}
  var booking = null;
  // Diferença entre o relógio do Conector e o deste computador: o cronômetro conta pelo Conector, e assim
  // todas as recepções veem o mesmo tempo de espera.
  var skew = 0;
  function syncClock(iso) { var t = Date.parse(iso || ''); if (!isNaN(t)) skew = t - Date.now(); }
  function nowMs() { return Date.now() + skew; }

  // Na tela única (clinfy.html), os ids repetidos entre telas têm prefixo: o mapa vem de hub.js.
  var IDS = (root.ClinFyIds && root.ClinFyIds.agenda) || {};
  function $(id) { return document.getElementById(IDS[id] || id); }
  var el = C.el, option = C.option, button = C.button, fact = C.fact;
  function pill(tone, text) { $('pill').setAttribute('data-tone', tone); $('pill-text').textContent = text; }
  function status(id, text, tone) {
    if (tone) $(id).setAttribute('data-tone', tone); else $(id).removeAttribute('data-tone');
    $(id).textContent = text || '';
  }
  function find(list, id) { return list.filter(function (x) { return x.id === id; })[0]; }

  // Preferências deste navegador (última especialidade e profissional). Falhar não atrapalha.
  function remember(k, v) { try { root.localStorage.setItem('asa.' + k, v); } catch (e) { /* sem storage */ } }
  function recall(k) { try { return root.localStorage.getItem('asa.' + k) || ''; } catch (e) { return ''; } }

  var SIDE = ['s-empty', 's-appt', 's-pac', 's-charge', 's-book', 's-review', 's-done'];
  function side(id) {
    if (id !== 's-review' && id !== 's-done' && bookingBusy()) return;
    SIDE.forEach(function (v) { $(v).hidden = v !== id; });
  }
  // Marcação sendo gravada: a lateral fica na revisão até a resposta. Trocar de tela descartaria o resultado,
  // e o horário seguiria livre na tela mesmo já marcado.
  function bookingBusy() {
    if (!(booking && booking.sending)) return false;
    SIDE.forEach(function (v) { $(v).hidden = v !== 's-review'; });
    status('sr-status', 'Aguarde: a gravação ' + C.sis('na') + ' ainda não terminou.');
    return true;
  }

  function providerName(id) {
    var p = sched && find(sched.prestadores, id);
    return p ? p.nome : 'Profissional';
  }
  function whenText(c) { return (C.formatDay(c.data) || 'Data não informada') + (c.hora ? ' às ' + c.hora : ''); }

  /* ---------- especialidade, profissional e dia ---------- */
  function loadSchedule() {
    api.schedule().then(function (r) {
      if (r.status !== 200 || !r.body) { status('day-status', C.readError(r.status, r.body), 'err'); return; }
      sched = r.body;
      var s = $('f-esp');
      s.textContent = '';
      s.appendChild(option('', 'Escolha…'));
      sched.especialidades.forEach(function (e) {
        if (sched.prestadores.some(function (p) { return p.especialidade_id === e.id; })) s.appendChild(option(e.id, e.nome));
      });
      var esp = recall('esp');
      if (esp && find(sched.especialidades, esp)) { s.value = esp; onSpecialty(recall('prest')); }
    });
  }

  function onSpecialty(prefer) {
    var esp = $('f-esp').value, s = $('f-prest');
    sel.esp = esp;
    remember('esp', esp);
    s.textContent = '';
    var list = sched.prestadores.filter(function (p) { return p.especialidade_id === esp; });
    if (!esp || !list.length) { s.appendChild(option('', 'Escolha a especialidade')); s.disabled = true; setProvider(''); return; }
    s.appendChild(option('', 'Escolha…'));
    list.forEach(function (p) { s.appendChild(option(p.id, p.nome)); });
    s.disabled = false;
    // Um só profissional: já escolhe. Senão, o último usado, se for desta especialidade.
    var pick = list.length === 1 ? list[0].id : (typeof prefer === 'string' && find(list, prefer) ? prefer : '');
    s.value = pick;
    setProvider(pick);
  }

  function setProvider(id) {
    sel.prest = id;
    if (id) remember('prest', id);
    loadView();
  }

  function setDay(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
    sel.day = iso;
    loadView();
  }

  function step(n) { setDay(C.shiftDay(sel.day, sel.view === 'semana' ? 7 * n : n)); }

  function setView(v) {
    if (v !== 'dia' && v !== 'semana' && v !== 'lado') v = 'dia';
    sel.view = v;
    remember('view', v);
    Array.prototype.forEach.call(document.querySelectorAll('.seg__btn'), function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-view') === v));
    });
    $('f-prest-wrap').hidden = v === 'lado'; // lado a lado mostra todos os profissionais da especialidade
    var semana = v === 'semana';
    $('d-prev').setAttribute('aria-label', semana ? 'Semana anterior' : 'Dia anterior');
    $('d-next').setAttribute('aria-label', semana ? 'Próxima semana' : 'Próximo dia');
    if (sched) loadView(); else renderDayLabel();
  }

  // Abre um dia de um profissional na visão Dia (título de coluna da semana ou do lado a lado).
  function openDay(prest, iso) {
    if (prest !== sel.prest && find(sched.prestadores, prest)) {
      $('f-prest').value = prest;
      sel.prest = prest;
      remember('prest', prest);
    }
    sel.day = iso;
    setView('dia');
  }

  function renderDayLabel() {
    var l = C.longDay(sel.day), today = C.todayIso();
    if (sel.view === 'semana') {
      var w = C.weekDays(sel.day), now = w.indexOf(today) >= 0;
      $('d-wd').textContent = now ? 'Esta semana' : 'Semana';
      $('d-date').textContent = C.weekLabel(w);
      $('d-today').disabled = now;
    } else {
      $('d-wd').textContent = sel.day === today ? 'Hoje, ' + l.weekday : sel.day === C.shiftDay(today, 1) ? 'Amanhã, ' + l.weekday : l.weekday;
      $('d-date').textContent = l.date;
      $('d-today').disabled = sel.day === today;
    }
    $('d-pick').value = sel.day;
  }

  /* ---------- a folha: uma coluna (dia) ou várias (semana, lado a lado) ---------- */
  function columns() {
    if (sel.view === 'semana') return sel.prest ? C.weekDays(sel.day).map(function (d) { return { prest: sel.prest, day: d }; }) : [];
    if (sel.view === 'lado') {
      if (!sched || !sel.esp) return [];
      return sched.prestadores.filter(function (p) { return p.especialidade_id === sel.esp; }).slice(0, MAX_LADO)
        .map(function (p) { return { prest: p.id, day: sel.day }; });
    }
    return sel.prest ? [{ prest: sel.prest, day: sel.day }] : [];
  }

  // force = buscar agora, sem a cópia guardada (botão Atualizar).
  function loadView(force) {
    renderDayLabel();
    var s = ++viewSeq, list = columns(), multi = sel.view !== 'dia';
    cols = list;
    renderTally();
    $('sheet').textContent = '';
    $('grid').textContent = '';
    $('day-sum').textContent = '';
    $('day-upd').hidden = true;
    $('sheet').hidden = multi;
    $('grid').hidden = !multi;
    if (!list.length) {
      status('day-status', sel.view === 'lado' ? 'Escolha a especialidade.' : 'Escolha a especialidade e o profissional.');
      return;
    }
    status('day-status', 'Carregando a agenda…');
    if (multi) list.forEach(function (c) { $('grid').appendChild(colNode(c)); });
    else $('sheet').setAttribute('aria-busy', 'true');
    // Todas as colunas num pedido só (semana: 7; lado a lado: até 8): a Kentro limita as chamadas por minuto.
    api.columns(list.map(function (c) { return { prest: c.prest, day: c.day }; }), force === true).then(function (rs) {
      if (s !== viewSeq) return; // a visão mudou enquanto carregava
      list.forEach(function (c, i) {
        var r = rs[i];
        if (r.status === 200 && r.body) { c.data = r.body; syncClock(r.body.agora); } else c.erro = C.readError(r.status, r.body);
        renderCol(c);
      });
      viewStatus();
    });
  }

  function renderAll() { cols.forEach(function (c) { if (c.data) renderCol(c); }); }

  function summaryParts(c, short) {
    var t = C.daySummary(c.data.agendados, c.data.livres), past = c.day < C.todayIso();
    if (c.data.sem_atendimento && !t.consultas && !t.livres) return [short ? 'Sem agenda online' : 'Sem agenda online neste dia'];
    var parts = [t.consultas === 1 ? '1 consulta' : t.consultas + ' consultas'];
    if (!short) {
      if (t.confirmadas) parts.push(t.confirmadas + (t.confirmadas === 1 ? ' confirmada' : ' confirmadas'));
      if (t.atendidas) parts.push(t.atendidas + (t.atendidas === 1 ? ' atendida' : ' atendidas'));
      if (t.faltas) parts.push(t.faltas + (t.faltas === 1 ? ' falta' : ' faltas'));
      if (t.canceladas) parts.push(t.canceladas + (t.canceladas === 1 ? ' cancelada' : ' canceladas'));
    }
    if (!past) parts.push(t.livres === 1 ? (short ? '1 livre' : '1 horário livre') : t.livres + (short ? ' livres' : ' horários livres'));
    return parts;
  }

  // Situação geral, depois que todas as colunas responderam.
  function viewStatus() {
    $('day-upd-text').textContent = 'Atualizado às ' + C.nowClock() + '.';
    $('day-upd').hidden = false;
    if (sel.view === 'dia') {
      var c = cols[0];
      if (c.erro) { status('day-status', c.erro, 'err'); return; }
      if (!C.dayRows(c.data.agendados, c.data.livres).length) {
        if (c.data.sem_atendimento) { status('day-status', providerName(c.prest) + ': sem agenda neste dia ' + C.sis('na') + '. Ou não atende, ou a agenda não está liberada para agendamento online ' + C.sis('na') + '.'); return; }
        status('day-status', c.day < C.todayIso() ? 'Nenhuma consulta neste dia.' : 'Nenhuma consulta e nenhum horário livre neste dia.');
        return;
      }
      status('day-status', c.data.livres_ok === false ? ('Os horários livres não vieram ' + C.sis('da') + ' agora. As consultas marcadas estão abaixo.') : '', c.data.livres_ok === false ? 'err' : null);
      return;
    }
    var erros = cols.filter(function (x) { return x.erro; }).length;
    var semLivres = cols.some(function (x) { return x.data && x.data.livres_ok === false; });
    var total = sel.view === 'lado' ? sched.prestadores.filter(function (p) { return p.especialidade_id === sel.esp; }).length : 0;
    var msg = [];
    if (erros) msg.push(erros === 1 ? 'Uma coluna não carregou.' : erros + ' colunas não carregaram.');
    if (semLivres) msg.push(('Em algumas colunas os horários livres não vieram ' + C.sis('da') + ' agora.'));
    if (total > MAX_LADO) msg.push('Mostrando ' + MAX_LADO + ' de ' + total + ' profissionais desta especialidade.');
    status('day-status', msg.join(' '), erros || semLivres ? 'err' : null);
  }

  function colNode(c) {
    var today = C.todayIso(), n = el('section', 'col');
    if (sel.view === 'semana' && c.day === today) n.classList.add('col--today');
    if (sel.view === 'semana' && c.day < today) n.classList.add('col--past');
    var hd = el('header', 'col__hd');
    var t = el('button', 'col__title', sel.view === 'semana' ? C.formatDay(c.day) : providerName(c.prest));
    t.title = t.textContent;
    t.type = 'button';
    t.title = 'Abrir este dia';
    t.addEventListener('click', function () { openDay(c.prest, c.day); });
    hd.appendChild(t);
    c.sumNode = hd.appendChild(el('div', 'col__sum', 'Carregando…'));
    n.appendChild(hd);
    c.list = n.appendChild(el('ol', 'sheet sheet--compact'));
    return n;
  }

  function renderCol(c) {
    if (sel.view === 'dia') { renderDay(c); return; }
    c.list.textContent = '';
    if (c.erro) { c.sumNode.textContent = c.erro; c.sumNode.setAttribute('data-tone', 'err'); return; }
    c.sumNode.removeAttribute('data-tone');
    var rows = C.dayRows(c.data.agendados, c.data.livres);
    c.sumNode.textContent = rows.length ? summaryParts(c, true).join(' · ') : (c.data.sem_atendimento ? 'Sem agenda online neste dia' : 'Sem agenda');
    c.list.appendChild(rowsFragment(rows, c));
    placeNow(c.list, c.day);
    renderTally();
  }

  function renderDay(c) {
    var sheet = $('sheet');
    sheet.removeAttribute('aria-busy');
    sheet.textContent = '';
    if (c.erro) return;
    $('day-sum').textContent = providerName(c.prest);
    sheet.appendChild(rowsFragment(C.dayRows(c.data.agendados, c.data.livres), c));
    placeNow(sheet, c.day);
    renderTally();
  }

  // As linhas são montadas fora da tela e entram de uma vez (uma só atualização da página por coluna).
  function rowsFragment(rows, c) {
    var f = document.createDocumentFragment();
    rows.forEach(function (row) { f.appendChild(row.kind === 'appt' ? apptRow(row.appt, c) : freeRow(row.slot, c)); });
    return f;
  }

  function nowHm() { return C.nowClock(); }

  // Linha do "agora" na folha de hoje; o que já passou fica apagado. Refeita a cada minuto.
  function placeNow(list, day) {
    var old = list.querySelector('.now'), today = C.todayIso(), hm = nowHm(), next = null;
    if (old) old.remove();
    if (day <= today) Array.prototype.forEach.call(list.querySelectorAll('.slot'), function (li) {
      var past = day < today || li.getAttribute('data-hora') < hm;
      if (li.classList.contains('slot--past') !== past) li.classList.toggle('slot--past', past);
      if (day === today && !past && !next) next = li;
    });
    if (day !== today || !list.querySelector('.slot')) return;
    var n = el('li', 'now');
    n.setAttribute('aria-hidden', 'true');
    n.appendChild(el('span', 'now__time', hm));
    list.insertBefore(n, next);
  }
  function tickNow() {
    if (document.hidden) return;
    cols.forEach(function (c) {
      var list = sel.view === 'dia' ? $('sheet') : c.list;
      if (c.data && list) placeNow(list, c.day);
    });
  }

  // Painel vazio = resumo do que está na tela, com as mesmas cores da folha (serve de legenda).
  var TALLY = [['ok', 'Confirmadas'], ['idle', 'A confirmar'], ['warn', 'Faltas e remarcações'], ['done', 'Atendidas'], ['err', 'Canceladas'], ['free', 'Horários livres']];
  // Cada coluna que chega pedia o resumo de novo (7 ou 8 vezes na semana e no lado a lado): agora as
  // chamadas do mesmo quadro viram uma só.
  var tallyFrame = 0;
  function renderTally() {
    if (tallyFrame) return;
    tallyFrame = setTimeout(function () { tallyFrame = 0; drawTally(); }, 16);
  }
  function drawTally() {
    var n = {}, loaded = cols.filter(function (c) { return c.data; }), today = C.todayIso();
    $('s-tally').hidden = !loaded.length;
    renderWaitRoom();
    if (!loaded.length) { $('day-kpis').hidden = true; return; }
    loaded.forEach(function (c) {
      (c.data.agendados || []).forEach(function (a) { var t = C.statusInfo(a.status).tone; n[t] = (n[t] || 0) + 1; });
      if (c.day >= today) n.free = (n.free || 0) + (c.data.livres || []).length;
    });
    var esp = sched && find(sched.especialidades, sel.esp);
    $('st-title').textContent = sel.view === 'lado' ? (esp ? esp.nome : 'Especialidade') : providerName(sel.prest);
    $('st-when').textContent = ($('d-wd').textContent ? $('d-wd').textContent + ': ' : '') + $('d-date').textContent;
    renderKpis(n);
    var g = $('st-grid');
    g.textContent = '';
    TALLY.forEach(function (t) {
      var row = el('div', 'tally__row');
      row.setAttribute('data-tone', t[0]);
      if (!n[t[0]]) row.classList.add('tally__row--zero');
      row.appendChild(el('dt', null, t[1]));
      row.appendChild(el('dd', null, String(n[t[0]] || 0)));
      g.appendChild(row);
    });
  }

  // Números do que está na tela, acima da folha: consultas, confirmadas, livres e ocupação.
  function renderKpis(n) {
    var box = $('day-kpis'), consultas = (n.ok || 0) + (n.idle || 0) + (n.warn || 0) + (n.done || 0), livres = n.free || 0;
    box.textContent = '';
    box.hidden = false;
    var ocup = consultas + livres ? Math.round(100 * consultas / (consultas + livres)) : null;
    var conf = consultas ? Math.round(100 * ((n.ok || 0) + (n.done || 0)) / consultas) : null;
    kpi(box, 'Consultas', String(consultas), (n.err ? n.err + (n.err === 1 ? ' cancelada' : ' canceladas') : 'nenhuma cancelada'));
    kpi(box, 'Confirmadas ou atendidas', String((n.ok || 0) + (n.done || 0)), conf == null ? 'sem consultas' : conf + '% das consultas', 'ok');
    kpi(box, 'Horários livres', String(livres), livres ? 'para marcar' : 'agenda cheia ou passada', 'free');
    var o = kpi(box, 'Ocupação', ocup == null ? '—' : ocup + '%', ocup == null ? 'sem agenda' : consultas + ' de ' + (consultas + livres) + ' horários', 'brand');
    if (ocup != null) {
      var bar = el('span', 'kpi__bar');
      var fill = el('span', 'kpi__fill');
      fill.style.width = ocup + '%';
      bar.appendChild(fill);
      o.appendChild(bar);
    }
  }
  function kpi(box, label, value, note, tone) {
    var k = el('div', 'kpi');
    if (tone) k.setAttribute('data-tone', tone);
    k.appendChild(el('span', 'kpi__label', label));
    k.appendChild(el('span', 'kpi__value', value));
    k.appendChild(el('span', 'kpi__note', note));
    box.appendChild(k);
    return k;
  }

  function apptRow(a, c) {
    var info = C.statusInfo(a.status), li = el('li', 'slot slot--appt');
    li.setAttribute('data-tone', info.tone);
    li.setAttribute('data-hora', a.hora || '');
    if (!info.active) li.classList.add('slot--off');
    var b = el('button', 'slot__btn');
    b.type = 'button';
    b.title = info.label; // nas colunas estreitas o selo some; o tom fica na hora
    b.appendChild(el('span', 'slot__time', a.hora || '--:--'));
    b.appendChild(el('span', 'avatar avatar--sm', C.initials(a.paciente.nome)));
    var body = el('span', 'slot__body');
    var who = el('span', 'slot__who', a.paciente.nome || 'Paciente sem nome');
    who.title = who.textContent;
    if (a.paciente.idade != null) who.appendChild(el('span', 'slot__age', a.paciente.idade + ' anos'));
    body.appendChild(who);
    if (a.procedimentos.length) body.appendChild(el('span', 'slot__proc', a.procedimentos.join(', ')));
    // Paciente na clínica: cronômetro da espera (ou da consulta), atualizado a cada 30 s por tickWaits.
    var st = c.day === C.todayIso() ? C.attendanceState(a.atendimento, nowMs()) : null;
    if (st) {
      var w = body.appendChild(el('span', 'wait'));
      w._appt = a;
      paintWait(w, st);
      li.classList.add('slot--in');
    }
    b.appendChild(body);
    // Consulta ainda "agendada" com confirmação pedida: o selo mostra que espera a resposta.
    var cf = C.confirmationState(a.confirmacao);
    var seal = el('span', 'seal', info.key === 'agendado' && cf ? cf.label : info.label);
    seal.setAttribute('data-tone', info.key === 'agendado' && cf ? cf.tone : info.tone);
    if (cf) b.title = info.label + ' · ' + cf.label;
    b.appendChild(seal);
    li.setAttribute('data-sel', 'a:' + a.id);
    if (selKey === 'a:' + a.id) li.classList.add('slot--sel');
    b.addEventListener('click', function () { markSelected(li); showAppt(a, c); });
    li.appendChild(b);
    return li;
  }

  function freeRow(h, c) {
    var li = el('li', 'slot slot--free'), b = el('button', 'slot__btn');
    li.setAttribute('data-hora', h.horario || '');
    li.setAttribute('data-sel', 'f:' + c.prest + '|' + c.day + '|' + h.horario);
    if (selKey === li.getAttribute('data-sel')) li.classList.add('slot--sel');
    b.type = 'button';
    b.appendChild(el('span', 'slot__time', h.horario));
    b.appendChild(el('span', 'slot__body', rescheduling ? 'Livre: remarcar para este horário' : 'Livre'));
    b.appendChild(el('span', 'slot__cta', rescheduling ? 'Remarcar' : 'Marcar'));
    b.addEventListener('click', function () {
      markSelected(li);
      openBooking({ prestador_id: c.prest, data: c.day, horario: h.horario, agenda_id: h.agenda_id });
    });
    li.appendChild(b);
    return li;
  }

  // Só a linha marcada antes e a nova mudam (antes a página inteira era percorrida a cada clique). A chave
  // faz a marca sobreviver quando a coluna é redesenhada pela atualização automática.
  var selKey = null;
  function markSelected(li) {
    var old = document.querySelectorAll('.slot--sel');
    for (var i = 0; i < old.length; i++) if (old[i] !== li) old[i].classList.remove('slot--sel');
    selKey = li ? li.getAttribute('data-sel') : null;
    if (li) li.classList.add('slot--sel');
  }

  /* ---------- consulta do dia: confirmar, falta, cancelar, remarcar ---------- */
  // A consulta aberta na lateral agora. Respostas que chegam depois só redesenham a lateral se ela
  // ainda mostra a mesma consulta (o atendente pode ter clicado em outra enquanto esperava).
  var shownAppt = null;
  function stillShowing(a) { return shownAppt === a && !$('s-appt').hidden; }

  function showAppt(a, c) {
    var info = C.statusInfo(a.status);
    shownAppt = a;
    side('s-appt');
    $('sa-time').textContent = C.formatDay(c.day) + ' · ' + (a.hora || '--:--');
    $('sa-seal').textContent = info.label;
    $('sa-seal').setAttribute('data-tone', info.tone);
    $('sa-name').textContent = a.paciente.nome || 'Paciente sem nome';
    $('sa-avatar').textContent = C.initials(a.paciente.nome);
    $('sa-avatar').setAttribute('data-tone', info.tone);
    var dl = $('sa-facts');
    dl.textContent = '';
    if (a.paciente.idade != null) fact(dl, 'Idade', a.paciente.idade + ' anos');
    if (a.paciente.telefone) fact(dl, 'Telefone', C.formatPhone(a.paciente.telefone));
    fact(dl, 'Profissional', providerName(c.prest));
    if (a.procedimentos.length) fact(dl, 'Procedimento', a.procedimentos.join(', '));
    if (a.paciente.etiqueta) fact(dl, 'Etiqueta', a.paciente.etiqueta);
    if (a.obs) fact(dl, 'Observação', a.obs);
    var cf = C.confirmationState(a.confirmacao);
    if (cf) fact(dl, 'Confirmação', cf.label);
    var at = a.atendimento, st = c.day === C.todayIso() ? C.attendanceState(at, nowMs()) : null;
    if (st) {
      fact(dl, 'Chegada', C.clockOf(at.chegada));
      if (at.chamada) fact(dl, 'Chamada', C.clockOf(at.chamada) + ' · esperou ' + C.duration(st.wait));
      if (at.fim) fact(dl, 'Fim', C.clockOf(at.fim) + ' · consulta de ' + C.duration(st.consult));
      if (st.open) {
        fact(dl, 'Agora', '');
        var dd = dl.lastChild.lastChild;
        dd.textContent = '';
        var w = dd.appendChild(el('span', 'wait'));
        w._appt = a;
        paintWait(w, st);
      }
    }
    fact(dl, ('Nº ' + C.sis('na')), a.id);
    status('sa-status', '');
    apptActions(a, info, c);
  }

  function apptActions(a, info, c) {
    var box = $('sa-actions');
    box.textContent = '';
    if (!info.active) { status('sa-status', 'Consulta ' + info.label.toLowerCase() + ': sem ações.'); return; }
    var today = C.todayIso();
    // Tempo de espera (só hoje): Confirmar chegada → Chamar para consulta → Finalizar consulta. Com o paciente
    // na clínica, falta, confirmação, remarcar e cancelar saem da frente (desfazer a chegada os traz de volta).
    var st = c.day === today ? C.attendanceState(a.atendimento, nowMs()) : null;
    var next = c.day === today && info.key !== 'ausente' && (st || info.key !== 'atendido') ? C.attendanceNext(st) : null;
    if (next) box.appendChild(button(next.label, 'btn--primary', function (ev) { attend(a, { acao: next.acao }, ev.currentTarget, c); }));
    // Sem o botão, a recepção estranharia: avisa que a chegada só é marcada no dia.
    if (c.day > today && info.key !== 'atendido') status('sa-status', 'A chegada é marcada no dia da consulta.');
    if (!st && info.key !== 'confirmado' && info.key !== 'atendido' && c.day >= today) {
      box.appendChild(button('Confirmar presença', next ? null : 'btn--primary', function (ev) { setStatus(a, 'confirmado', ev.currentTarget, c); }));
    }
    if (!st && info.key !== 'ausente' && info.key !== 'atendido' && c.day <= today) {
      box.appendChild(button('Marcar falta', null, function (ev) { setStatus(a, 'ausente', ev.currentTarget, c); }));
    }
    var cf = C.confirmationState(a.confirmacao);
    if (!st && api.capacidades.confirmacao && c.day >= today && a.paciente.telefone && info.key !== 'confirmado' && info.key !== 'atendido' && !(cf && cf.answered)) {
      box.appendChild(button(cf ? 'Reenviar confirmação' : 'Enviar confirmação', null, function (ev) { sendConfirmation(a, ev.currentTarget, c); }));
    }
    if (!st && c.day >= today && a.paciente.telefone) box.appendChild(button('Remarcar', null, function (ev) { rescheduleFromAppt(a, ev.currentTarget); }));
    if (a.paciente.telefone && C.canCharge(fin, userType)) box.appendChild(button('Lançar cobrança', null, function (ev) { chargeFromAppt(a, ev.currentTarget, c); }));
    if (st) {
      box.appendChild(button(UNDO[st.stage], 'btn--sm', function (ev) { attend(a, { acao: 'desfazer' }, ev.currentTarget, c); }));
      box.appendChild(button('Ajustar hora', 'btn--sm', function () { adjustForm(a, c); }));
    }
    if (!st && c.day >= today) {
      box.appendChild(button('Cancelar', 'btn--danger btn--apart', function () {
        box.textContent = '';
        box.appendChild(el('span', 'item__ask', 'Cancelar a consulta de ' + (a.paciente.nome || 'este paciente') + ' (' + C.formatDay(c.day) + ' às ' + (a.hora || '--:--') + ') ' + C.sis('na') + '?'));
        box.appendChild(button('Sim, cancelar', 'btn--danger', function (ev) { setStatus(a, 'cancelado', ev.currentTarget, c); }));
        // Foco no "Não" (a opção segura); ao desistir, volta para o "Cancelar".
        var nao = button('Não', null, function () {
          apptActions(a, info, c);
          var volta = box.querySelector('.btn--apart');
          if (volta) volta.focus();
        });
        box.appendChild(nao);
        nao.focus();
      }));
    }
  }

  /* ---------- tempo de espera: chegada, chamada, fim ---------- */
  var UNDO = { chegada: 'Desfazer chegada', chamada: 'Desfazer chamada', fim: 'Reabrir consulta' };

  function paintWait(node, st) {
    if (node.textContent !== st.label) node.textContent = st.label;
    if (node.getAttribute('data-tone') !== st.tone) node.setAttribute('data-tone', st.tone);
  }

  // Grava a etapa no Conector (resposta imediata: o ERP não é chamado). Num 409 o Conector devolve os
  // tempos de agora (outra recepção pode ter marcado antes), e a tela passa a mostrar esses.
  function attend(a, p, btn, c) {
    var box = $('sa-actions'), antes = C.attendanceState(a.atendimento, nowMs());
    Array.prototype.forEach.call(box.querySelectorAll('button, input, select'), function (b) { b.disabled = true; });
    btn.textContent = 'Gravando…';
    var payload = Object.assign({ prestador_id: c.prest, data: c.day, hora_marcada: a.hora || undefined, usuario: userLabel || undefined }, p);
    busy(c, 1);
    api.attendance(a.id, payload).then(function (r) {
      busy(c, -1);
      var ok = r.status === 200 && r.body && r.body.ok;
      if (r.body && r.body.atendimento) {
        a.atendimento = r.body.atendimento;
        patchRow(c, a, { atendimento: a.atendimento });
      }
      if (r.body && r.body.agora) syncClock(r.body.agora);
      if (cols.indexOf(c) >= 0) renderCol(c);
      if (!stillShowing(a)) return;
      showAppt(a, c);
      status('sa-status', ok ? C.attendanceDone(p.acao, antes && antes.stage) : C.attendanceError(r.status, r.body), ok ? null : 'err');
      var first = ok && box.querySelector('button');
      if (first) first.focus();
    });
  }

  // Ajustar hora: a recepção esqueceu de marcar na hora certa. Só etapas já marcadas.
  function adjustForm(a, c) {
    var box = $('sa-actions'), at = a.atendimento || {};
    box.textContent = '';
    var f = el('form', 'adjust');
    var l1 = el('label', 'adjust__field'), l2 = el('label', 'adjust__field');
    l1.appendChild(el('span', null, 'Etapa'));
    var s = l1.appendChild(el('select'));
    ['chegada', 'chamada', 'fim'].forEach(function (e) {
      if (at[e]) s.appendChild(option(e, C.stageName(e).charAt(0).toUpperCase() + C.stageName(e).slice(1) + ' (' + C.clockOf(at[e]) + ')'));
    });
    s.value = (C.attendanceState(at, nowMs()) || {}).stage || 'chegada';
    l2.appendChild(el('span', null, 'Hora certa'));
    var t = l2.appendChild(el('input'));
    t.type = 'time';
    t.required = true;
    t.value = C.clockOf(at[s.value]);
    s.addEventListener('change', function () { t.value = C.clockOf(at[s.value]); });
    f.appendChild(l1);
    f.appendChild(l2);
    var save = el('button', 'btn btn--primary btn--sm', 'Salvar');
    save.type = 'submit';
    f.appendChild(save);
    f.appendChild(button('Voltar', 'btn--sm', function () { apptActions(a, C.statusInfo(a.status), c); }));
    f.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (!/^\d{2}:\d{2}$/.test(t.value)) { status('sa-status', 'Informe a hora no formato HH:MM.', 'err'); return; }
      attend(a, { acao: 'ajustar', etapa: s.value, hora: t.value }, save, c);
    });
    box.appendChild(f);
    status('sa-status', '');
    t.focus();
  }

  // Sala de espera (painel lateral vazio): quem está aguardando e quem está em consulta nas colunas de hoje,
  // quem espera há mais tempo primeiro.
  function renderWaitRoom() {
    var today = C.todayIso(), now = nowMs(), items = [];
    cols.forEach(function (c) {
      if (c.day !== today || !c.data) return;
      (c.data.agendados || []).forEach(function (a) {
        var st = C.statusInfo(a.status).active ? C.attendanceState(a.atendimento, now) : null;
        if (st && st.open) items.push({ a: a, c: c, st: st });
      });
    });
    items.sort(function (x, y) {
      if (x.st.stage !== y.st.stage) return x.st.stage === 'chegada' ? -1 : 1;
      return x.st.since - y.st.since;
    });
    var waiting = items.filter(function (x) { return x.st.stage === 'chegada'; }).length;
    var box = $('s-wait'), list = $('sw-list');
    box.hidden = !items.length;
    $('sw-count').textContent = waiting ? String(waiting) : '';
    $('sw-count').hidden = !waiting;
    var foco = list.contains(document.activeElement) ? document.activeElement.getAttribute('data-appt') : null;
    list.textContent = '';
    items.forEach(function (x) {
      var li = el('li'), b = el('button', 'wroom__item');
      b.type = 'button';
      b.setAttribute('data-appt', String(x.a.id));
      b.title = (x.a.paciente.nome || 'Paciente sem nome') + ' · ' + x.st.label;
      b.appendChild(el('span', 'wroom__time', x.a.hora || '--:--'));
      var who = el('span', 'wroom__who', x.a.paciente.nome || 'Paciente sem nome');
      if (sel.view === 'lado') who.appendChild(el('span', 'wroom__prof', providerName(x.c.prest)));
      b.appendChild(who);
      var w = b.appendChild(el('span', 'wait'));
      w._appt = x.a;
      paintWait(w, x.st);
      b.addEventListener('click', function () {
        var rows = document.querySelectorAll('.slot--appt'), key = 'a:' + x.a.id;
        for (var i = 0; i < rows.length; i++) if (rows[i].getAttribute('data-sel') === key) { markSelected(rows[i]); break; }
        showAppt(x.a, x.c);
      });
      li.appendChild(b);
      list.appendChild(li);
    });
    if (foco !== null) {
      var volta = list.querySelector('[data-appt="' + foco.replace(/"/g, '') + '"]') || list.querySelector('.wroom__item');
      if (volta) volta.focus(); else if (!box.hidden) $('sw-title').focus();
    }
  }

  // A cada 30 s: os cronômetros andam sem pedir nada ao Conector (o relógio dele já está guardado).
  function tickWaits() {
    if (document.hidden) return;
    var now = nowMs(), nodes = document.querySelectorAll('.wait');
    for (var i = 0; i < nodes.length; i++) {
      var st = nodes[i]._appt && C.attendanceState(nodes[i]._appt.atendimento, now);
      if (st) paintWait(nodes[i], st);
    }
  }

  // Pede a confirmação ao paciente (mensagem com os botões Confirmar, Remarcar e Cancelar).
  function sendConfirmation(a, btn, c) {
    var box = $('sa-actions');
    Array.prototype.forEach.call(box.querySelectorAll('button'), function (b) { b.disabled = true; });
    btn.textContent = 'Enviando…';
    busy(c, 1);
    api.sendConfirmation({ agendamento_id: a.id, busca: { telefone: a.paciente.telefone }, usuario: userLabel || undefined }).then(function (r) {
      busy(c, -1);
      var here = stillShowing(a);
      if (r.status === 200 && r.body && r.body.ok) {
        a.confirmacao = { estado: 'fila', resposta: null };
        patchRow(c, a, { confirmacao: a.confirmacao });
        if (here) { showAppt(a, c); status('sa-status', C.confirmationSent(r.body)); }
        if (cols.indexOf(c) >= 0) renderCol(c);
        return;
      }
      if (!here) return;
      apptActions(a, C.statusInfo(a.status), c);
      status('sa-status', C.confirmationError(r.status, r.body), 'err');
    });
  }

  // Ação gravando numa coluna: a atualização automática não a troca enquanto isso, e uma leitura que saiu antes
  // da ação terminar é descartada (gen muda a cada ação concluída).
  function busy(c, d) {
    c.busy = Math.max(0, (c.busy || 0) + d);
    if (d < 0) c.gen = (c.gen || 0) + 1;
  }
  // Copia o resultado da ação para a linha da coluna, caso a lista tenha sido trocada com a consulta aberta.
  function patchRow(c, a, f) {
    ((c.data && c.data.agendados) || []).forEach(function (x) {
      if (x.id === a.id && x !== a) Object.keys(f).forEach(function (k) { x[k] = f[k]; });
    });
  }

  // Enquanto houver confirmação esperando resposta na tela, a agenda se atualiza sozinha a cada minuto.
  function refreshWaiting() {
    if (document.hidden || !$('ws').offsetParent) return; // aba ou tela escondida (Painel/Configurar na tela única)
    if (!$('s-book').hidden || !$('s-review').hidden || !$('s-charge').hidden) return;
    if ($('s-appt').querySelector('.item__ask, button:disabled')) return; // "Sim, cancelar?" ou ação em andamento
    // Só as colunas com confirmação esperando são pedidas de novo, e trocadas no lugar: a folha não some
    // nem pisca, e o resto da tela não volta ao "Carregando".
    var s = viewSeq;
    // Também as colunas de hoje com paciente na clínica: outra recepção pode chamar ou finalizar.
    var today = C.todayIso(), now = nowMs();
    var waiting = cols.filter(function (c) {
      return c.data && !c.busy && (c.data.agendados || []).some(function (a) {
        var cf = C.confirmationState(a.confirmacao), st = c.day === today && C.attendanceState(a.atendimento, now);
        return (cf && cf.waiting) || (st && st.open);
      });
    });
    if (!waiting.length) return;
    // Um pedido só para todas as colunas esperando, sempre fresco (sem a cópia guardada).
    var gens = waiting.map(function (c) { return c.gen || 0; });
    api.columns(waiting.map(function (c) { return { prest: c.prest, day: c.day }; }), true).then(function (rs) {
      waiting.forEach(function (c, i) {
        var gen = gens[i], r = rs[i];
        if (s !== viewSeq || r.status !== 200 || !r.body) return;
        // Uma ação gravou nesta coluna enquanto a leitura estava a caminho: a leitura pode ser anterior a ela.
        if (c.busy || (c.gen || 0) !== gen) return;
        var old = shownAppt, here = old && stillShowing(old);
        (r.body.agendados || []).forEach(function (x) {
          var prev = find((c.data && c.data.agendados) || [], x.id);
          if (prev && prev.keys) x.keys = prev.keys; // chaves de idempotência de tentativas incertas
        });
        c.data = r.body;
        syncClock(r.body.agora);
        c.erro = null;
        renderCol(c);
        // A lateral mostrava a consulta antiga: passa para a lida agora, senão os botões agiriam sobre dados velhos.
        var fresh = here && find(r.body.agendados || [], old.id);
        if (fresh && !$('s-appt').querySelector('.item__ask, button:disabled, form')) showAppt(fresh, c);
      });
      if (s === viewSeq) viewStatus();
    });
  }

  // Função, não constante: o nome do sistema só chega depois que o script carrega.
  function DONE(st) { return ({ confirmado: 'Presença confirmada ', ausente: 'Falta registrada ', cancelado: 'Consulta cancelada ' })[st] + C.sis('na') + '.'; }
  function setStatus(a, st, btn, c) {
    var box = $('sa-actions');
    Array.prototype.forEach.call(box.querySelectorAll('button'), function (b) { b.disabled = true; });
    btn.textContent = 'Gravando…';
    a.keys = a.keys || {};
    var key = a.keys[st] || (a.keys[st] = C.newKey()); // a mesma chave numa nova tentativa
    busy(c, 1);
    api.setStatus(a.id, { chave: key, status: st, prestador_id: c.prest, data: c.day, usuario: userLabel || undefined }).then(function (r) {
      busy(c, -1);
      var here = stillShowing(a);
      if (r.status === 200 && r.body && r.body.ok) {
        a.status = st;
        patchRow(c, a, { status: st });
        if (here) { showAppt(a, c); status('sa-status', DONE(st)); }
        if (cols.indexOf(c) >= 0) renderCol(c); // a coluna ainda está na tela
        return;
      }
      var erro = r.body && r.body.erro;
      if (erro !== 'AGENDAMENTO_INCERTO' && erro !== 'AGENDAMENTO_EM_ANDAMENTO' && !C.uncertain(r.status, r.body)) a.keys[st] = null;
      if (!here) { if (erro === 'CONSULTA_NAO_ENCONTRADA') loadView(); return; }
      apptActions(a, C.statusInfo(a.status), c);
      status('sa-status', erro === 'CONSULTA_NAO_ENCONTRADA'
        ? ('Essa consulta não está mais na agenda deste dia ' + C.sis('na') + '. A agenda foi atualizada.')
        : st === 'cancelado' ? C.cancelError(r.status, r.body) : C.bookingError(r.status, r.body), 'err');
      if (erro === 'CONSULTA_NAO_ENCONTRADA') loadView();
    });
  }

  // Remarcar pela folha do dia: o Conector exige a consulta na lista do paciente, achada pelo telefone.
  function rescheduleFromAppt(a, btn) {
    btn.disabled = true;
    btn.textContent = 'Buscando o paciente…';
    var busca = { telefone: a.paciente.telefone };
    api.patient(busca).then(function (r) {
      btn.disabled = false;
      btn.textContent = 'Remarcar';
      if (!stillShowing(a)) return; // o atendente já saiu desta consulta
      var c = r.status === 200 && r.body && r.body.encontrado && find(r.body.consultas || [], a.id);
      if (!c || !r.body.paciente.id) {
        status('sa-status', r.status === 200 ? 'Não achei esta consulta pelo telefone do paciente. Busque o paciente pelo CPF e remarque por lá.' : C.readError(r.status, r.body), 'err');
        return;
      }
      startReschedule(c, r.body.paciente, busca);
    });
  }

  /* ---------- financeiro: lançar cobrança (grava na Asa, sem volta) ---------- */
  // Pela folha do dia: acha o paciente pelo telefone (horarios-agendados não traz o id dele).
  function chargeFromAppt(a, btn, c) {
    btn.disabled = true;
    btn.textContent = 'Buscando o paciente…';
    var busca = { telefone: a.paciente.telefone };
    api.patient(busca).then(function (r) {
      btn.disabled = false;
      btn.textContent = 'Lançar cobrança';
      if (!stillShowing(a)) return; // o atendente já saiu desta consulta
      if (!(r.status === 200 && r.body && r.body.encontrado && r.body.paciente.id)) {
        status('sa-status', r.status === 200 ? 'Não achei o paciente pelo telefone desta consulta. Busque pelo CPF e lance por lá.' : C.readError(r.status, r.body), 'err');
        return;
      }
      var label = C.formatDay(c.day) + ' às ' + (a.hora || '--:--') + ' — ' + providerName(c.prest);
      openCharge(r.body.paciente, busca, [{ id: a.id, label: label, prestador_id: c.prest, data: c.day }], a.id, function () { showAppt(a, c); });
    });
  }

  function openCharge(paciente, busca, appointments, preselect, back) {
    side('s-charge');
    root.AsaCharge.mount($('s-charge'), {
      api: api, user: userLabel, patient: paciente, busca: busca, appointments: appointments, preselect: preselect,
      onClose: back
    });
  }

  function loadFinance() {
    api.financeConfig().then(function (r) { fin = r.status === 200 && r.body ? r.body.config : null; });
  }

  function startReschedule(c, paciente, busca) {
    rescheduling = { consulta: c, paciente: paciente, busca: busca };
    $('rs-text').textContent = 'Remarcando ' + paciente.nome + ': ' + whenText(c) + (c.prestador ? ' com ' + c.prestador : '') + '. Escolha um horário livre.';
    $('rs-banner').hidden = false;
    side('s-empty');
    renderAll();
  }

  function stopReschedule() {
    rescheduling = null;
    $('rs-banner').hidden = true;
    if (booking && booking.original) closeSide();
    renderAll();
  }

  function closeSide() {
    if (bookingBusy()) return;
    booking = null;
    side('s-empty');
    markSelected(null);
  }

  /* ---------- busca de paciente ---------- */
  // Tenta as buscas em ordem (telefone e depois CPF, quando o número pode ser os dois).
  function lookup(tries) {
    var t = tries[0];
    return api.patient(t).then(function (r) {
      if (r.status === 200 && r.body && !r.body.encontrado && tries.length > 1) return lookup(tries.slice(1));
      return { r: r, busca: t };
    });
  }

  // Tela única: busca digitada no Início. Só roda com a Agenda conectada; antes disso, fica para o connect().
  function buscaDoInicio() {
    var hub = root.ClinFyHub, t = hub && api && !$('q-form').hidden ? hub.tomarBusca() : null;
    if (!t) return;
    $('q-input').value = t;
    searchText(t);
  }

  function searchPatient(ev) {
    ev.preventDefault();
    searchText($('q-input').value);
  }

  // Texto com letras = nome; números = CPF ou telefone.
  function searchText(t) {
    var nome = C.nameFrom(t);
    if (nome) findByName(nome); else findPatient(C.lookupsFrom(t));
  }

  // O campo de busca diz o que o ERP da clínica aceita.
  function searchHint() {
    var nome = !!api.capacidades.busca_nome, txt = 'Buscar paciente: ' + (nome ? 'nome, CPF ou telefone' : 'CPF ou telefone');
    $('q-input').placeholder = txt;
    $('q-input').setAttribute('inputmode', nome ? 'text' : 'numeric');
    var lb = document.querySelector('label[for="q-input"]');
    if (lb) lb.textContent = txt.replace('Buscar paciente:', 'Buscar paciente por');
  }

  function resetPatientPanel() {
    side('s-pac');
    $('sp-name').textContent = '';
    $('sp-facts').hidden = true;
    $('sp-hint').hidden = true;
    $('sp-list-label').hidden = true;
    $('sp-list').textContent = '';
    $('sp-charge').hidden = true;
    $('sp-fin-label').hidden = $('sp-fin').hidden = true;
    closeNewPatient();
    notFound = null;
  }

  // Busca por nome: lista os pacientes achados; escolher um abre a ficha pela busca de CPF (ou telefone).
  function findByName(nome) {
    var s = ++pacSeq;
    resetPatientPanel();
    if (!api.capacidades.busca_nome) {
      status('sp-status', 'A busca por nome não está disponível ' + C.sis('na') + '. Busque pelo CPF ou pelo telefone.', 'err');
      return;
    }
    status('sp-status', ('Buscando ' + C.sis('na') + '…'));
    api.patientsByName(nome).then(function (r) {
      if (s !== pacSeq) return;
      if (r.status === 200 && r.body && r.body.disponivel === false) {
        status('sp-status', 'A busca por nome não está disponível ' + C.sis('na') + '. Busque pelo CPF ou pelo telefone.', 'err');
        return;
      }
      if (r.status !== 200 || !r.body) { status('sp-status', C.readError(r.status, r.body), 'err'); return; }
      var lista = (r.body.pacientes || []).filter(function (p) { return p.cpf || p.telefone; });
      if (!lista.length) { status('sp-status', 'Nenhum paciente com esse nome ' + C.sis('na') + '. Confira a grafia ou busque pelo CPF ou telefone.'); return; }
      status('sp-status', lista.length === 1 ? '1 paciente encontrado.' : lista.length + ' pacientes encontrados. Escolha um.');
      var ul = $('sp-list');
      lista.forEach(function (p) {
        var li = el('li', 'item'), body = el('div', 'appt__body');
        body.appendChild(el('div', 'item__when', p.nome));
        var info = [];
        if (p.nascimento) info.push(C.formatBirth(p.nascimento));
        if (p.cpf) info.push('CPF ' + C.maskCpf(p.cpf));
        else if (p.telefone) info.push(C.formatPhone(p.telefone));
        if (info.length) body.appendChild(el('div', 'muted', info.join(' · ')));
        var b = el('button', 'btn', 'Abrir');
        b.type = 'button';
        b.setAttribute('aria-label', 'Abrir ' + p.nome);
        b.addEventListener('click', function () { findPatient(p.cpf ? [{ cpf: String(p.cpf).replace(/\D/g, '') }] : [{ telefone: p.telefone }]); });
        li.appendChild(body);
        li.appendChild(b);
        ul.appendChild(li);
      });
    });
  }

  // notice: aviso mostrado quando o paciente aparece (ex.: "Paciente cadastrado no Luna.").
  function findPatient(tries, notice) {
    var s = ++pacSeq;
    resetPatientPanel();
    if (!tries.length) { status('sp-status', api.capacidades.busca_nome ? 'Digite o nome, um CPF (11 dígitos) ou um telefone com DDD.' : 'Digite um CPF (11 dígitos) ou um telefone com DDD.', 'err'); return; }
    status('sp-status', ('Buscando ' + C.sis('na') + '…'));
    lookup(tries).then(function (x) {
      if (s !== pacSeq) return; // outra busca começou depois desta
      var r = x.r;
      if (r.status === 200 && r.body && r.body.encontrado) {
        pac = { paciente: r.body.paciente, consultas: r.body.consultas, busca: x.busca };
        renderPatient(notice);
      } else if (r.status === 200) {
        pac = null;
        notFound = tries;
        var pode = !!api.capacidades.cadastro_paciente;
        status('sp-status', 'Nenhum paciente com esse CPF ou telefone ' + C.sis('na') + '. ' + (pode
          ? 'Confira o número digitado ou cadastre o paciente agora, sem marcar consulta.'
          : 'Para cadastrar, escolha um horário livre e marque a consulta como paciente novo.'));
        $('sp-new-open').hidden = !pode;
      } else {
        status('sp-status', C.readError(r.status, r.body), 'err');
      }
    });
  }

  /* ---------- cadastro de paciente sem consulta (busca sem resultado) ---------- */
  function openNewPatient() {
    // Preenche com o que foi buscado: CPF se a busca era CPF; telefone se era telefone (ou ambíguo).
    var t = notFound || [];
    var cpf = t.length === 1 && t[0].cpf, tel = t.length && t[0].telefone;
    $('spn-cpf').value = cpf ? C.formatCpf(cpf) : '';
    $('spn-tel').value = tel ? C.formatPhone(tel) : '';
    status('spn-status', '');
    newPatientKey = null;
    $('sp-new-open').hidden = true;
    $('spn').hidden = false;
    $('spn-nome').focus();
  }

  function closeNewPatient() {
    $('spn').hidden = true;
    $('sp-new-open').hidden = true;
    ['spn-nome', 'spn-cpf', 'spn-nasc', 'spn-tel'].forEach(function (id) { $(id).value = ''; });
    $('spn-go').disabled = false;
    newPatientKey = null;
  }

  function submitNewPatient(ev) {
    ev.preventDefault();
    var np = C.newPatient({ nome: $('spn-nome').value, cpf: $('spn-cpf').value, nascimento: $('spn-nasc').value, telefone: $('spn-tel').value });
    if (!np.ok) { status('spn-status', np.error, 'err'); return; }
    var s = pacSeq;
    newPatientKey = newPatientKey || C.newKey(); // a mesma tentativa não cadastra duas vezes
    $('spn-go').disabled = true;
    status('spn-status', 'Cadastrando ' + C.sis('na') + '…');
    api.createPatient({ chave: newPatientKey, paciente: np.value, usuario: userLabel || undefined }).then(function (r) {
      if (s !== pacSeq) return;
      $('spn-go').disabled = false;
      if (r.status === 200 && r.body && r.body.paciente) {
        var aviso = r.body.ja_existia
          ? 'Este CPF já tinha cadastro ' + C.sis('na') + '; o cadastro existente foi mantido.'
          : 'Paciente cadastrado ' + C.sis('na') + '. Para marcar a consulta, escolha um horário livre.';
        $('q-input').value = C.formatCpf(np.value.cpf);
        findPatient([{ cpf: np.value.cpf }], aviso);
        return;
      }
      status('spn-status', C.newPatientError(r.status, r.body), 'err');
    });
  }

  function renderPatient(notice) {
    var p = pac.paciente, dl = $('sp-facts');
    side('s-pac');
    $('sp-name').textContent = p.nome;
    dl.textContent = '';
    var idade = C.age(p.nascimento);
    if (p.nascimento) fact(dl, 'Nascimento', C.formatBirth(p.nascimento) + (idade != null ? ' (' + idade + ' anos)' : ''));
    if (p.telefone) fact(dl, 'Telefone', C.formatPhone(p.telefone));
    if (p.cpf) fact(dl, 'CPF', C.maskCpf(p.cpf));
    dl.hidden = false;
    $('sp-hint').hidden = false;
    $('sp-charge').hidden = !(p.id && C.canCharge(fin, userType));
    $('sp-fin-label').hidden = $('sp-fin').hidden = !(p.id && fin && fin.ativo);
    if (p.id && fin && fin.ativo) root.AsaCharge.history($('sp-fin'), api, p.id);
    var list = pac.consultas, ul = $('sp-list');
    ul.textContent = '';
    $('sp-list-label').hidden = !list || !list.length;
    if (list === null) status('sp-status', (C.sis('A') + ' não devolveu as consultas agora.'), 'err');
    else if (!list.length) status('sp-status', notice || 'Nenhuma consulta marcada.');
    else status('sp-status', notice || '');
    (list || []).forEach(function (c) {
      var li = el('li', 'item'), body = el('div', 'appt__body');
      body.appendChild(el('div', 'item__when', whenText(c)));
      if (c.prestador) body.appendChild(el('div', 'item__who', c.prestador));
      if (c.procedimentos.length) body.appendChild(el('div', 'item__proc', c.procedimentos.join(', ')));
      if (p.id) body.appendChild(consultaActions(c));
      li.appendChild(body);
      ul.appendChild(li);
    });
  }

  function consultaActions(c) {
    var box = el('div', 'item__actions');
    function normal() {
      box.textContent = '';
      box.appendChild(button('Remarcar', null, function () { startReschedule(c, pac.paciente, pac.busca); }));
      box.appendChild(button('Cancelar', 'btn--danger', ask));
    }
    function ask() {
      box.textContent = '';
      box.appendChild(el('span', 'item__ask', ('Cancelar esta consulta ' + C.sis('na') + '?')));
      box.appendChild(button('Sim, cancelar', 'btn--danger', function (ev) { cancelFromPatient(c, box, ev.currentTarget); }));
      box.appendChild(button('Não', null, normal));
    }
    normal();
    return box;
  }

  function cancelFromPatient(c, box, btn) {
    Array.prototype.forEach.call(box.querySelectorAll('button'), function (b) { b.disabled = true; });
    btn.textContent = 'Cancelando…';
    var key = c.cancelKey || (c.cancelKey = C.newKey());
    var busca = pac.busca;
    api.cancel(c.id, { chave: key, busca: busca, usuario: userLabel || undefined }).then(function (r) {
      if (r.status === 200 && r.body && r.body.ok) { refreshPatient(busca, 'Consulta de ' + whenText(c) + (' cancelada ' + C.sis('na') + '.')); loadView(); return; }
      var erro = r.body && r.body.erro;
      if (erro !== 'AGENDAMENTO_INCERTO' && erro !== 'AGENDAMENTO_EM_ANDAMENTO') c.cancelKey = null;
      box.textContent = '';
      box.appendChild(el('span', 'item__ask', erro === 'CONSULTA_NAO_ENCONTRADA'
        ? ('Essa consulta não está mais na lista do paciente ' + C.sis('na') + '.')
        : C.bookingError(r.status, r.body)));
      box.appendChild(button('Voltar', null, function () { box.parentNode.replaceChild(consultaActions(c), box); }));
    });
  }

  function refreshPatient(busca, notice) {
    api.patient(busca).then(function (r) {
      if (r.status === 200 && r.body && r.body.encontrado) {
        pac = { paciente: r.body.paciente, consultas: r.body.consultas, busca: busca };
        if (!$('s-pac').hidden) renderPatient(notice);
      }
    });
  }

  /* ---------- marcar e remarcar ---------- */
  function fillSelect(s, items, label, empty) {
    s.textContent = '';
    if (!items.length) { s.appendChild(option('', empty)); s.disabled = true; return; }
    s.appendChild(option('', 'Escolha…'));
    items.forEach(function (it) { s.appendChild(option(it.id, label(it))); });
    s.disabled = false;
  }

  function openBooking(slot) {
    if (bookingBusy()) return;
    var orig = rescheduling;
    booking = {
      slot: slot, providerName: providerName(slot.prestador_id), key: C.newKey(), insurances: [], procedures: [],
      original: orig ? orig.consulta : null, busca: orig ? orig.busca : pac && pac.busca,
      known: orig ? orig.paciente : pac && pac.paciente && pac.paciente.id ? pac.paciente : null
    };
    var b = booking;
    side('s-book');
    $('sb-title').textContent = b.original ? 'Remarcar consulta' : 'Marcar consulta';
    $('sb-slot').textContent = b.providerName + ' · ' + C.formatDay(slot.data) + ' · ' + slot.horario;
    ['sb-obs', 'sb-q', 'sb-nome', 'sb-cpf', 'sb-nasc', 'sb-tel'].forEach(function (id) { $(id).value = ''; });
    status('sb-status', '');
    status('sb-pac-status', '');
    setKnown(b.known);
    $('sb-pac-change').hidden = !!b.original; // na remarcação o paciente é o da consulta original
    $('sb-proc').disabled = true;
    $('sb-proc').textContent = '';
    $('sb-proc').appendChild(option('', 'Escolha o convênio'));
    $('sb-conv').disabled = true;
    $('sb-conv').textContent = '';
    $('sb-conv').appendChild(option('', 'Carregando…'));
    api.insurances(slot).then(function (r) {
      if (booking !== b) return;
      if (r.status !== 200 || !r.body) { fillSelect($('sb-conv'), [], null, 'Indisponível'); status('sb-status', C.readError(r.status, r.body), 'err'); return; }
      b.insurances = r.body.convenios;
      fillSelect($('sb-conv'), b.insurances, function (c) { return c.nome; }, 'Nenhum convênio aceito neste horário');
    });
  }

  // Paciente do agendamento: conhecido (com id na Asa) ou a buscar / cadastrar.
  function setKnown(p) {
    if (booking) booking.known = p;
    $('sb-pac-known').hidden = !p;
    $('sb-pac-find').hidden = !!p;
    $('sb-new').hidden = true;
    if (p) $('sb-pac-name').textContent = p.nome + (p.nascimento ? ' · ' + C.formatBirth(p.nascimento) : '');
  }

  function bookingFindPatient() {
    var b = booking, raw = $('sb-q').value, tries = C.lookupsFrom(raw);
    if (!b) return;
    if (!tries.length) { status('sb-pac-status', 'Digite um CPF (11 dígitos) ou um telefone com DDD.', 'err'); return; }
    status('sb-pac-status', ('Buscando ' + C.sis('na') + '…'));
    $('sb-new').hidden = true;
    lookup(tries).then(function (x) {
      if (booking !== b) return;
      var r = x.r;
      if (r.status === 200 && r.body && r.body.encontrado && r.body.paciente.id) {
        b.busca = x.busca;
        setKnown(r.body.paciente);
        status('sb-pac-status', '');
      } else if (r.status === 200) {
        status('sb-pac-status', ('Paciente não encontrado ' + C.sis('na') + ': preencha o cadastro para marcar como paciente novo.'));
        $('sb-new').hidden = false;
        // Só preenche o que o número certamente é; o ambíguo (telefone ou CPF) vai só no telefone.
        if (tries.length === 1 && tries[0].cpf) $('sb-cpf').value = tries[0].cpf;
        if (tries[0].telefone) $('sb-tel').value = C.formatPhone(tries[0].telefone);
        $('sb-nome').focus();
      } else {
        status('sb-pac-status', C.readError(r.status, r.body), 'err');
      }
    });
  }

  function onInsurance() {
    var b = booking, conv = $('sb-conv').value, s = $('sb-proc');
    if (!b) return;
    b.procedures = [];
    s.textContent = '';
    if (!conv) { s.disabled = true; s.appendChild(option('', 'Escolha o convênio')); return; }
    s.disabled = true;
    s.appendChild(option('', 'Carregando…'));
    api.procedures(b.slot, conv).then(function (r) {
      if (booking !== b || $('sb-conv').value !== conv) return;
      if (r.status !== 200 || !r.body) { fillSelect(s, [], null, 'Indisponível'); status('sb-status', C.readError(r.status, r.body), 'err'); return; }
      b.procedures = r.body.procedimentos;
      fillSelect(s, b.procedures, function (p) { return p.nome + (p.valor > 0 ? ' — ' + C.formatMoney(p.valor) : ''); }, 'Nenhum procedimento para este convênio');
    });
  }

  function review(ev) {
    ev.preventDefault();
    var b = booking;
    if (!b) return;
    var who;
    if (b.known) {
      b.patient = { paciente_id: b.known.id, busca: b.busca };
      who = b.known.nome;
    } else if (!$('sb-new').hidden) {
      var np = C.newPatient({ nome: $('sb-nome').value, cpf: $('sb-cpf').value, nascimento: $('sb-nasc').value, telefone: $('sb-tel').value });
      if (!np.ok) { status('sb-status', np.error, 'err'); return; }
      b.patient = { paciente: np.value };
      who = np.value.nome + ' (cadastro novo, CPF ' + C.maskCpf(np.value.cpf) + ')';
    } else {
      status('sb-status', 'Busque o paciente pelo CPF ou telefone.', 'err');
      return;
    }
    var conv = find(b.insurances, $('sb-conv').value), proc = find(b.procedures, $('sb-proc').value);
    if (!conv || !proc) { status('sb-status', 'Escolha o convênio e o procedimento.', 'err'); return; }
    b.conv = conv;
    b.proc = proc;
    b.obs = $('sb-obs').value.trim();

    var dl = $('sr-summary');
    dl.textContent = '';
    fact(dl, 'Paciente', who);
    if (b.original) fact(dl, 'Sai de', whenText(b.original) + (b.original.prestador ? ' com ' + b.original.prestador : ''));
    fact(dl, 'Profissional', b.providerName);
    fact(dl, b.original ? 'Vai para' : 'Quando', C.formatDay(b.slot.data, true) + ' às ' + b.slot.horario);
    fact(dl, 'Convênio', conv.nome);
    fact(dl, 'Procedimento', proc.nome + (proc.valor > 0 ? ' — ' + C.formatMoney(proc.valor) : ''));
    if (b.obs) fact(dl, 'Observação', b.obs);
    $('sr-title').textContent = b.original ? 'Confirme a remarcação' : 'Confirme o agendamento';
    // Mudou algo depois de um resultado incerto: pedido novo, chave nova. Sem mudança: o botão continua só conferindo.
    if (b.sent && bookingSig(b) !== b.sent) { b.key = C.newKey(); b.sent = null; b.unsure = false; }
    $('sr-go').textContent = b.unsure ? ('Conferir ' + C.sis('na')) : b.original ? 'Confirmar remarcação' : 'Confirmar agendamento';
    $('sr-hint').textContent = b.original
      ? ('Ao confirmar, a consulta original é trocada pelo novo horário na agenda da clínica ' + C.sis('na') + '.')
      : ('Ao confirmar, a consulta é gravada na agenda da clínica ' + C.sis('na') + '.');
    status('sr-status', '');
    $('sr-go').disabled = false;
    side('s-review');
  }

  // O que identifica o pedido de marcação: com a mesma chave, o Conector devolve o resultado do primeiro pedido.
  function bookingSig(b) {
    return JSON.stringify([b.slot, b.patient, b.conv && b.conv.id, b.proc && b.proc.id, b.obs || '', b.original && b.original.id]);
  }

  function confirmBooking() {
    var b = booking;
    if (!b || b.sending) return;
    $('sr-go').disabled = true;
    $('sr-back').disabled = true;
    status('sr-status', b.unsure ? ('Conferindo na agenda ' + C.sis('da') + '…') : ('Gravando ' + C.sis('na') + '… pode levar até um minuto.'));
    b.sending = true;
    b.sent = bookingSig(b);
    var payload = Object.assign({
      chave: b.key,
      convenio_id: b.conv.id,
      convenio_procedimento_id: b.proc.id,
      obs: b.obs || undefined,
      usuario: userLabel || undefined,
      remarcar: b.original ? { agendamento_id: b.original.id, busca: b.busca } : undefined
    }, b.slot, b.patient);
    api.book(payload).then(function (r) {
      b.sending = false;
      $('sr-back').disabled = false;
      if (booking !== b) { loadView(); return; } // a tela do horário precisa refletir o que foi gravado
      side('s-review');
      if (r.status === 200 && r.body && r.body.ok) { bookingDone(b, r.body); return; }
      var erro = r.body && r.body.erro;
      status('sr-status', C.bookingError(r.status, r.body), 'err');
      // Recusa definitiva: um novo pedido precisa de chave nova. Incerto, sem resposta ou em andamento:
      // mantém a chave, e o botão passa a só conferir (o Conector nunca grava duas vezes a mesma chave).
      var unsure = b.unsure = erro === 'AGENDAMENTO_INCERTO' || erro === 'AGENDAMENTO_EM_ANDAMENTO' || C.uncertain(r.status, r.body);
      if (!unsure) { b.key = C.newKey(); b.sent = null; }
      $('sr-go').textContent = unsure ? ('Conferir ' + C.sis('na')) : (b.original ? 'Confirmar remarcação' : 'Confirmar agendamento');
      $('sr-go').disabled = erro === 'HORARIO_INDISPONIVEL';
      if (erro === 'HORARIO_INDISPONIVEL') setTimeout(loadView, 1500);
    });
  }

  function bookingDone(b, res) {
    $('sd-title').textContent = b.original ? 'Consulta remarcada' : 'Consulta marcada';
    var dl = $('sd-facts');
    dl.textContent = '';
    fact(dl, 'Paciente', b.known ? b.known.nome : b.patient.paciente.nome);
    fact(dl, 'Quando', C.formatDay(b.slot.data, true) + ' às ' + b.slot.horario);
    fact(dl, 'Profissional', b.providerName);
    fact(dl, 'Procedimento', b.proc.nome);
    if (res.agendamento_id) fact(dl, ('Nº ' + C.sis('na')), res.agendamento_id);
    if (res.clinica || res.endereco) fact(dl, 'Local', [res.clinica, res.endereco].filter(Boolean).join(' — '));
    side('s-done');
    booking = null;
    if (b.original) { rescheduling = null; $('rs-banner').hidden = true; }
    if (pac && b.busca && pac.busca === b.busca) refreshPatient(b.busca);
    loadView();
  }

  /* ---------- conexão e início ---------- */
  // force = botão "Tentar de novo": monta a api e verifica a conexão de novo, sem o que ficou guardado.
  // A lista de profissionais é pedida junto com a verificação (antes esperava por ela).
  function connect(force) {
    force = force === true;
    pill('idle', 'Verificando');
    $('g-off').hidden = true;
    return root.AsaApi.load(omni, cfg, force).then(function (a) {
      api = a;
      if (!sched) api.schedule();
      return api.testConnection(force);
    }).then(function (r) {
      var st = C.connectionState(r.status, r.body);
      pill(st.tone, st.pill);
      if (st.tone !== 'ok') {
        $('ws').hidden = true;
        $('q-form').hidden = true;
        $('g-off-title').textContent = st.pill;
        $('g-off-text').textContent = st.text;
        $('g-off').hidden = false;
        return;
      }
      $('ws').hidden = false;
      $('q-form').hidden = false;
      searchHint();
      buscaDoInicio();
      if (!fin) loadFinance();
      if (!sched) loadSchedule(); else loadView();
    });
  }

  if (!omni) { pill('err', 'Fora do Kentro'); return; }
  omni.ready(function (ctx) {
    cfg = (ctx && ctx.config) || {};
    B.applyTheme(ctx && ctx.theme);
    omni.on('themeChanged', B.applyTheme);
    if (omni.session && omni.session.getUser) {
      Promise.resolve(omni.session.getUser()).then(function (u) {
        if (u) userLabel = [u.id, u.name || u.username].filter(Boolean).join(' ');
        userType = C.userType(u);
        // O SDK não documenta o campo do perfil: registra os nomes (não os valores) para ajustar.
        if (u && userType === null && root.console) root.console.info('[ClinFy] perfil do usuário não reconhecido; campos:', Object.keys(u).join(', '));
      }).catch(function () { /* sem usuário: a trilha fica sem nome */ });
    }

    $('sp-charge').addEventListener('click', function () {
      if (!pac || !pac.paciente.id) return;
      var appts = (pac.consultas || []).filter(function (c) { return c.id; }).map(function (c) {
        return { id: c.id, label: whenText(c) + (c.prestador ? ' — ' + c.prestador : '') };
      });
      openCharge(pac.paciente, pac.busca, appts, '', function () { renderPatient(); });
    });
    $('f-esp').addEventListener('change', function () { onSpecialty(); });
    $('f-prest').addEventListener('change', function () { setProvider($('f-prest').value); });
    $('d-prev').addEventListener('click', function () { step(-1); });
    $('d-next').addEventListener('click', function () { step(1); });
    Array.prototype.forEach.call(document.querySelectorAll('.seg__btn'), function (b) {
      b.addEventListener('click', function () { setView(b.getAttribute('data-view')); });
    });
    $('d-today').addEventListener('click', function () { setDay(C.todayIso()); });
    $('d-pick').addEventListener('change', function () { setDay($('d-pick').value); });
    $('q-form').addEventListener('submit', searchPatient);
    document.addEventListener('clinfy:buscar', buscaDoInicio);
    $('sp-new-open').addEventListener('click', openNewPatient);
    $('spn').addEventListener('submit', submitNewPatient);
    $('spn-cancel').addEventListener('click', function () { closeNewPatient(); $('sp-new-open').hidden = !notFound; });
    ['spn-nome', 'spn-cpf', 'spn-nasc', 'spn-tel'].forEach(function (id) { $(id).addEventListener('input', function () { newPatientKey = null; }); });
    $('sp-close').addEventListener('click', closeSide);
    $('rs-stop').addEventListener('click', stopReschedule);
    $('s-book').addEventListener('submit', review);
    $('sb-conv').addEventListener('change', onInsurance);
    $('sb-q-go').addEventListener('click', bookingFindPatient);
    $('sb-q').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); bookingFindPatient(); } });
    $('sb-pac-change').addEventListener('click', function () { setKnown(null); $('sb-q').focus(); });
    $('sb-cancel').addEventListener('click', closeSide);
    $('sr-go').addEventListener('click', confirmBooking);
    $('sr-back').addEventListener('click', function () { side('s-book'); });
    $('sd-close').addEventListener('click', closeSide);
    $('g-retry').addEventListener('click', function () { connect(true); });
    $('day-refresh').addEventListener('click', function () { loadView(true); });

    setView(recall('view'));
    side('s-empty');
    root.setInterval(tickNow, 60000);
    root.setInterval(refreshWaiting, 60000);
    root.setInterval(tickWaits, 30000);
    connect();
  });
})(this);
