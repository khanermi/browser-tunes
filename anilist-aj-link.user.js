// ==UserScript==
// @name         AniList ↔ AJ
// @namespace    local
// @version      1.1
// @description  Привязка тайтлов AJ (otakujoy.fun / animejoy.ru) к AniList. На AniList запоминает 20 последних действий: страница тайтла, попап редактора записи, кнопка «AJ». На странице тайтла AJ без привязки — панель «Какой это тайтл на AniList?» с последними действиями (кроме уже привязанных к другим частям) и кнопкой «Назначить» (каждая часть франшизы привязывается отдельно). С привязкой — кнопка AniList с прогрессом из списка (N/M) и «↻» — переназначить. У привязанного тайтла кнопка «AJ» на AniList открывает его страницу на AJ, а не поиск.
// @match        *://anilist.co/*
// @match        *://otakujoy.fun/*
// @match        *://animejoy.ru/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @updateURL    https://raw.githubusercontent.com/khanermi/browser-tunes/main/anilist-aj-link.user.js
// @downloadURL  https://raw.githubusercontent.com/khanermi/browser-tunes/main/anilist-aj-link.user.js
// ==/UserScript==

(function () {
  'use strict';

  if (window.top !== window) return;

  // Хранилище GM общее для всех сайтов этого скрипта — localStorage у
  // anilist.co и otakujoy.fun свой у каждого, поэтому всё в одном скрипте.
  //   recent: [{id, kind, t}] — свежие первыми, без повторов id, до RECENT_MAX
  //   map:    {<news_id AJ>: {id, t}} — привязка части AJ к тайтлу AniList
  //   user:   ник на AniList (из шапки сайта) — для прогресса из списка
  // С запасом: уже привязанные тайтлы панель пропускает, а показать надо 5.
  const RECENT_MAX = 20;
  const RECENT_SHOWN = 5;
  const GQL = 'https://graphql.anilist.co';

  const getRecent = () => GM_getValue('recent', []);
  const getMap = () => GM_getValue('map', {});

  // news_id части AJ, привязанной к тайтлу AniList (если частей несколько —
  // привязанная последней).
  function linkedNews(id) {
    let best = null;
    for (const [nid, v] of Object.entries(getMap())) if (v.id === id && (!best || v.t > best.t)) best = { nid, t: v.t };
    return best && best.nid;
  }

  // ==================== AniList: что открывал ====================

  function initAniList() {
    function touch(id, kind) {
      id = +id;
      if (!id) return;
      const list = getRecent().filter((x) => x.id !== id);
      list.unshift({ id, kind, t: Date.now() });
      GM_setValue('recent', list.slice(0, RECENT_MAX));
    }

    // Кнопка «AJ» из anilist-aj-button (ячейка в строке, кнопка на карточке,
    // кнопка на странице тайтла) ведёт на поиск otakujoy.fun/#al=<id>. Если
    // тайтл уже привязан к части AJ — подменяем href на её страницу:
    // /index.php?newsid=<id> — DLE отвечает 301 на /<раздел>/<id>-<slug>.html.
    // Подмена — в момент взаимодействия (наведение, нажатие, клик, средняя
    // кнопка, контекстное меню): anilist-aj-button возвращает свой href на
    // каждой мутации DOM. id тайтла запоминаем в data-alj-al — в подменённом
    // href его уже нет.
    function ajLink(target) {
      const a = target.closest && target.closest('a[href*="otakujoy.fun/#"], a[data-alj-al]');
      if (!a) return null;
      if (a.hash.includes('al=')) a.dataset.aljAl = new URLSearchParams(a.hash.slice(1)).get('al') || '';
      const al = +a.dataset.aljAl;
      if (!al) return null;
      const nid = linkedNews(al);
      if (nid) {
        const url = a.origin + '/index.php?newsid=' + nid;
        if (a.href !== url) a.href = url;
        if (a.title !== 'Открыть в AJ') a.title = 'Открыть в AJ';
      }
      return al;
    }
    for (const type of ['mouseover', 'pointerdown', 'contextmenu']) document.addEventListener(type, (e) => ajLink(e.target), true);
    for (const type of ['click', 'auxclick']) {
      document.addEventListener(
        type,
        (e) => {
          if (type === 'auxclick' && e.button !== 1) return;
          const al = ajLink(e.target);
          if (al) touch(al, 'aj');
        },
        true
      );
    }

    // Страница тайтла /anime/<id>/… (SPA — смотрим путь на каждой мутации) и
    // попап редактора записи .list-editor-wrap: id в его DOM нет, кроме имени
    // файла обложки — …/media/anime/cover/medium/bx199221-….jpg («b» без «x»
    // у старых), сверено на 40 тайтлах.
    let lastPath = '';
    let lastEditor = '';
    function scan() {
      const user = document.querySelector('#nav a[href^="/user/"]');
      const name = user && (user.pathname.match(/^\/user\/([^/]+)/) || [])[1];
      if (name && GM_getValue('user', '') !== name) GM_setValue('user', name);

      if (location.pathname !== lastPath) {
        lastPath = location.pathname;
        const m = lastPath.match(/^\/anime\/(\d+)/);
        if (m) touch(m[1], 'page');
      }

      const wrap = document.querySelector('.list-editor-wrap');
      const open = wrap && getComputedStyle(wrap).display !== 'none';
      const img = open && wrap.querySelector('.list-editor .header .cover img');
      const m = img && /\/media\/anime\/cover\/[^/]+\/bx?(\d+)-/.exec(img.src);
      const key = m ? m[1] : '';
      if (key && key !== lastEditor) touch(key, 'editor');
      lastEditor = key;
    }

    let scheduled = false;
    new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        scan();
      });
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
    scan();
  }

  // ==================== AJ: привязка и кнопка ====================

  function initAJ() {
    // Только страница тайтла DLE: /<раздел>/<news_id>-<slug>.html
    const m = location.pathname.match(/^\/[^/]+\/(\d+)-[^/]+\.html$/);
    if (!m || !document.querySelector('.playlists-ajax, #ojx .ojx-watch')) return;
    const newsId = m[1];

    const style = document.createElement('style');
    style.textContent = STYLES;
    document.head.appendChild(style);

    const chip = el('span', { class: 'alj-chip' });
    const panel = el('div', { class: 'alj-panel', role: 'dialog', 'aria-label': 'Привязка к AniList', hidden: true });
    document.body.append(panel);
    let panelOpen = false;

    // Свои кнопки не берут фокус мышью: ajsubs-episode-nav переводит фокус в
    // плеер, только если он на body (как в animejoy-title-ui).
    for (const node of [chip, panel]) node.addEventListener('mousedown', (e) => e.target.closest('button') && e.preventDefault());

    // Кнопка — в строке названия animejoy-title-ui (.ojx-titlerow). Если
    // включён «Обычный вид» (#ojx нет) — плавающая слева внизу.
    function placeChip() {
      const row = document.querySelector('#ojx .ojx-titlerow');
      if (row) {
        if (chip.parentNode !== row) row.append(chip);
        chip.classList.remove('alj-float');
      } else if (!chip.isConnected) {
        chip.classList.add('alj-float');
        document.body.append(chip);
      }
    }

    const media = new Map(); // id → данные AniList (кэш на страницу)
    async function gql(query, variables) {
      const r = await fetch(GQL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables }),
      });
      return r.json();
    }
    async function loadMedia(ids) {
      const need = ids.filter((id) => !media.has(id));
      if (!need.length) return;
      const j = await gql(
        'query($ids:[Int]){Page(perPage:50){media(id_in:$ids,type:ANIME){id title{romaji english} coverImage{medium} format episodes seasonYear startDate{year}}}}',
        { ids: need }
      );
      for (const x of j.data?.Page?.media || []) media.set(x.id, x);
    }
    // Прогресс из списка пользователя (список публичный — без токена). Тайтла
    // нет в списке → errors 404, entry = null.
    async function loadProgress(id) {
      const user = GM_getValue('user', '');
      if (!user) return undefined;
      const j = await gql('query($u:String,$id:Int){MediaList(userName:$u,mediaId:$id){progress status}}', { u: user, id });
      return j.data?.MediaList || null;
    }

    const FORMAT = { TV: 'ТВ', TV_SHORT: 'ТВ', MOVIE: 'Фильм', SPECIAL: 'Спэшл', OVA: 'OVA', ONA: 'ONA', MUSIC: 'Клип' };
    const KIND = { page: 'страница', editor: 'попап', aj: 'кнопка AJ' };
    const STATUS = { CURRENT: '', PLANNING: 'в планах', COMPLETED: '', DROPPED: 'брошено', PAUSED: 'пауза', REPEATING: 'пересмотр' };
    const titleOf = (x) => (x && (x.title.romaji || x.title.english)) || '';
    const metaOf = (x) =>
      [FORMAT[x.format] || x.format, x.seasonYear || x.startDate?.year, x.episodes && x.episodes + ' эп.'].filter(Boolean).join(' · ');

    // ---------- кнопка в строке названия ----------
    let renderSeq = 0;
    async function renderChip() {
      const seq = ++renderSeq;
      const link = getMap()[newsId];
      chip.textContent = '';
      if (!link) {
        chip.append(button('alj-btn alj-ask', 'AniList?', 'Привязать к тайтлу AniList', () => openPanel()));
        placeChip();
        return;
      }
      const a = el('a', {
        class: 'alj-btn alj-al',
        href: 'https://anilist.co/anime/' + link.id + '/',
        target: '_blank',
        rel: 'noopener',
        title: 'Открыть на AniList',
      });
      a.append(el('b', { text: 'AniList' }));
      const prog = el('span', { class: 'alj-prog' });
      a.append(prog);
      chip.append(a, button('alj-btn alj-re', '↻', 'Переназначить тайтл AniList', () => openPanel()));
      placeChip();
      try {
        const [, entry] = await Promise.all([loadMedia([link.id]), loadProgress(link.id)]);
        if (seq !== renderSeq) return;
        const x = media.get(link.id);
        if (x) a.title = titleOf(x) + ' — открыть на AniList';
        const total = x && x.episodes ? x.episodes : '?';
        if (entry === undefined) prog.textContent = '';
        else if (!entry) prog.textContent = 'не в списке';
        else {
          const st = STATUS[entry.status] || '';
          prog.textContent = entry.progress + '/' + total + (st ? ' · ' + st : '');
          a.classList.toggle('alj-done', entry.status === 'COMPLETED');
        }
      } catch (e) {
        console.warn('[AniList ↔ AJ]', e);
      }
    }

    // ---------- панель привязки ----------
    async function renderPanel() {
      const map = getMap();
      const link = map[newsId];
      // Тайтлы, уже привязанные к другим частям AJ, не предлагаем.
      const taken = new Set(Object.entries(map).filter(([nid]) => nid !== newsId).map(([, v]) => v.id));
      const recent = getRecent().filter((r) => !taken.has(r.id)).slice(0, RECENT_SHOWN);
      const head = el('div', { class: 'alj-head' });
      head.append(
        el('div', { class: 'alj-h', text: link ? 'Переназначить тайтл AniList' : 'Какой это тайтл на AniList?' }),
        button('alj-x', '✕', 'Закрыть', closePanel)
      );
      const list = el('div', { class: 'alj-list' });
      panel.textContent = '';
      panel.append(head, el('div', { class: 'alj-sub', text: 'Последнее открытое на AniList' + (taken.size ? ' · без привязанных' : '') }), list);
      if (!recent.length) {
        list.append(el('div', { class: 'alj-empty', text: 'Пусто. Открой тайтл на AniList (страницу, попап или кнопку AJ) — он появится здесь сам.' }));
        return;
      }
      try {
        await loadMedia(recent.map((x) => x.id));
      } catch (e) {
        console.warn('[AniList ↔ AJ]', e);
      }
      list.textContent = '';
      for (const r of recent) {
        const x = media.get(r.id);
        const cur = link && link.id === r.id;
        const item = el('div', { class: 'alj-item' + (cur ? ' alj-cur' : '') });
        const img = el('div', { class: 'alj-img' });
        if (x && x.coverImage?.medium) img.append(el('img', { src: x.coverImage.medium, alt: '', loading: 'lazy' }));
        const body = el('div', { class: 'alj-body' });
        body.append(
          el('a', {
            class: 'alj-t',
            text: titleOf(x) || 'AniList #' + r.id,
            href: 'https://anilist.co/anime/' + r.id + '/',
            target: '_blank',
            rel: 'noopener',
          }),
          el('div', { class: 'alj-m', text: [x && metaOf(x), (KIND[r.kind] || r.kind) + ', ' + ago(r.t)].filter(Boolean).join(' · ') })
        );
        const act = cur
          ? el('span', { class: 'alj-curmark', text: 'Назначен' })
          : button('alj-btn alj-assign', 'Назначить', 'Привязать эту часть AJ к тайтлу', () => assign(r.id));
        item.append(img, body, act);
        list.append(item);
      }
    }

    function assign(id) {
      const map = getMap();
      map[newsId] = { id, t: Date.now() };
      GM_setValue('map', map);
      closePanel();
      renderChip();
    }

    function openPanel() {
      panelOpen = true;
      panel.hidden = false;
      renderPanel();
    }
    function closePanel() {
      panelOpen = false;
      panel.hidden = true;
    }
    document.addEventListener('keydown', (e) => {
      if (panelOpen && e.key === 'Escape') closePanel();
    });

    // AniList в соседней вкладке дописал историю → панель обновляется сама;
    // привязку поменяли в другой вкладке AJ → кнопка тоже.
    GM_addValueChangeListener('recent', () => panelOpen && renderPanel());
    GM_addValueChangeListener('map', () => {
      renderChip();
      if (panelOpen) renderPanel();
    });
    // Вернулся со вкладки AniList — прогресс мог поменяться.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && getMap()[newsId]) renderChip();
    });

    // animejoy-title-ui собирает #ojx на document-start, но на случай гонки —
    // перекладываем кнопку, когда строка названия появится.
    const mo = new MutationObserver(() => {
      if (document.querySelector('#ojx .ojx-titlerow') && chip.parentNode?.classList?.contains('ojx-titlerow') !== true) placeChip();
    });
    mo.observe(document.body, { childList: true });
    setTimeout(() => mo.disconnect(), 10000);

    renderChip();
    if (!getMap()[newsId]) openPanel();
  }

  // ==================== Общее ====================

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'text') node.textContent = v;
      else if (k === 'class') node.className = v;
      else if (v === true) node.setAttribute(k, '');
      else node.setAttribute(k, v);
    }
    node.append(...children.filter(Boolean));
    return node;
  }

  function button(cls, text, title, onClick) {
    const b = el('button', { type: 'button', class: cls, text, title, 'aria-label': title });
    b.addEventListener('click', onClick);
    return b;
  }

  function ago(t) {
    const min = Math.round((Date.now() - t) / 60000);
    if (min < 1) return 'только что';
    if (min < 60) return min + ' мин назад';
    const h = Math.round(min / 60);
    if (h < 24) return h + ' ч назад';
    const d = Math.round(h / 24);
    return d === 1 ? 'вчера' : d + ' дн. назад';
  }

  // Палитра — как у #ojx animejoy-title-ui, но своя: панель живёт в body
  // (и в «Обычном виде», где #ojx нет). z-index ниже псевдо-fullscreen
  // ajsubs-episode-nav (2147483647) и выше шапки сайта.
  const STYLES = `
.alj-chip, .alj-panel {
  --s1: #151821; --s2: #1c202b; --s3: #272c39; --bd: #252a36; --tx: #e8eaf0;
  --mu: #98a0b2; --fa: #666e80; --ac: #8b6cff; --acs: rgba(139, 108, 255, .15); --al: #3db4f2;
  font: 400 13px/1.4 "Golos Text", system-ui, sans-serif; color: var(--tx); text-align: left;
}
.alj-chip { display: inline-flex; align-items: center; gap: 4px; }
.alj-chip.alj-float { position: fixed; left: 16px; bottom: 16px; z-index: 950; }
.alj-chip *, .alj-panel * { box-sizing: border-box; }
.alj-btn { appearance: none; display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px; border: 1px solid var(--bd); border-radius: 999px; background: var(--s2); color: var(--tx); font: inherit; font-size: 12.5px; font-weight: 600; text-decoration: none; white-space: nowrap; cursor: pointer; transition: background .12s, border-color .12s; }
.alj-btn:hover { background: var(--s3); }
.alj-ask { color: var(--mu); border-style: dashed; }
.alj-al b { color: var(--al); font-weight: 700; }
.alj-prog { color: var(--mu); font-weight: 500; }
.alj-prog:empty { display: none; }
.alj-al.alj-done .alj-prog { color: #3fcf8e; }
.alj-re { width: 26px; padding: 0; justify-content: center; color: var(--mu); }
.alj-panel { position: fixed; top: 64px; right: 16px; z-index: 950; width: min(420px, calc(100vw - 32px)); max-height: calc(100vh - 96px); overflow: auto; padding: 12px; border: 1px solid var(--s3); border-radius: 14px; background: var(--s1); box-shadow: 0 16px 40px rgba(0, 0, 0, .55); }
.alj-panel[hidden] { display: none; }
.alj-head { display: flex; align-items: center; gap: 8px; margin-bottom: 2px; }
.alj-h { flex: 1; font-size: 14.5px; font-weight: 700; }
.alj-x { appearance: none; width: 26px; height: 26px; padding: 0; border: 0; border-radius: 50%; background: none; color: var(--fa); font-size: 12px; cursor: pointer; }
.alj-x:hover { background: var(--s3); color: var(--tx); }
.alj-sub { margin: 0 0 8px; color: var(--fa); font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; }
.alj-list { display: flex; flex-direction: column; gap: 6px; }
.alj-empty { padding: 10px 4px; color: var(--mu); }
.alj-item { display: flex; align-items: center; gap: 10px; padding: 6px; border: 1px solid var(--bd); border-radius: 10px; background: var(--s2); }
.alj-item.alj-cur { border-color: var(--ac); background: var(--acs); }
.alj-img { flex: none; width: 38px; aspect-ratio: 230 / 325; overflow: hidden; border-radius: 5px; background: var(--s3); }
.alj-img img { display: block; width: 100%; height: 100%; object-fit: cover; }
.alj-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.alj-t { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; color: var(--tx); font-weight: 600; text-decoration: none; }
.alj-t:hover { color: var(--al); }
.alj-m { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--mu); font-size: 12px; }
.alj-assign { flex: none; background: var(--ac); border-color: var(--ac); color: #fff; }
.alj-assign:hover { background: #7350ff; }
.alj-curmark { flex: none; padding: 0 8px; color: #cdc1ff; font-size: 12px; font-weight: 600; }
`;

  // Запуск — в самом конце: STYLES и прочие const выше уже объявлены (TDZ).
  if (location.hostname === 'anilist.co') initAniList();
  else initAJ();
})();
