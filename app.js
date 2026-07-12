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
let queue = [];
let currentIndex = 0;
let seenTitles = new Set();     // "title|year" ya valoradas
let selectedMoods = new Set();
let selectedEra = null;

const el = id => document.getElementById(id);

// ---------- INIT ----------
async function init(){
  try{
    const t = await window.storage.get('tmdb-key', false);
    const o = await window.storage.get('omdb-key', false).catch(()=>null);
    if(t && t.value){
      tmdbKey = t.value;
      omdbKey = o ? o.value : null;
      await startApp();
      return;
    }
  }catch(e){}
  el('setup').classList.remove('hidden');
}

el('saveKeys').addEventListener('click', async () => {
  const val = el('tmdbKeyInput').value.trim();
  const omdbVal = el('omdbKeyInput').value.trim();
  if(!val){ el('setupError').textContent = 'Necesitas al menos la key de TMDB.'; return; }
  el('saveKeys').disabled = true; el('saveKeys').textContent = 'Comprobando...';
  try{
    const test = await fetch(`${TMDB_BASE}/configuration?api_key=${val}`);
    if(!test.ok) throw new Error('bad key');
    tmdbKey = val;
    omdbKey = omdbVal || null;
    await window.storage.set('tmdb-key', val, false);
    if(omdbKey) await window.storage.set('omdb-key', omdbKey, false);
    el('setup').classList.add('hidden');
    await startApp();
  }catch(e){
    el('setupError').textContent = 'Esa key de TMDB no funcionó, revísala.';
    el('saveKeys').disabled = false; el('saveKeys').textContent = 'Entrar en sala';
  }
});

async function startApp(){
  el('app').classList.remove('hidden');
  setupTabs();
  await loadSeenTitles();
  await maybeOfferImport();
  await loadDiscoverQueue();
  renderCard();
  setupMoodFlow();
  setupWatchlistTab();
  setupProfileTab();
}

// ---------- TABS ----------
function setupTabs(){
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b=>b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(p=>p.classList.remove('active'));
      btn.classList.add('active');
      el('tab-' + btn.dataset.tab).classList.add('active');
    });
  });
}

// ---------- IMPORT LETTERBOXD SEED ----------
async function loadSeenTitles(){
  const list = await window.storage.list('swipe:', false).catch(()=>({keys:[]}));
  for(const k of (list?.keys || [])){
    try{
      const r = await window.storage.get(k, false);
      const entry = JSON.parse(r.value);
      seenTitles.add(`${(entry.title||'').toLowerCase()}|${entry.year||''}`);
    }catch(e){}
  }
}

async function maybeOfferImport(){
  const done = await window.storage.get('letterboxd-imported', false).catch(()=>null);
  if(done && done.value === 'true'){
    el('importBtn').classList.add('hidden');
    return;
  }
  el('importBtn').classList.remove('hidden');
  el('importBtn').textContent = 'importar Letterboxd';
  el('importBtn').addEventListener('click', runImport, { once:true });
}

async function runImport(){
  el('importBtn').textContent = 'importando...';
  try{
    const res = await fetch('data/letterboxd-seed.json');
    const seed = await res.json();
    let liked=0, disliked=0, neutral=0;
    for(const w of seed.watched){
      const key = `${w.title.toLowerCase()}|${w.year}`;
      if(seenTitles.has(key)) continue;
      let action;
      if(w.rating >= 4){ action='like'; liked++; }
      else if(w.rating !== null && w.rating <= 2.5){ action='dislike'; disliked++; }
      else { action='seen_neutral'; neutral++; }
      const entry = { title:w.title, year:w.year, action, source:'letterboxd', rating:w.rating, ts:Date.now() };
      await window.storage.set(`swipe:lb-${btoa(unescape(encodeURIComponent(key))).slice(0,24)}`, JSON.stringify(entry), false);
      seenTitles.add(key);
    }
    await window.storage.set('letterboxd-watchlist', JSON.stringify(seed.watchlist), false);
    await window.storage.set('letterboxd-imported', 'true', false);
    el('importBtn').classList.add('hidden');
    showToast(`Importado: ${liked} te gustaron, ${disliked} no, ${neutral} neutras`);
    await loadDiscoverQueue();
    renderCard();
  }catch(e){
    console.error(e);
    el('importBtn').textContent = 'importar Letterboxd';
    showToast('No se pudo importar, revisa que data/letterboxd-seed.json esté junto al index.html');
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
  let startX=0, startY=0, dx=0, dragging=false;
  const badgeLike = card.querySelector('#badgeLike');
  const badgeDislike = card.querySelector('#badgeDislike');
  const onStart = (x,y) => { dragging=true; startX=x; startY=y; };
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
    const entry = { id:movie.id, title:movie.title, year, action, genre_ids:movie.genre_ids||[], source:'app', ts:Date.now() };
    await window.storage.set(`swipe:${movie.id}`, JSON.stringify(entry), false);
    seenTitles.add(`${movie.title.toLowerCase()}|${year}`);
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
  const stored = await window.storage.get('letterboxd-watchlist', false).catch(()=>null);
  const grid = el('watchlistGrid');
  if(!stored){
    grid.innerHTML = `<div class="empty"><h2>Sin pendientes aún</h2><p>Importa tu Letterboxd desde el botón de arriba para traer tu watchlist.</p></div>`;
    return;
  }
  const items = JSON.parse(stored.value).slice(0, 30);
  grid.innerHTML = items.map(i => `
    <div class="grid-item" data-title="${i.title}" data-year="${i.year}">
      <div class="gi-title">${i.title} (${i.year})</div>
    </div>`).join('');
  // enriquecer con pósters de TMDB, sin bloquear el render inicial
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
async function setupProfileTab(){
  const list = await window.storage.list('swipe:', false).catch(()=>({keys:[]}));
  const entries = [];
  for(const k of (list?.keys || [])){
    try{
      const r = await window.storage.get(k, false);
      entries.push(JSON.parse(r.value));
    }catch(e){}
  }
  const count = a => entries.filter(e=>e.action===a).length;
  el('profileBody').innerHTML = `
    <div class="row"><span>Vistas y te gustaron</span><strong>${count('like')}</strong></div>
    <div class="row"><span>Vistas y no te gustaron</span><strong>${count('dislike')}</strong></div>
    <div class="row"><span>Vistas, sin decidir</span><strong>${count('seen_neutral')}</strong></div>
    <div class="row"><span>Te interesan (sin ver)</span><strong>${count('interested')}</strong></div>
    <div class="row"><span>Pasaste de largo</span><strong>${count('skip')}</strong></div>
    <div class="row"><span>Total valoradas</span><strong>${entries.length}</strong></div>
  `;
}

function showToast(msg){
  const t = el('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(()=>t.classList.remove('show'), 2600);
}

init();
