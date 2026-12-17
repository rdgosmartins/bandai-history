// ── Meu deck por torneio (coluna "Deck" do Tournament History) ───────────────
// Requires: auth.js (apiFetch), deckmap.js (_dmLoadLeaders, DM_LEADERS, _dmLeaderImgUrl, _dmEsc)
// Backend:  GET /my-event-decks → { decks: { [eventId]: leaderId } }
//           PUT /my-event-decks/:eventId  { leaderId }  ('' limpa a escolha)
// Só o dono do histórico edita; ao ver outro jogador (admin) a coluna fica em "—".

const EventDecks = { map: {}, loaded: false, loading: null, user: null, bound: false };

if (window._authUserPromise) window._authUserPromise.then(u => { EventDecks.user = u; });

function _edIsOwnHistory() {
    const me = (EventDecks.user?.bandaiName || '').trim().toLowerCase();
    if (!me) return false;
    const sel = document.getElementById('userSelect');
    if (!sel || sel.value === '') return false;
    const u = App.usersWithToken?.[Number(sel.value)];
    return !!u && String(u.name || '').trim().toLowerCase() === me;
}

async function _edLoad() {
    if (EventDecks.loaded) return;
    if (!EventDecks.loading) {
        EventDecks.loading = (async () => {
            const [, res] = await Promise.all([_dmLoadLeaders(), apiFetch('/my-event-decks')]);
            if (!res.ok) throw new Error('HTTP ' + res.status);
            EventDecks.map = (await res.json()).decks || {};
            EventDecks.loaded = true;
        })().finally(() => { EventDecks.loading = null; });
    }
    await EventDecks.loading;
}

function _edLeaderName(id) {
    return DM_LEADERS.find(l => l.id === id)?.n || id;
}

// Opções montadas uma vez por render: "Mais usados" (top 5 do próprio jogador) + todos os líderes.
function _edOptionsHtml(topOverride, topLabel) {
    const seen = new Set();
    const leaders = DM_LEADERS.filter(l => !seen.has(l.id) && seen.add(l.id));
    const opt = (id, name) => `<option value="${_dmEsc(id)}">${_dmEsc(id)} · ${_dmEsc(name)}</option>`;

    // topOverride: lista de ids já ordenada (usado pelo modal para o deck do oponente)
    let top = topOverride;
    if (!top) {
        const counts = {};
        for (const id of Object.values(EventDecks.map)) counts[id] = (counts[id] || 0) + 1;
        top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id]) => id);
    }

    let html = '<option value="">— deck —</option>';
    if (top.length) {
        html += `<optgroup label="${_dmEsc(topLabel || 'Mais usados')}">${top.map(id => opt(id, _edLeaderName(id))).join('')}</optgroup>`;
    }
    // Todos os líderes agrupados por coleção, em ordem de lançamento (promos por último)
    const bySet = new Map();
    for (const l of leaders) {
        const code = setCodeOfCard(l.id);
        if (!bySet.has(code)) bySet.set(code, []);
        bySet.get(code).push(l);
    }
    for (const code of [...bySet.keys()].sort(compareSetCodes)) {
        const list = bySet.get(code).sort((a, b) => a.id.localeCompare(b.id));
        html += `<optgroup label="${_dmEsc(setLabel(code))}">${list.map(l => opt(l.id, l.n)).join('')}</optgroup>`;
    }
    return html;
}

function _edSyncCell(td, leaderId) {
    const img = td.querySelector('img');
    if (img) {
        if (leaderId) { img.src = _dmLeaderImgUrl(leaderId); img.style.display = ''; }
        else          { img.removeAttribute('src');          img.style.display = 'none'; }
    }
    td.dataset.sort = leaderId ? _edLeaderName(leaderId) : '';
}

async function _edOnChange(sel) {
    const eventId  = sel.dataset.eventId;
    const leaderId = sel.value;
    const prev     = EventDecks.map[eventId] || '';
    if (leaderId === prev) return;

    sel.disabled = true;
    try {
        const res = await apiFetch(`/my-event-decks/${encodeURIComponent(eventId)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ leaderId }),
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        if (leaderId) EventDecks.map[eventId] = leaderId; else delete EventDecks.map[eventId];
        _edSyncCell(sel.closest('td'), leaderId);
    } catch {
        sel.value = prev;
        alert('Não consegui salvar o deck. Tente de novo.');
    } finally {
        sel.disabled = false;
    }
}

// Preenche as células .deck-cell geradas por displayResults (display-mystats.js).
async function eventDecksHydrate() {
    const body = document.getElementById('tourneyBody');
    if (!body) return;

    if (!_edIsOwnHistory()) {
        body.querySelectorAll('td.deck-cell').forEach(td => { td.innerHTML = '<span class="deck-na">—</span>'; });
        return;
    }

    try { await _edLoad(); } catch (e) {
        console.warn('[EventDecks] Falha ao carregar decks', e);
        body.querySelectorAll('td.deck-cell').forEach(td => { td.innerHTML = '<span class="deck-na" title="Falha ao carregar">—</span>'; });
        return;
    }

    if (!EventDecks.bound) {
        EventDecks.bound = true;
        body.addEventListener('change', e => {
            if (e.target.matches('select.deck-select')) _edOnChange(e.target);
        });
    }

    const opts = _edOptionsHtml();
    body.querySelectorAll('td.deck-cell').forEach(td => {
        const eventId = td.dataset.eventId;
        if (!eventId) { td.innerHTML = '<span class="deck-na">—</span>'; return; }
        td.innerHTML = `<div class="deck-pick">
            <img alt="" loading="lazy" style="display:none" onerror="this.style.display='none'">
            <select class="deck-select" data-event-id="${_dmEsc(eventId)}" aria-label="Deck usado no torneio">${opts}</select>
        </div>`;
        const current = EventDecks.map[eventId] || '';
        td.querySelector('select').value = current;
        _edSyncCell(td, current);
    });
}
