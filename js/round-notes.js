// ── Dado e turno (ímpar/par) por round no Tournament History ─────────────────
// Requires: auth.js (apiFetch), event-decks.js (_edIsOwnHistory)
// Backend:  GET /my-round-notes → { notes: { [eventId]: { [roundIdx]: { d: 1, f: 'odd'|'even' } } } }
//           PUT /my-round-notes/:eventId/:roundIdx  { wonDice?: bool, wentFirst?: 'odd'|'even'|null }
// Dado aceso = ganhou o dado; apagado = perdeu. Ímpar = foi primeiro (turnos 1, 3, 5…); Par = foi segundo.
// Só o dono do histórico edita; para outros jogadores as células ficam em "—".

const RoundNotes = { map: {}, loaded: false, loading: null, bound: false };

async function _rnLoad() {
    if (RoundNotes.loaded) return;
    if (!RoundNotes.loading) {
        RoundNotes.loading = (async () => {
            const res = await apiFetch('/my-round-notes');
            if (!res.ok) throw new Error('HTTP ' + res.status);
            RoundNotes.map = (await res.json()).notes || {};
            RoundNotes.loaded = true;
        })().finally(() => { RoundNotes.loading = null; });
    }
    await RoundNotes.loading;
}

function _rnGet(eventId, round) {
    return RoundNotes.map[eventId]?.[round] || {};
}

function _rnStore(eventId, round, note) {
    const ev = RoundNotes.map[eventId] || (RoundNotes.map[eventId] = {});
    if (Object.keys(note).length) ev[round] = note; else delete ev[round];
    if (!Object.keys(ev).length) delete RoundNotes.map[eventId];
}

function _rnRenderRow(tr, eventId) {
    const round = tr.dataset.round;
    const note  = _rnGet(eventId, round);
    const dice  = tr.querySelector('.rn-dice-cell');
    const turn  = tr.querySelector('.rn-turn-cell');
    dice.innerHTML = `<button type="button" class="rn-dice-btn${note.d ? ' on' : ''}" aria-pressed="${note.d ? 'true' : 'false'}"
        title="${note.d ? 'Ganhou o dado' : 'Perdeu o dado'} (clique para alternar)">&#127922;</button>`;
    turn.innerHTML = `<span class="rn-turn" title="Ímpar = foi primeiro (turnos 1, 3, 5…) · Par = foi segundo">
        <button type="button" data-turn="odd"  class="${note.f === 'odd'  ? 'on' : ''}">Ímpar</button>
        <button type="button" data-turn="even" class="${note.f === 'even' ? 'on' : ''}">Par</button>
    </span>`;
}

async function _rnSave(tr, eventId, patch) {
    const round = tr.dataset.round;
    const prev  = { ..._rnGet(eventId, round) };
    const next  = { ...prev };
    if ('wonDice'   in patch) { if (patch.wonDice) next.d = 1; else delete next.d; }
    if ('wentFirst' in patch) { if (patch.wentFirst) next.f = patch.wentFirst; else delete next.f; }

    const ctrls = tr.querySelectorAll('button');
    ctrls.forEach(b => { b.disabled = true; });
    try {
        const res = await apiFetch(`/my-round-notes/${encodeURIComponent(eventId)}/${round}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        _rnStore(eventId, round, next);
    } catch {
        alert('Não consegui salvar. Tente de novo.');
    } finally {
        _rnRenderRow(tr, eventId); // re-render com o estado confirmado (ou o anterior, se falhou)
    }
}

// Chamada por display-mystats.js ao expandir um torneio (expandTr.dataset.eventId já preenchido).
async function roundNotesHydrate(expandTr) {
    const eventId = expandTr.dataset.eventId;
    const rows = () => expandTr.querySelectorAll('tr[data-round]');

    if (!eventId || !_edIsOwnHistory()) {
        rows().forEach(tr => {
            tr.querySelector('.rn-dice-cell').innerHTML = '<span class="deck-na">—</span>';
            tr.querySelector('.rn-turn-cell').innerHTML = '<span class="deck-na">—</span>';
        });
        return;
    }

    try { await _rnLoad(); } catch (e) {
        console.warn('[RoundNotes] Falha ao carregar', e);
        rows().forEach(tr => {
            tr.querySelector('.rn-dice-cell').innerHTML = '<span class="deck-na" title="Falha ao carregar">—</span>';
        });
        return;
    }

    if (!RoundNotes.bound) {
        RoundNotes.bound = true;
        document.getElementById('tourneyBody').addEventListener('click', e => {
            const btn = e.target.closest('.rn-dice-btn, .rn-turn button');
            if (!btn) return;
            const tr = btn.closest('tr[data-round]');
            const ex = btn.closest('tr.tourney-expand-row');
            if (!tr || !ex?.dataset.eventId) return;
            const note = _rnGet(ex.dataset.eventId, tr.dataset.round);
            if (btn.classList.contains('rn-dice-btn')) {
                _rnSave(tr, ex.dataset.eventId, { wonDice: !note.d });
            } else {
                const t = btn.dataset.turn;
                _rnSave(tr, ex.dataset.eventId, { wentFirst: note.f === t ? null : t }); // clicar de novo limpa
            }
        });
    }

    rows().forEach(tr => _rnRenderRow(tr, eventId));
}
