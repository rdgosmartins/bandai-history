// ── Wrapped ──────────────────────────────────────────────────────────────────
// Resumo do ano em formato de stories (estilo Spotify Wrapped).
// Fontes de dados:
//   • cache de eventos (loadCache) → torneios, rounds, rank, loja, oponentes
//   • Log Pose (/my-matches ou /matches-by-name) → líder, dado, ordem de jogo (opcional)
// Requer: config.js (loadCache, loadAllCachesFromServer), tournaments.js (_trnLoadLeaders,
// TRN_LEADERS, _leaderImgUrl), auth.js (AUTH_BASE).

const WR = {
    year: null, bandaiId: null, data: null,
    slides: [], idx: 0, open: false,
    paused: false, elapsed: 0, last: 0, raf: 0, pressAt: 0,
    keyHandler: null,
};

const WR_MONTHS   = ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
const WR_MONTH_AB = ['J','F','M','A','M','J','J','A','S','O','N','D'];
const WR_DAYS     = ['domingos','segundas','terças','quartas','quintas','sextas','sábados'];
const WR_MIN_PER_ROUND = 25;

function wrEsc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const wrInt = n => Math.round(n).toLocaleString('pt-BR');
const wrPct = (n, d = 1) => n.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
function wrLocalDate(str) { const [y, m, d] = str.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); }
function wrDay(str) { return str ? fmtDate(str) : '—'; }
function wrOrd(n) { return `${n}º`; }

// ── Resolução do jogador padrão ──────────────────────────────────────────────

async function wrDefaultBandaiId() {
    const user = await window._authUserPromise;
    const name = (user?.bandaiName || '').toLowerCase();
    if (name) {
        const hit = Object.entries(App.usernameMap || {}).find(([, n]) => String(n).toLowerCase() === name);
        if (hit) return hit[0];
    }
    const sel = document.getElementById('userSelect');
    if (sel && sel.value !== '' && App.usersWithToken[+sel.value]) return App.usersWithToken[+sel.value].bandaiId;
    return null;
}

function wrEventsOf(bandaiId, year) {
    return Object.values(loadCache(bandaiId) || {})
        .filter(e => e && Array.isArray(e.rounds) && e.rounds.length && e._start_datetime && e._start_datetime.startsWith(String(year)))
        .sort((a, b) => a._start_datetime.localeCompare(b._start_datetime));
}

function wrYearsWithData(bandaiId) {
    const ys = new Set();
    for (const e of Object.values(loadCache(bandaiId) || {})) {
        if (e?.rounds?.length && e._start_datetime) ys.add(e._start_datetime.slice(0, 4));
    }
    return [...ys].sort().reverse();
}

function wrPlayersWithData() {
    return Object.entries(App.usernameMap || {})
        .filter(([id]) => wrYearsWithData(id).length)
        .sort((a, b) => String(a[1]).localeCompare(String(b[1])));
}

// ── Motor de estatísticas ────────────────────────────────────────────────────

function wrCompute(bandaiId, year) {
    const evs = wrEventsOf(bandaiId, year);
    if (!evs.length) return null;

    const rounds = [];
    for (const ev of evs) {
        const rs = [...ev.rounds].sort((a, b) => Number(a.round_no) - Number(b.round_no));
        for (const r of rs) rounds.push({ r, ev });
    }
    const W = rounds.filter(x => x.r.is_win).length;
    const L = rounds.length - W;
    const winRate = rounds.length ? W / rounds.length * 100 : 0;

    // Ano anterior (só se houver amostra mínima)
    let prevWinRate = null;
    const prev = wrEventsOf(bandaiId, year - 1);
    const prevRounds = prev.flatMap(e => e.rounds);
    if (prevRounds.length >= 20) prevWinRate = prevRounds.filter(r => r.is_win).length / prevRounds.length * 100;

    // Resultados por torneio
    const ranked = evs.filter(e => (e._rank ?? e.user?.rank) != null)
        .map(e => ({ ev: e, rank: Number(e._rank ?? e.user.rank), field: e._applicant_count || e._capacity || null }));
    ranked.sort((a, b) => a.rank - b.rank || (b.field || 0) - (a.field || 0));
    const best = ranked[0] || null;
    const wins1 = ranked.filter(x => x.rank === 1).length;
    const top4  = ranked.filter(x => x.rank <= 4).length;
    const perfect = evs.filter(e => e.rounds.every(r => r.is_win)).length;

    // Calendário
    const months = Array(12).fill(0), days = Array(7).fill(0);
    for (const e of evs) {
        const d = wrLocalDate(e._start_datetime);
        months[d.getMonth()]++; days[d.getDay()]++;
    }
    const topMonth = months.indexOf(Math.max(...months));
    const topDay   = days.indexOf(Math.max(...days));

    // Lojas
    const stores = {};
    for (const { r, ev } of rounds) {
        const s = ev._store_name || null; if (!s) continue;
        stores[s] ??= { name: s, events: new Set(), w: 0, l: 0 };
        stores[s].events.add(ev._event_id);
        r.is_win ? stores[s].w++ : stores[s].l++;
    }
    const storeList = Object.values(stores).map(s => ({ ...s, events: s.events.size })).sort((a, b) => b.events - a.events || (b.w + b.l) - (a.w + a.l));

    // Sequências
    let curW = 0, bestW = 0, bestWEnd = null, bestWLen = 0, curL = 0, worstL = 0;
    for (const { r, ev } of rounds) {
        if (r.is_win) { curW++; curL = 0; if (curW > bestW) { bestW = curW; bestWEnd = ev._start_datetime; } }
        else          { curL++; curW = 0; if (curL > worstL) worstL = curL; }
    }
    // início da melhor sequência
    let streakStart = null;
    if (bestW) {
        let run = 0, startIdx = 0;
        for (let i = 0; i < rounds.length; i++) {
            if (rounds[i].r.is_win) { if (run === 0) startIdx = i; run++; if (run === bestW && rounds[i].ev._start_datetime === bestWEnd) { streakStart = rounds[startIdx].ev._start_datetime; break; } }
            else run = 0;
        }
    }

    // Oponentes
    const opps = {};
    for (const { r } of rounds) {
        const o = r.opponent_users?.[0]; const pid = o?.membership_number;
        if (!pid || pid === bandaiId || /^GUEST/i.test(pid)) continue;
        opps[pid] ??= { id: pid, name: App.usernameMap?.[pid] || o.player_name || pid, w: 0, l: 0 };
        r.is_win ? opps[pid].w++ : opps[pid].l++;
    }
    const oppList = Object.values(opps);
    const faced   = oppList.filter(o => o.w + o.l >= 2).sort((a, b) => (b.w + b.l) - (a.w + a.l) || b.w - a.w);
    const rival   = faced[0] || null;
    const nemesis = oppList.filter(o => o.l - o.w >= 2).sort((a, b) => (b.l - b.w) - (a.l - a.w))[0] || null;
    const victim  = oppList.filter(o => o.w - o.l >= 2).sort((a, b) => (b.w - b.l) - (a.w - a.l))[0] || null;

    // Comparação com os demais jogadores mapeados
    const team = [];
    for (const id of Object.keys(App.usernameMap || {})) {
        const e = wrEventsOf(id, year);
        if (!e.length) continue;
        const rs = e.flatMap(x => x.rounds);
        team.push({ id, events: e.length, rounds: rs.length, wr: rs.filter(r => r.is_win).length / rs.length * 100 });
    }
    let teamRank = null;
    if (team.length >= 3 && team.some(t => t.id === bandaiId)) {
        const byEv = [...team].sort((a, b) => b.events - a.events);
        const evRank = byEv.findIndex(t => t.id === bandaiId) + 1;
        const qual = team.filter(t => t.rounds >= 30).sort((a, b) => b.wr - a.wr);
        const wrIdx = qual.findIndex(t => t.id === bandaiId);
        teamRank = { n: team.length, evRank, wrRank: wrIdx >= 0 ? wrIdx + 1 : null, wrN: qual.length };
    }

    // Inscrições: moedas vêm em formatos variados (R$, BRL, brl, BR, vazio) → tudo isso é real
    const spent = {}; let paidEvents = 0, freeEvents = 0, priciest = null;
    for (const e of evs) {
        const fee = Number(e._entry_fee);
        if (!Number.isFinite(fee) || fee <= 0) { if (e._entry_fee != null) freeEvents++; continue; }
        const raw = String(e._entry_fee_currency || '').trim().toUpperCase();
        const cur = (!raw || /^(R\$|BRL|BR|\d+)$/.test(raw)) ? 'BRL' : raw;
        spent[cur] = (spent[cur] || 0) + fee; paidEvents++;
        if (cur === 'BRL' && (!priciest || fee > priciest.fee)) priciest = { fee, ev: e };
    }

    const bounty = W * 1_000_000 + top4 * 5_000_000 + wins1 * 20_000_000;

    const d = {
        bandaiId, year, name: App.usernameMap?.[bandaiId] || bandaiId,
        events: evs.length, rounds: rounds.length, W, L, winRate, prevWinRate,
        hours: Math.round(rounds.length * WR_MIN_PER_ROUND / 60),
        first: evs[0], last: evs[evs.length - 1],
        best, wins1, top4, perfect, months, days, topMonth, topDay,
        stores: storeList, topStore: storeList[0] || null,
        bestW, streakStart, streakEnd: bestWEnd, worstL,
        rival, nemesis, victim, teamRank, bounty, spent, paidEvents, freeEvents, priciest,
        lp: null, // preenchido por wrLoadLogPose
    };
    d.persona = wrPersona(d);
    return d;
}

function wrPersona(d) {
    const share = d.topStore ? d.topStore.events / d.events : 0;
    if (d.winRate >= 60 && d.rounds >= 40) return { title: 'O Predador', text: 'Poucos escapam de você na mesa. Quando senta, geralmente é para vencer.', why: `${wrPct(d.winRate)}% de vitórias em ${wrInt(d.rounds)} partidas` };
    if (d.top4 >= 3)    return { title: 'O Colecionador de troféus', text: 'Você não só joga: você chega às fases finais, de novo e de novo.', why: `${d.top4} vezes no top 4` };
    if (d.events >= 40) return { title: 'O Grinder', text: 'Seu fim de semana tem mesa marcada. Ritmo de quem vive o jogo.', why: `${d.events} torneios no ano` };
    if (d.stores.length >= 6) return { title: 'O Viajante', text: 'Cada loja é uma ilha nova no seu mapa. Você joga onde o jogo estiver.', why: `${d.stores.length} lojas diferentes` };
    if (share >= 0.6 && d.events >= 10) return { title: 'O Guardião da loja', text: 'Você tem um porto fixo e todo mundo ali sabe quem você é.', why: `${Math.round(share * 100)}% dos torneios na ${d.topStore.name}` };
    if (d.bestW >= 7)   return { title: 'O Imparável', text: 'Quando a maré vira a seu favor, ninguém segura.', why: `${d.bestW} vitórias seguidas` };
    return { title: 'O Navegante', text: 'Torneio a torneio, você segue sua rota. O ano foi mais um trecho da Grand Line.', why: `${d.events} torneios e ${wrInt(d.rounds)} partidas` };
}

// Log Pose: líder, dado e ordem de jogo (opcional — depende do jogador registrar)
async function wrLoadLogPose(d) {
    d.lp = null;
    try {
        await _trnLoadLeaders();
        const user = await window._authUserPromise;
        const isMe = user?.bandaiName && user.bandaiName.toLowerCase() === String(d.name).toLowerCase();
        const url = isMe ? `${AUTH_BASE}/my-matches` : `${AUTH_BASE}/matches-by-name/${encodeURIComponent(d.name)}`;
        const res = await fetch(url, { credentials: 'include' });
        if (!res.ok) return;
        const matches = (await res.json()).filter(m => m.date && m.date.startsWith(String(d.year)));
        if (!matches.length) return;

        const leaders = {};
        let withDice = 0, diceWon = 0, first = [0, 0], second = [0, 0];
        for (const m of matches) {
            for (const r of (m.rounds || [])) {
                if (r.type === 'bye' || r.won == null) continue;
                if (m.leaderId) {
                    leaders[m.leaderId] ??= { id: m.leaderId, w: 0, l: 0, tourneys: new Set() };
                    r.won ? leaders[m.leaderId].w++ : leaders[m.leaderId].l++;
                    leaders[m.leaderId].tourneys.add(m.id);
                }
                if (r.wonDice != null) { withDice++; if (r.wonDice) diceWon++; }
                if (r.wentFirst === true)  { first[1]++;  if (r.won) first[0]++; }
                if (r.wentFirst === false) { second[1]++; if (r.won) second[0]++; }
            }
        }
        const list = Object.values(leaders).map(l => ({
            ...l, tourneys: l.tourneys.size, games: l.w + l.l,
            name: TRN_LEADERS.find(x => x.id === l.id)?.name || l.id,
        })).filter(l => l.games > 0).sort((a, b) => b.games - a.games);
        d.lp = {
            leaders: list,
            dice: withDice >= 10 ? { total: withDice, won: diceWon } : null,
            order: (first[1] + second[1] >= 10) ? { first, second } : null,
        };
    } catch (e) { console.warn('[Wrapped] Log Pose indisponível:', e); }
}

// ── Slides ───────────────────────────────────────────────────────────────────

const wrNum = (to, dec = 0, suffix = '') =>
    `<span class="wr-num" data-to="${to}" data-dec="${dec}" data-suffix="${suffix}">0${suffix}</span>`;

function wrBuildSlides(d) {
    const S = [];
    const first = d.name.split(/\s+/)[0];

    S.push({ theme: 'deep', dur: 4800, html: `
        <div class="wr-intro-year">${d.year}</div>
        <p class="wr-big">${wrEsc(first)}, o seu ano no OPTCG.</p>
        <p class="wr-sub">Toque para avançar. Segure para pausar.</p>
        <svg class="wr-waves" viewBox="0 0 400 120" preserveAspectRatio="none" aria-hidden="true">
            <path d="M0 40 Q50 10 100 40 T200 40 T300 40 T400 40 V120 H0Z" fill="#0f8f87" opacity=".55"/>
            <path d="M0 70 Q50 42 100 70 T200 70 T300 70 T400 70 V120 H0Z" fill="#ff6b2c" opacity=".9"/>
            <path d="M0 98 Q50 74 100 98 T200 98 T300 98 T400 98 V120 H0Z" fill="#f3ead2"/>
        </svg>` });

    S.push({ theme: 'flame', html: `
        <p class="wr-line">Você disputou</p>
        <div class="wr-hero">${wrNum(d.events)}</div>
        <p class="wr-line">torneios e jogou</p>
        <div class="wr-hero wr-hero-md">${wrNum(d.rounds)}</div>
        <p class="wr-line">partidas.</p>
        <p class="wr-sub">Dá cerca de ${wrInt(d.hours)} horas de mesa, contando ${WR_MIN_PER_ROUND} minutos por rodada.</p>` });

    const brl = d.spent.BRL || 0;
    const others = Object.entries(d.spent).filter(([c]) => c !== 'BRL');
    if (brl > 0 || others.length) {
        const main = brl > 0;
        const per = main ? brl / Math.max(1, d.paidEvents - others.length) : 0;
        S.push({ theme: 'ink', html: `
            <p class="wr-line">Em inscrições, você investiu</p>
            <div class="wr-hero wr-hero-money">${main ? 'R$ ' + wrNum(brl) : others.map(([c, v]) => c + ' ' + wrNum(v)).join(' + ')}</div>
            <p class="wr-line">${d.paidEvents} torneio${d.paidEvents > 1 ? 's' : ''} pago${d.paidEvents > 1 ? 's' : ''}${d.freeEvents ? ` e ${d.freeEvents} gratuito${d.freeEvents > 1 ? 's' : ''}` : ''}.</p>
            ${main ? `<p class="wr-sub">Média de R$ ${wrInt(per)} por inscrição${d.W ? `, ou R$ ${wrInt(brl / d.W)} por vitória` : ''}.</p>` : ''}
            ${main && others.length ? `<p class="wr-sub">Mais ${others.map(([c, v]) => wrInt(v) + ' ' + c).join(' e ')} em outras moedas.</p>` : ''}
            ${d.priciest && d.priciest.fee >= per * 2 ? `<p class="wr-sub">A mais cara: R$ ${wrInt(d.priciest.fee)} em ${wrEsc(d.priciest.ev._event_name || 'um torneio')}.</p>` : ''}` });
    }

    const delta = d.prevWinRate != null ? d.winRate - d.prevWinRate : null;
    const C = 2 * Math.PI * 54;
    S.push({ theme: 'sea', html: `
        <p class="wr-line">Suas vitórias</p>
        <div class="wr-ring">
            <svg viewBox="0 0 120 120" aria-hidden="true">
                <circle cx="60" cy="60" r="54" class="wr-ring-bg"/>
                <circle cx="60" cy="60" r="54" class="wr-ring-fg" style="--c:${C.toFixed(1)};--to:${(C * (1 - d.winRate / 100)).toFixed(1)}"/>
            </svg>
            <div class="wr-ring-n">${wrNum(d.winRate.toFixed(1), 1, '%')}</div>
        </div>
        <p class="wr-big">${d.W} vitórias, ${d.L} derrotas.</p>
        ${delta != null ? `<p class="wr-sub">${delta >= 0 ? 'Subiu' : 'Caiu'} ${wrPct(Math.abs(delta))} ponto${Math.abs(delta) >= 1.05 ? 's' : ''} percentual${Math.abs(delta) >= 1.05 ? 'is' : ''} em relação a ${d.year - 1}.</p>` : ''}` });

    const maxM = Math.max(...d.months);
    S.push({ theme: 'parch', html: `
        <p class="wr-line">Seu mês foi</p>
        <div class="wr-hero wr-hero-word">${WR_MONTHS[d.topMonth]}</div>
        <p class="wr-line">${d.months[d.topMonth]} torneio${d.months[d.topMonth] > 1 ? 's' : ''} em um mês.</p>
        <div class="wr-bars-chart" role="img" aria-label="Torneios por mês">
            ${d.months.map((n, i) => `<div class="wr-col${i === d.topMonth ? ' top' : ''}"><i style="--h:${maxM ? n / maxM * 100 : 0}%"></i><b>${WR_MONTH_AB[i]}</b></div>`).join('')}
        </div>
        <p class="wr-sub">Você joga mais ${d.topDay === 0 || d.topDay === 6 ? 'aos' : 'às'} ${WR_DAYS[d.topDay]}.</p>` });

    if (d.topStore) {
        const t = d.topStore, tot = t.w + t.l;
        S.push({ theme: 'red', html: `
            <p class="wr-line">Seu porto de origem</p>
            <div class="wr-hero wr-hero-word">${wrEsc(t.name)}</div>
            <p class="wr-line">${t.events} torneio${t.events > 1 ? 's' : ''} lá, com ${t.w} vitórias em ${tot} partidas.</p>
            ${d.stores.length > 1 ? `<p class="wr-sub">No total você passou por ${d.stores.length} lojas diferentes.</p>` : ''}` });
    }

    if (d.best) {
        const b = d.best;
        S.push({ theme: 'gold', html: `
            <p class="wr-line">Sua melhor campanha</p>
            <div class="wr-hero">${wrOrd(b.rank)}</div>
            <p class="wr-line">lugar em</p>
            <p class="wr-big">${wrEsc(b.ev._event_name || 'Torneio')}</p>
            <p class="wr-sub">${wrEsc(b.ev._store_name || '')}${b.ev._store_name ? ', ' : ''}${wrDay(b.ev._start_datetime)}${b.field ? `, entre ${b.field} jogadores` : ''}.</p>
            <p class="wr-sub">${d.top4 ? `Top 4 em ${d.top4} torneio${d.top4 > 1 ? 's' : ''}` : 'Nenhum top 4 neste ano'}${d.wins1 ? `, com ${d.wins1} título${d.wins1 > 1 ? 's' : ''}` : ''}${d.perfect ? ` e ${d.perfect} torneio${d.perfect > 1 ? 's' : ''} sem derrota` : ''}.</p>` });
    }

    if (d.bestW >= 2) {
        S.push({ theme: 'deep', html: `
            <p class="wr-line">Sua maior sequência</p>
            <div class="wr-hero">${wrNum(d.bestW)}</div>
            <p class="wr-line">vitórias seguidas${d.streakStart ? `, de ${wrDay(d.streakStart)} a ${wrDay(d.streakEnd)}` : ''}.</p>
            ${d.worstL >= 3 ? `<p class="wr-sub">E teve uma de ${d.worstL} derrotas. Faz parte do jogo.</p>` : ''}` });
    }

    if (d.rival) {
        const r = d.rival;
        S.push({ theme: 'ink', html: `
            <p class="wr-line">Seu maior rival</p>
            <div class="wr-hero wr-hero-word">${wrEsc(r.name)}</div>
            <p class="wr-line">${r.w + r.l} confrontos: ${r.w} vitória${r.w !== 1 ? 's' : ''} e ${r.l} derrota${r.l !== 1 ? 's' : ''} para você.</p>
            ${d.nemesis && d.nemesis.id !== r.id ? `<p class="wr-sub">Quem mais te venceu: ${wrEsc(d.nemesis.name)} (${d.nemesis.w}–${d.nemesis.l}).</p>` : ''}
            ${d.victim && d.victim.id !== r.id ? `<p class="wr-sub">Quem você mais venceu: ${wrEsc(d.victim.name)} (${d.victim.w}–${d.victim.l}).</p>` : ''}` });
    }

    const lead = d.lp?.leaders?.[0];
    if (lead) {
        const others = d.lp.leaders.slice(1, 4);
        S.push({ theme: 'flame', html: `
            <p class="wr-line">Seu líder do ano</p>
            <div class="wr-card-art"><img src="${_leaderImgUrl(lead.id)}" alt="${wrEsc(lead.name)}" onerror="this.style.display='none'"></div>
            <p class="wr-big">${wrEsc(lead.name)}</p>
            <p class="wr-sub">${lead.games} partidas em ${lead.tourneys} torneio${lead.tourneys > 1 ? 's' : ''}: ${lead.w} vitórias e ${lead.l} derrotas (${wrPct(lead.w / lead.games * 100, 0)}%).</p>
            ${others.length ? `<div class="wr-thumbs">${others.map(o => `<img src="${_leaderImgUrl(o.id)}" alt="${wrEsc(o.name)}" title="${wrEsc(o.name)}, ${o.games} partidas" onerror="this.style.display='none'">`).join('')}</div>` : ''}` });
    }

    if (d.lp?.order || d.lp?.dice) {
        const o = d.lp.order, dc = d.lp.dice;
        const f = o ? o.first[0] / o.first[1] * 100 : null, s = o ? o.second[0] / o.second[1] * 100 : null;
        let head = '', body = '';
        if (o && o.first[1] >= 3 && o.second[1] >= 3) {
            head = f >= s ? 'Você rende mais jogando primeiro.' : 'Você rende mais jogando em segundo.';
            body = `Indo primeiro: ${wrPct(f, 0)}% de vitórias (${o.first[1]} partidas). Indo em segundo: ${wrPct(s, 0)}% (${o.second[1]} partidas).`;
        }
        if (dc) {
            const dp = dc.won / dc.total * 100;
            if (!head) head = dp >= 50 ? 'O dado foi gentil com você.' : 'O dado não foi seu amigo.';
            body += `${body ? ' ' : ''}Você ganhou ${dc.won} de ${dc.total} lançamentos (${wrPct(dp, 0)}%).`;
        }
        if (head) S.push({ theme: 'sea', html: `<p class="wr-line">Primeiro ou segundo?</p><p class="wr-big wr-big-xl">${head}</p><p class="wr-sub">${body}</p>` });
    }

    if (d.teamRank) {
        const t = d.teamRank;
        S.push({ theme: 'parch', html: `
            <p class="wr-line">Entre os ${t.n} jogadores com torneios em ${d.year}, você foi</p>
            <div class="wr-hero">${wrNum(t.evRank)}º</div>
            <p class="wr-line">em torneios disputados.</p>
            ${t.wrRank ? `<p class="wr-sub">E ${wrOrd(t.wrRank)} em aproveitamento, entre ${t.wrN} com 30 partidas ou mais.</p>` : ''}` });
    }

    S.push({ theme: 'red', html: `
        <p class="wr-line">Seu perfil em ${d.year}</p>
        <div class="wr-hero wr-hero-word">${wrEsc(d.persona.title)}</div>
        <p class="wr-big">${wrEsc(d.persona.text)}</p>
        <p class="wr-sub">Por quê: ${wrEsc(d.persona.why)}.</p>` });

    S.push({ theme: 'poster', final: true, html: wrPosterHtml(d) });
    return S;
}

function wrPosterHtml(d) {
    const lead = d.lp?.leaders?.[0];
    return `
    <div class="wr-poster">
        <div class="wr-poster-top">WANTED</div>
        <div class="wr-poster-pic">${lead
            ? `<img src="${_leaderImgUrl(lead.id)}" alt="${wrEsc(lead.name)}" onerror="this.replaceWith(Object.assign(document.createElement('span'),{textContent:'🏴‍☠️'}))">`
            : '<span>🏴‍☠️</span>'}</div>
        <div class="wr-poster-name">${wrEsc(d.name)}</div>
        <div class="wr-poster-bounty">฿ ${wrInt(d.bounty)}</div>
        <div class="wr-poster-stats">
            <div><b>${d.events}</b>torneios</div>
            <div><b>${wrInt(d.rounds)}</b>partidas</div>
            <div><b>${wrPct(d.winRate, 0)}%</b>vitórias</div>
        </div>
        <div class="wr-poster-foot">${wrEsc(d.persona.title)} · Wrapped ${d.year}</div>
    </div>
    <div class="wr-actions">
        <button type="button" class="wr-btn wr-btn-main" onclick="wrShare()">Compartilhar imagem</button>
        <button type="button" class="wr-btn" onclick="closeWrapped()">Fechar</button>
    </div>
    <p class="wr-sub wr-note">A recompensa soma 1 milhão por vitória, 5 milhões por top 4 e 20 milhões por título.</p>`;
}

// ── Player (overlay de stories) ──────────────────────────────────────────────

function wrEnsureOverlay() {
    let ov = document.getElementById('wrOverlay');
    if (ov) return ov;
    ov = document.createElement('div');
    ov.id = 'wrOverlay';
    ov.className = 'wr-overlay';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.setAttribute('aria-label', 'Wrapped');
    ov.innerHTML = `
        <div class="wr-stage" id="wrStage">
            <div class="wr-progress" id="wrProgress"></div>
            <button type="button" class="wr-close" onclick="closeWrapped()" aria-label="Fechar Wrapped">&times;</button>
            <div class="wr-slide" id="wrSlide"></div>
        </div>`;
    document.body.appendChild(ov);

    const stage = ov.querySelector('#wrStage');
    stage.addEventListener('pointerdown', e => {
        if (e.target.closest('button, a')) return;
        WR.paused = true; WR.pressAt = performance.now();
    });
    const release = e => {
        if (!WR.paused) return;
        WR.paused = false;
        if (e.type !== 'pointerup' || e.target.closest('button, a')) return;
        if (performance.now() - WR.pressAt > 260) return; // segurar = só pausar
        const r = stage.getBoundingClientRect();
        (e.clientX - r.left) < r.width * 0.3 ? wrPrev() : wrNext();
    };
    stage.addEventListener('pointerup', release);
    stage.addEventListener('pointercancel', release);
    stage.addEventListener('pointerleave', release);
    ov.addEventListener('pointerdown', e => { if (e.target === ov) closeWrapped(); });
    return ov;
}

function openWrapped() {
    if (!WR.data) return;
    WR.slides = wrBuildSlides(WR.data);
    WR.idx = 0;
    const ov = wrEnsureOverlay();
    document.getElementById('wrProgress').innerHTML = WR.slides.map(() => '<span><i></i></span>').join('');
    ov.classList.add('open');
    document.body.classList.add('wr-lock');
    WR.open = true;
    WR.keyHandler = e => {
        if (e.key === 'Escape') closeWrapped();
        else if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); wrNext(); }
        else if (e.key === 'ArrowLeft') wrPrev();
    };
    document.addEventListener('keydown', WR.keyHandler);
    wrShow(0);
    WR.last = performance.now();
    cancelAnimationFrame(WR.raf);
    WR.raf = requestAnimationFrame(wrTick);
}

function closeWrapped() {
    WR.open = false;
    cancelAnimationFrame(WR.raf);
    document.getElementById('wrOverlay')?.classList.remove('open');
    document.body.classList.remove('wr-lock');
    if (WR.keyHandler) document.removeEventListener('keydown', WR.keyHandler);
}

const wrReduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function wrShow(i) {
    WR.idx = Math.max(0, Math.min(WR.slides.length - 1, i));
    WR.elapsed = 0;
    const s = WR.slides[WR.idx];
    const el = document.getElementById('wrSlide');
    el.className = `wr-slide t-${s.theme}`;
    el.innerHTML = `<div class="wr-body">${s.html}</div>`;
    void el.offsetWidth;
    el.classList.add('in');
    document.querySelectorAll('#wrProgress span').forEach((seg, k) => {
        seg.firstElementChild.style.transform = `scaleX(${k < WR.idx ? 1 : 0})`;
    });
    wrAnimate(el);
}

function wrNext() { WR.idx >= WR.slides.length - 1 ? null : wrShow(WR.idx + 1); }
function wrPrev() { wrShow(WR.idx - 1); }

function wrTick(ts) {
    if (!WR.open) return;
    const s = WR.slides[WR.idx];
    if (!WR.paused) WR.elapsed += ts - WR.last;
    WR.last = ts;
    const dur = s.dur || 6800;
    const seg = document.querySelectorAll('#wrProgress span')[WR.idx]?.firstElementChild;
    if (seg) seg.style.transform = `scaleX(${s.final ? 1 : Math.min(1, WR.elapsed / dur)})`;
    if (!s.final && !wrReduced() && WR.elapsed >= dur) wrNext();
    WR.raf = requestAnimationFrame(wrTick);
}

function wrAnimate(root) {
    const reduce = wrReduced();
    root.querySelectorAll('.wr-num').forEach(n => {
        const to = parseFloat(n.dataset.to), dec = +n.dataset.dec || 0, suf = n.dataset.suffix || '';
        const fmt = v => (dec ? wrPct(v, dec) : wrInt(v)) + suf;
        if (reduce) { n.textContent = fmt(to); return; }
        const t0 = performance.now(), dur = 1300;
        const step = now => {
            if (!n.isConnected) return;
            const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 3);
            n.textContent = fmt(to * e);
            if (p < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    });
}

// ── Compartilhar (PNG 1080×1920 desenhado em canvas) ─────────────────────────

function wrLoadImg(src) {
    return new Promise(res => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => res(img);
        img.onerror = () => res(null);
        img.src = src;
    });
}

async function wrPosterCanvas(d) {
    const W = 1080, H = 1920;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    try { await Promise.all([document.fonts.load('160px "Pirata One"'), document.fonts.load('900 60px Montserrat'), document.fonts.load('600 40px Montserrat')]); } catch {}

    const bg = g.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#0b2a3a'); bg.addColorStop(1, '#06161f');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);

    // papel
    const px = 90, py = 190, pw = 900, ph = 1360;
    g.fillStyle = '#f3ead2'; g.fillRect(px, py, pw, ph);
    g.strokeStyle = '#3b2a14'; g.lineWidth = 10; g.strokeRect(px + 22, py + 22, pw - 44, ph - 44);
    g.lineWidth = 3; g.strokeRect(px + 42, py + 42, pw - 84, ph - 84);

    g.fillStyle = '#3b2a14'; g.textAlign = 'center';
    g.font = '170px "Pirata One", serif'; g.fillText('WANTED', W / 2, py + 230);

    // retrato
    const bx = W / 2 - 250, by = py + 280, bs = 500;
    g.fillStyle = '#d9c9a0'; g.fillRect(bx, by, bs, bs);
    g.lineWidth = 8; g.strokeStyle = '#3b2a14'; g.strokeRect(bx, by, bs, bs);
    const lead = d.lp?.leaders?.[0];
    const img = lead ? await wrLoadImg(_leaderImgUrl(lead.id)) : null;
    if (img) {
        // recorte quadrado centrado na arte
        const s = Math.min(img.width, img.height * 0.85);
        g.drawImage(img, (img.width - s) / 2, img.height * 0.12, s, s, bx + 4, by + 4, bs - 8, bs - 8);
    } else {
        g.font = '260px sans-serif'; g.fillStyle = '#3b2a14'; g.fillText('🏴‍☠️', W / 2, by + bs / 2 + 90);
    }

    // nome
    g.fillStyle = '#3b2a14';
    let fs = 96; g.font = `900 ${fs}px Montserrat, sans-serif`;
    while (g.measureText(d.name.toUpperCase()).width > pw - 140 && fs > 40) { fs -= 4; g.font = `900 ${fs}px Montserrat, sans-serif`; }
    g.fillText(d.name.toUpperCase(), W / 2, by + bs + 115);

    // recompensa
    g.fillStyle = '#b3261e';
    let bf = 110; const btxt = `฿ ${wrInt(d.bounty)}`;
    g.font = `900 ${bf}px Montserrat, sans-serif`;
    while (g.measureText(btxt).width > pw - 140 && bf > 50) { bf -= 4; g.font = `900 ${bf}px Montserrat, sans-serif`; }
    g.fillText(btxt, W / 2, by + bs + 235);

    // estatísticas
    const stats = [[String(d.events), 'torneios'], [wrInt(d.rounds), 'partidas'], [`${wrPct(d.winRate, 0)}%`, 'vitórias']];
    stats.forEach(([v, l], i) => {
        const x = px + pw * (i + 0.5) / 3;
        g.fillStyle = '#3b2a14'; g.font = '900 70px Montserrat, sans-serif'; g.fillText(v, x, py + ph - 190);
        g.font = '600 30px Montserrat, sans-serif'; g.fillText(l, x, py + ph - 145);
    });
    g.font = '600 32px Montserrat, sans-serif'; g.fillStyle = '#6b5434';
    g.fillText(`${d.persona.title} · Wrapped ${d.year}`, W / 2, py + ph - 75);

    // rodapé
    g.fillStyle = '#f3ead2'; g.font = '900 54px Montserrat, sans-serif'; g.fillText('YOKO', W / 2, 1700);
    g.fillStyle = '#8fb3c4'; g.font = '600 30px Montserrat, sans-serif'; g.fillText('Seu ano no One Piece Card Game', W / 2, 1750);
    return c;
}

async function wrShare() {
    const d = WR.data; if (!d) return;
    const btn = document.querySelector('.wr-btn-main');
    if (btn) { btn.disabled = true; btn.textContent = 'Gerando imagem…'; }
    try {
        const canvas = await wrPosterCanvas(d);
        const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
        const file = new File([blob], `wrapped-${d.year}.png`, { type: 'image/png' });
        if (navigator.canShare?.({ files: [file] })) {
            try { await navigator.share({ files: [file], title: `Meu Wrapped ${d.year}` }); return; }
            catch (e) { if (e.name === 'AbortError') return; }
        }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = file.name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Compartilhar imagem'; }
    }
}

// ── Aba "Wrapped" ────────────────────────────────────────────────────────────

function loadWrappedTab() {
    WR.loading = wrLoadTabInner();
    return WR.loading;
}

async function wrLoadTabInner() {
    const el = document.getElementById('wrappedTab');
    if (!el) return;
    el.innerHTML = '<p class="wr-land-msg">Carregando o seu ano…</p>';
    if (typeof CacheStore !== 'undefined' && CacheStore.ready) await CacheStore.ready;
    await Promise.all([loadAllCachesFromServer(), _trnLoadLeaders()]);

    if (!WR.bandaiId) WR.bandaiId = await wrDefaultBandaiId();
    const players = wrPlayersWithData();
    if (!WR.bandaiId || !wrYearsWithData(WR.bandaiId).length) WR.bandaiId = players[0]?.[0] || null;
    if (!WR.bandaiId) {
        el.innerHTML = '<p class="wr-land-msg">Ainda não há torneios sincronizados. Rode "Sync new events" na aba My Stats e volte aqui.</p>';
        return;
    }
    const years = wrYearsWithData(WR.bandaiId);
    const cur = String(new Date().getFullYear());
    if (!WR.year || !years.includes(String(WR.year))) WR.year = +(years.includes(cur) ? cur : years[0]);
    await wrRenderLanding();
}

async function wrRenderLanding() {
    const el = document.getElementById('wrappedTab');
    const years = wrYearsWithData(WR.bandaiId);
    const players = wrPlayersWithData();
    const d = wrCompute(WR.bandaiId, WR.year);
    WR.data = d;
    if (d) await wrLoadLogPose(d);

    el.innerHTML = `
    <div class="wr-land">
        <div class="wr-land-head">
            <h2>Wrapped ${WR.year}</h2>
            <div class="wr-land-pick">
                <label>Jogador
                    <select onchange="wrPickPlayer(this.value)">${players.map(([id, n]) => `<option value="${wrEsc(id)}"${id === WR.bandaiId ? ' selected' : ''}>${wrEsc(n)}</option>`).join('')}</select>
                </label>
                <label>Ano
                    <select onchange="wrPickYear(this.value)">${years.map(y => `<option${+y === WR.year ? ' selected' : ''}>${y}</option>`).join('')}</select>
                </label>
            </div>
        </div>
        ${d ? `
        <div class="wr-land-card">
            <div class="wr-land-poster">
                <div class="wr-land-year">${WR.year}</div>
                <div class="wr-land-name">${wrEsc(d.name)}</div>
                <div class="wr-land-bounty">฿ ${wrInt(d.bounty)}</div>
            </div>
            <div class="wr-land-side">
                <p class="wr-land-lead">${d.events} torneios, ${wrInt(d.rounds)} partidas e ${wrPct(d.winRate)}% de vitórias.</p>
                <p class="wr-land-sub">${wrEsc(d.persona.title)}: ${wrEsc(d.persona.why)}.</p>
                <button type="button" class="wr-btn wr-btn-main" onclick="wrStart()">Ver meu Wrapped</button>
                ${d.lp ? '' : '<p class="wr-land-sub">Registre seus torneios no Log Pose para ver líder, dado e ordem de jogo no Wrapped.</p>'}
            </div>
        </div>` : `<p class="wr-land-msg">Sem torneios com resultados em ${WR.year} para este jogador.</p>`}
    </div>`;
}

function wrPickPlayer(id) {
    WR.bandaiId = id;
    const years = wrYearsWithData(id);
    if (!years.includes(String(WR.year))) WR.year = +years[0];
    wrRenderLanding();
}
function wrPickYear(y) { WR.year = +y; wrRenderLanding(); }


// ── Popup de entrada no dashboard ────────────────────────────────────────────
// Aparece uma vez por sessão quando o jogador tem torneios no ano corrente.
// "Não mostrar mais" grava a escolha no navegador (por ano).

const WR_PROMO_SESSION = y => `wr-promo-seen-${y}`;
const WR_PROMO_OFF     = y => `wr-promo-off-${y}`;

async function wrMaybeShowPromo() {
    try {
        const year = new Date().getFullYear();
        if (sessionStorage.getItem(WR_PROMO_SESSION(year)) || localStorage.getItem(WR_PROMO_OFF(year))) return;
        const user = await window._authUserPromise;
        if (!user) return;
        if (typeof CacheStore !== 'undefined' && CacheStore.ready) await CacheStore.ready;
        // o mapa de nomes chega depois do login; espera até ~20 s
        for (let i = 0; i < 66 && !Object.keys(App.usernameMap || {}).length; i++) await sleep(300);
        await loadAllCachesFromServer();
        const id = await wrDefaultBandaiId();
        if (!id) return;
        const d = wrCompute(id, year);
        if (!d || d.events < 1) return;
        sessionStorage.setItem(WR_PROMO_SESSION(year), '1');
        wrShowPromo(d, id);
    } catch (e) { console.warn('[Wrapped] popup não exibido:', e); }
}

function wrShowPromo(d, id) {
    if (document.getElementById('wrPromo')) return;
    const ov = document.createElement('div');
    ov.id = 'wrPromo';
    ov.className = 'wr-promo';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.setAttribute('aria-labelledby', 'wrPromoTitle');
    ov.innerHTML = `
        <div class="wr-promo-card">
            <button type="button" class="wr-promo-x" aria-label="Fechar">&times;</button>
            <div class="wr-promo-poster" aria-hidden="true">
                <div class="wr-promo-wanted">WANTED</div>
                <div class="wr-promo-flag">🏴‍☠️</div>
                <div class="wr-promo-name">${wrEsc(d.name)}</div>
                <div class="wr-promo-bounty">฿ ${wrNum(d.bounty, 0)}</div>
            </div>
            <div class="wr-promo-copy">
                <h2 id="wrPromoTitle">Seu Wrapped ${d.year} chegou.</h2>
                <p>${d.events} torneios e ${wrInt(d.rounds)} partidas. Veja o seu ano no OPTCG e descubra o valor da sua cabeça.</p>
                <div class="wr-promo-btns">
                    <button type="button" class="wr-btn wr-btn-main wr-promo-go">Ver meu Wrapped</button>
                    <button type="button" class="wr-btn wr-promo-later">Agora não</button>
                </div>
                <button type="button" class="wr-promo-off">Não mostrar mais</button>
            </div>
        </div>`;
    document.body.appendChild(ov);

    const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    ov.addEventListener('pointerdown', e => { if (e.target === ov) close(); });
    ov.querySelector('.wr-promo-x').onclick = close;
    ov.querySelector('.wr-promo-later').onclick = close;
    ov.querySelector('.wr-promo-off').onclick = () => { try { localStorage.setItem(WR_PROMO_OFF(d.year), '1'); } catch {} close(); };
    ov.querySelector('.wr-promo-go').onclick = async () => {
        close();
        WR.bandaiId = id; WR.year = d.year;
        switchTab('wrapped');
        await WR.loading;
        wrStart();
    };
    ov.querySelector('.wr-promo-go').focus();
    wrAnimate(ov);
}

// Destaque "novo" no botão da aba até a primeira visita
function wrMarkTabNew() {
    const btn = document.getElementById('tabWrapped');
    if (!btn || localStorage.getItem('wr-tab-visited')) return;
    btn.classList.add('wr-tab-new');
    btn.addEventListener('click', () => { try { localStorage.setItem('wr-tab-visited', '1'); } catch {} btn.classList.remove('wr-tab-new'); }, { once: true });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { wrMarkTabNew(); wrMaybeShowPromo(); });
else { wrMarkTabNew(); wrMaybeShowPromo(); }


// ── Sincroniza eventos novos antes de gerar o Wrapped ────────────────────────
// Só é possível para jogadores com token no mapa Bandai; para os demais usa o cache.

const WR_SYNC_TIMEOUT_MS = 120_000;
let _wrStarting = false;

async function wrStart() {
    if (_wrStarting) return;
    _wrStarting = true;
    try {
        const user = (App.usersWithToken || []).find(u => u.bandaiId === WR.bandaiId);
        if (user && typeof fetchUserEvents === 'function') await wrSyncWithOverlay(user);
        await wrRenderLanding();           // recalcula com o cache atualizado
        if (WR.data) openWrapped();
    } finally { _wrStarting = false; }
}

async function wrSyncWithOverlay(user) {
    const ov = document.createElement('div');
    ov.className = 'wr-promo wr-sync';
    ov.setAttribute('role', 'alertdialog');
    ov.setAttribute('aria-live', 'polite');
    ov.innerHTML = `
        <div class="wr-sync-card">
            <div class="wr-sync-title">Buscando seus torneios mais recentes…</div>
            <div class="wr-sync-bar"><i></i></div>
            <div class="wr-sync-text">Conectando</div>
        </div>`;
    document.body.appendChild(ov);
    const bar = ov.querySelector('.wr-sync-bar i'), txt = ov.querySelector('.wr-sync-text');
    const onProgress = (text, pct) => {
        txt.textContent = text;
        bar.parentElement.classList.remove('indet');
        bar.style.width = `${Math.max(4, Math.min(100, pct || 0))}%`;
    };
    bar.parentElement.classList.add('indet');
    let failed = null;
    try {
        await Promise.race([
            fetchUserEvents(user, onProgress),
            new Promise((_, rej) => setTimeout(() => rej(new Error('tempo esgotado')), WR_SYNC_TIMEOUT_MS)),
        ]);
    } catch (e) {
        failed = e;
        console.warn('[Wrapped] sync falhou, usando cache salvo:', e);
    }
    if (failed) {
        ov.querySelector('.wr-sync-title').textContent = 'Não deu para sincronizar agora.';
        txt.textContent = 'Vamos usar os dados já salvos.';
        bar.parentElement.classList.remove('indet');
        await sleep(1800);
    }
    ov.remove();
}
