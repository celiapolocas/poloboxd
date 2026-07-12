const TMDB_BASE = 'https://api.themoviedb.org/3';
const IMG_BASE = 'https://image.tmdb.org/t/p/w500';
const OMDB_BASE = 'https://www.omdbapi.com/';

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

let tmdbKey = null;
let omdbKey = null;
let backendUrl = null;
let queue = [];
let currentIndex = 0;
let seenTitles = new Set();     // "title|year" ya valoradas
let allSwipeEntries = [];
let selectedMoods = new Set();
let selectedEra = null;

const el = id => document.getElementById(id);

// ---------- BACKEND (Google Apps Script + Sheet) ----------
const Backend = {
  async getSwipes(){
    const r = await fetch(`${backendUrl}?action=getSwipes`);
    return r.json();
  },
  async getWatchlist(){
    const r = await fetch(`${backendUrl}?action=getWatchlist`);
    return r.json();
  },
  async saveSwipe(entry){
    return fetch(backendUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ type:'swipe', entry })
    });
  },
  async importSwipes(entries){
    return fetch(backendUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ type:'importSwipes', entries })
    });
  },
  async setWatchlist(items){
    return fetch(backendUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ type:'setWatchlist', items })
    });
  }
};

// ---------- INIT ----------
async function init(){
  tmdbKey = CONFIG.TMDB_KEY;
  omdbKey = CONFIG.OMDB_KEY || null;
  backendUrl = CONFIG.BACKEND_URL;

  if(!tmdbKey){
    return showSetupError('Falta CONFIG.TMDB_KEY en config.js');
  }
  if(!backendUrl){
    return showSetupError('Falta CONFIG.BACKEND_URL en config.js (la URL /exec de tu Apps Script)');
  }
  await startApp();
}

function showSetupError(msg){
  el('setupMsg').textContent = msg;
  el('setup').classList.remove('hidden');
}

async function startApp(){
  el('app').classList.remove('hidden');
  setupTabs();
  await loadSeenTitles();
  maybeOfferImport();
  await loadDiscoverQueue();
  renderCard();
  setupMoodFlow();
  setupWatchlistTab();
  renderProfile();
}

// ---------- TABS ----------
function setupTabs(){
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b=>b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(p=>p.classList.remove('active'));
      btn.classList.add('active');
      el('tab-' + btn.dataset.tab).classList.add('active');
      if(btn.dataset.tab === 'perfil') renderProfile();
    });
  });
}

// ---------- CARGA DESDE EL SHEET ----------
async function loadSeenTitles(){
  try{
    allSwipeEntries = await Backend.getSwipes();
    allSwipeEntries.forEach(entry => {
      seenTitles.add(`${(entry.title||'').toLowerCase()}|${entry.year||''}`);
    });
  }catch(e){
    console.error('No se pudo leer el Sheet', e);
    showToast('No pude conectar con el Apps Script — revisa la URL');
  }
}

// ---------- IMPORT LETTERBOXD SEED ----------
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
      const key = `${w.title.toLowerCase()}|${w.year}`;
      if(seenTitles.has(key)) continue;
      let action;
      if(w.rating >= 4){ action='like'; liked++; }
      else if(w.rating !== null && w.rating <= 2.5){ action='dislike'; disliked++; }
      else { action='seen_neutral'; neutral++; }
      const entry = { key, title:w.title, year:w.year, action, source:'letterboxd', rating:w.rating, ts:Date.now() };
      entries.push(entry);
      seenTitles.add(key);
      allSwipeEntries.push(entry);
    }
    await Backend.importSwipes(entries);
    await Backend.setWatchlist(seed.watchlist);
    localStorage.setItem('poloboxd_letterboxd_imported', 'true');
    el('importBtn').classList.add('hidden');
    showToast(`Importado: ${liked} te gustaron, ${disliked} no, ${neutral} neutras`);
    await loadDiscoverQueue();
    renderCard();
    setupWatchlistTab();
  }catch(e){
    console.error(e);
    el('importBtn').textContent = 'importar Letterboxd';
    showToast('No se pudo importar — revisa data/letterboxd-seed.json y la URL del backend');
  }
}

// ---------- DESCUBRIR (swipe) ----------
async function loadDiscoverQueue(){
  const pages = [1,2];
  let results = [];
  for(const p of pages){
    const r1 = await fetch(`${TMDB_BASE}/movie/popular?api_key=${tmdbKey}&language=es-ES&page=${p}`).then(r=>r.json());
    const r2 = await fetch(`${TMDB_BASE}/movie/top_rated?api_key=${tmdbKey}&language=es-ES&page=${p}`).then(r=>r.json());
    if(r1.results) results.push(...r1.results);
    if(r2.results) results.push(...r2.results);
  }
  const map = new Map();
  results.forEach(m => {
    const key = `${(m.title||'').toLowerCase()}|${(m.release_date||'').slice(0,4)}`;
    if(!seenTitles.has(key)) map.set(m.id, m);
  });
  queue = Array.from(map.values()).sort(()=>Math.random()-0.5);
  currentIndex = 0;
}

function renderCard(){
  const stack = el('stack');
  stack.innerHTML = '';
  if(currentIndex >= queue.length){
    stack.innerHTML = `<div class="card"><div class="empty">
      <h2>Por hoy es todo</h2>
      <p>Has repasado el lote. Vuelve más tarde y traigo más candidatas.</p>
    </div></div>`;
    return;
  }
  const movie = queue[currentIndex];
  const card = document.createElement('div');
  card.className = 'card';
  const year = movie.release_date ? movie.release_date.slice(0,4) : '—';
  const poster = movie.poster_path ? `${IMG_BASE}${movie.poster_path}` : '';
  card.innerHTML = `
    <div class="badge like" id="badgeLike">ME GUSTA</div>
    <div class="badge dislike" id="badgeDislike">PASO</div>
    <div class="poster" style="background-image:url('${poster}')"></div>
    <div class="info">
      <h2>${movie.title}</h2>
      <div class="meta"><span>${year}</span><span>★ ${movie.vote_average?.toFixed(1) ?? '—'}</span></div>
      <div class="overview">${movie.overview || 'Sin sinopsis disponible.'}</div>
    </div>`;
  stack.appendChild(card);
  attachDrag(card, movie);
}

function attachDrag(card, movie){
  let startX=0, dx=0, dragging=false;
  const badgeLike = card.querySelector('#badgeLike');
  const badgeDislike = card.querySelector('#badgeDislike');
  const onStart = (x) => { dragging=true; startX=x; };
  const onMove = (x) => {
    if(!dragging) return;
    dx = x-startX;
    card.style.transform = `translate(${dx}px, 0) rotate(${dx/18}deg)`;
    badgeLike.style.opacity = Math.max(0, Math.min(1, dx/80));
    badgeDislike.style.opacity = Math.max(0, Math.min(1, -dx/80));
  };
  const onEnd = () => {
    if(!dragging) return; dragging=false;
    if(dx > 100) resolveCard('like', movie, card);
    else if(dx < -100) resolveCard('dislike', movie, card);
    else { card.style.transform=''; badgeLike.style.opacity=0; badgeDislike.style.opacity=0; }
  };
  card.addEventListener('touchstart', e => onStart(e.touches[0].clientX), {passive:true});
  card.addEventListener('touchmove', e => onMove(e.touches[0].clientX), {passive:true});
  card.addEventListener('touchend', onEnd);
  card.addEventListener('mousedown', e => onStart(e.clientX));
  window.addEventListener('mousemove', e => onMove(e.clientX));
  window.addEventListener('mouseup', onEnd);
}

async function resolveCard(action, movie, card){
  if(card){
    const flyX = action==='like' ? 500 : action==='dislike' ? -500 : 0;
    card.style.transition = 'transform .3s ease, opacity .3s ease';
    card.style.transform = `translate(${flyX}px, -30px) rotate(${flyX/18}deg)`;
    card.style.opacity = '0';
  }
  if(movie){
    const year = movie.release_date ? movie.release_date.slice(0,4) : '';
    const key = `${movie.title.toLowerCase()}|${year}`;
    const entry = { key, id:movie.id, title:movie.title, year, action, genre_ids:movie.genre_ids||[], source:'app', ts:Date.now() };
    allSwipeEntries.push(entry);
    seenTitles.add(key);
    Backend.saveSwipe(entry).catch(()=>showToast('No se pudo guardar en el Sheet'));
  }
  currentIndex++;
  setTimeout(renderCard, 200);
}

el('btnLike').addEventListener('click', () => resolveCard('like', queue[currentIndex]));
el('btnDislike').addEventListener('click', () => resolveCard('dislike', queue[currentIndex]));
el('btnSkip').addEventListener('click', () => resolveCard('skip', queue[currentIndex]));
el('btnInterested').addEventListener('click', () => resolveCard('interested', queue[currentIndex]));

// ---------- HOY: recomendación por mood ----------
function setupMoodFlow(){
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

    const params = new URLSearchParams({
      api_key: tmdbKey, language:'es-ES', sort_by:'vote_average.desc',
      'vote_count.gte': '150', include_adult:'false'
    });
    if(genreIds.size) params.set('with_genres', Array.from(genreIds).join('|'));
    if(selectedEra && ERA_RANGES[selectedEra]){
      params.set('primary_release_date.gte', ERA_RANGES[selectedEra][0]);
      params.set('primary_release_date.lte', ERA_RANGES[selectedEra][1]);
    }

    const keyword = el('keywordInput').value.trim();
    if(keyword){
      const kwRes = await fetch(`${TMDB_BASE}/search/keyword?api_key=${tmdbKey}&query=${encodeURIComponent(keyword)}`).then(r=>r.json());
      if(kwRes.results && kwRes.results.length){
        params.set('with_keywords', kwRes.results[0].id);
      }
    }

    let results = [];
    for(const page of [1,2,3]){
      params.set('page', page);
      const r = await fetch(`${TMDB_BASE}/discover/movie?${params.toString()}`).then(r=>r.json());
      if(r.results) results.push(...r.results);
    }
    const candidates = results.filter(m => {
      const year = m.release_date ? m.release_date.slice(0,4) : '';
      return !seenTitles.has(`${(m.title||'').toLowerCase()}|${year}`);
    });
    if(!candidates.length){
      showToast('No encontré nada nuevo con esos filtros, prueba a quitar alguno');
      return;
    }
    const pick = candidates[Math.floor(Math.random()*Math.min(8, candidates.length))];
    await renderRecommendation(pick);
  }catch(e){
    console.error(e);
    showToast('Algo falló buscando la recomendación');
  }finally{
    el('findRec').disabled = false;
    el('findRec').textContent = 'Buscar recomendación';
  }
}

async function renderRecommendation(movie){
  const year = movie.release_date ? movie.release_date.slice(0,4) : '—';
  const poster = movie.poster_path ? `${IMG_BASE}${movie.poster_path}` : '';
  let ratingsHtml = `<span class="rating-pill">TMDB ★ ${movie.vote_average?.toFixed(1) ?? '—'}</span>`;

  if(omdbKey){
    try{
      const omdb = await fetch(`${OMDB_BASE}?apikey=${omdbKey}&t=${encodeURIComponent(movie.title)}&y=${year}`).then(r=>r.json());
      if(omdb && omdb.Response === 'True' && omdb.Ratings){
        omdb.Ratings.forEach(r => {
          const label = r.Source === 'Internet Movie Database' ? 'IMDb' : r.Source === 'Rotten Tomatoes' ? 'RT' : r.Source;
          ratingsHtml += `<span class="rating-pill">${label} ${r.Value}</span>`;
        });
      }
    }catch(e){ /* sin OMDb, seguimos solo con TMDB */ }
  }

  el('recResult').innerHTML = `
    <div class="rec-card">
      <div class="poster" style="background-image:url('${poster}')"></div>
      <div class="body">
        <h3>${movie.title}</h3>
        <div class="meta">${year}</div>
        <div class="overview">${movie.overview || 'Sin sinopsis disponible.'}</div>
        <div class="ratings-row">${ratingsHtml}</div>
        <div class="rec-actions">
          <button id="recAnother">Otra</button>
          <button class="primary" id="recSave">Vista y me gustó</button>
        </div>
      </div>
    </div>`;
  el('recResult').classList.remove('hidden');
  el('recAnother').addEventListener('click', findRecommendation);
  el('recSave').addEventListener('click', async () => {
    await resolveCard('like', movie, null);
    showToast('Guardada en tu perfil');
  });
}

// ---------- PENDIENTES ----------
async function setupWatchlistTab(){
  const grid = el('watchlistGrid');
  let items;
  try{
    items = await Backend.getWatchlist();
  }catch(e){
    grid.innerHTML = `<div class="empty"><h2>Sin conexión</h2><p>No pude leer la watchlist del Sheet.</p></div>`;
    return;
  }
  if(!items || !items.length){
    grid.innerHTML = `<div class="empty"><h2>Sin pendientes aún</h2><p>Importa tu Letterboxd desde el botón de arriba para traer tu watchlist.</p></div>`;
    return;
  }
  items = items.slice(0, 30);
  grid.innerHTML = items.map(i => `
    <div class="grid-item" data-title="${i.title}" data-year="${i.year}">
      <div class="gi-title">${i.title} (${i.year})</div>
    </div>`).join('');
  items.forEach(async (i, idx) => {
    try{
      const r = await fetch(`${TMDB_BASE}/search/movie?api_key=${tmdbKey}&language=es-ES&query=${encodeURIComponent(i.title)}&year=${i.year}`).then(r=>r.json());
      const m = r.results && r.results[0];
      if(m && m.poster_path){
        const node = grid.children[idx];
        if(node) node.insertAdjacentHTML('afterbegin', `<img src="${IMG_BASE}${m.poster_path}" alt="${i.title}">`);
      }
    }catch(e){}
  });
}

// ---------- PERFIL ----------
function renderProfile(){
  const count = a => allSwipeEntries.filter(e=>e.action===a).length;
  el('profileBody').innerHTML = `
    <div class="row"><span>Vistas y te gustaron</span><strong>${count('like')}</strong></div>
    <div class="row"><span>Vistas y no te gustaron</span><strong>${count('dislike')}</strong></div>
    <div class="row"><span>Vistas, sin decidir</span><strong>${count('seen_neutral')}</strong></div>
    <div class="row"><span>Te interesan (sin ver)</span><strong>${count('interested')}</strong></div>
    <div class="row"><span>Pasaste de largo</span><strong>${count('skip')}</strong></div>
    <div class="row"><span>Total valoradas</span><strong>${allSwipeEntries.length}</strong></div>
  `;
}

function showToast(msg){
  const t = el('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(()=>t.classList.remove('show'), 2600);
}

init();
