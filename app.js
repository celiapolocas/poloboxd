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
  renderProfile();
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
      if(btn.dataset.tab === 'perfil') renderProfile();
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
  const tagPills = [...genres, item.media_type==='tv' ? 'Serie' : 'Película'].map(g=>`<span class="tag-pill">${g}</span>`).join('');
  card.innerHTML = `
    <div class="poster" style="background-image:url('${item.poster_path ? IMG_BASE+item.poster_path : ''}')"></div>
    <div class="info">
      <h2>${item.title}</h2>
      <div class="meta"><span>${item.year || '—'}</span></div>
      <div class="tag-row">${tagPills}</div>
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
          <button class="act-wide act-seen" id="modalBtnSeen"><span class="act-icon">👁</span>He visto ésta</button>
          <button class="act-wide act-pending" id="modalBtnPending"><span class="act-icon">🔖</span>Pendientes</button>
          <button class="act-wide act-notint" id="modalBtnNotInterested"><span class="act-icon">🚫</span>No me interesa</button>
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
  if(document.getElementById('tab-perfil').classList.contains('active')) renderProfile();
  if(document.getElementById('tab-descubrir').classList.contains('active')){
    // si el item actual de la cola cambió de estado, sáltalo
    if(queue[currentIndex] && seenKeys.has(itemKey(queue[currentIndex]))) advanceCard();
  }
}

// ---------- HOY: recomendación por chips fijos (gratis, sin API de Anthropic) ----------
const MOOD_GENRES = {
  ligera: [35, 10751, 16],
  intensa: [53, 80, 10752],
  reflexiva: [18, 99],
  tension: [53, 9648, 27],
  romantica: [10749],
  nostalgica: [18]
};
const ERA_RANGES = {
  reciente: ['2023-01-01', '2026-12-31'],
  '2010s': ['2010-01-01', '2019-12-31'],
  '2000s': ['2000-01-01', '2009-12-31'],
  '90s': ['1990-01-01', '1999-12-31'],
  clasica: ['1920-01-01', '1989-12-31']
};
let selectedMoods = new Set();
let selectedEra = null;

function setupChatFlow(){
  document.querySelectorAll('#moodChips .chip').forEach(chip => {
    chip.addEventListener('click', () => {
      chip.classList.toggle('selected');
      const m = chip.dataset.mood;
      selectedMoods.has(m) ? selectedMoods.delete(m) : selectedMoods.add(m);
    });
  });
  document.querySelectorAll('#eraChips .chip').forEach(chip => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('#eraChips .chip').forEach(c=>c.classList.remove('selected'));
      if(selectedEra === chip.dataset.era){ selectedEra = null; }
      else { chip.classList.add('selected'); selectedEra = chip.dataset.era; }
    });
  });
  el('findRec').addEventListener('click', findRecommendation);
}

async function findRecommendation(){
  el('findRec').disabled = true;
  el('findRec').textContent = 'Buscando...';
  el('recResult').classList.add('hidden');
  try{
    const genreIds = new Set();
    selectedMoods.forEach(m => (MOOD_GENRES[m]||[]).forEach(g=>genreIds.add(g)));

    const params = new URLSearchParams({ api_key: tmdbKey, language:'es-ES', sort_by:'vote_average.desc', 'vote_count.gte':'150', include_adult:'false' });
    if(genreIds.size) params.set('with_genres', Array.from(genreIds).join('|'));
    if(selectedEra && ERA_RANGES[selectedEra]){
      params.set('primary_release_date.gte', ERA_RANGES[selectedEra][0]);
      params.set('primary_release_date.lte', ERA_RANGES[selectedEra][1]);
    }
    const keyword = el('keywordInput').value.trim();
    if(keyword){
      const kwRes = await fetch(`${TMDB_BASE}/search/keyword?api_key=${tmdbKey}&query=${encodeURIComponent(keyword)}`).then(r=>r.json());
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
      showToast('No encontré nada nuevo con esos filtros, prueba a quitar alguno');
      return;
    }
    const pick = candidates[Math.floor(Math.random()*Math.min(8, candidates.length))];
    renderRecommendation(pick);
  }catch(e){
    console.error(e);
    showToast('Algo falló buscando la recomendación');
  }finally{
    el('findRec').disabled = false;
    el('findRec').textContent = 'Buscar recomendación';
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

// ---------- PERFIL (al estilo Lovable, con tus datos reales) ----------
function renderProfile(){
  const seen = allSwipeEntries.filter(e => ['like','dislike','seen_neutral'].includes(e.action));
  const pending = allSwipeEntries.filter(e => e.action === 'interested');
  const rated = allSwipeEntries.filter(e => e.action === 'like' || e.action === 'dislike');

  // géneros favoritos: a partir de lo que le ha gustado
  const liked = allSwipeEntries.filter(e => e.action === 'like');
  const genreCount = {};
  liked.forEach(e => {
    const map = GENRE_MAP[e.media_type] || GENRE_MAP.movie;
    (e.genre_ids||[]).forEach(id => {
      const name = map[id];
      if(name) genreCount[name] = (genreCount[name]||0) + 1;
    });
  });
  const topGenres = Object.entries(genreCount).sort((a,b)=>b[1]-a[1]).slice(0,4);
  const maxCount = topGenres.length ? topGenres[0][1] : 1;

  const genreBarsHtml = topGenres.length ? topGenres.map(([name,count]) => `
    <div class="genre-bar-row">
      <div class="genre-bar-label"><span>${name}</span><span>${Math.round(count/liked.length*100)}%</span></div>
      <div class="genre-bar-track"><div class="genre-bar-fill" style="width:${Math.round(count/maxCount*100)}%"></div></div>
    </div>`).join('') : `<p style="font-size:13px; color:var(--ink-soft);">Aún no hay suficientes "me gusta" con datos de género — sigue valorando en Descubrir.</p>`;

  const recent = seen.slice().sort((a,b)=>(b.ts||0)-(a.ts||0)).slice(0,8);
  const carteleraHtml = recent.length ? recent.map(e => `
    <div class="cartelera-item">
      <div class="poster" data-id="${e.id||''}" data-mt="${e.media_type||'movie'}" data-title="${e.title}" data-year="${e.year}" style="background-image:url('${e.poster_path ? IMG_BASE+e.poster_path : ''}')"></div>
      <div class="cap">${e.title} (${e.year||'—'})</div>
    </div>`).join('') : `<p style="font-size:13px; color:var(--ink-soft);">Nada por aquí todavía.</p>`;

  el('profileBody').innerHTML = `
    <div class="profile-header">
      <div class="profile-avatar">P</div>
      <div><h2>Tu paladar cinéfilo</h2></div>
    </div>
    <p class="profile-tagline">Butaca fija en lo que te ha ido gustando en Poloboxd.</p>

    <div class="profile-stats">
      <div class="profile-stat"><div class="num">${seen.length}</div><div class="label">Vistas</div></div>
      <div class="profile-stat"><div class="num">${pending.length}</div><div class="label">Pendientes</div></div>
      <div class="profile-stat"><div class="num">${rated.length}</div><div class="label">Valoradas</div></div>
    </div>

    <div class="section-label">Géneros favoritos</div>
    ${genreBarsHtml}

    <div class="section-label" style="margin-top:22px;">Últimas de tu cartelera</div>
    <div class="cartelera-row">${carteleraHtml}</div>

    <a class="ghost-btn profile-lb-link" href="https://letterboxd.com/celiapolocas/" target="_blank" rel="noopener">Ver historial completo en Letterboxd ↗</a>
  `;

  el('profileBody').querySelectorAll('.cartelera-item .poster').forEach(node => {
    node.addEventListener('click', () => {
      openDetail({ id:node.dataset.id, media_type:node.dataset.mt, title:node.dataset.title, year:node.dataset.year, poster_path:'' });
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
