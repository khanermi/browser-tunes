// ==UserScript==
// @name         AniList ↔ AJ
// @namespace    local
// @version      1.3
// @description  Привязка тайтлов AJ (otakujoy.fun / animejoy.ru) к AniList. На AniList запоминает 20 последних действий: страница тайтла, попап редактора записи, кнопка «AJ». На странице тайтла AJ без привязки — панель «Какой это тайтл на AniList?» с последними действиями (кроме уже привязанных к другим частям) и кнопкой «Назначить» (каждая часть франшизы привязывается отдельно). С привязкой — кнопка AniList с прогрессом из списка (N/M) и «↻» — переназначить. У привязанного тайтла кнопка «AJ» на AniList открывает его страницу на AJ, а не поиск. После входа в AniList (меню Tampermonkey) — строка AniList над сеткой серий: «✓ Отметить N» ставит прогресс до играющей серии, «+1» — следующая (сохранение через 3 с, как «+» в списке); прогресс AniList дублируется в отметки «просмотрено» на AJ.
// @match        *://anilist.co/*
// @match        *://otakujoy.fun/*
// @match        *://animejoy.ru/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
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

  // ---------- вход в AniList: OAuth implicit grant (1.2) ----------
  // Клиент API пользователь создал сам (AniList → Settings → Developer),
  // Redirect URL — https://anilist.co/api/v2/oauth/pin. Client ID не секрет.
  // Токен (JWT, год) приходит в hash страницы pin:
  // #access_token=…&token_type=Bearer&expires_in=31536000 — сайт сам кладёт
  // его в textarea (сверено 2026-12-09). Если клиент уже одобрен, authorize
  // сразу редиректит на pin, без кнопки Approve. Подробно — anilist-aj-link-auth.md.
  //   token / tokenExp — в GM, общие для обоих сайтов.
  const CLIENT_ID = 59570;
  const AUTH_URL = 'https://anilist.co/api/v2/oauth/authorize?client_id=' + CLIENT_ID + '&response_type=token';
  function getToken() {
    const t = GM_getValue('token', '');
    return t && GM_getValue('tokenExp', 0) > Date.now() ? t : '';
  }
  const login = () => GM_openInTab(AUTH_URL, { active: true, insert: true });
  function logout() {
    GM_setValue('token', '');
    GM_setValue('tokenExp', 0);
  }
  GM_registerMenuCommand('Войти в AniList (отмечать серии)', login);
  GM_registerMenuCommand('Выйти из AniList (забыть токен)', logout);

  // auth = true — с токеном, если он есть. Токен отклонён (отозван в
  // Settings → Apps, истёк) — забываем, кнопки вернутся к «войти».
  async function gql(query, variables, auth) {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    const token = auth ? getToken() : '';
    if (token) headers.Authorization = 'Bearer ' + token;
    const r = await fetch(GQL, { method: 'POST', headers, body: JSON.stringify({ query, variables }) });
    const j = await r.json();
    if (token && (r.status === 401 || (j.errors || []).some((e) => /invalid token|unauthori[sz]ed/i.test(e.message || '')))) logout();
    return j;
  }

  // Страница pin: забираем токен, только если он выдан нашему клиенту (aud в
  // JWT), и убираем его из адреса (история вкладки).
  function capturePin() {
    const p = new URLSearchParams(location.hash.slice(1));
    const token = p.get('access_token');
    if (!token) return;
    let aud = '';
    try {
      const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      aud = String(JSON.parse(atob(b64)).aud);
    } catch (e) {
      /* не JWT — не наш */
    }
    if (aud !== String(CLIENT_ID)) return;
    GM_setValue('token', token);
    GM_setValue('tokenExp', Date.now() + (+p.get('expires_in') || 31536000) * 1000);
    history.replaceState(null, '', location.pathname);
    const note = el('div', { text: 'AniList ↔ AJ: вход выполнен, токен сохранён в Tampermonkey. Вкладку можно закрыть.' });
    note.style.cssText = 'margin:16px auto;max-width:520px;padding:10px 14px;border-radius:8px;background:#1c202b;color:#e8eaf0;font:600 14px/1.4 system-ui,sans-serif;text-align:center';
    document.body.prepend(note);
  }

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

    // Строка AniList — в шапке панели серий animejoy-title-ui (.ojx-ehead,
    // под «Серии · N · ▶ серия», прямо над сеткой — отметка рядом с плитками,
    // 1.3: пользователь не хотел её в строке названия). Нет шапки серий
    // (фильм) — в строке названия; «Обычный вид» (#ojx нет) — плавает слева внизу.
    function chipHost() {
      return document.querySelector('#ojx .ojx-ehead') || document.querySelector('#ojx .ojx-titlerow');
    }
    function placeChip() {
      const host = chipHost();
      if (host) {
        if (chip.parentNode !== host) host.append(chip);
        chip.classList.remove('alj-float');
        chip.classList.toggle('alj-inhead', host.classList.contains('ojx-ehead'));
      } else if (!chip.isConnected) {
        chip.classList.add('alj-float');
        document.body.append(chip);
      }
    }

    const media = new Map(); // id → данные AniList (кэш на страницу)
    async function loadMedia(ids) {
      const need = ids.filter((id) => !media.has(id));
      if (!need.length) return;
      const j = await gql(
        'query($ids:[Int]){Page(perPage:50){media(id_in:$ids,type:ANIME){id title{romaji english} coverImage{medium} format episodes seasonYear startDate{year}}}}',
        { ids: need }
      );
      for (const x of j.data?.Page?.media || []) media.set(x.id, x);
    }
    // Прогресс из списка пользователя. С токеном — своя запись через
    // Media.mediaListEntry (видно и приватный список; нет в списке → null).
    // Без токена — публичный MediaList по нику: тайтла нет в списке → errors
    // 404, entry = null.
    async function loadProgress(id) {
      if (getToken()) {
        const j = await gql('query($id:Int){Media(id:$id){mediaListEntry{progress status repeat}}}', { id }, true);
        if (j.data?.Media) return j.data.Media.mediaListEntry || null;
      }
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

    // ---------- строка AniList (над сеткой серий) ----------
    // Состояние привязанного тайтла: entry — запись в списке (undefined — не
    // знаем, null — нет в списке), pending — прогресс, накликанный «+» и ещё
    // не отправленный.
    const SAVE_DELAY = 3000;
    let linkedId = 0;
    let entry;
    let total = 0;
    let pending = null;
    let saving = false;
    let saveTimer = 0;
    let drain = 0;
    let linkA = null;
    let progEl = null;
    let actBtn = null;

    let renderSeq = 0;
    async function renderChip() {
      const seq = ++renderSeq;
      const link = getMap()[newsId];
      chip.textContent = '';
      linkA = progEl = actBtn = null;
      if (!link) {
        linkedId = 0;
        chip.append(button('alj-btn alj-ask', 'AniList?', 'Привязать к тайтлу AniList', () => openPanel()));
        placeChip();
        return;
      }
      if (link.id !== linkedId) {
        linkedId = link.id;
        entry = undefined;
        total = 0;
        pending = null;
      }
      linkA = el('a', {
        class: 'alj-btn alj-al',
        href: 'https://anilist.co/anime/' + link.id + '/',
        target: '_blank',
        rel: 'noopener',
        title: 'Открыть на AniList',
      });
      linkA.append(el('b', { text: 'AniList' }));
      progEl = el('span', { class: 'alj-prog' });
      linkA.append(progEl);
      actBtn = getToken()
        ? button('alj-btn alj-act', '', '', act)
        : button('alj-btn alj-act alj-login', 'Войти', 'Войти в AniList, чтобы отмечать серии отсюда', login);
      chip.append(linkA, actBtn, button('alj-btn alj-re', '↻', 'Переназначить тайтл AniList', () => openPanel()));
      placeChip();
      showProgress();
      // Пока «+» копит клики или идёт сохранение — свежий ответ не нужен.
      if (pending != null || saving) return;
      try {
        const [, e] = await Promise.all([loadMedia([link.id]), loadProgress(link.id)]);
        if (seq !== renderSeq || pending != null || saving) return;
        const x = media.get(link.id);
        if (x && linkA) linkA.title = titleOf(x) + ' — открыть на AniList';
        total = (x && x.episodes) || 0;
        entry = e;
        showProgress();
        if (entry) markWatched(entry.progress);
      } catch (err) {
        console.warn('[AniList ↔ AJ]', err);
      }
    }

    // textContent/title — только если изменились: showProgress зовётся и из
    // MutationObserver на body, запись того же текста — снова мутация (цикл).
    const setText = (node, t) => node.textContent !== t && (node.textContent = t);
    const setTitle = (node, t) => node.title !== t && (node.title = t);

    // Что сделает кнопка сейчас: { to, label, title } или null (скрыть).
    // Играющая серия (▶) дальше прогресса — «✓ Отметить N» ставит прогресс N
    // одним кликом; иначе (уже отмечена, номер неизвестен — Kodik/Alloha
    // листают серии внутри плеера) — «+1» к прогрессу, клики копятся.
    function nextAction() {
      if (entry === undefined) return null; // ещё не знаем, с какого числа
      if (pending == null && entry && entry.status === 'COMPLETED') return null; // как у AniList
      const p = pending ?? (entry ? entry.progress : 0);
      const cur = currentEp();
      if (cur > p && (!total || cur <= total))
        return { to: cur, label: '✓ Отметить ' + cur, title: 'Отметить на AniList просмотренными серии до ' + cur + '-й (сейчас ' + p + ')' };
      if (total && p >= total) return null;
      return { to: p + 1, label: '+1', title: 'Отметить на AniList ещё одну серию: ' + (p + 1) + '-ю' };
    }

    function showProgress(error) {
      if (!progEl) return;
      if (pending != null) setText(progEl, pending + '/' + (total || '?'));
      else if (entry === undefined) setText(progEl, '');
      else if (!entry) setText(progEl, 'не в списке');
      else {
        const st = STATUS[entry.status] || '';
        setText(progEl, entry.progress + '/' + (total || '?') + (st ? ' · ' + st : ''));
      }
      chip.classList.toggle('alj-pending', pending != null);
      if (error !== undefined) chip.classList.toggle('alj-err', !!error);
      linkA.classList.toggle('alj-done', pending == null && !!entry && entry.status === 'COMPLETED');
      if (error) setTitle(linkA, 'Не сохранилось: ' + error);
      if (actBtn && getToken()) {
        const a = nextAction();
        actBtn.hidden = !a;
        if (a) {
          setText(actBtn, a.label);
          setTitle(actBtn, a.title);
          actBtn.setAttribute('aria-label', a.title);
          actBtn.classList.toggle('alj-mark', a.label !== '+1');
        }
      }
    }

    // Клики копятся (как «+» в списке AniList и в anilist-list-cards 1.6):
    // через SAVE_DELAY без кликов уходит одно сохранение с итоговым числом.
    function act() {
      const a = linkedId && nextAction();
      if (!a) return;
      pending = a.to;
      chip.dataset.drain = drain++ % 2 ? 'a' : 'b'; // смена имени анимации — перезапуск полоски
      showProgress();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flush, SAVE_DELAY);
    }

    async function flush() {
      clearTimeout(saveTimer);
      if (pending == null || saving || !linkedId) return;
      const id = linkedId;
      const progress = pending;
      const prev = entry;
      const vars = { id, progress };
      // Последняя серия → Completed (пересмотр: + 1 к счётчику пересмотров, как
      // делает сайт); не в списке / в планах / пауза / брошено → Watching.
      if (total && progress >= total) {
        vars.status = 'COMPLETED';
        if (prev && prev.status === 'REPEATING') vars.repeat = (prev.repeat || 0) + 1;
      } else if (!prev || (prev.status !== 'CURRENT' && prev.status !== 'REPEATING')) vars.status = 'CURRENT';
      saving = true;
      let error = '';
      try {
        const j = await gql(
          'mutation($id:Int,$progress:Int,$status:MediaListStatus,$repeat:Int){SaveMediaListEntry(mediaId:$id,progress:$progress,status:$status,repeat:$repeat){progress status repeat}}',
          vars,
          true
        );
        const e = j.data && j.data.SaveMediaListEntry;
        if (!e) throw new Error((j.errors && j.errors[0] && j.errors[0].message) || 'нет ответа');
        if (id === linkedId) {
          entry = e;
          markWatched(e.progress);
        }
      } catch (err) {
        error = err.message || String(err);
        console.warn('[AniList ↔ AJ]', err);
      }
      saving = false;
      if (id !== linkedId) return;
      if (pending === progress || error) pending = null;
      showProgress(error);
      if (pending != null) saveTimer = setTimeout(flush, SAVE_DELAY);
      if (!getToken()) renderChip(); // токен отклонили — кнопка «войти»
    }

    // Прогресс AniList → отметки «просмотрено» AJ (сайт хранит их только в
    // браузере, ставятся кружком на плитке; player.js сайта, «кнопки отметок
    // для просмотренных серий»): localStorage 'playlists-<news_id>-<xfname>-<data-file>'
    // = '1' + класс watched у span.playlists-view. Номер — из подписи «N серия»
    // (спэшлы, OVA, «~» Kodik не трогаем), во всех озвучках и плеерах. Только
    // ставим: снятые вручную выше прогресса и лишние не трогаем.
    // Если серии части пронумерованы сквозь сезоны (13–24 при 12 эп. на
    // AniList) — сдвиг на (первый номер − 1); у онгоингов без числа серий
    // (Ван-Пис 1101+) номера абсолютные, как и прогресс AniList.
    // Серии «N серия» плейлиста этой части: [[номер по AniList, li, кружок]].
    function ajEpisodes() {
      const out = [];
      for (const box of document.querySelectorAll('.playlists-ajax')) {
        if (String(box.dataset.news_id) !== newsId) continue;
        const eps = [];
        for (const li of box.querySelectorAll('.playlists-videos li')) {
          const m = /^(\d+)\s*серия$/i.exec(li.textContent.trim());
          if (m && li.dataset.file) eps.push([+m[1], li, li.querySelector('.playlists-view'), box.dataset.xfname]);
        }
        if (!eps.length) continue;
        const nums = eps.map((x) => x[0]);
        const min = Math.min(...nums);
        const offset = total && min > 1 && Math.max(...nums) > total ? min - 1 : 0;
        for (const x of eps) out.push([x[0] - offset, x[1], x[2], x[3]]);
      }
      return out;
    }
    // Номер играющей серии (li.active сайта среди серий выбранного плеера), 0 —
    // не «N серия» (спэшл, «~» Kodik) или ещё не выбрана.
    function currentEp() {
      const a = ajEpisodes().find(([, li]) => li.classList.contains('active') && (li.classList.contains('visible') || li.hasAttribute('data-ojx-show')));
      return a ? a[0] : 0;
    }

    let markedUpTo = 0;
    function markWatched(n) {
      markedUpTo = n || 0;
      if (!markedUpTo) return;
      for (const [num, li, view, xf] of ajEpisodes()) {
        if (!view || num > markedUpTo) continue;
        const key = 'playlists-' + newsId + '-' + xf + '-' + li.dataset.file;
        if (localStorage.getItem(key) === null) localStorage.setItem(key, '1');
        view.classList.add('watched');
      }
    }
    // Плейлист приходит аяксом и может появиться позже ответа AniList.
    // Проход — только когда число кружков изменилось (на смену серии сайт
    // пересоздаёт iframe — это тоже мутация, но кружки те же).
    // Смена серии (клик, Ctrl+←/→) — сайт пересоздаёт iframe: заодно
    // пересчитываем кнопку под новую ▶ серию.
    let markScheduled = false;
    let viewCount = -1;
    new MutationObserver(() => {
      if (markScheduled) return;
      markScheduled = true;
      requestAnimationFrame(() => {
        markScheduled = false;
        showProgress();
        const n = document.querySelectorAll('.playlists-view').length;
        if (markedUpTo && n !== viewCount) {
          viewCount = n;
          markWatched(markedUpTo);
        }
      });
    }).observe(document.body, { childList: true, subtree: true });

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
      flush(); // накликанное «+» уходит старому тайтлу (id берётся до await)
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
    // Вошёл/вышел в другой вкладке — «+» меняется.
    GM_addValueChangeListener('token', () => renderChip());
    // Ушёл со вкладки — накликанное сохраняется сразу; вернулся со вкладки
    // AniList — прогресс мог поменяться.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
      else if (getMap()[newsId]) renderChip();
    });

    // animejoy-title-ui собирает #ojx на document-start, но на случай гонки —
    // перекладываем кнопку, когда строка названия появится.
    const mo = new MutationObserver(() => {
      const host = chipHost();
      if (host && chip.parentNode !== host) placeChip();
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
.alj-chip.alj-inhead { display: flex; width: 100%; margin-top: 8px; }
.alj-inhead .alj-act { margin-left: auto; }
.alj-act { color: var(--al); }
.alj-act[hidden] { display: none; }
.alj-act.alj-mark { background: var(--ac); border-color: var(--ac); color: #fff; }
.alj-act.alj-mark:hover { background: #7350ff; }
.alj-login { color: var(--fa); border-style: dashed; font-weight: 500; }
.alj-pending .alj-al { position: relative; overflow: hidden; }
.alj-pending .alj-prog { color: #fff; }
.alj-pending .alj-al::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: var(--al); transform-origin: left; animation: alj-drain-a 3s linear forwards; }
.alj-pending[data-drain=b] .alj-al::after { animation-name: alj-drain-b; }
@keyframes alj-drain-a { from { transform: scaleX(1); } to { transform: scaleX(0); } }
@keyframes alj-drain-b { from { transform: scaleX(1); } to { transform: scaleX(0); } }
.alj-err .alj-prog { color: #e85d75; }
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
  if (location.hostname === 'anilist.co') {
    if (location.pathname === '/api/v2/oauth/pin') capturePin();
    else initAniList();
  } else initAJ();
})();
