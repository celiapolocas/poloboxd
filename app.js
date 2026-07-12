const TMDB_BASE = 'https://api.themoviedb.org/3';
const IMG_BASE = 'https://image.tmdb.org/t/p/w500';
const BACKDROP_BASE = 'https://image.tmdb.org/t/p/w780';
const PROFILE_BASE = 'https://image.tmdb.org/t/p/w185';
const LOGO_BASE = 'https://image.tmdb.org/t/p/w45';
const OMDB_BASE = 'https://www.omdbapi.com/';

const GENRE_TABLE = `28 Acción, 12 Aventura, 16 Animación, 35 Comedia, 80 Crimen, 99 Documental,
18 Drama, 10751 Familia, 14 Fantasía, 36 Historia, 27 Terror, 10402 Música,
9648 Misterio, 10749 Romance, 878 Ciencia ficción, 53 Suspense, 10752 Bélica, 37 Western`;

const GENRE_MAP = {
  movie: {28:'Acción',12:'Aventura',16:'Animación',35:'Comedia',80:'Crimen',99:'Documental',18:'Drama',10751:'Familia',14:'Fantasía',36:'Historia',27:'Terror',10402:'Música',9648:'Misterio',10749:'Romance',878:'Ciencia ficción',10770:'Película de TV',53:'Suspense',10752:'Bélica',37:'Western'},
  tv: {10759:'Acción y aventura',16:'Animación',35:'Comedia',80:'Crimen',99:'Documental',18:'Drama',10751:'Familia',10762:'Infantil',9648:'Misterio',10763:'Noticias',10764:'Reality',10765:'Ciencia ficción',10766:'Telenovela',10767:'Talk',10768:'Guerra y política',37:'Western'}
};

let tmdbKey = null;
let omdbKey = null;
let backendUrl = null;
let queue = [];
let currentIndex = 0;
let seenKeys = new Set();       // "media_type|title|year"
let allSwipeEntries = [];       // parseadas, con extra (media_type, poster_path, genre_ids)
let discoverType = 'all';       // all | movie | tv
let pendientesType = 'all';
let pendingRatingItem = null;

const el = id => document.getElementById(id);
const itemKey = (item) => `${item.media_type||'movie'}|${(item.title||'').toLowerCase()}|${item.year||''}`;

// ---------- TMDB helpers ----------
async function tmdbGet(path, params={}){
  const usp = new URLSearchParams({ api_key: tmdbKey, language:'es-ES', ...params });
  const r = await fetch(`${TMDB_BASE}${path}?${usp.toString()}`);
  return r.json();
}
function normalizeItem(raw, mediaType){
  return {
    id: raw.id,
    media_type: mediaType,
    title: mediaType==='movie' ? raw.title : raw.name,
    year: ((mediaType==='movie' ? raw.release_date : raw.first_air_date) || '').slice(0,4),
    poster_path: raw.poster_path || '',
    overview: raw.overview || '',
    vote_average: raw.vote_average,
    genre_ids: raw.genre_ids || []
  };
}
function genreNames(item){
  const map = GENRE_MAP[item.media_type] || GENRE_MAP.movie;
  return (item.genre_ids||[]).slice(0,2).map(id => map[id]).filter(Boolean);
}

// ---------- BACKEND (Google Apps Script + Sheet) ----------
const Backend = {
  async getSwipes(){ return fetch(`${backendUrl}?action=getSwipes`).then(r=>r.json()); },
  async saveSwipe(entry){
    return fetch(backendUrl, { method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'}, body: JSON.stringify({ type:'swipe', entry }) });
  },
  async importSwipes(entries){
    return fetch(backendUrl, { method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'}, body: JSON.stringify({ type:'importSwipes', entries }) });
  }
};

function packExtra(item){
  return JSON.stringify({ genre_ids: item.genre_ids||[], media_type: item.media_type||'movie', poster_path: item.poster_path||'' });
}
function unpackExtra(raw){
  try{
    const o = JSON.parse(raw);
    if(Array.isArray(o)) return { genre_ids:o, media_type:'movie', poster_path:'' };
    if(o && typeof o==='object') return { genre_ids:o.genre_ids||[], media_type:o.media_type||'movie', poster_path:o.poster_path||'' };
  }catch(e){}
  return { genre_ids:[], media_type:'movie', poster_path:'' };
}

// ---------- INIT ----------
async function init(){
  tmdbKey = CONFIG.TMDB_KEY;
  omdbKey = CONFIG.OMDB_KEY || null;
  backendUrl = CONFIG.BACKEND_URL;
  if(!tmdbKey) return showSetupError('Falta CONFIG.TMDB_KEY en config.js');
  if(!backendUrl) return showSetupError('Falta CONFIG.BACKEND_URL en config.js');
  await startApp();
}
function showSetupError(msg){ el('setupMsg').textContent = msg; el('setup').classList.remove('hidden'); }

async function startApp(){
  el('app').classList.remove('hidden');
  setupTabs();
  setupTypeFilters();
  await loadAllSwipes();
  maybeOfferImport();
  await loadDiscoverQueue();
  renderCard();
  setupActionBar();
  setupChatFlow();
  setupWatchlistTab();
  setupModal();
}

function setupTabs(){
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b=>b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(p=>p.classList.remove('active'));
      btn.classList.add('active');
      el('tab-' + btn.dataset.tab).classList.add('active');
      el('typeFilterDescubrir').classList.toggle('hidden', btn.dataset.tab !== 'descubrir');
      if(btn.dataset.tab === 'pendientes') setupWatchlistTab();
    });
  });
}

function setupTypeFilters(){
  document.querySelectorAll('#typeFilterDescubrir .type-chip').forEach(chip => {
    chip.addEventListener('click', async () => {
      document.querySelectorAll('#typeFilterDescubrir .type-chip').forEach(c=>c.classList.remove('active'));
      chip.classList.add('active');
      discoverType = chip.dataset.type;
      await loadDiscoverQueue();
      renderCard();
    });
  });
  document.querySelectorAll('#typeFilterPendientes .type-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('#typeFilterPendientes .type-chip').forEach(c=>c.classList.remove('active'));
      chip.classList.add('active');
      pendientesType = chip.dataset.type;
      setupWatchlistTab();
    });
  });
}

// ---------- CARGA DESDE EL SHEET ----------
async function loadAllSwipes(){
  try{
    const raw = await Backend.getSwipes();
    allSwipeEntries = raw.map(r => {
      const extra = unpackExtra(r.genre_ids);
      return { ...r, ...extra };
    });
    allSwipeEntries.forEach(e => seenKeys.add(`${e.media_type}|${(e.title||'').toLowerCase()}|${e.year||''}`));
  }catch(e){
    console.error('No se pudo leer el Sheet', e);
    showToast('No pude conectar con el Apps Script — revisa la URL');
  }
}

// ---------- IMPORT LETTERBOXD (solo swipes, nunca watchlist) ----------
function maybeOfferImport(){
  const done = localStorage.getItem('poloboxd_letterboxd_imported');
  if(done === 'true'){ el('importBtn').classList.add('hidden'); return; }
  el('importBtn').classList.remove('hidden');
  el('importBtn').textContent = 'importar Letterboxd';
  el('importBtn').addEventListener('click', runImport, { once:true });
}
async function runImport(){
  el('importBtn').textContent = 'importando...';
  try{
    const res = await fetch('data/letterboxd-seed.json');
    const seed = await res.json();
    const entries = [];
    let liked=0, disliked=0, neutral=0;
    for(const w of seed.watched){
      const key = `movie|${w.title.toLowerCase()}|${w.year}`;
      if(seenKeys.has(key)) continue;
      let action;
      if(w.rating >= 4){ action='like'; liked++; }
      else if(w.rating !== null && w.rating <= 2.5){ action='dislike'; disliked++; }
      else { action='seen_neutral'; neutral++; }
      const entry = { key, title:w.title, year:w.year, action, source:'letterboxd', rating:w.rating, ts:Date.now(),
        genre_ids: { genre_ids:[], media_type:'movie', poster_path:'' } };
      entries.push(entry);
      seenKeys.add(key);
      allSwipeEntries.push({ ...entry, media_type:'movie', poster_path:'' });
    }
    // NOTA: a propósito NO se importa la watchlist de Letterboxd — Pendientes es solo lo que añadas desde la app.
    await Backend.importSwipes(entries);
    localStorage.setItem('poloboxd_letterboxd_imported', 'true');
    el('importBtn').classList.add('hidden');
    showToast(`Importado: ${liked} te gustaron, ${disliked} no, ${neutral} neutras`);
    await loadDiscoverQueue();
    renderCard();
  }catch(e){
    console.error(e);
    el('importBtn').textContent = 'importar Letterboxd';
    showToast('No se pudo importar — revisa data/letterboxd-seed.json y la URL del backend');
  }
}

// ---------- DESCUBRIR ----------
async function fetchTypeList(mediaType){
  let out = [];
  for(const page of [1,2]){
    const [pop, top] = await Promise.all([
      tmdbGet(`/${mediaType}/popular`, {page}),
      tmdbGet(`/${mediaType}/top_rated`, {page})
    ]);
    (pop.results||[]).forEach(r=>out.push(normalizeItem(r, mediaType)));
    (top.results||[]).forEach(r=>out.push(normalizeItem(r, mediaType)));
  }
  return out;
}
async function loadDiscoverQueue(){
  let results = [];
  if(discoverType === 'all' || discoverType === 'movie') results.push(...await fetchTypeList('movie'));
  if(discoverType === 'all' || discoverType === 'tv') results.push(...await fetchTypeList('tv'));
  const map = new Map();
  results.forEach(item => {
    const k = itemKey(item);
    if(!seenKeys.has(k)) map.set(`${item.media_type}-${item.id}`, item);
  });
  queue = Array.from(map.values()).sort(()=>Math.random()-0.5);
  currentIndex = 0;
}

function renderCard(){
  const stack = el('stack');
  stack.innerHTML = '';
  el('ratingRow').classList.add('hidden');
  el('actionsMain').classList.remove('hidden');
  if(currentIndex >= queue.length){
    stack.innerHTML = `<div class="card"><div class="empty">
      <h2>Por hoy es todo</h2>
      <p>Has repasado el lote. Vuelve más tarde o cambia el filtro de arriba.</p>
    </div></div>`;
    return;
  }
  const item = queue[currentIndex];
  const card = document.createElement('div');
  card.className = 'card';
  const genres = genreNames(item);
  card.innerHTML = `
    <div class="poster" style="background-image:url('${item.poster_path ? IMG_BASE+item.poster_path : ''}')"></div>
    <div class="info">
      <h2>${item.title}</h2>
      <div class="meta">
        <span>${item.year || '—'}</span>
        ${genres.length ? `<span>${genres.join(', ')}</span>` : ''}
        <span class="type-badge">${item.media_type==='tv' ? 'Serie' : 'Película'}</span>
      </div>
      <div class="overview">${item.overview || 'Sin sinopsis disponible.'}</div>
    </div>`;
  stack.appendChild(card);
  card.addEventListener('click', () => openDetail(item));
}

function setupActionBar(){
  el('btnSeen').addEventListener('click', () => {
    if(!queue[currentIndex]) return;
    pendingRatingItem = queue[currentIndex];
    el('actionsMain').classList.add('hidden');
    el('ratingRow').classList.remove('hidden');
  });
  el('ratingCancel').addEventListener('click', () => {
    el('ratingRow').classList.add('hidden');
    el('actionsMain').classList.remove('hidden');
  });
  document.querySelectorAll('.rate-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const rating = parseInt(btn.dataset.rating, 10);
      const action = rating >= 3 ? 'like' : 'dislike';
      await saveEntry(pendingRatingItem, action, rating);
      advanceCard();
    });
  });
  el('btnPending').addEventListener('click', async () => {
    if(!queue[currentIndex]) return;
    await saveEntry(queue[currentIndex], 'interested', null);
    showToast('Añadida a pendientes');
    advanceCard();
  });
  el('btnNotInterested').addEventListener('click', async () => {
    if(!queue[currentIndex]) return;
    await saveEntry(queue[currentIndex], 'skip', null);
    advanceCard();
  });
}

async function saveEntry(item, action, rating){
  const key = itemKey(item);
  const entry = {
    key, id:item.id, title:item.title, year:item.year, action,
    source:'app', rating: rating||'', ts: Date.now(),
    genre_ids: { genre_ids:item.genre_ids||[], media_type:item.media_type||'movie', poster_path:item.poster_path||'' }
  };
  allSwipeEntries = allSwipeEntries.filter(e => itemKey(e) !== key);
  allSwipeEntries.push({ ...entry, media_type:item.media_type||'movie', poster_path:item.poster_path||'' });
  seenKeys.add(key);
  Backend.saveSwipe(entry).catch(()=>showToast('No se pudo guardar en el Sheet'));
}

function advanceCard(){
  currentIndex++;
  renderCard();
}

// ---------- MODAL DE DETALLE ----------
function setupModal(){
  el('modalClose').addEventListener('click', closeModal);
  el('detailModal').addEventListener('click', e => { if(e.target.id === 'detailModal') closeModal(); });
}
function closeModal(){ el('detailModal').classList.add('hidden'); }

async function openDetail(item){
  el('detailModal').classList.remove('hidden');
  el('modalBody').innerHTML = `<div class="empty" style="padding:60px 20px;"><p>Cargando ficha...</p></div>`;
  try{
    const data = await tmdbGet(`/${item.media_type}/${item.id}`, { append_to_response:'credits,watch/providers' });
    const title = item.media_type==='movie' ? data.title : data.name;
    const year = ((item.media_type==='movie' ? data.release_date : data.first_air_date) || '').slice(0,4);
    const backdrop = data.backdrop_path ? `${BACKDROP_BASE}${data.backdrop_path}` : (data.poster_path ? `${IMG_BASE}${data.poster_path}` : '');
    const genreTags = (data.genres||[]).map(g=>`<span class="genre-tag">${g.name}</span>`).join('');
    const cast = ((data.credits && data.credits.cast) || []).slice(0,8).map(c => `
      <div class="cast-item">
        <img src="${c.profile_path ? PROFILE_BASE+c.profile_path : ''}" alt="${c.name}">
        <div class="name">${c.name}</div>
      </div>`).join('');

    const providersData = data['watch/providers'] && data['watch/providers'].results && data['watch/providers'].results.ES;
    let providersHtml = '<p style="font-size:13px; color:var(--ink-soft);">Sin datos de disponibilidad en España.</p>';
    if(providersData){
      const list = [...(providersData.flatrate||[]), ...(providersData.rent||[]), ...(providersData.buy||[])];
      const seen = new Set();
      const chips = list.filter(p => !seen.has(p.provider_name) && seen.add(p.provider_name))
        .map(p => `<div class="provider-chip"><img src="${LOGO_BASE}${p.logo_path}" alt="${p.provider_name}">${p.provider_name}</div>`).join('');
      if(chips) providersHtml = `<div class="providers-row">${chips}</div>`;
    }

    let ratingsHtml = `<span class="rating-pill">TMDB ★ ${data.vote_average?.toFixed(1) ?? '—'}</span>`;
    if(omdbKey){
      try{
        const omdbParams = item.media_type==='tv' ? `type=series&t=${encodeURIComponent(title)}` : `t=${encodeURIComponent(title)}&y=${year}`;
        const omdb = await fetch(`${OMDB_BASE}?apikey=${omdbKey}&${omdbParams}`).then(r=>r.json());
        if(omdb && omdb.Response === 'True' && omdb.Ratings){
          omdb.Ratings.forEach(r => {
            const label = r.Source === 'Internet Movie Database' ? 'IMDb' : r.Source === 'Rotten Tomatoes' ? 'RT' : r.Source;
            ratingsHtml += `<span class="rating-pill">${label} ${r.Value}</span>`;
          });
        }
      }catch(e){}
    }

    const normalized = normalizeItem(item.media_type==='movie' ? data : data, item.media_type);
    normalized.genre_ids = (data.genres||[]).map(g=>g.id);

    el('modalBody').innerHTML = `
      <div class="modal-poster" style="background-image:url('${backdrop}')"></div>
      <div class="modal-body">
        <h2>${title}</h2>
        <div class="meta">${year || '—'} · ${item.media_type==='tv' ? 'Serie' : 'Película'}${data.runtime ? ' · ' + data.runtime + ' min' : ''}${data.number_of_seasons ? ' · ' + data.number_of_seasons + ' temporadas' : ''}</div>
        <div class="genre-tags">${genreTags}</div>
        <div class="ratings-row">${ratingsHtml}</div>
        <div class="overview">${data.overview || 'Sin sinopsis disponible.'}</div>

        <div class="section-label">Reparto</div>
        <div class="cast-row">${cast || '<p style="font-size:12px; color:var(--ink-soft);">Sin datos de reparto.</p>'}</div>

        <div class="section-label">Dónde ver en España</div>
        ${providersHtml}

        <div class="actions-v2" id="modalActionsMain">
          <button class="act-wide act-seen" id="modalBtnSeen">He visto ésta</button>
          <button class="act-wide act-pending" id="modalBtnPending">＋ Pendientes</button>
          <button class="act-wide act-notint" id="modalBtnNotInterested">No me interesa</button>
        </div>
        <div class="rating-row hidden" id="modalRatingRow">
          <button class="rate-btn rate-awful" data-rating="1"><span class="rate-icon">⊘</span>Awful</button>
          <button class="rate-btn rate-meh" data-rating="2"><span class="rate-icon">👎</span>Meh</button>
          <button class="rate-btn rate-good" data-rating="3"><span class="rate-icon">👍</span>Good</button>
          <button class="rate-btn rate-amazing" data-rating="4"><span class="rate-icon">★</span>Amazing</button>
          <button class="rate-cancel" id="modalRatingCancel">Cancelar</button>
        </div>
      </div>`;

    el('modalBtnSeen').addEventListener('click', () => {
      el('modalActionsMain').classList.add('hidden');
      el('modalRatingRow').classList.remove('hidden');
    });
    el('modalRatingCancel').addEventListener('click', () => {
      el('modalRatingRow').classList.add('hidden');
      el('modalActionsMain').classList.remove('hidden');
    });
    el('modalBody').querySelectorAll('.rate-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const rating = parseInt(btn.dataset.rating, 10);
        await saveEntry(normalized, rating>=3?'like':'dislike', rating);
        showToast('Guardado');
        closeModal();
        refreshCurrentTab();
      });
    });
    el('modalBtnPending').addEventListener('click', async () => {
      await saveEntry(normalized, 'interested', null);
      showToast('Añadida a pendientes');
      closeModal();
      refreshCurrentTab();
    });
    el('modalBtnNotInterested').addEventListener('click', async () => {
      await saveEntry(normalized, 'skip', null);
      closeModal();
      refreshCurrentTab();
    });
  }catch(e){
    console.error(e);
    el('modalBody').innerHTML = `<div class="empty" style="padding:60px 20px;"><p>No se pudo cargar la ficha.</p></div>`;
  }
}

function refreshCurrentTab(){
  if(document.getElementById('tab-pendientes').classList.contains('active')) setupWatchlistTab();
  if(document.getElementById('tab-descubrir').classList.contains('active')){
    // si el item actual de la cola cambió de estado, sáltalo
    if(queue[currentIndex] && seenKeys.has(itemKey(queue[currentIndex]))) advanceCard();
  }
}

// ---------- HOY: entrevistador conversacional ----------
let chatHistory = [];
let chatRound = 0;
const MAX_ROUNDS = 3;

function buildProfileSummary(){
  const liked = allSwipeEntries.filter(e => e.action==='like').slice(-25).map(e=>e.title);
  const disliked = allSwipeEntries.filter(e => e.action==='dislike').slice(-15).map(e=>e.title);
  return `Películas que le han gustado: ${liked.join(', ') || 'sin datos aún'}.
Películas que NO le han gustado: ${disliked.join(', ') || 'sin datos aún'}.`;
}

function setupChatFlow(){
  el('chatSend').addEventListener('click', () => sendChatAnswer(el('chatInput').value.trim()));
  el('chatInput').addEventListener('keydown', e => { if(e.key==='Enter') sendChatAnswer(el('chatInput').value.trim()); });
  el('chatRestart').addEventListener('click', restartChat);
  startChat();
}
function restartChat(){
  chatHistory = []; chatRound = 0;
  el('chatLog').innerHTML = '';
  el('recResult').classList.add('hidden');
  el('chatRestart').classList.add('hidden');
  el('chatInput').classList.remove('hidden');
  el('chatSend').classList.remove('hidden');
  startChat();
}
async function startChat(){
  appendMsg('claude', 'Pensando en qué preguntarte...', true);
  const step = await callInterviewer();
  el('chatLog').lastChild.remove();
  handleStep(step);
}
function appendMsg(who, text, thinking){
  const div = document.createElement('div');
  div.className = `msg ${who}`;
  if(thinking) div.style.opacity = '.6';
  div.textContent = text;
  el('chatLog').appendChild(div);
  el('chatLog').scrollTop = el('chatLog').scrollHeight;
}
function handleStep(step){
  if(step.done){
    appendMsg('claude', step.reasoning || 'Creo que tengo algo para ti.');
    el('chatChips').innerHTML = '';
    el('chatInput').classList.add('hidden');
    el('chatSend').classList.add('hidden');
    fetchAndRenderRecommendation(step.tmdb_params || {});
    return;
  }
  appendMsg('claude', step.question);
  el('chatChips').innerHTML = (step.suggested_chips||[]).map(c => `<button class="chip">${c}</button>`).join('');
  document.querySelectorAll('#chatChips .chip').forEach(chip => {
    chip.addEventListener('click', () => sendChatAnswer(chip.textContent));
  });
}
async function sendChatAnswer(answer){
  if(!answer) return;
  appendMsg('user', answer);
  el('chatInput').value = '';
  el('chatChips').innerHTML = '';
  el('chatSend').disabled = true;
  chatHistory.push({ a: answer });
  chatRound++;
  appendMsg('claude', 'Pensando...', true);
  try{
    const step = await callInterviewer();
    el('chatLog').lastChild.remove();
    handleStep(step);
  }catch(e){
    el('chatLog').lastChild.remove();
    appendMsg('claude', 'Se me ha cruzado un cable buscando. ¿Lo intentamos otra vez?');
    console.error(e);
  }finally{
    el('chatSend').disabled = false;
  }
}
async function callInterviewer(){
  const forceFinish = chatRound >= MAX_ROUNDS;
  const historyText = chatHistory.map((h,i) => `Respuesta ${i+1}: ${h.a}`).join('\n') || '(aún no ha respondido nada)';
  const system = `Eres un entrevistador breve que ayuda a alguien a decidir qué película ver hoy (por ahora solo películas, no series).
Conoces sus gustos reales:
${buildProfileSummary()}

Reglas:
- Puedes hacer como máximo ${MAX_ROUNDS} preguntas antes de decidir, y ya llevas ${chatRound}.
- ${forceFinish ? 'Ya no puedes preguntar más: debes terminar ahora (done:true).' : 'Si ya tienes suficiente información, puedes terminar antes de llegar al máximo.'}
- Cada pregunta debe aportar algo nuevo, nunca repitas una dimensión ya cubierta.
- Ofrece 3-4 "suggested_chips" cortos (2-4 palabras), pero el usuario también puede escribir lo que quiera.
- Al terminar, traduce todo a parámetros para /discover/movie de TMDB. IDs de género válidos: ${GENRE_TABLE}.
- Responde SIEMPRE y ÚNICAMENTE con JSON válido, sin texto fuera del JSON, sin backticks:
  {"done": false, "question": "...", "suggested_chips": ["...", "..."]}
  o al terminar:
  {"done": true, "reasoning": "una frase breve y cercana en español", "tmdb_params": {"genre_ids": [num,...], "keyword": "texto o null", "year_from": num|null, "year_to": num|null}}`;

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: 700,
      system,
      messages: [{ role:'user', content: `Conversación hasta ahora:\n${historyText}\n\nResponde con el JSON del siguiente paso.` }]
    })
  });
  const data = await response.json();
  const text = (data.content || []).map(b => b.text || '').join('').replace(/```json|```/g,'').trim();
  return JSON.parse(text);
}

async function fetchAndRenderRecommendation(tmdbParams){
  try{
    const params = new URLSearchParams({ api_key: tmdbKey, language:'es-ES', sort_by:'popularity.desc', 'vote_count.gte':'150', include_adult:'false' });
    if(tmdbParams.genre_ids && tmdbParams.genre_ids.length) params.set('with_genres', tmdbParams.genre_ids.join('|'));
    if(tmdbParams.year_from) params.set('primary_release_date.gte', `${tmdbParams.year_from}-01-01`);
    if(tmdbParams.year_to) params.set('primary_release_date.lte', `${tmdbParams.year_to}-12-31`);
    if(tmdbParams.keyword){
      const kwRes = await fetch(`${TMDB_BASE}/search/keyword?api_key=${tmdbKey}&query=${encodeURIComponent(tmdbParams.keyword)}`).then(r=>r.json());
      if(kwRes.results && kwRes.results.length) params.set('with_keywords', kwRes.results[0].id);
    }
    let results = [];
    for(const page of [1,2,3]){
      params.set('page', page);
      const r = await fetch(`${TMDB_BASE}/discover/movie?${params.toString()}`).then(r=>r.json());
      if(r.results) results.push(...r.results);
    }
    const candidates = results.map(r=>normalizeItem(r,'movie')).filter(item => !seenKeys.has(itemKey(item)));
    if(!candidates.length){
      showToast('No encontré nada nuevo con esos filtros');
      el('chatRestart').classList.remove('hidden');
      return;
    }
    const pick = candidates[Math.floor(Math.random()*Math.min(6, candidates.length))];
    renderRecommendation(pick);
    el('chatRestart').classList.remove('hidden');
  }catch(e){
    console.error(e);
    showToast('Fallo buscando la recomendación en TMDB');
    el('chatRestart').classList.remove('hidden');
  }
}
function renderRecommendation(item){
  el('recResult').innerHTML = `
    <div class="rec-card" id="recCardClick">
      <div class="poster" style="background-image:url('${item.poster_path ? IMG_BASE+item.poster_path : ''}')"></div>
      <div class="body">
        <h3>${item.title}</h3>
        <div class="meta">${item.year || '—'}</div>
        <div class="overview">${item.overview || 'Sin sinopsis disponible.'}</div>
        <div class="ratings-row"><span class="rating-pill">TMDB ★ ${item.vote_average?.toFixed(1) ?? '—'}</span></div>
      </div>
    </div>`;
  el('recResult').classList.remove('hidden');
  el('recCardClick').addEventListener('click', () => openDetail(item));
}

// ---------- PENDIENTES (solo lo añadido desde la app) ----------
function setupWatchlistTab(){
  const grid = el('watchlistGrid');
  let items = allSwipeEntries.filter(e => e.action === 'interested');
  if(pendientesType !== 'all') items = items.filter(e => e.media_type === pendientesType);
  if(!items.length){
    grid.innerHTML = `<div class="empty"><h2>Sin pendientes aún</h2><p>Marca "＋ Pendientes" en Descubrir o en cualquier ficha para que aparezca aquí.</p></div>`;
    return;
  }
  grid.innerHTML = items.slice().reverse().map((i,idx) => `
    <div class="grid-item" data-idx="${idx}">
      ${i.poster_path ? `<img src="${IMG_BASE}${i.poster_path}" alt="${i.title}">` : ''}
      <div class="gi-title">${i.title} (${i.year})</div>
    </div>`).join('');
  const list = items.slice().reverse();
  grid.querySelectorAll('.grid-item').forEach(node => {
    node.addEventListener('click', () => {
      const entry = list[parseInt(node.dataset.idx,10)];
      openDetail({ id:entry.id, media_type:entry.media_type||'movie', title:entry.title, year:entry.year, poster_path:entry.poster_path });
    });
  });
}

function showToast(msg){
  const t = el('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(()=>t.classList.remove('show'), 2600);
}

init();
