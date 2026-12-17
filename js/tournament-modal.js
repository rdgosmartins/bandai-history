// ── Modal "Detalhes do torneio" (Tournament History) ─────────────────────────
// Visão expandida de um torneio: resumo da campanha, linha do tempo das rodadas com
// dado/turno e anotação por partida, mais uma anotação geral do torneio.
// Requires: round-notes.js (RoundNotes, _rnLoad, _rnGet, _rnStore), event-decks.js
//           (EventDecks, _edIsOwnHistory, _edLoad, _edLeaderName), deckmap.js (_dmLeaderImgUrl)
// Backend:  PUT /my-round-notes/:eventId/:round   { note?, wonDice?, wentFirst?, oppLeader? }
//           PUT /my-round-notes/:eventId/event    { note }   (nota geral do torneio)
// As notas são privadas: só o dono do histórico lê e edita.

const TourneyModal = {
    events: {},          // eventId → ev (registrado por display-mystats.js ao montar a tabela)
    current: null,       // { id, ev, own }
    timers: {},          // slot → timeout do autosave
    pending: {},         // slot → texto ainda não salvo
    lastFocus: null,
};

const TM_MAX_ROUND = 600;
const TM_MAX_EVENT = 2000;

function tmRegister(eventId, ev) { if (eventId) TourneyModal.events[eventId] = ev; }

const tmEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ── Abrir / fechar ───────────────────────────────────────────────────────────

async function openTourneyModal(eventId) {
    const ev = TourneyModal.events[eventId];
    if (!ev) return;
    TourneyModal.lastFocus = document.activeElement;

    const own = typeof _edIsOwnHistory === 'function' && _edIsOwnHistory();
    if (own) {
        try { await Promise.all([_rnLoad(), _edLoad()]); }
        catch (e) { console.warn('[TourneyModal] Falha ao carregar notas/decks', e); }
    }
    TourneyModal.current = { id: eventId, ev, own };

    const ov = tmEnsureOverlay();
    ov.querySelector('.tm-sheet').innerHTML = tmRender(eventId, ev, own);
    ov.classList.add('open');
    document.body.classList.add('tm-lock');
    ov.querySelector('.tm-close').focus();
    ov.querySelector('.tm-body').scrollTop = 0;
    ov.querySelectorAll('textarea.tm-note').forEach(tmAutosize);
}

async function closeTourneyModal() {
    const ov = document.getElementById('tmOverlay');
    if (!ov || !ov.classList.contains('open')) return;
    await tmFlushAll();
    ov.classList.remove('open');
    document.body.classList.remove('tm-lock');
    const cur = TourneyModal.current;
    TourneyModal.current = null;
    // Mantém a linha expandida do histórico em sincronia (dado/turno podem ter mudado)
    if (cur) {
        const row = document.querySelector(`#tourneyBody tr.tourney-expand-row[data-event-id="${CSS.escape(cur.id)}"]`);
        if (row && typeof roundNotesHydrate === 'function') roundNotesHydrate(row);
    }
    TourneyModal.lastFocus?.focus?.();
}

function tmEnsureOverlay() {
    let ov = document.getElementById('tmOverlay');
    if (ov) return ov;
    ov = document.createElement('div');
    ov.id = 'tmOverlay';
    ov.className = 'tm-overlay';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.setAttribute('aria-label', 'Detalhes do torneio');
    ov.innerHTML = '<div class="tm-sheet"></div>';
    document.body.appendChild(ov);

    ov.addEventListener('pointerdown', e => { if (e.target === ov) closeTourneyModal(); });
    ov.addEventListener('click', tmOnClick);
    ov.addEventListener('input', tmOnInput);
    ov.addEventListener('change', e => { if (e.target.matches?.('select.tm-oppdeck')) tmOnOppDeck(e.target); });
    ov.addEventListener('focusout', e => { if (e.target.matches?.('textarea.tm-note')) tmFlush(e.target.dataset.slot); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeTourneyModal(); });
    return ov;
}

// Botões "Detalhes" espalhados pela tabela (delegado no documento)
document.addEventListener('click', e => {
    const btn = e.target.closest?.('.tm-open');
    if (!btn) return;
    e.stopPropagation();
    openTourneyModal(btn.dataset.eventId);
});

// ── Render ───────────────────────────────────────────────────────────────────

function tmRender(eventId, ev, own) {
    const rounds = ev.rounds || [];
    let evW = 0, evL = 0, gW = 0, gL = 0;
    for (const r of rounds) {
        if (r.is_win) evW++; else evL++;
        gW += r.win_count  ?? (r.is_win ? 1 : 0);
        gL += r.lose_count ?? (r.is_win ? 0 : 1);
    }
    const total = evW + evL;
    const pct   = total ? Math.round(evW / total * 100) : 0;
    const name  = ev._event_name ?? ev.event?.series_title ?? ev.event?.name ?? 'Torneio';
    const store = ev._store_name ?? ev.event?.organizer_name ?? ev.event?.store_name ?? '';
    const date  = ev._start_datetime ? fmtDate(ev._start_datetime) : '';
    const rank  = ev._rank != null ? `#${ev._rank}` : '—';
    const field = ev._applicant_count != null ? ev._applicant_count : null;
    const pts   = ev._match_points != null ? ev._match_points : '—';
    const deckId = own ? (EventDecks.map[eventId] || '') : '';
    const note  = own ? _rnGet(eventId, 'e') : {};

    const verdict = evW > evL ? 'win' : evW < evL ? 'loss' : 'even';

    const deck = deckId ? `<div class="tm-deck">
            <img src="${_dmLeaderImgUrl(deckId)}" alt="" onerror="this.style.display='none'">
            <span>${tmEsc(_edLeaderName(deckId))}<small>${tmEsc(deckId)}</small></span>
        </div>` : '';

    // Dado/turno registrados neste torneio
    let diceInfo = '';
    if (own) {
        let dRec = 0, dWon = 0, first = 0, second = 0;
        rounds.forEach((_, i) => {
            const n = _rnGet(eventId, i);
            if (n.d || n.f) dRec++;
            if (n.d) dWon++;
            if (n.f === 'odd') first++; else if (n.f === 'even') second++;
        });
        if (dRec) diceInfo = `<span class="tm-chip">🎲 Dado ganho em ${dWon} de ${rounds.length} rodadas</span>
            ${(first || second) ? `<span class="tm-chip">Foi primeiro ${first}x · segundo ${second}x</span>` : ''}`;
    }

    return `
    <header class="tm-head tm-${verdict}">
        <button type="button" class="tm-close" aria-label="Fechar" onclick="closeTourneyModal()">&times;</button>
        <div class="tm-head-main">
            <div class="tm-title">${tmEsc(name)}</div>
            <div class="tm-meta">${tmEsc(store)}${store && date ? ' · ' : ''}${tmEsc(date)}</div>
            ${deck}
        </div>
        <div class="tm-record" aria-label="Campanha">
            <span class="tm-record-n">${evW}<i>–</i>${evL}</span>
            <span class="tm-record-l">${pct}% de vitórias</span>
        </div>
    </header>

    <div class="tm-body">
        <section class="tm-stats">
            <div><b>${rank}</b><span>${field ? `colocação de ${field}` : 'colocação'}</span></div>
            <div><b>${gW}<i>–</i>${gL}</b><span>games</span></div>
            <div><b>${pts}</b><span>pontos</span></div>
            <div><b>${rounds.length}</b><span>rodadas</span></div>
        </section>

        <section class="tm-journey" aria-label="Sequência de resultados">
            ${rounds.map((r, i) => `<a href="#tmRound${i}" class="tm-dot ${r.is_win ? 'w' : 'l'}" title="R${i + 1}: ${r.is_win ? 'vitória' : 'derrota'}"
                onclick="event.preventDefault();document.getElementById('tmRound${i}')?.scrollIntoView({behavior:'smooth',block:'center'})">
                <b>${r.is_win ? 'V' : 'D'}</b><small>R${i + 1}</small></a>`).join('<span class="tm-link"></span>')}
        </section>
        ${diceInfo ? `<div class="tm-chips">${diceInfo}</div>` : ''}

        <section class="tm-rounds">
            <h3>Partidas</h3>
            ${rounds.length ? rounds.map((r, i) => tmRoundCard(eventId, r, i, own)).join('')
                : '<p class="tm-empty">Este torneio não tem rodadas disponíveis.</p>'}
        </section>

        <section class="tm-general">
            <h3>Anotações do torneio</h3>
            ${own ? `<textarea class="tm-note" data-slot="event" maxlength="${TM_MAX_EVENT}" rows="3"
                placeholder="Como foi o dia? Meta do torneio, deck, o que funcionou e o que ajustar na próxima vez…">${tmEsc(note.n || '')}</textarea>
                <div class="tm-foot"><span class="tm-status" data-status="event"></span><span class="tm-count" data-count="event">${(note.n || '').length}/${TM_MAX_EVENT}</span></div>`
                : '<p class="tm-empty">Anotações são privadas e só aparecem para o dono do histórico.</p>'}
        </section>
    </div>`;
}

function tmRoundCard(eventId, r, i, own) {
    const o = r.opponent_users?.[0];
    const pid = o?.membership_number;
    const opp = (pid && App.usernameMap?.[pid]) || o?.player_name?.trim() || '—';
    const gw = r.win_count  ?? (r.is_win ? 1 : 0);
    const gl = r.lose_count ?? (r.is_win ? 0 : 1);
    const h2h = pid && App.playerResults?.[pid] && (App.playerResults[pid][0] + App.playerResults[pid][1]) > 1
        ? `<small class="tm-h2h" title="Confrontos totais contra este jogador">Histórico: ${App.playerResults[pid][0]}V–${App.playerResults[pid][1]}D</small>` : '';
    const n = own ? _rnGet(eventId, i) : {};
    const oppDeck = n.o || '';
    const oppDeckHtml = oppDeck ? `<span class="tm-opp-deck"><img src="${_dmLeaderImgUrl(oppDeck)}" alt="" onerror="this.style.display='none'">${tmEsc(_edLeaderName(oppDeck))}</span>` : '';

    return `
    <article class="tm-round ${r.is_win ? 'w' : 'l'}" id="tmRound${i}" data-round="${i}">
        <div class="tm-round-top">
            <span class="tm-rn">R${i + 1}</span>
            <div class="tm-opp"><strong>${tmEsc(opp)}</strong>${h2h}${oppDeckHtml}</div>
            <span class="tm-result">${r.is_win ? 'Vitória' : 'Derrota'} <b>${gw}–${gl}</b></span>
        </div>
        ${own ? `
        <div class="tm-round-ctl">
            <button type="button" class="tm-dice${n.d ? ' on' : ''}" data-round="${i}" aria-pressed="${n.d ? 'true' : 'false'}"
                title="${n.d ? 'Ganhou o dado' : 'Perdeu o dado'} (clique para alternar)">🎲 <span>${n.d ? 'Ganhou o dado' : 'Perdeu o dado'}</span></button>
            <span class="tm-turn" title="Ímpar = foi primeiro (turnos 1, 3, 5…) · Par = foi segundo">
                <button type="button" data-round="${i}" data-turn="odd"  class="${n.f === 'odd'  ? 'on' : ''}">Ímpar</button>
                <button type="button" data-round="${i}" data-turn="even" class="${n.f === 'even' ? 'on' : ''}">Par</button>
            </span>
            <label class="tm-oppsel">Deck do oponente
                <select class="tm-oppdeck" data-round="${i}" aria-label="Deck do oponente na rodada ${i + 1}">${tmOppOptions(eventId, oppDeck)}</select>
            </label>
        </div>
        <textarea class="tm-note" data-slot="${i}" maxlength="${TM_MAX_ROUND}" rows="2"
            placeholder="Anote o que aconteceu: leitura do deck do oponente, plano, erro, jogada decisiva…">${tmEsc(n.n || '')}</textarea>
        <div class="tm-foot"><span class="tm-status" data-status="${i}"></span><span class="tm-count" data-count="${i}">${(n.n || '').length}/${TM_MAX_ROUND}</span></div>` : ''}
    </article>`;
}

// Opções do deck do oponente: "Mais enfrentados" (de todos os registros) + líderes por coleção
function tmOppOptions(eventId, current) {
    if (typeof _edOptionsHtml !== 'function' || typeof DM_LEADERS === 'undefined') return '<option value="">— deck —</option>';
    const counts = {};
    for (const ev of Object.values(RoundNotes.map)) for (const k in ev) { const o = ev[k]?.o; if (o) counts[o] = (counts[o] || 0) + 1; }
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id]) => id);
    let html = _edOptionsHtml(top, 'Mais enfrentados');
    // Garante que um líder salvo fora da lista (carta nova) continue selecionável
    if (current && !DM_LEADERS.some(l => l.id === current)) html += `<option value="${tmEsc(current)}">${tmEsc(current)}</option>`;
    return html.replace(`value="${tmEsc(current)}">`, `value="${tmEsc(current)}" selected>`);
}

// ── Interações ───────────────────────────────────────────────────────────────

async function tmOnOppDeck(sel) {
    const cur = TourneyModal.current;
    if (!cur?.own) return;
    const round = sel.dataset.round;
    const note = _rnGet(cur.id, round);
    const prev = note.o || '';
    if (sel.value === prev) return;
    sel.disabled = true;
    try {
        const res = await apiFetch(`/my-round-notes/${encodeURIComponent(cur.id)}/${round}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ oppLeader: sel.value }),
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const next = { ...note };
        if (sel.value) next.o = sel.value; else delete next.o;
        _rnStore(cur.id, round, next);
        // Atualiza o rótulo ao lado do nome do oponente
        const opp = sel.closest('.tm-round').querySelector('.tm-opp');
        opp.querySelector('.tm-opp-deck')?.remove();
        if (sel.value) opp.insertAdjacentHTML('beforeend', `<span class="tm-opp-deck"><img src="${_dmLeaderImgUrl(sel.value)}" alt="" onerror="this.style.display='none'">${tmEsc(_edLeaderName(sel.value))}</span>`);
    } catch {
        sel.value = prev;
        alert('Não consegui salvar o deck do oponente. Tente de novo.');
    } finally {
        sel.disabled = false;
    }
}

function tmAutosize(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight + 2, 320) + 'px'; }

function tmOnInput(e) {
    const ta = e.target;
    if (!ta.matches?.('textarea.tm-note')) return;
    const slot = ta.dataset.slot;
    tmAutosize(ta);
    ta.closest('section, article').querySelector(`[data-count="${slot}"]`).textContent = `${ta.value.length}/${ta.maxLength}`;
    TourneyModal.pending[slot] = ta.value;
    tmStatus(slot, 'Digitando…');
    clearTimeout(TourneyModal.timers[slot]);
    TourneyModal.timers[slot] = setTimeout(() => tmFlush(slot), 900);
}

function tmStatus(slot, text, cls = '') {
    const el = document.querySelector(`#tmOverlay [data-status="${slot}"]`);
    if (!el) return;
    el.textContent = text;
    el.className = 'tm-status ' + cls;
}

async function tmFlush(slot) {
    const cur = TourneyModal.current;
    clearTimeout(TourneyModal.timers[slot]);
    if (!cur || !(slot in TourneyModal.pending)) return;
    const text = TourneyModal.pending[slot];
    delete TourneyModal.pending[slot];
    const key = slot === 'event' ? 'e' : slot;
    if ((_rnGet(cur.id, key).n || '') === text.trim()) { tmStatus(slot, ''); return; }

    tmStatus(slot, 'Salvando…');
    try {
        const res = await apiFetch(`/my-round-notes/${encodeURIComponent(cur.id)}/${slot}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ note: text }),
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const next = { ..._rnGet(cur.id, key) };
        if (text.trim()) next.n = text.trim(); else delete next.n;
        _rnStore(cur.id, key, next);
        tmStatus(slot, 'Salvo ✓', 'ok');
    } catch (err) {
        TourneyModal.pending[slot] = text; // mantém para nova tentativa
        tmStatus(slot, 'Não salvou. Tentaremos de novo ao sair do campo.', 'err');
    }
}

async function tmFlushAll() {
    await Promise.all(Object.keys(TourneyModal.pending).map(tmFlush));
}

async function tmOnClick(e) {
    const cur = TourneyModal.current;
    if (!cur?.own) return;
    const btn = e.target.closest('.tm-dice, .tm-turn button');
    if (!btn) return;
    const round = btn.dataset.round;
    const note = _rnGet(cur.id, round);
    const patch = btn.classList.contains('tm-dice')
        ? { wonDice: !note.d }
        : { wentFirst: note.f === btn.dataset.turn ? null : btn.dataset.turn };

    const card = btn.closest('.tm-round');
    card.querySelectorAll('button').forEach(b => { b.disabled = true; });
    try {
        const res = await apiFetch(`/my-round-notes/${encodeURIComponent(cur.id)}/${round}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const next = { ...note };
        if ('wonDice' in patch)   { if (patch.wonDice) next.d = 1; else delete next.d; }
        if ('wentFirst' in patch) { if (patch.wentFirst) next.f = patch.wentFirst; else delete next.f; }
        _rnStore(cur.id, round, next);
    } catch {
        alert('Não consegui salvar. Tente de novo.');
    }
    const n = _rnGet(cur.id, round);
    const dice = card.querySelector('.tm-dice');
    dice.classList.toggle('on', !!n.d);
    dice.setAttribute('aria-pressed', n.d ? 'true' : 'false');
    dice.querySelector('span').textContent = n.d ? 'Ganhou o dado' : 'Perdeu o dado';
    card.querySelectorAll('.tm-turn button').forEach(b => b.classList.toggle('on', n.f === b.dataset.turn));
    card.querySelectorAll('button').forEach(b => { b.disabled = false; });
}
