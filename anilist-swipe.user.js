// ==UserScript==
// @name         AniList Tinder
// @namespace    local
// @version      1.1
// @description  Поиск аниме на AniList по одной карточке, как в Тиндере: обложка, описание и кнопки «Дроп», «Пауза», «Отложить», «Смотрю», «План». Берёт текущую выдачу с её фильтрами, тайтлы из своего списка пропускает; отложенные идут в конец.
// @match        *://anilist.co/*
// @run-at       document-start
// @grant        none
// @updateURL    https://raw.githubusercontent.com/khanermi/browser-tunes/main/anilist-swipe.user.js
// @downloadURL  https://raw.githubusercontent.com/khanermi/browser-tunes/main/anilist-swipe.user.js
// ==/UserScript==

(function () {
  'use strict';

  const LATER_KEY = 'tm-anilist-swipe-later'; // {id: когда отложен}
  const PAGE_SIZE = 20; // карточек на страницу выдачи у сайта
  const LOW = 6; // меньше свежих карточек — грузим следующую страницу
  // Классы anilist-list-filters («Только первые части»): скрытый сиквел и
  // карточка, про которую ещё не известно. Без того скрипта их просто нет.
  const SEQUEL = 'tm-sequel';
  const SEQUEL_WAIT = 'tm-sequel-wait';

  // Порядок = порядок кнопок. dir — куда улетает карточка. hint — кнопка пульта
  // (G20S через input-remapper: ⏯ и OK = Space, ⏮/⏭ = Ctrl+←/→, Back = F):
  // за компом жмут мышью, подписи нужны с дивана.
  const ACTIONS = [
    { id: 'DROPPED', text: 'Дроп', key: 'ArrowLeft', hint: '←', color: 'red', dir: [-1, 0] },
    { id: 'PAUSED', text: 'Пауза', key: 'Space', hint: '⏯', color: 'yellow', dir: [-1, 0] },
    { id: 'LATER', text: 'Отложить', key: 'ArrowDown', hint: '↓', color: 'text-light', dir: [0, 1] },
    { id: 'CURRENT', text: 'Смотрю', key: 'ArrowUp', hint: '↑', color: 'green', dir: [0, -1] },
    { id: 'PLANNING', text: 'План', key: 'ArrowRight', hint: '→', color: 'blue', dir: [1, 0] },
  ];
  const FORMAT = { TV: 'ТВ', TV_SHORT: 'ТВ, короткий', MOVIE: 'Фильм', SPECIAL: 'Спешл', OVA: 'OVA', ONA: 'ONA', MUSIC: 'Клип' };
  const STATUS = { FINISHED: 'завершён', RELEASING: 'выходит', NOT_YET_RELEASED: 'анонс', CANCELLED: 'отменён', HIATUS: 'перерыв' };
  const SEASON = { WINTER: 'зима', SPRING: 'весна', SUMMER: 'лето', FALL: 'осень' };

  const CSS = `
    .tm-swipe-btn {
      padding: 8px 14px; border: 0; border-radius: 6px; cursor: pointer;
      background: rgb(var(--color-blue)); color: #fff; font: 600 13px/18px Overpass, sans-serif;
    }
    .tm-swipe-btn:hover { filter: brightness(1.1); }
    .tm-swipe-btn:focus-visible, .tm-swipe button:focus-visible { outline: 2px solid rgba(var(--color-blue), 0.7); outline-offset: 2px; }
    .tm-swipe {
      position: fixed; inset: 0; z-index: 3000; display: flex; flex-direction: column; align-items: center;
      gap: 16px; padding: 16px 20px 20px; box-sizing: border-box; overflow: hidden;
      background: rgb(var(--color-background)); color: rgb(var(--color-text)); font-family: Overpass, sans-serif;
    }
    .tm-swipe button { font-family: inherit; cursor: pointer; border: 0; }
    .tm-swipe .sw-top { display: flex; align-items: center; gap: 10px; width: 100%; max-width: 1040px; font-size: 13px; }
    .tm-swipe .sw-count { flex: 1; color: rgb(var(--color-text-light)); }
    .tm-swipe .sw-top button {
      display: flex; align-items: center; gap: 9px; padding: 8px 12px; border-radius: 6px; background: rgb(var(--color-foreground)); color: rgb(var(--color-text)); font-size: 13px;
    }
    .tm-swipe .sw-top button:hover:not(:disabled) { color: rgb(var(--color-blue)); }
    .tm-swipe button:disabled { opacity: 0.4; cursor: default; }
    .tm-swipe .sw-stage { flex: 1; min-height: 0; width: 100%; max-width: 1040px; display: flex; align-items: center; justify-content: center; }
    .tm-swipe .sw-card {
      display: grid; grid-template-columns: auto minmax(0, 1fr); width: 100%; height: 100%; max-height: 620px;
      background: rgb(var(--color-foreground)); border-radius: 10px; overflow: hidden; box-shadow: 0 14px 40px rgba(0, 0, 0, 0.35);
    }
    .tm-swipe .sw-cover { height: 100%; min-height: 0; aspect-ratio: 2 / 3; max-width: 42vw; object-fit: cover; display: block; background: rgba(var(--color-text), 0.08); }
    .tm-swipe .sw-info { display: flex; flex-direction: column; gap: 12px; min-height: 0; padding: 26px 28px; box-sizing: border-box; }
    .tm-swipe .sw-title { margin: 0; font-size: 25px; line-height: 1.25; font-weight: 700; }
    .tm-swipe .sw-title a { color: inherit; }
    .tm-swipe .sw-title a:hover { color: rgb(var(--color-blue)); }
    .tm-swipe .sw-meta { display: flex; flex-wrap: wrap; gap: 2px 16px; font-size: 14px; line-height: 1.5; color: rgb(var(--color-text-light)); }
    .tm-swipe .sw-score { font-weight: 700; }
    .tm-swipe .sw-genres { display: flex; flex-wrap: wrap; gap: 6px; }
    .tm-swipe .sw-genres span { padding: 4px 10px; border-radius: 12px; font-size: 12px; background: rgba(var(--color-blue), 0.16); color: rgb(var(--color-text)); }
    .tm-swipe .sw-desc { flex: 1; min-height: 0; overflow-y: auto; white-space: pre-line; font-size: 15px; line-height: 1.6; overscroll-behavior: contain; }
    .tm-swipe .sw-empty { text-align: center; font-size: 17px; line-height: 1.6; color: rgb(var(--color-text-light)); }
    .tm-swipe .sw-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; }
    .tm-swipe .sw-actions button {
      display: flex; align-items: center; justify-content: center; gap: 10px; min-width: 128px; padding: 13px 16px; border-radius: 8px;
      background: rgb(var(--color-foreground)); color: rgb(var(--sw)); font-size: 15px; font-weight: 700; box-shadow: inset 0 0 0 2px rgba(var(--sw), 0.55);
    }
    .tm-swipe .sw-actions button:hover:not(:disabled) { background: rgba(var(--sw), 0.18); }
    .tm-swipe kbd {
      min-width: 14px; padding: 5px 7px; border-radius: 5px; text-align: center;
      background: rgba(var(--color-text), 0.22); color: inherit; font: 700 18px/1 Overpass, sans-serif;
    }
    .tm-swipe .sw-error { padding: 9px 14px; border-radius: 6px; font-size: 14px; background: rgba(var(--color-red), 0.18); }
    .tm-swipe .sw-error:empty { display: none; }
    @media (max-width: 760px) {
      .tm-swipe { gap: 10px; padding: 10px; }
      .tm-swipe .sw-card { grid-template-columns: 1fr; grid-template-rows: 38% minmax(0, 1fr); }
      .tm-swipe .sw-cover { width: 100%; max-width: none; aspect-ratio: auto; object-fit: contain; }
      .tm-swipe .sw-info { padding: 14px; gap: 8px; }
      .tm-swipe .sw-title { font-size: 19px; }
      .tm-swipe .sw-actions { gap: 6px; }
      .tm-swipe .sw-actions button { min-width: 0; padding: 11px; font-size: 13px; }
      .tm-swipe kbd { display: none; }
    }
  `;

  const searchVm = () => document.querySelector('.page-content > .search')?.__vue__;
  const onSearch = () => /^\/search\/anime(\/|$)/.test(location.pathname);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  // ---------- отложенные ----------
  function readLater() {
    try {
      return JSON.parse(localStorage.getItem(LATER_KEY) || '{}') || {};
    } catch {
      return {};
    }
  }
  // Каждый раз с чтением: режим может быть открыт в двух вкладках.
  function setLater(id, at) {
    const all = readLater();
    if (at) all[id] = at;
    else delete all[id];
    try {
      localStorage.setItem(LATER_KEY, JSON.stringify(all));
    } catch {}
  }

  // ---------- состояние открытого режима ----------
  let ui = null; // элементы оверлея; null — закрыт
  let media = new Map(); // id -> данные тайтла
  let order = []; // id из выдачи, в её порядке
  let seen = new Map(); // id -> когда карточка появилась
  let decided = new Map(); // id -> статус, поставленный здесь
  let history = []; // [{id, action, before}] — для «Вернуть»
  let onlyLater = false; // смотрим только отложенные
  let laterReady = false;
  let current = 0;
  let savedSinceLoad = 0;
  let loading = false;
  let saving = Promise.resolve(); // сохранения строго по очереди

  // Очередь: сначала свежие; кончились и грузить нечего — отложенные из этой же
  // выдачи, давно отложенные раньше.
  function queue() {
    const later = readLater();
    const byTime = (ids) => ids.filter((id) => later[id] && !decided.has(id) && media.has(id)).sort((a, b) => later[a] - later[b]);
    if (onlyLater) return { ids: byTime(Object.keys(later).map(Number)), fresh: 0 };
    const fresh = order.filter((id) => !later[id] && !decided.has(id));
    if (fresh.length || !searchVm()?.complete) return { ids: fresh, fresh: fresh.length };
    return { ids: byTime(order), fresh: 0 };
  }

  // Карточки сайта -> очередь. Все данные (описание, жанры, студии) в них уже
  // есть, отдельный запрос не нужен. true — про часть карточек ещё не известно,
  // сиквелы ли это.
  function collect() {
    let waiting = false;
    for (const card of document.querySelectorAll('.search .results > .media-card')) {
      const vm = card.__vue__;
      const m = vm?.media;
      // Пока страница догружается, у карточки бывает пустой media без id.
      if (!m?.id || order.includes(m.id)) continue;
      if (card.classList.contains(SEQUEL)) continue;
      // Сиквелы помечаются через кадр после появления карточки — совсем свежую
      // не берём (pump придёт ещё раз по мутации).
      if (!seen.has(m.id)) seen.set(m.id, performance.now());
      if (card.classList.contains(SEQUEL_WAIT) || performance.now() - seen.get(m.id) < 100) {
        waiting = true;
        continue;
      }
      if (vm.listEntry?.status) continue; // уже в списке
      media.set(m.id, m);
      order.push(m.id);
    }
    return waiting;
  }

  // Следующая страница — методом самого сайта. С «Hide My Anime» сервер
  // отдаёт тайтлы не из списка, и каждый разобранный сдвигает страницы: столько
  // же следующих тайтлов проскочило бы мимо. Поэтому сначала перечитываем
  // хвост уже загруженных страниц.
  async function loadMore() {
    const vm = searchVm();
    if (!vm || loading || vm.loading || vm.complete || vm.displaySearchLanding) return;
    loading = true;
    try {
      await saving;
      const shift = vm.activeFilters['hide my anime'] ? savedSinceLoad : 0;
      savedSinceLoad = 0;
      if (shift && vm.page) {
        vm.loading = true;
        try {
          for (let p = Math.max(1, vm.page - Math.ceil(shift / PAGE_SIZE) + 1); p <= vm.page; p++) await vm.fetchSearchResults(p, 'ANIME');
        } finally {
          vm.loading = false;
        }
        await sleep(150);
        collect();
      }
      vm.paused = false;
      await vm.scrollHandler();
    } catch (err) {
      console.warn('[anilist-swipe] догрузка', err);
    }
    await sleep(300);
    loading = false;
    pump();
  }

  // Отложенные могли прийти из другого поиска — данные берём из публичного
  // API, заодно выкидываем те, что с тех пор попали в список.
  async function loadLater() {
    laterReady = false;
    const ids = Object.keys(readLater()).map(Number);
    const user = document.querySelector('#nav a[href^="/user/"]')?.pathname.split('/')[2] || '';
    const fields =
      'id type title{userPreferred} coverImage{extraLarge large color} description format status season seasonYear startDate{year} episodes duration genres isAdult weightedScore:averageScore studios(isMain:true){nodes{name}}';
    try {
      for (let i = 0; i < ids.length; i += 50) {
        const r = await fetch('https://graphql.anilist.co', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            query: `query($ids:[Int],$user:String){a:Page(perPage:50){media(id_in:$ids){${fields}}} b:Page(perPage:50){mediaList(userName:$user,mediaId_in:$ids){mediaId status}}}`,
            variables: { ids: ids.slice(i, i + 50), user },
          }),
        });
        const data = (await r.json()).data;
        if (!data?.a) throw new Error('HTTP ' + r.status);
        for (const m of data.a.media) if (!media.has(m.id)) media.set(m.id, m);
        for (const e of data.b?.mediaList || []) setLater(e.mediaId, 0);
      }
    } catch (err) {
      console.warn('[anilist-swipe] отложенные', err);
      showError('Не загрузились отложенные: ' + (err.message || err));
    }
    laterReady = true;
    render();
  }

  // Добрать карточки и, если текущей нет, показать следующую.
  let pumpTimer = 0;
  function pump() {
    clearTimeout(pumpTimer);
    pumpTimer = 0;
    if (!ui) return;
    const waiting = collect();
    if (waiting && !pumpTimer) pumpTimer = setTimeout(pump, 200);
    if (!onlyLater && !waiting && queue().fresh < LOW) loadMore();
    if (!current) render();
    else renderTop();
  }

  // ---------- вид ----------
  // В описании HTML (<br>, <i>) и разметка спойлеров ~!…!~.
  function plain(html) {
    const text = String(html || '')
      .replace(/~![\s\S]*?!~/g, '[спойлер]')
      .replace(/\r?\n/g, ' ')
      .replace(/<br\s*\/?>/gi, '\n');
    const doc = new DOMParser().parseFromString(text, 'text/html');
    doc.querySelectorAll('.markdown_spoiler, script, style').forEach((n) => n.replaceWith('[спойлер]'));
    return doc.body.textContent.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  // В данных сайта вместо студии — её id, сама она в entities.
  function studios(m) {
    const s = m.studios;
    const known = searchVm()?.$store.state.entities.studio || {};
    const list = s?.nodes || (s?.edges || []).filter((e) => e.isMain !== false).map((e) => (typeof e.node === 'object' ? e.node : known[e.node]));
    return list.map((x) => x?.name).filter(Boolean).slice(0, 2).join(', ');
  }

  function buildCard(m) {
    const card = el('div', 'sw-card');
    const img = el('img', 'sw-cover');
    img.alt = '';
    img.src = m.coverImage?.extraLarge || m.coverImage?.large || '';
    if (m.coverImage?.color) img.style.backgroundColor = m.coverImage.color;
    const info = el('div', 'sw-info');
    const h = el('h2', 'sw-title');
    const a = el('a', '', m.title?.userPreferred || m.title?.romaji || 'AniList #' + m.id);
    a.href = '/anime/' + m.id;
    a.target = '_blank';
    a.title = 'Открыть страницу тайтла в новой вкладке';
    h.append(a);

    const meta = el('div', 'sw-meta');
    const score = m.weightedScore || m.averageScore;
    if (score) {
      const s = el('span', 'sw-score', score + '%');
      s.style.color = `rgb(var(--color-${score > 74 ? 'green' : score > 59 ? 'orange' : 'red'}))`;
      meta.append(s);
    }
    const year = m.seasonYear || m.startDate?.year;
    meta.append(
      ...[
        FORMAT[m.format] || m.format,
        [SEASON[m.season], year].filter(Boolean).join(' '),
        m.episodes > 1 || (m.episodes && m.format !== 'MOVIE') ? m.episodes + ' эп.' : '',
        m.duration ? m.duration + ' мин.' : '',
        STATUS[m.status],
        studios(m),
      ]
        .filter(Boolean)
        .map((t) => el('span', '', t))
    );
    const genres = el('div', 'sw-genres');
    for (const g of m.genres || []) genres.append(el('span', '', g));
    const desc = el('div', 'sw-desc', plain(m.description) || 'Описания нет.');
    info.append(h, meta, genres, desc);
    card.append(img, info);
    return card;
  }

  function renderTop() {
    const n = Object.keys(readLater()).length;
    ui.count.textContent = (onlyLater ? 'Отложенные' : 'Поиск') + (decided.size ? ' · разобрано ' + decided.size : '');
    ui.later.firstChild.textContent = onlyLater ? 'Назад к поиску' : 'Отложенные: ' + n;
    ui.later.disabled = !onlyLater && !n;
    ui.undo.disabled = !history.length;
  }

  function render() {
    if (!ui) return;
    const { ids } = queue();
    current = ids[0] || 0;
    if (current) {
      ui.stage.replaceChildren(buildCard(media.get(current)));
      for (const id of ids.slice(1, 4)) new Image().src = media.get(id).coverImage?.extraLarge || media.get(id).coverImage?.large || '';
    } else {
      const done = onlyLater ? laterReady : searchVm()?.complete;
      ui.stage.replaceChildren(el('div', 'sw-empty', !done ? 'Загружаю…' : onlyLater ? 'Отложенных больше нет.' : 'Всё, по этим фильтрам больше ничего нет.'));
    }
    for (const b of ui.actions.children) b.disabled = !current;
    renderTop();
  }

  let errorTimer = 0;
  function showError(text) {
    if (!ui) return;
    ui.error.textContent = text;
    clearTimeout(errorTimer);
    errorTimer = setTimeout(() => ui && (ui.error.textContent = ''), 8000);
  }

  function flyAway([x, y]) {
    const card = ui.stage.querySelector('.sw-card');
    if (!card || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Улетает копия поверх, новая карточка уже под ней — нажимать можно сразу.
    const r = card.getBoundingClientRect();
    const ghost = card.cloneNode(true);
    ghost.style.cssText = `position:absolute;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;pointer-events:none;z-index:1`;
    ui.root.append(ghost);
    ghost
      .animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${x * 60}vw, ${y * 70}vh) rotate(${x * 10}deg)`, opacity: 0 }], { duration: 260, easing: 'ease-in' })
      .finished.finally(() => ghost.remove());
  }

  // ---------- действия ----------
  // Сохраняет сам сайт, под текущим входом; при ошибке его действие не
  // бросает, а возвращает false.
  const dispatch = (name, payload) => searchVm().$store.dispatch('medialistEditor/' + name, payload);

  function act(action) {
    if (!ui || !current) return;
    const id = current;
    const step = { id, action: action.id, before: readLater()[id] || 0 };
    history.push(step);
    flyAway(action.dir);
    if (action.id === 'LATER') {
      setLater(id, Date.now());
    } else {
      decided.set(id, action.id);
      setLater(id, 0);
      savedSinceLoad++;
      saving = saving.then(async () => {
        let ok = false;
        try {
          ok = await dispatch('save', { mediaId: id, status: action.id });
        } catch (err) {
          console.warn('[anilist-swipe] сохранение', id, err);
        }
        if (ok) return;
        history = history.filter((x) => x !== step);
        revert(step);
        showError('Не сохранилось: ' + (media.get(id).title?.userPreferred || id) + '. Карточка вернулась.');
        render();
      });
    }
    current = 0;
    pump();
  }

  // Карточка снова первая в очереди.
  function revert(step) {
    decided.delete(step.id);
    setLater(step.id, step.before);
    if (order.includes(step.id)) order = [step.id, ...order.filter((x) => x !== step.id)];
  }

  function undo() {
    const step = history.pop();
    if (!step) return;
    if (step.action === 'LATER') {
      revert(step);
      render();
      return;
    }
    ui.undo.disabled = true;
    saving = saving.then(async () => {
      if (!decided.has(step.id)) return; // не сохранилось — уже вернулась сама
      const list = Object.values(searchVm().$store.state.entities.listEntry || {});
      const entry = list.filter((x) => x && x.mediaId === step.id).pop() || media.get(step.id).mediaListEntry;
      const entryId = typeof entry === 'object' && entry ? entry.id : entry;
      let ok = false;
      try {
        ok = !!entryId && (await dispatch('delete', { id: entryId }));
      } catch (err) {
        console.warn('[anilist-swipe] отмена', step.id, err);
      }
      if (ok) revert(step);
      else {
        history.push(step);
        showError('Не вышло вернуть: ' + (media.get(step.id).title?.userPreferred || step.id));
      }
      render();
    });
  }

  function toggleLater() {
    onlyLater = !onlyLater;
    current = 0;
    render();
    if (onlyLater) loadLater();
    else pump();
  }

  // ---------- открыть и закрыть ----------
  async function open() {
    const vm = searchVm();
    if (ui || !vm) return;
    media = new Map();
    order = [];
    seen = new Map();
    decided = new Map();
    history = [];
    onlyLater = false;
    current = 0;
    savedSinceLoad = 0;

    const root = el('div', 'tm-swipe');
    const top = el('div', 'sw-top');
    const button = (text, title, fn, hint) => {
      const b = el('button');
      b.type = 'button';
      if (title) b.title = title;
      b.append(el('span', '', text), el('kbd', '', hint));
      b.addEventListener('click', fn);
      return b;
    };
    ui = {
      root,
      count: el('div', 'sw-count'),
      undo: button('Вернуть', 'Отменить последнее действие', undo, '⏮'),
      later: button('', 'Посмотреть только отложенные', toggleLater, '⏭'),
      stage: el('div', 'sw-stage'),
      error: el('div', 'sw-error'),
      actions: el('div', 'sw-actions'),
    };
    top.append(ui.count, ui.undo, ui.later, button('Закрыть', 'Закрыть', close, 'Back'));
    for (const a of ACTIONS) {
      const b = button(a.text, '', () => act(a), a.hint);
      b.style.setProperty('--sw', `var(--color-${a.color})`);
      ui.actions.append(b);
    }
    root.append(top, ui.stage, ui.error, ui.actions);
    // Фокус на кнопке мышью не нужен: клавиши ловим на window.
    root.addEventListener('mousedown', (e) => e.target.closest('button') && e.preventDefault());
    document.body.append(root);
    document.documentElement.style.overflow = 'hidden';
    document.activeElement?.blur?.();
    render();

    // Главная поиска — ряды по нескольку карточек, дальше они не грузятся:
    // открываем обычную выдачу Trending.
    if (vm.displaySearchLanding) {
      await vm.$store.dispatch('search/setActiveFilter', { name: 'sort', value: 'TRENDING_DESC' });
      vm.updateRoute();
      for (let i = 0; i < 40 && (searchVm()?.displaySearchLanding || !searchVm()?.page); i++) await sleep(100);
    }
    collect();
    setTimeout(pump, 150);
  }

  function close() {
    if (!ui) return;
    ui.root.remove();
    ui = null;
    document.documentElement.style.overflow = '';
  }

  window.addEventListener(
    'keydown',
    (e) => {
      // Shift+↑/↓ — кнопки 1 и 4 пульта (размер субтитров), не «Смотрю»/«Отложить».
      if (!ui || e.altKey || e.metaKey || e.shiftKey) return;
      let fn = null;
      if (e.ctrlKey) fn = { ArrowLeft: undo, ArrowRight: () => ui.later.disabled || toggleLater() }[e.code];
      else {
        const action = ACTIONS.find((a) => a.key === e.code || (e.code === 'KeyP' && a.id === 'PAUSED'));
        fn = action ? () => act(action) : { Escape: close, KeyF: close, Backspace: undo }[e.code];
      }
      if (!fn) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) fn(); // зажатая стрелка не должна раздать дропы всем подряд
    },
    true
  );

  window.addEventListener('popstate', close); // «Назад» браузера — выдача уже другая

  // ---------- кнопка в поиске ----------
  function syncButton() {
    if (!onSearch()) {
      close();
      document.querySelector('.tm-swipe-btn')?.remove();
      return;
    }
    const filters = document.querySelector('.search .primary-filters');
    if (!filters) return;
    if (!document.getElementById('tm-anilist-swipe')) {
      const style = el('style', '', CSS);
      style.id = 'tm-anilist-swipe';
      document.head.append(style);
    }
    let btn = document.querySelector('.tm-swipe-btn');
    if (!btn) {
      btn = el('button', 'tm-swipe-btn', 'Тиндер');
      btn.type = 'button';
      btn.title = 'Разбирать выдачу по одной карточке';
      btn.addEventListener('click', open);
    }
    // Рядом с галочками anilist-list-filters, если он стоит.
    const bar = document.querySelector('.tm-search-bar');
    if (bar) {
      if (btn.parentElement !== bar) bar.append(btn);
    } else if (!btn.isConnected) filters.after(btn);
  }

  let scheduled = false;
  new MutationObserver((list) => {
    // Новые карточки: ждём, пока anilist-list-filters (раз в кадр) отметит
    // сиквелы, потом забираем. Свои перерисовки не считаем.
    if (ui && list.some((r) => !ui.root.contains(r.target))) {
      clearTimeout(pumpTimer);
      pumpTimer = setTimeout(pump, 120);
    }
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      syncButton();
    });
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  syncButton();
})();
