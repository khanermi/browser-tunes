// ==UserScript==
// @name         AniList List Cards
// @namespace    local
// @version      1.11
// @description  Список аниме/манги AniList, вид карточками: обложка чистая, название, прогресс и оценка — под ней, а не плашкой поверх картинки; обложка — ссылка на тайтл, клик по названию открывает редактор записи (как «…»); смайлики оценки — зелёный/жёлтый/красный; значок пересмотров с числом — в строке прогресса; «+» серии прямо в счётчике, сохранение через 3 с без кликов. В поиске (/search) карточки такие же: прогресс с «+», пересмотры и оценка под названием, клик по названию — редактор, кнопка списка — в углу обложки.
// @match        *://anilist.co/*
// @run-at       document-start
// @grant        none
// @updateURL    https://raw.githubusercontent.com/khanermi/browser-tunes/main/anilist-list-cards.user.js
// @downloadURL  https://raw.githubusercontent.com/khanermi/browser-tunes/main/anilist-list-cards.user.js
// ==/UserScript==

(function () {
  'use strict';

  // Вид «карточки» = .medialist.cards. Карточка .entry-card — 150×210
  // (height в CSS сайта), всё внутри absolute: .cover (картинка + кнопка «…»
  // .edit), .title (плашка снизу, padding-bottom 35px под строку цифр),
  // .progress (слева, «+» по наведению) и .score (справа, смайлик/оценка).
  // Список — грид с grid-template-rows: repeat(auto-fill, 210px), поэтому
  // строки грида тоже надо отпустить, иначе подписи налезают на следующий ряд.
  // .release-status (точка «выходит»), .repeat, .notes остаются absolute
  // от top — к новой высоте карточки не привязаны.
  // Колонки — minmax(150px, 1fr) вместо фиксированных 150px: сетка тянется на
  // всю ширину (особенно с anilist-list-filters, где колонки фильтров нет), а
  // обложка держит пропорцию 150:210 через aspect-ratio (.image — height 100%).
  // Кнопка «…» (.cover > .edit, у сайта top/right 10px, 30×30) — в правый
  // нижний угол обложки; над ней anilist-aj-button ставит кнопку AJ.
  // CSS ждёт .medialist.cards, переходы внутри SPA не важны.
  const COVER_LINK = 'tm-cover-link';
  const CHIP = 'tm-progress-chip';
  const ALWAYS = 'tm-plus-always';
  const DEBOUNCE_MS = 3000;
  // Поиск (1.11): карточки-обложки /search/… и секций его главной. Виды
  // .chart и .table — тоже .media-card, но с другой разметкой, их не трогаем.
  const SEARCH = '.results:not(.chart):not(.table) > .media-card';
  const ROW = 'tm-list-row';
  const css = `
    html body .medialist.cards .list-section .list-entries {
      grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
      grid-template-rows: none;
      grid-auto-rows: auto;
    }
    html body .medialist.cards .entry-card {
      height: auto;
      display: grid;
      grid-template-columns: auto 1fr auto; /* прогресс | пересмотры | оценка */
      grid-template-rows: auto auto auto;
      align-items: center;
      box-shadow: none;
    }
    html body .medialist.cards .entry-card > .cover {
      position: relative;
      grid-area: 1 / 1 / 2 / -1;
      height: auto;
      aspect-ratio: 150 / 210;
      box-shadow: rgba(49, 54, 68, 0.2) 0 2px 20px;
    }
    html body .medialist.cards .entry-card .cover > .${COVER_LINK} {
      position: absolute;
      inset: 0;
      border-radius: 3px;
    }
    html body .medialist.cards .entry-card .cover > .edit {
      top: auto;
      bottom: 10px;
    }
    html body .medialist.cards .entry-card > .title {
      position: static;
      grid-area: 2 / 1 / 3 / -1;
      align-self: start;
      background: none !important; /* у сайта — полупрозрачный цвет обложки */
      border-radius: 0;
      padding: 8px 2px 0;
      font-size: 15.5px; /* у сайта 13px — мелко (1.7–1.8) */
      line-height: 1.25;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      overflow: hidden;
    }
    /* У сайта размер задан и на самой ссылке (13px) — наследуем от .title. */
    html body .medialist.cards .entry-card > .title a {
      font-size: inherit;
      line-height: inherit;
    }
    html body .medialist.cards .entry-card > .progress,
    html body .medialist.cards .entry-card > .score {
      position: static;
      width: auto;
      height: auto;
      padding: 4px 2px 0;
    }
    html body .medialist.cards .entry-card > .progress {
      grid-area: 3 / 1;
      justify-self: start;
    }
    html body .medialist.cards .entry-card > .score {
      grid-area: 3 / 3;
      justify-self: end;
    }
    /* Пересмотры (1.10). У сайта .repeat — span.hover-icon с иконкой ↻
       (svg redo-alt) absolute от top обложки (left 28px, top 12px; с бейджем
       anilist-cover-score — 38px), число только в тултипе по наведению.
       Под обложкой иконка болталась поверх картинки — ставим её в строку
       прогресса, между прогрессом и оценкой, а число рядом пишем сами из
       entry.repeat (data-tm-repeat, см. syncRepeat). При repeat = 0 у сайта
       тот же span, но пустой — места не занимает. */
    html body .medialist.cards .entry-card > .repeat {
      position: static;
      grid-area: 3 / 2;
      justify-self: start;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      margin: 0 0 0 10px;
      padding: 4px 2px 0;
      font-size: 12px;
      font-weight: 500;
      color: rgb(var(--color-text-light));
      filter: none;
      z-index: auto;
    }
    html body .medialist.cards .entry-card > .repeat[data-tm-repeat]::after {
      content: attr(data-tm-repeat);
    }
    /* Оценка смайликами (формат POINT_3): у сайта все три — оранжевые, как
       прогресс. Красим по data-icon из Font Awesome цветами палитры сайта
       (те же --color-green/--color-red, что у бейджа anilist-cover-score,
       и тема их подхватывает). Без .cards — в виде строками тоже. */
    html body .medialist .score > svg[data-icon="smile"] { color: rgb(var(--color-green)); }
    html body .medialist .score > svg[data-icon="meh"] { color: rgb(var(--color-yellow)); }
    html body .medialist .score > svg[data-icon="frown"] { color: rgb(var(--color-red)); }

    /* «+ серия» прямо в счётчике (1.6). Счётчик с «+» сайта — чип, «+»
       виден всегда у Watching/Rewatching (у остальных — по наведению, как у
       сайта). Клик по всему чипу добавляет серию локально, сохранение — через
       ${DEBOUNCE_MS / 1000} с тишины (см. flush ниже). Пока ждём —
       своё число из data-tm-pending (текст Vue прячем font-size: 0, чтобы не
       бороться с его перерисовкой) и полоска-обратный отсчёт снизу. */
    html body :is(.medialist.cards .entry-card, .media-card .${ROW}) > .progress.${CHIP} {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 7px;
      margin: 5px 0 0;
      padding: 3px 4px 3px 10px; /* крупнее сайта (12px) — удобнее попадать (1.7) */
      border-radius: 15px;
      font-size: 15px;
      font-weight: 500;
      background: rgba(var(--color-blue), 0.08);
      cursor: pointer;
      user-select: none;
      transition: background 0.15s;
    }
    html body :is(.medialist.cards .entry-card, .media-card .${ROW}) > .progress.${CHIP}:hover {
      background: rgba(var(--color-blue), 0.18);
    }
    html body :is(.medialist.cards .entry-card, .media-card .${ROW}) > .progress.${CHIP} > .plus-progress {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      border-radius: 50%;
      background: rgba(var(--color-blue), 0.2);
      color: rgb(var(--color-blue));
      font-size: 17px;
      font-weight: 700;
      line-height: 1;
      visibility: hidden;
    }
    html body :is(.medialist.cards .entry-card, .media-card .${ROW}) > .progress.${CHIP}.${ALWAYS} > .plus-progress,
    html body .media-card:hover > .${ROW} > .progress.${CHIP} > .plus-progress,
    html body .medialist.cards .entry-card:hover > .progress.${CHIP} > .plus-progress,
    html body :is(.medialist.cards .entry-card, .media-card .${ROW}) > .progress.${CHIP}[data-tm-pending] > .plus-progress {
      visibility: visible;
    }
    html body :is(.medialist.cards .entry-card, .media-card .${ROW}) > .progress.${CHIP}[data-tm-pending] {
      font-size: 0;
      background: rgba(var(--color-blue), 0.3);
    }
    html body :is(.medialist.cards .entry-card, .media-card .${ROW}) > .progress.${CHIP}[data-tm-pending]::before {
      content: attr(data-tm-pending);
      font-size: 15px;
      font-weight: 600;
      color: rgb(var(--color-text-bright)); /* --color-blue на профиле = акцент, как у прогресса */
    }
    html body :is(.medialist.cards .entry-card, .media-card .${ROW}) > .progress.${CHIP}[data-tm-tick]::after {
      content: '';
      position: absolute;
      left: 10px;
      right: 10px;
      bottom: 0;
      height: 2px;
      border-radius: 1px;
      background: rgb(var(--color-blue));
      transform-origin: left;
    }
    /* Две одинаковые анимации: смена имени перезапускает отсчёт на каждый клик. */
    html body :is(.medialist.cards .entry-card, .media-card .${ROW}) > .progress.${CHIP}[data-tm-tick="a"]::after {
      animation: tm-drain-a ${DEBOUNCE_MS}ms linear forwards;
    }
    html body :is(.medialist.cards .entry-card, .media-card .${ROW}) > .progress.${CHIP}[data-tm-tick="b"]::after {
      animation: tm-drain-b ${DEBOUNCE_MS}ms linear forwards;
    }
    html body :is(.medialist.cards .entry-card, .media-card .${ROW}) > .progress.${CHIP}[data-tm-tick="saving"]::after {
      transform: scaleX(1);
      opacity: 0.4;
    }
    /* ---------- поиск (1.11) ----------
       .media-card — грид 185px: a.cover (265px, внутри .list-btns-wrap с
       кнопкой .btn.open и .quick-actions), a.title, absolute-попап .hover-data;
       третьей строкой — наша .${ROW}. Стили сайта scoped (атрибут весит как
       класс) — html:not(#tm) перебивает их весом id. */
    html:not(#tm) .results.cover:has(> .media-card) {
      grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
      grid-template-rows: none;
      gap: 22px 17px;
    }
    html:not(#tm) ${SEARCH} {
      width: 100%;
      grid-template-rows: auto auto 1fr;
      align-items: start;
    }
    html:not(#tm) ${SEARCH} > .cover {
      height: auto;
      aspect-ratio: 150 / 210;
    }
    html:not(#tm) ${SEARCH} > .title {
      margin: 0;
      padding: 8px 2px 0;
      font-size: 15.5px;
      font-weight: 400;
      line-height: 1.25;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      overflow: hidden;
    }
    /* Кнопка списка сайта («+» / «…», клик — редактор) — квадратом в углу, как
       «…» в списке. Быстрые статусы сайта (Watching/Completed/Planning по
       наведению на неё) раскрываются влево, а не вверх: сверху кнопка AJ. */
    html:not(#tm) ${SEARCH} .list-btns-wrap {
      right: 10px;
      bottom: 10px;
      width: 30px;
      height: 30px;
    }
    html:not(#tm) ${SEARCH} .list-btns-wrap > .btn.open {
      width: 30px;
      height: 30px;
      border-radius: 3px;
      background: rgb(var(--color-blue));
      color: #fff;
    }
    html:not(#tm) ${SEARCH} .quick-actions {
      right: 30px;
      bottom: 0;
      display: flex;
      align-items: center;
      gap: 4px;
      height: 30px;
      margin: 0;
      padding-right: 6px;
    }
    html:not(#tm) ${SEARCH} .quick-actions > .btn { margin: 0; }
    html:not(#tm) ${SEARCH} .quick-actions > .btn::before {
      top: auto;
      right: 0;
      bottom: 34px;
      width: auto;
      white-space: nowrap;
    }
    /* Подсказки — от правого края группы: у левых кнопок их резал бы overflow
       обложки (кнопка с transform — сама containing block, шаг 28 + 4). */
    html:not(#tm) ${SEARCH} .quick-actions > .btn:nth-child(1)::before { right: -64px; }
    html:not(#tm) ${SEARCH} .quick-actions > .btn:nth-child(2)::before { right: -32px; }
    html body .media-card > .${ROW} {
      display: flex;
      align-items: center;
      min-height: 33px;
      padding: 0 2px;
      font-size: 12px;
      font-weight: 500;
      color: rgb(var(--color-text-light));
    }
    html body .media-card > .${ROW} > .progress { color: rgb(var(--color-blue)); }
    html body .media-card > .${ROW} > .progress:not(.${CHIP}) { padding-top: 4px; }
    html body .media-card > .${ROW} > .tm-new { color: rgb(var(--color-text-light)); }
    html body .media-card > .${ROW} > .tm-repeats { margin-left: 10px; padding-top: 4px; }
    html body .media-card > .${ROW} > .tm-score {
      display: flex;
      margin-left: auto;
      padding-top: 4px;
      color: rgb(var(--color-text));
    }
    html body .media-card > .${ROW} > .tm-score > svg { width: 15px; height: 15px; }
    @keyframes tm-drain-a { from { transform: scaleX(1); } to { transform: scaleX(0); } }
    @keyframes tm-drain-b { from { transform: scaleX(1); } to { transform: scaleX(0); } }
  `;

  const style = document.createElement('style');
  style.id = 'tm-anilist-list-cards';
  style.textContent = css;
  (document.head || document.documentElement).appendChild(style);

  // Обложка — ссылка на тайтл. У сайта ссылка только .title a
  // (router-link), .cover > .image — просто div с фоном. Кладём в .cover
  // первым ребёнком <a href> на весь размер: средняя кнопка, Ctrl+клик и
  // «Открыть в новой вкладке» работают сами. Обычный левый клик —
  // vm.$router.push: тайтл без перезагрузки страницы (1.9: не через
  // .title a — её клик теперь открывает редактор, см. ниже).
  // Ссылка первая и без z-index: «…» (.edit), бейдж рейтинга и кнопка AJ
  // (позиционированы, идут после неё) рисуются поверх и кликаются как раньше.
  // Vue переиспользует карточки — href сверяем на каждом проходе.
  function titleLink(card) {
    return card.querySelector(':scope > .title a[href]');
  }

  function sync() {
    for (const card of document.querySelectorAll('.medialist.cards .entry-card')) {
      const cover = card.querySelector(':scope > .cover');
      if (!cover) continue;
      const href = titleLink(card)?.getAttribute('href');
      let a = cover.querySelector(':scope > .' + COVER_LINK);
      if (!href) {
        a?.remove();
        continue;
      }
      if (!a) {
        a = document.createElement('a');
        a.className = COVER_LINK;
        a.tabIndex = -1; // с клавиатуры — по названию, дубль не нужен
        a.setAttribute('aria-hidden', 'true');
        a.addEventListener('click', (e) => {
          if (!plainClick(e)) return;
          const vm = cardVm(a.closest('.entry-card'));
          if (!vm?.$router) return; // нет Vue — пусть браузер идёт по href
          e.preventDefault();
          vm.$router.push(a.getAttribute('href'));
        });
      }
      if (cover.firstElementChild !== a) cover.prepend(a);
      if (a.getAttribute('href') !== href) a.setAttribute('href', href);
      syncProgress(card);
      syncRepeat(card);
    }
  }

  // ==================== поиск (1.11) ====================
  // В данных поиска у записи списка есть только id и status — прогресс,
  // оценку и пересмотры берём сами: Page.mediaList(userName, mediaId_in),
  // публично, до 50 карточек за запрос. Чего в ответе нет — того нет в списке.
  const entries = new Map(); // id тайтла -> {status, progress, repeat, score} | null
  const queue = new Set();
  let format = ''; // формат оценки пользователя
  let loadTimer = 0;
  let retryAt = 0;
  let store = null;

  function userName() {
    const a = document.querySelector('#nav a[href^="/user/"]');
    return a ? decodeURIComponent(a.getAttribute('href').split('/')[2] || '') : '';
  }

  function want(id) {
    queue.add(id);
    if (!loadTimer) loadTimer = setTimeout(load, Math.max(100, retryAt - Date.now()));
  }

  async function load() {
    const ids = [...queue].slice(0, 50);
    const user = userName();
    if (user && ids.length) {
      try {
        const r = await fetch('https://graphql.anilist.co', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            query:
              'query($u:String,$ids:[Int]){User(name:$u){mediaListOptions{scoreFormat}}Page(perPage:50){mediaList(userName:$u,mediaId_in:$ids){mediaId status progress repeat score}}}',
            variables: { u: user, ids },
          }),
        });
        const d = (await r.json()).data;
        if (!d?.Page?.mediaList) throw new Error('HTTP ' + r.status);
        format = d.User?.mediaListOptions?.scoreFormat || '';
        const got = new Map(d.Page.mediaList.map((e) => [e.mediaId, e]));
        for (const id of ids) {
          queue.delete(id);
          entries.set(id, got.get(id) || null);
          refresh(id);
        }
      } catch (err) {
        console.warn('[anilist-list-cards] записи списка', err);
        retryAt = Date.now() + 60000; // лимит API (429) или сеть
      }
    } else if (!user) queue.clear(); // не вошёл — ни прогресса, ни «+»
    loadTimer = 0;
    if (queue.size) want([...queue][0]);
  }

  // Сохранили или удалили запись на этой же странице (редактор, быстрые
  // статусы, наш «+») — всё идёт действиями medialistEditor/*. save кладёт
  // ответ сервера в entities.listEntry — берём оттуда, без нового запроса.
  function watchStore(s) {
    if (store || !s?.subscribeAction) return;
    store = s;
    const editorId = () => s.state.medialistEditor?.listEditor?.mediaId;
    let deleting = 0;
    s.subscribeAction({
      before: (a) => {
        if (a.type === 'medialistEditor/delete') deleting = editorId();
      },
      after: (a) => {
        if (a.type === 'medialistEditor/save') {
          const id = a.payload?.mediaId || editorId();
          const e = Object.values(s.state.entities?.listEntry || {}).filter((x) => x && x.mediaId === id && x.progress !== undefined).pop();
          if (e) entries.set(id, { status: e.status, progress: e.progress, repeat: e.repeat, score: e.score });
          else if (id) want(id);
          refresh(id);
        } else if (a.type === 'medialistEditor/delete' && deleting) {
          want(deleting);
        }
      },
    });
  }

  function searchVm(card) {
    const media = card.__vue__?.media;
    const entry = media && entries.get(media.id);
    if (!media || entry === undefined) return null;
    return { media, type: media.type, $store: card.__vue__.$store, isNew: !entry, entry: entry || { status: null, progress: 0, repeat: 0, score: 0 } };
  }

  const FACE = { 3: ['green', 'M8 14.5q4 4 8 0'], 2: ['yellow', 'M8 15.5h8'], 1: ['red', 'M8 16.5q4-4 8 0'] };
  function scoreHtml(score) {
    if (!(score > 0)) return '';
    const f = format === 'POINT_3' && FACE[score];
    if (!f) return String(+score);
    return `<svg viewBox="0 0 24 24" fill="none" stroke="rgb(var(--color-${f[0]}))" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><path d="M8.5 9.5v.01M15.5 9.5v.01"/><path d="${f[1]}"/></svg>`;
  }

  // Строка под названием. Vue переиспользует карточки — содержимое сверяем с
  // данными (data-key) и пересобираем только при расхождении.
  function syncSearchCard(card) {
    const media = card.__vue__?.media;
    if (!media?.id) return;
    watchStore(card.__vue__.$store);
    let row = card.querySelector(':scope > .' + ROW);
    if (!row) {
      row = document.createElement('div');
      row.className = ROW;
      card.append(row);
    }
    if (!entries.has(media.id) && !queue.has(media.id)) want(media.id);
    const vm = searchVm(card);
    const key = vm ? [media.id, vm.isNew, vm.entry.status, label(vm, vm.entry.progress || 0), vm.entry.repeat, vm.entry.score].join('|') : media.id + '|?';
    if (row.dataset.key !== key) {
      row.dataset.key = key;
      row.textContent = '';
      if (vm) {
        const e = vm.entry;
        const done = e.status === 'COMPLETED';
        const p = document.createElement('div');
        p.className = 'progress' + (vm.isNew ? ' tm-new' : '');
        p.textContent = done ? String(e.progress || 0) : label(vm, e.progress || 0);
        // Как в списке: «+» нет у Completed; анонс не из списка смотреть рано.
        if (!done && !(vm.isNew && media.status === 'NOT_YET_RELEASED')) {
          const plus = document.createElement('span');
          plus.className = 'plus-progress';
          plus.textContent = '+';
          p.append(plus);
        }
        row.append(p);
        if (e.repeat > 0) {
          const r = document.createElement('span');
          r.className = 'tm-repeats';
          r.textContent = '↻ ' + e.repeat;
          row.append(r);
        }
        const score = scoreHtml(e.score);
        if (score) {
          const sc = document.createElement('span');
          sc.className = 'tm-score';
          sc.innerHTML = score;
          row.append(sc);
        }
      }
    }
    syncProgress(row, vm);
  }

  function syncSearch() {
    for (const card of document.querySelectorAll(SEARCH)) syncSearchCard(card);
  }

  function syncRepeat(card) {
    const r = card.querySelector(':scope > .repeat');
    if (!r) return;
    const n = card.__vue__?.entry?.repeat;
    setAttr(r, 'data-tm-repeat', n > 0 && r.firstElementChild ? String(n) : null);
  }

  function plainClick(e) {
    return e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
  }

  // Клик по названию — редактор записи, как «…» (1.9). Кнопка .cover > .edit
  // зовёт card.__vue__.openListEditor() → $store.dispatch('medialistEditor/open',
  // media.id). Перехват в capture на document раньше router-link; Ctrl/средняя
  // кнопка/«Открыть в новой вкладке» по названию по-прежнему ведут на тайтл,
  // обычный клик на тайтл — обложка.
  document.addEventListener('click', (e) => {
    if (!plainClick(e)) return;
    const link = e.target.closest?.('.medialist.cards .entry-card > .title a[href], ' + SEARCH + ' > a.title');
    if (!link) return;
    const vm = link.closest('.entry-card, .media-card').__vue__; // openListEditor есть у обеих
    if (typeof vm?.openListEditor !== 'function') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    vm.openListEditor();
  }, true);

  // «+ серия» без открытия «…» (1.6). У сайта .progress = «11/13» + span
  // .plus-progress (display: none до наведения), клик по нему —
  // card.__vue__.plusProgress('progress'): на КАЖДЫЙ клик
  // $store.dispatch('medialistEditor/save', {mediaId, progress: entry.progress + 1}).
  // .plus-progress есть у всех статусов, кроме Completed.
  // Мы перехватываем клик по всему счётчику в capture и копим серии
  // локально (pending по mediaId: Vue переиспользует карточки при смене
  // фильтра, поэтому состояние не в DOM, а в Map), а сохраняем тем же
  // действием сайта, когда DEBOUNCE_MS не было кликов. Пока идёт запрос,
  // новые клики продолжают копиться и уходят следующим запросом.
  // __vue__ — page-world expando: работает, потому что @grant none (как в
  // anilist-cover-score). Предел — media.episodes/chapters (у онгоингов null).
  const pending = new Map(); // mediaId -> {target, timer, saving, tick}

  function cardVm(card) {
    const vm = card.__vue__;
    return vm && typeof vm.plusProgress === 'function' && vm.entry && vm.media ? vm : null;
  }

  function maxOf(vm) {
    const n = vm.type === 'MANGA' ? vm.media.chapters : vm.media.episodes;
    return n > 0 ? n : null;
  }

  function label(vm, value) {
    const max = maxOf(vm);
    return max ? `${value}/${max}` : String(value);
  }

  function syncProgress(card, vm = cardVm(card)) {
    const p = card.querySelector(':scope > .progress');
    if (!p) return;
    const has = !!(vm && p.querySelector(':scope > .plus-progress'));
    p.classList.toggle(CHIP, has);
    const st = vm?.entry.status;
    p.classList.toggle(ALWAYS, has && (st === 'CURRENT' || st === 'REPEATING'));
    const s = has ? pending.get(vm.media.id) : null;
    setAttr(p, 'data-tm-pending', s ? label(vm, s.target) : null);
    setAttr(p, 'data-tm-tick', s ? (s.saving ? 'saving' : s.tick) : null);
    if (has) setAttr(p, 'title', (vm.isNew ? 'Нет в списке: клик добавит с 1 серией' : 'Клик — +1 серия') + ' (сохранится через 3 с без кликов)');
    else p.removeAttribute('title');
  }

  function setAttr(el, name, value) {
    if (value == null) el.removeAttribute(name);
    else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }

  function refresh(mediaId) {
    for (const card of document.querySelectorAll('.medialist.cards .entry-card')) {
      if (cardVm(card)?.media.id === mediaId) syncProgress(card);
    }
    for (const card of document.querySelectorAll(SEARCH)) {
      if (card.__vue__?.media?.id === mediaId) syncSearchCard(card);
    }
  }

  function arm(mediaId, s) {
    clearTimeout(s.timer);
    s.tick = s.tick === 'a' ? 'b' : 'a';
    s.timer = setTimeout(() => flush(mediaId), DEBOUNCE_MS);
  }

  async function flush(mediaId) {
    const s = pending.get(mediaId);
    if (!s || s.saving) return;
    clearTimeout(s.timer);
    s.saving = true;
    s.sent = s.target;
    refresh(mediaId);
    try {
      const data = { mediaId, progress: s.sent };
      // Из поиска тайтла может ещё не быть в списке — статус ставим сами.
      if (s.isNew) data.status = s.max && s.sent >= s.max ? 'COMPLETED' : 'CURRENT';
      const ok = await s.store.dispatch('medialistEditor/save', data);
      if (ok !== false) s.isNew = false;
    } catch (err) {
      console.warn('[anilist-list-cards] не сохранилось', mediaId, err);
      pending.delete(mediaId);
      refresh(mediaId);
      return;
    }
    s.saving = false;
    if (s.target === s.sent) pending.delete(mediaId);
    else arm(mediaId, s); // пока сохраняли, накликали ещё
    refresh(mediaId);
  }

  document.addEventListener('click', (e) => {
    if (e.button !== 0) return;
    const p = e.target.closest?.(`:is(.medialist.cards .entry-card, .media-card > .${ROW}) > .progress.${CHIP}`);
    if (!p) return;
    const row = p.parentElement;
    const vm = row.classList.contains(ROW) ? searchVm(row.parentElement) : cardVm(row);
    if (!vm) return;
    e.preventDefault();
    e.stopImmediatePropagation(); // родной plusProgress не зовём
    const id = vm.media.id;
    let s = pending.get(id);
    if (!s) {
      s = { target: vm.entry.progress || 0, store: vm.$store, tick: 'b', isNew: !!vm.isNew, max: maxOf(vm) };
      pending.set(id, s);
    }
    const max = maxOf(vm);
    if (max == null || s.target < max) s.target++;
    arm(id, s);
    refresh(id);
  }, true);

  // Уходим со страницы/вкладки — сохраняем накопленное сразу.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') for (const id of pending.keys()) flush(id);
    // Вернулись (с AJ, из другой вкладки) — прогресс мог поменяться.
    // Только видимые карточки: после долгой прокрутки их сотни.
    else {
      for (const card of document.querySelectorAll(SEARCH)) {
        const r = card.getBoundingClientRect();
        if (card.__vue__?.media?.id && r.bottom > 0 && r.top < innerHeight) want(card.__vue__.media.id);
      }
    }
  });

  let scheduled = false;
  new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      sync();
      syncSearch();
    });
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
