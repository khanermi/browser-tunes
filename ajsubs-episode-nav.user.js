// ==UserScript==
// @name         AnimeJoy (ajsubs) Episode Nav
// @namespace    local
// @version      1.23
// @description  Ctrl+Left/Right — переключение серии на ajsubs.ru, animejoy.ru и его зеркале otakujoy.fun (AnimeJoy), у плеера Alloha — его же кнопками ‹ ›. F9 — псевдо-fullscreen плеера (Esc — выход), кнопки полного экрана Mail и PiP Alloha включают его же; Ctrl+←/→ из родного полного экрана открывает следующую серию тоже в полном экране, f после этого выходит на страницу. OK: Space до первого запуска жмёт его кнопку запуска, хоткеи OK работают при любом фокусе в плеере. Клик по серии тоже переводит фокус в плеер. У Alloha вычищает из субтитров остатки ASS (векторные маски "m 20 73 l ...", теги {…}, дубли-слои; кнопка-метла в панели плеера вкл/выкл), Shift+↑/↓ — размер субтитров Alloha. AllVideo: ↑/↓ меняют громкость шагом 10% и запоминают её. Работает и когда фокус внутри iframe плеера (postMessage-мост), после переключения фокус ставится на <video> внутри плеера.
// Плееры живут на своих доменах, а у Alloha домен случайный и меняется
// (politician-as.stravers.live на 2026-11), поэтому скрипт запускается везде,
// а сразу за шапкой кода гейтится: верхний документ — только ajsubs/animejoy/otakujoy,
// iframe — только встроенный ими (referrer) или получивший наше сообщение.
// Известные домены плееров: animejoya.ru/player, fsst.online → incvideo1.online,
// video.sibnet.ru, kodikplayer.com + *.kodikres.com, vkvideo.ru, dzen.ru,
// matreshka.tv, ok.ru, my.mail.ru, ebd.cda.pl, Alloha (AllPlay).
// @match        *://*/*
// @run-at       document-start
// @grant        none
// @updateURL    https://raw.githubusercontent.com/khanermi/browser-tunes/main/ajsubs-episode-nav.user.js
// @downloadURL  https://raw.githubusercontent.com/khanermi/browser-tunes/main/ajsubs-episode-nav.user.js
// ==/UserScript==

(function () {
  'use strict';

  const NAV_MESSAGE = 'ajsubs-episode-nav';
  const FOCUS_MESSAGE = 'ajsubs-episode-nav-focus-video';
  const FOCUS_ACK = 'ajsubs-episode-nav-video-focused';
  const FS_MESSAGE = 'ajsubs-episode-nav-fullscreen';
  // Топ ↔ плеер: держит ли полный экран сама страница (контейнер плеера, а не
  // плеер, — см. «Родной fullscreen и смена серии»). Плеер спрашивает при
  // загрузке (query) и просит выйти (exit), топ отвечает { on }.
  const CONTAINER_FS_MESSAGE = 'ajsubs-episode-nav-container-fullscreen';
  // Топ → плеер: "переключи серию сам" — когда списка серий на сайте нет
  // (у Alloha один пункт на весь сезон, серии внутри плеера).
  const PLAYER_NAV_MESSAGE = 'ajsubs-episode-nav-player-nav';
  // Топ → плеер: Shift+↑/↓ — шаг размера субтитров (Alloha).
  const CAPTION_SIZE_MESSAGE = 'ajsubs-episode-nav-caption-size';
  // Один и тот же движок AnimeJoy (DLE-шаблон, плейлист, плееры) на нескольких доменах (otakujoy.fun — зеркало animejoy с 1.8).
  const SITE_HOST = /(^|\.)((ajsubs|animejoy)\.ru|otakujoy\.fun)$/;
  // Конечный домен AllVideo — incvideo1.online (fsst.online на него редиректит).
  const ALLVIDEO_HOST = /^(fsst|incvideo\d*)\.online$/;

  // Внутри плеера: серия грузится асинхронно, <video> появляется в документе
  // позже, чем прилетает просьба его сфокусировать — поэтому опрашиваем.
  const VIDEO_POLL_MS = 250;
  const VIDEO_POLL_TRIES = 24; // ~6 с
  const ARM_POLL_TRIES = 60; // ~15 с — первый "клик" по плееру после загрузки

  // В топ-документе: клик по серии пересоздаёт <iframe>, так что первая
  // просьба почти всегда уходит в ещё не загруженный документ. Шлём серией,
  // пока плеер не подтвердит (FOCUS_ACK) или не истечёт окно.
  const FOCUS_PING_MS = 400;
  const FOCUS_WINDOW_MS = 6000;

  function isRealTextInput(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false;
    if (el.readOnly || el.disabled) return false;
    const style = getComputedStyle(el);
    if (parseFloat(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return false;
    return true;
  }

  function isNavKey(e) {
    return e.ctrlKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft');
  }

  // ==================== Фокус на <video> внутри плеера ====================
  //
  // Схема та же, что в yummyani-episode-nav: топ может сфокусировать только
  // сам <iframe>, а Space надёжно работает лишь при фокусе на <video> внутри
  // документа плеера. Дотянуться туда из топа нельзя (cross-origin), поэтому
  // фокус ставит эта ветка по просьбе сверху и отвечает наверх — всегда, а не
  // только при удаче, чтобы было чем отлаживать.
  function installVideoFocusBridge() {
    let tries = 0;
    let timer = null;

    function report(focused) {
      try {
        window.top.postMessage(
          {
            type: FOCUS_ACK,
            focused,
            host: location.hostname,
            hasVideo: !!document.querySelector('video'),
            nested: document.querySelectorAll('iframe').length
          },
          '*'
        );
      } catch (e) {
        /* топ недоступен — ничего не поделать */
      }
    }

    function focusVideo() {
      timer = null;
      if (isRealTextInput(document.activeElement)) return;

      // У OK хоткеи слушает не <video>, а div.keyboard-controls в shadow root
      // (см. installOk); до первого запуска его нет — ждём опросом.
      const video = isOk() ? okKeyTarget() : document.querySelector('video');
      if (video) {
        if (!video.hasAttribute('tabindex')) video.setAttribute('tabindex', '-1');
        try {
          video.focus({ preventScroll: true });
        } catch (e) {
          /* не критично: фокус останется на самом <iframe> */
        }
        if (video.getRootNode().activeElement === video) {
          armPlayer();
          report(true);
          return;
        }
      }

      if (++tries < VIDEO_POLL_TRIES) timer = setTimeout(focusVideo, VIDEO_POLL_MS);
    }

    window.addEventListener('message', (e) => {
      if (!e.data || e.data.type !== FOCUS_MESSAGE) return;

      // Просьба пришла по нашей цепочке — значит фрейм точно внутри ajsubs,
      // даже если referrer уже домен плеера (вложенный kodikres и т.п.).
      installKeyBridge();

      for (let i = 0; i < window.frames.length; i++) {
        try {
          window.frames[i].postMessage({ type: FOCUS_MESSAGE }, '*');
        } catch (err) {
          /* чужой фрейм закрыт/недоступен */
        }
      }

      report(false);
      tries = 0;
      clearTimeout(timer);
      focusVideo();
    });
  }

  // Хоткей внутри плеера: список серий отсюда недостижим, пробрасываем
  // нажатие наверх. Ловим на window в capture и глушим stopImmediatePropagation:
  // голые стрелки у плееров (Playerjs у "Наш плеер" и др.) — перемотка, и Ctrl
  // они не проверяют.
  let keyBridgeInstalled = false;

  function installKeyBridge() {
    if (keyBridgeInstalled) return;
    keyBridgeInstalled = true;
    installContainerFsBridge();

    window.addEventListener(
      'keydown',
      (e) => {
        if (isRealTextInput(e.target)) return;

        // Псевдо-fullscreen делает верхний документ (растягивает контейнер
        // плеера) — отсюда только просим. Esc не глушим: плееру он может быть
        // нужен самому.
        if (e.key === 'F9') {
          e.preventDefault();
          e.stopImmediatePropagation();
          window.top.postMessage({ type: FS_MESSAGE, action: 'toggle' }, '*');
          return;
        }
        if (e.key === 'Escape') {
          window.top.postMessage({ type: FS_MESSAGE, action: 'exit' }, '*');
          return;
        }

        if (!isNavKey(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        window.top.postMessage(
          { type: NAV_MESSAGE, delta: e.key === 'ArrowRight' ? 1 : -1 },
          '*'
        );
      },
      true
    );

    installHoverArming();
    installSpaceFallback();
    installAllplay();
    installAssCueCleaner();
    installCaptionSizeKeys();
    installOk();
    if (location.hostname === 'my.mail.ru') installMailFullscreenIntercept();
  }

  // Полный экран держит страница, а плеер о нём не знает: его f попросил бы
  // полный экран для себя (Playerjs ещё и сбивался — следующий f ничего не
  // делал), а OK до первого запуска f не слушает вовсе. Поэтому в этом режиме f
  // — наш: просим страницу выйти. По e.code — работает и в русской раскладке.
  function installContainerFsBridge() {
    let on = false;

    window.addEventListener('message', (e) => {
      if (!e.data || e.data.type !== CONTAINER_FS_MESSAGE || e.source === window) return;
      if (e.source !== window.top && e.source !== window.parent) return;
      on = e.data.on === true;
      for (let i = 0; i < window.frames.length; i++) {
        window.frames[i].postMessage({ type: CONTAINER_FS_MESSAGE, on }, '*');
      }
    });

    // Playerjs включает полный экран по keyup — глушим и его, причём после
    // нашего keydown: к этому моменту on уже может быть сброшен.
    let swallowKeyup = false;
    window.addEventListener(
      'keyup',
      (e) => {
        if (!swallowKeyup || e.code !== 'KeyF') return;
        swallowKeyup = false;
        e.preventDefault();
        e.stopImmediatePropagation();
      },
      true
    );

    window.addEventListener(
      'keydown',
      (e) => {
        if (!on || e.code !== 'KeyF' || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
        if (isRealTextInput(e.target)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        swallowKeyup = true;
        if (!e.repeat) window.top.postMessage({ type: CONTAINER_FS_MESSAGE, action: 'exit' }, '*');
      },
      true
    );

    window.top.postMessage({ type: CONTAINER_FS_MESSAGE, action: 'query' }, '*');
  }

  // ==================== OK (ok.ru/videoembed) ====================
  //
  // До первого запуска в документе плеера только постер с кнопкой
  // div.vid_play: <video> нет, Space и стрелки OK не слушает вовсе — после
  // Ctrl+→ фокус в плеере стоял, а серия с пульта/геймпада не запускалась.
  // Клик по .vid_play строит плеер в открытом shadow root
  // (div.shadow-root-container): два <video> (основной — video.player-media)
  // и div.keyboard-controls[tabindex=-1] во весь плеер. Родные хоткеи OK
  // (Space, ←/→ ±10 с, …) работают, только когда фокус на нём (на body
  // документа плеера — нет); после клика OK сам ставит туда фокус.
  // Синтетические keydown на нём OK тоже принимает.
  function isOk() {
    return /(^|\.)ok\.ru$/.test(location.hostname);
  }

  function okKeyTarget() {
    const host = document.querySelector('.shadow-root-container');
    return (host && host.shadowRoot && host.shadowRoot.querySelector('.keyboard-controls')) || null;
  }

  function installOk() {
    if (!isOk()) return;
    window.addEventListener(
      'keydown',
      (e) => {
        // Свои же копии нажатия (ниже) пропускаем к плееру.
        if (!e.isTrusted) return;
        if (e.ctrlKey || e.altKey || e.metaKey) return;
        if (e.key === 'F9' || e.key === 'Escape') return;
        if (isRealTextInput(e.target)) return;

        const target = okKeyTarget();
        if (!target) {
          // Плеер ещё не построен: Space = кнопка запуска. Настоящее нажатие
          // даёт фрейму активацию — серия стартует со звуком.
          const btn = document.querySelector('.vid_play');
          if (e.key !== ' ' || e.repeat || !btn) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          btn.click();
          return;
        }

        // Плеер построен, но фокус в документе не на нём (body после смены
        // фокуса сверху и т.п.) — ставим и отдаём ему копию нажатия.
        if (target.getRootNode().activeElement === target) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        try {
          target.focus({ preventScroll: true });
        } catch (err) {
          /* не критично */
        }
        target.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: e.key,
            code: e.code,
            keyCode: e.keyCode,
            which: e.which,
            shiftKey: e.shiftKey,
            repeat: e.repeat,
            bubbles: true,
            composed: true,
            cancelable: true
          })
        );
      },
      true
    );
  }

  // Размер субтитров Alloha (AllPlay) — Shift+↑/↓, с геймпада ✕ + D-pad ↑/↓
  // (комбо в input-remapper). Своих хоткеев на это у AllPlay нет, только меню
  // «Субтитры → Параметры → Размер текста» (50/75/100/125/150/200/300/400 %).
  // Его пункты — скрытые <button role=menuitemradio value="150%"> в
  // div#allplay-settings-NNNN-fontSize, по возрастанию, выбранный —
  // aria-checked="true". .click() без открытия меню применяет размер на лету
  // (AllPlay пишет px в отдельный <style> `.allplay__caption{font-size}`, так
  // что меняется и реплика на экране; px считаются от базового размера на
  // момент выбора и при ресайзе не пересчитываются), ставит галочку в меню и
  // сохраняет выбор в localStorage.allplay (captionParam.fontSize) — переживает
  // перезагрузку. Нажатие ловим в плеере (window, capture — раньше AllPlay),
  // с верхнего документа его присылают сообщением CAPTION_SIZE_MESSAGE.
  function isCaptionSizeKey(e) {
    return (
      e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey &&
      (e.key === 'ArrowUp' || e.key === 'ArrowDown')
    );
  }

  function captionSizeButtons() {
    return [
      ...document.querySelectorAll(
        '[id^="allplay-settings-"][id$="-fontSize"] button[role="menuitemradio"]'
      ),
    ];
  }

  let captionToastTimer = null;

  // Подсказка «Субтитры 150%» внутри .allplay — видна и в родном fullscreen
  // плеера, и в псевдо-fullscreen.
  function showCaptionToast(text) {
    const host = document.querySelector('.allplay');
    if (!host) return;
    let el = host.querySelector(':scope > .bt-caption-size-toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'bt-caption-size-toast';
      el.style.cssText =
        'position:absolute;top:8%;left:50%;transform:translateX(-50%);' +
        'z-index:2147483647;padding:6px 14px;border-radius:6px;' +
        'background:rgba(0,0,0,.75);color:#fff;font:600 18px/1.3 sans-serif;' +
        'pointer-events:none;transition:opacity .3s;opacity:0;';
      host.appendChild(el);
    }
    el.textContent = text;
    el.style.opacity = '1';
    clearTimeout(captionToastTimer);
    captionToastTimer = setTimeout(() => {
      el.style.opacity = '0';
    }, 1200);
  }

  // false — это не AllPlay (или меню ещё не построено), хоткей не наш.
  function stepCaptionSize(delta) {
    const btns = captionSizeButtons();
    if (!btns.length) return false;
    let idx = btns.findIndex((b) => b.getAttribute('aria-checked') === 'true');
    if (idx === -1) idx = btns.findIndex((b) => b.value === '100%');
    if (idx === -1) idx = 0;
    const next = Math.max(0, Math.min(btns.length - 1, idx + delta));
    if (next !== idx) btns[next].click();
    const edge = next === idx ? (delta > 0 ? ' (максимум)' : ' (минимум)') : '';
    showCaptionToast(`Субтитры ${btns[next].value}${edge}`);
    return true;
  }

  function installCaptionSizeKeys() {
    window.addEventListener(
      'keydown',
      (e) => {
        if (!isCaptionSizeKey(e)) return;
        if (isRealTextInput(e.composedPath()[0])) return;
        if (!stepCaptionSize(e.key === 'ArrowUp' ? 1 : -1)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
      },
      true
    );
    window.addEventListener('message', (e) => {
      const data = e.data;
      if (!data || data.type !== CAPTION_SIZE_MESSAGE) return;
      if (e.source !== window.parent) return;
      if (data.delta !== 1 && data.delta !== -1) return;
      stepCaptionSize(data.delta);
    });
  }

  // Alloha отдаёт субтитры как <track> .vtt, сконвертированные из ASS
  // небрежно: остаются векторные маски (\p1 — реплика целиком из "m 20 73 l
  // 13 218 ...") и огрызки тегов ("{=4}<b>текст</b>"). AllPlay держит дорожку
  // в mode=hidden и сам рисует cue.text в .allplay__captions, поэтому чистим
  // реплики прямо в TextTrack: маски — removeCue, теги в {} — вырезаем
  // (VTTCue.text writable, AllPlay показывает исправленное). Дорожка грузится
  // при включении (mode≠disabled) и заново при смене серии — ловим load у
  // <track> (не всплывает и до window не доходит → capture на document).
  const ASS_DRAWING = /^\s*m\s+-?\d+(\.\d+)?\s+-?\d+(\.\d+)?(\s+[mnlbspc]?\s*-?\d+(\.\d+)?)+\s*$/i;

  // Реплики «стыкуются», если следующая начинается не позже чем через
  // столько после конца предыдущей (округление таймингов при конвертации).
  const CUE_DUP_EPS = 0.002; // с

  // Чистку можно выключить кнопкой-метлой в панели AllPlay (рядом с «CC»).
  // Флаг — в localStorage домена плеера (у Alloha на animejoy домен
  // ротируется — тогда флаг сбрасывается на «вкл»). Выключение откатывает
  // правки: для каждой дорожки помним убранные реплики и исходный текст
  // изменённых (WeakMap — забывается вместе с дорожкой), removeCue/addCue
  // и запись cue.text обратимы.
  const ASS_CLEANER_KEY = 'bt-ass-cleaner';
  const assCleanerEdits = new WeakMap(); // TextTrack → { removed: [cue], texts: Map(cue → text), ends: Map(cue → endTime) }

  function assCleanerEnabled() {
    try {
      return localStorage.getItem(ASS_CLEANER_KEY) !== '0';
    } catch (e) {
      return true;
    }
  }

  function editsOf(track) {
    let edits = assCleanerEdits.get(track);
    if (!edits) {
      edits = { removed: [], texts: new Map(), ends: new Map() };
      assCleanerEdits.set(track, edits);
    }
    return edits;
  }

  function removeCueTracked(track, edits, cue) {
    edits.removed.push(cue);
    track.removeCue(cue);
  }

  // Ручные переносы (\N) переводчик ставит под ширину кадра ASS, а AllPlay
  // рисует реплику с white-space: pre-wrap и сам ширину не ограничивает (только
  // отступ 20 px по краям) — строка рвётся задолго до края, а 3–4 реплики
  // разом превращаются в стопку обрубков (Ликорис Рикоил, 10-я серия: 103
  // реплики диалога вида «Думаешь, найдёшь зацепку⏎среди диссертаций?»).
  // Склеиваем строки пробелом — переносит сам плеер по ширине. Строку,
  // которая начинается с тире, оставляем с новой строки: это реплики двух
  // персонажей. Заодно схлопываем пробелы (\h, отступы «   «ЛикоРеко»»).
  const CUE_DIALOG_DASH = /^(<[^>]+>)*[-–—]/;

  function unwrapCueLines(text) {
    let out = '';
    for (const raw of text.split('\n')) {
      const line = raw.replace(/[ \t\u00a0]+/g, ' ').trim();
      if (!line) continue;
      out += out ? (CUE_DIALOG_DASH.test(line) ? '\n' : ' ') + line : line;
    }
    return out;
  }

  function cleanAssCues(track) {
    if (!track || !track.cues || !assCleanerEnabled()) return;
    const edits = editsOf(track);
    for (const cue of Array.from(track.cues)) {
      if (typeof cue.text !== 'string') continue;
      const stripped = cue.text.replace(/\{[^}]*\}/g, '');
      // Маска бывает и с огрызком тега впереди — «{845}m 1519 277 l …»
      // (Ликорис Рикоил, 10-я серия, 12:30, 1602 таких реплики), поэтому
      // проверяем уже без тегов. И в HTML-теге — «<b>m -71 -24 l …</b>»
      // (12-я серия, 11:42, надпись на экране планшета) — их тоже снимаем.
      if (ASS_DRAWING.test(stripped.replace(/<[^>]*>/g, ''))) {
        removeCueTracked(track, edits, cue);
        continue;
      }
      const text = unwrapCueLines(stripped.replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' '));
      // От реплики из одних тегов остаётся "" — AllPlay склеивает активные
      // реплики через \n, и пустая даёт лишнюю пустую строку в стопке
      // (Ликорис Рикоил, 10-я серия, 07:45: 6 таких на серию).
      if (!text.replace(/<[^>]*>/g, '').trim()) {
        removeCueTracked(track, edits, cue);
        continue;
      }
      if (text !== cue.text) {
        if (!edits.texts.has(cue)) edits.texts.set(cue, cue.text);
        cue.text = text;
      }
    }
    // Дубли: ASS рисует надпись несколькими слоями (тень/обводка/заливка),
    // конвертер теги срезал — в .vtt остаются одинаковые реплики, и AllPlay
    // рисует их столбиком. Слои бывают с одним временем (Братство, 2-я серия,
    // 02:55 — 4 × «День, когда всё началось» 175.53–178.53) и анимированные,
    // со сдвигом (3-я серия, 00:46 — 6 × «Стальной Алхимик»: 45.90–50.28,
    // 45.90–49.82, 46.06–50.36, …). Поэтому реплики с одинаковым текстом,
    // которые перекрываются или стыкуются, сливаем в одну: первую по началу
    // растягиваем до самого позднего конца, остальные убираем. Надпись,
    // нарезанная по 40 мс, при этом склеивается в одну без дыр. Тот же текст
    // после паузы (повтор фразы) не трогаем. cues отсортированы по startTime.
    const lastByText = new Map(); // текст → оставленная реплика
    for (const cue of Array.from(track.cues)) {
      const kept = lastByText.get(cue.text);
      if (kept && cue.startTime <= kept.endTime + CUE_DUP_EPS) {
        if (cue.endTime > kept.endTime) {
          if (!edits.ends.has(kept)) edits.ends.set(kept, kept.endTime);
          kept.endTime = cue.endTime;
        }
        removeCueTracked(track, edits, cue);
      } else {
        lastByText.set(cue.text, cue);
      }
    }
    refreshCaptions(track);
  }

  function restoreAssCues(track) {
    const edits = assCleanerEdits.get(track);
    if (!edits) return;
    assCleanerEdits.delete(track);
    for (const [cue, end] of edits.ends) cue.endTime = end;
    for (const [cue, text] of edits.texts) cue.text = text;
    for (const cue of edits.removed) track.addCue(cue);
    refreshCaptions(track);
  }

  // AllPlay перерисовывает .allplay__captions по cuechange — без него
  // реплика на экране поменялась бы только на следующей.
  function refreshCaptions(track) {
    if (track.mode !== 'disabled') track.dispatchEvent(new Event('cuechange'));
  }

  function allTextTracks() {
    return Array.from(document.querySelectorAll('track'), (t) => t.track);
  }

  function setAssCleaner(enabled) {
    try {
      localStorage.setItem(ASS_CLEANER_KEY, enabled ? '1' : '0');
    } catch (e) {
      /* без хранилища — работает до перезагрузки */
    }
    allTextTracks().forEach(enabled ? cleanAssCues : restoreAssCues);
    syncAssCleanerButton();
  }

  // Кнопка — в самой панели (.allplay__controls), с классами и разметкой
  // родных кнопок AllPlay (иконки icon--pressed/--not-pressed, подсказки
  // label--pressed/--not-pressed): прячется и показывается вместе с
  // интерфейсом, в том числе в fullscreen, и выглядит как своя. Панель
  // AllPlay пересоздаёт при каждой смене серии (корневой .allplay живёт) —
  // поэтому вставляем заново по loadstart и по смене детей .allplay.
  const ASS_BTN_CLASS = 'bt-ass-cleaner-btn';
  const BROOM =
    '<path d="M16.6 1.4a.9.9 0 0 0-1.3 0L9.7 7l1.3 1.3 5.6-5.6a.9.9 0 0 0 0-1.3z"/>' +
    '<path d="M8.6 7.6 6.9 9.3l1.8 1.8 1.7-1.7zM6.2 10 1 13.2c1 1.6 2.2 2.8 3.8 3.8L8 11.8z"/>';
  const SLASH = '<path d="M1.6.3 17.7 16.4l-1.3 1.3L.3 1.6z"/>';

  function syncAssCleanerButton() {
    const btn = document.querySelector('.' + ASS_BTN_CLASS);
    if (!btn) return;
    const on = assCleanerEnabled();
    btn.classList.toggle('allplay__control--pressed', on);
    btn.setAttribute('aria-pressed', String(on));
  }

  function ensureAssCleanerButton() {
    const captionsBtn = document.querySelector('.allplay__controls button[data-allplay="captions"]');
    if (!captionsBtn || document.querySelector('.' + ASS_BTN_CLASS)) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `allplay__controls__item allplay__control ${ASS_BTN_CLASS}`;
    btn.innerHTML =
      `<svg class="icon--pressed" viewBox="0 0 18 18" aria-hidden="true">${BROOM}</svg>` +
      `<svg class="icon--not-pressed" viewBox="0 0 18 18" aria-hidden="true" style="opacity:.6">${BROOM}${SLASH}</svg>` +
      '<span class="label--pressed allplay__tooltip">Чистка субтитров: вкл</span>' +
      '<span class="label--not-pressed allplay__tooltip">Чистка субтитров: выкл</span>';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      setAssCleaner(!assCleanerEnabled());
    });
    captionsBtn.after(btn);
    syncAssCleanerButton();
  }

  let assRootObserved = null;

  function watchAllplayRoot() {
    ensureAssCleanerButton();
    const root = document.querySelector('.allplay');
    if (!root || root === assRootObserved) return;
    assRootObserved = root;
    // Только прямые дети: панель — ребёнок .allplay; subtree не нужен.
    new MutationObserver(ensureAssCleanerButton).observe(root, { childList: true });
  }

  function installAssCueCleaner() {
    document.addEventListener(
      'load',
      (e) => {
        if (!e.target || e.target.tagName !== 'TRACK') return;
        // Новая загрузка — новые реплики, старые правки к ним не относятся.
        assCleanerEdits.delete(e.target.track);
        cleanAssCues(e.target.track);
        watchAllplayRoot();
      },
      true
    );
    // loadstart не всплывает — capture; приходит сразу после пересборки панели.
    document.addEventListener('loadstart', watchAllplayRoot, true);
    // Мост мог включиться позже (по нашему сообщению) — дочистить уже загруженное.
    allTextTracks().forEach(cleanAssCues);
    watchAllplayRoot();
  }

  // Alloha — плеер AllPlay (форк Plyr: классы allplay__*, кнопки
  // [data-allplay=...]). На animejoy у него в плейлисте один пункт на весь
  // сезон, а серии переключаются внутри плеера его кнопками ‹ › (документ
  // не перезагружается, но <video> пересоздаётся и фокус падает на body) —
  // их и жмём по просьбе сверху. Домен у плеера случайный, поэтому узнаём
  // его по DOM, а не по hostname. Родные хоткеи AllPlay (Space, ←/→
  // перемотка 10 с, ↑/↓ громкость, F, M) работают при любом фокусе внутри
  // документа плеера, в том числе на body, — их не трогаем; Ctrl+стрелки он
  // игнорирует. Второй <video> в документе — рекламный (rmp-ad), он после
  // основного, так что querySelector('video') берёт нужный.
  function isAllplay() {
    return !!document.querySelector('.allplay');
  }

  function installAllplay() {
    window.addEventListener('message', (e) => {
      const data = e.data;
      if (!data || data.type !== PLAYER_NAV_MESSAGE) return;
      if (e.source !== window.parent) return;
      if (data.delta !== 1 && data.delta !== -1) return;

      const btn = document.querySelector(
        `button[data-allplay="${data.delta === 1 ? 'next' : 'prev'}"]`
      );
      if (btn) {
        if (!btn.disabled) btn.click();
        return;
      }

      // Своих кнопок нет — может, плеер уровнем ниже.
      for (let i = 0; i < window.frames.length; i++) {
        try {
          window.frames[i].postMessage(data, '*');
        } catch (err) {
          /* чужой фрейм закрыт/недоступен */
        }
      }
    });

    // Кнопка PiP → псевдо-fullscreen, как на yummyani: обработчик висит на
    // самой кнопке, capture на window срабатывает раньше, и
    // requestPictureInPicture не вызывается вовсе.
    window.addEventListener(
      'click',
      (e) => {
        if (!e.target.closest || !e.target.closest('button[data-allplay="pip"]')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        window.top.postMessage({ type: FS_MESSAGE, action: 'toggle' }, '*');
      },
      true
    );
  }

  // Родной полный экран плеера Mail внутри ajsubs не включается: плеер зовёт
  // обычный requestFullscreen на своём контейнере, иконка переключается, а
  // экран — нет. Поэтому его кнопку (и двойной клик по видео, который у Mail
  // тоже fullscreen) перехватываем раньше плеера (capture на window) и
  // включаем тот же псевдо-fullscreen, что и по F9.
  function installMailFullscreenIntercept() {
    function intercept(e) {
      e.preventDefault();
      e.stopImmediatePropagation();
      window.top.postMessage({ type: FS_MESSAGE, action: 'toggle' }, '*');
    }

    window.addEventListener(
      'click',
      (e) => {
        if (e.target.closest && e.target.closest('.b-video-controls__fullscreen-button')) intercept(e);
      },
      true
    );
    window.addEventListener(
      'dblclick',
      (e) => {
        if (e.target.closest && e.target.closest('.b-video-html5__video-area')) intercept(e);
      },
      true
    );
  }

  // Родные хоткеи Playerjs ("Наш плеер") закрыты двумя разными внутренними
  // флагами, и оба ставятся мышью, а не фокусом — после Ctrl+←/→ мышь обычно
  // над списком серий, и хоткеи молчат:
  //  - Space / F / M пускает флаг "мышь над плеером" (в коде `o.4C`), его
  //    ставит mouseenter/mouseover — синхронно;
  //  - стрелки (перемотка ←/→, громкость ↑/↓) смотрят только на флаг "был
  //    клик по плееру" (`o.6N`), его ставит mouseup по плееру — и не сразу, а
  //    отложенным таймером (проверено: через 50 мс ещё нет, через ~650 мс уже
  //    есть). При этом любой mouseup, всплывший до документа плеера, сначала
  //    синхронно сбрасывает этот флаг и только потом таймер ставит его снова.
  // Поэтому "наведение" шлём синхронно на каждое нажатие (capture на window —
  // раньше обработчиков плеера), а "клик" (голый mouseup, без mousedown —
  // так плеер не считает это кликом по видео и play/pause не трогает;
  // проверено) — ТОЛЬКО заранее: когда в плеере появился <video> и когда после
  // переключения серии ставим фокус. "Клик" на каждое нажатие ломает стрелки:
  // mouseup обнуляет флаг ровно в момент, когда плеер проверяет эту же
  // клавишу (проверено — громкость переставала меняться). mouseenter/
  // pointerenter не всплывают, поэтому шлём их на всю цепочку предков — какой
  // из элементов плеер слушает, снаружи не видно.
  function playerCenter() {
    const x = window.innerWidth / 2;
    const y = window.innerHeight / 2;
    const el = document.elementFromPoint(x, y);
    return el ? { el, init: { clientX: x, clientY: y, view: window } } : null;
  }

  function armPlayerHover() {
    const c = playerCenter();
    if (!c) return;
    const { el, init } = c;

    const chain = [];
    for (let n = el; n; n = n.parentElement) chain.push(n);
    for (const n of chain.reverse()) {
      n.dispatchEvent(new PointerEvent('pointerenter', { ...init, bubbles: false }));
      n.dispatchEvent(new MouseEvent('mouseenter', { ...init, bubbles: false }));
    }
    el.dispatchEvent(new PointerEvent('pointerover', { ...init, bubbles: true }));
    el.dispatchEvent(new MouseEvent('mouseover', { ...init, bubbles: true }));
    el.dispatchEvent(new PointerEvent('pointermove', { ...init, bubbles: true }));
    el.dispatchEvent(new MouseEvent('mousemove', { ...init, bubbles: true }));
  }

  function armPlayerClick() {
    const c = playerCenter();
    if (!c) return;
    const init = { ...c.init, bubbles: true, button: 0 };
    c.el.dispatchEvent(new PointerEvent('pointerup', init));
    c.el.dispatchEvent(new MouseEvent('mouseup', init));
  }

  // AllPlay (Alloha) хоткеи пускает без мыши, а синтетическое наведение ему
  // только показывает панель управления на каждое нажатие — не шлём.
  function armPlayer() {
    // OK: «клик» по центру мимо кнопок ему не нужен (хоткеи — фокусом на
    // .keyboard-controls) и мог бы поставить на паузу.
    if (isAllplay() || isOk()) return;
    armPlayerHover();
    armPlayerClick();
  }

  function installHoverArming() {
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.ctrlKey || e.altKey || e.metaKey) return;
        if (isRealTextInput(e.target)) return;
        if (!document.querySelector('video') || isAllplay()) return;
        armPlayerHover();
      },
      true
    );

    // Первый "клик" — как только плеер построился, чтобы стрелки работали уже
    // с первого нажатия, даже если серию не переключали хоткеем.
    let tries = 0;
    (function waitForVideo() {
      if (document.querySelector('video')) {
        armPlayer();
        return;
      }
      if (++tries < ARM_POLL_TRIES) setTimeout(waitForVideo, VIDEO_POLL_MS);
    })();
  }

  // Страховка для Space поверх installHoverArming (добавлена в 1.1, до того как
  // нашёлся способ с наведением; оставлена на случай, если плеер всё-таки
  // проигнорирует нажатие). Фокус на <video> стоит, но Playerjs ("Наш плеер")
  // хоткеи слушает только когда считает плеер "своим": в его keydown стоит
  // проверка глобального флага "активный плеер" + "мышь над плеером", которые
  // выставляются наведением/кликом, а не фокусом. Имя флага обфусцировано —
  // выставлять его руками хрупко. Поэтому страхуемся по факту: если за
  // SPACE_CHECK_MS после Space состояние плеера не поменялось, значит плеер
  // нажатие проигнорировал — переключаем play/pause сами. Если плеер Space
  // обработал (мышь над ним), состояние уже другое, и мы ничего не делаем.
  //
  // У Playerjs переключаем через его API (window.playerjs / window.player —
  // см. PLAYERJS_GLOBALS; @grant none → мы в контексте страницы): до первого запуска src у <video> ещё не выставлен,
  // и голый video.play() падает с AbortError. Для остальных плееров —
  // напрямую через <video>.
  const SPACE_CHECK_MS = 150;

  // Имя переменной задаёт страница плеера: `playerjs` у "Наш плеер"
  // (animejoya.ru), `player` у AllVideo (fsst.online → incvideo1.online).
  const PLAYERJS_GLOBALS = ['playerjs', 'player'];

  function playerjsApi() {
    for (const name of PLAYERJS_GLOBALS) {
      const p = window[name];
      if (p && typeof p.api === 'function') return p;
    }
    return null;
  }

  function isPlaying(video) {
    const pjs = playerjsApi();
    if (pjs) {
      try {
        return !!pjs.api('playing');
      } catch (e) {
        /* упадём на <video> */
      }
    }
    return !video.paused;
  }

  function togglePlayback(video) {
    const pjs = playerjsApi();
    if (pjs) {
      try {
        pjs.api('toggle');
        return;
      } catch (e) {
        /* упадём на <video> */
      }
    }
    if (video.paused) {
      const p = video.play();
      if (p && p.catch) p.catch(() => {});
    } else {
      video.pause();
    }
  }

  function installSpaceFallback() {
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== ' ' || e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
        if (isRealTextInput(e.target)) return;

        const video = document.querySelector('video');
        if (!video) return;
        const wasPlaying = isPlaying(video);

        setTimeout(() => {
          if (!video.isConnected || isPlaying(video) !== wasPlaying) return;
          togglePlayback(video);
        }, SPACE_CHECK_MS);
      },
      true
    );
  }

  // Playerjs в AllVideo при старте читает громкость из localStorage.pljsvolume,
  // а ↑/↓ её туда не сохраняют (проверено: video.volume 0.6, ключ остался 0.4),
  // так что после перезагрузки громкость откатывается. Сохраняем сами по
  // volumechange. Событие не всплывает, поэтому capture на document. Mute
  // video.volume не трогает — такие события пропускаем.
  function installAllVideoVolumeSaver() {
    if (!ALLVIDEO_HOST.test(location.hostname)) return;
    document.addEventListener(
      'volumechange',
      (e) => {
        const video = e.target;
        if (video.tagName !== 'VIDEO' || video.muted) return;
        try {
          localStorage.setItem('pljsvolume', String(video.volume));
        } catch (err) {
          /* localStorage закрыт — громкость просто не запомнится */
        }
      },
      true
    );
  }

  // Родной шаг ↑/↓ у Playerjs в AllVideo — 0.2, пользователю нужен 0.1.
  // Перехватываем голые ↑/↓ на window в capture (раньше обработчиков плеера)
  // и ставим громкость через api('volume') — так двигается и его слайдер.
  // Значение округляем до десятых, чтобы не копилась ошибка float.
  // volumechange от этого же запоминает installAllVideoVolumeSaver.
  const VOLUME_STEP = 0.1;

  function installAllVideoVolumeStep() {
    if (!ALLVIDEO_HOST.test(location.hostname)) return;
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
        if (isRealTextInput(e.target)) return;
        const video = document.querySelector('video');
        if (!video) return;
        const dir = e.key === 'ArrowUp' ? 1 : -1;
        const next = Math.min(1, Math.max(0, Math.round((video.volume + dir * VOLUME_STEP) * 10) / 10));
        e.preventDefault();
        e.stopImmediatePropagation();
        const pjs = playerjsApi();
        if (pjs) {
          try {
            pjs.api('volume', next);
            return;
          } catch (err) {
            /* упадём на <video> */
          }
        }
        video.volume = next;
      },
      true
    );
  }

  // ==================== Ветка внутри iframe плеера ====================
  //
  // Домены плееров используются и другими сайтами, поэтому хоткей включаем
  // только если нас встроил ajsubs (по referrer). Мост фокуса гейта не требует:
  // он лишь ждёт нашего сообщения.
  if (window.top !== window.self) {
    installVideoFocusBridge();

    let embedder = '';
    try {
      embedder = new URL(document.referrer).hostname;
    } catch (e) {
      /* referrer пустой/битый — считаем, что встроены не нами */
    }
    if (SITE_HOST.test(embedder)) {
      installKeyBridge();
      installAllVideoVolumeSaver();
      installAllVideoVolumeStep();
    }
    return;
  }

  // @match стоит на все сайты (ради плеера с плавающим доменом) — верхний
  // документ трогаем только на самих ajsubs/animejoy/otakujoy.
  if (!SITE_HOST.test(location.hostname)) return;

  // ==================== Список серий ====================
  //
  // Плейлист сайта (templates/AnimeJoy/playlists/player.js) держит ВСЕ серии
  // всех озвучек и плееров в одном .playlists-videos; серии текущего выбора
  // помечены .visible, текущая серия — .active. Классы выставляет jQuery
  // синхронно в обработчике клика, так что состояние после нашего клика сразу
  // актуально — "оптимистичный" указатель, как на yummyani, не нужен.
  //
  // У Kodik в плейлисте один пункт "~" (сериал целиком, серии внутри самого
  // плеера) — меньше двух пунктов считаем "списка нет" и хоткей не трогаем.

  function visibleEpisodes() {
    return [...document.querySelectorAll('.playlists-videos li.visible')];
  }

  // Длинные сериалы (Ван-Пис 1101+, CDA/Sibnet у «Братства») сайт режет на
  // диапазоны «1101-1110» — нижний уровень .playlists-lists, data-id пункта
  // диапазона = data-id его серий, соседние диапазоны того же плеера —
  // соседние li.visible. На краю диапазона Ctrl+←/→ переходит в соседний:
  // клик по нему (сайт показывает его серии и включает первую), дальше —
  // первая/последняя серия. Без уровня диапазонов (data-id серий = пункт
  // плеера) соседний пункт — другой плеер, туда не переходим.
  const RANGE_RE = /^\s*\d+\s*[-–]\s*\d+\s*$/;

  function neighbourRange(edge, delta) {
    const id = edge && edge.getAttribute('data-id');
    if (!id) return null;
    const chip = [...document.querySelectorAll('.playlists-lists li.visible')].find((li) => li.getAttribute('data-id') === id);
    if (!chip || !RANGE_RE.test(chip.textContent)) return null;
    const chips = [...chip.parentElement.children].filter((li) => li.classList.contains('visible'));
    const next = chips[chips.indexOf(chip) + delta];
    if (!next || !RANGE_RE.test(next.textContent)) return null;
    return next;
  }

  function crossRange(edge, delta) {
    const next = neighbourRange(edge, delta);
    if (!next) return null;
    next.click();
    const items = visibleEpisodes();
    return (delta > 0 ? items[0] : items[items.length - 1]) || null;
  }

  // Переключит ли switchEpisode серию — без кликов (для выхода из родного
  // fullscreen заранее, см. navigate).
  function hasNeighbourEpisode(delta) {
    const items = visibleEpisodes();
    if (items.length < 2) return false;
    const idx = items.findIndex((li) => li.classList.contains('active'));
    if (idx === -1) return false;
    return !!items[idx + delta] || !!neighbourRange(items[idx], delta);
  }

  function playerFrame() {
    return document.querySelector('.playlists-iframe iframe');
  }

  function focusIsOurs() {
    const el = document.activeElement;
    return !el || el === document.body || el === document.documentElement || el === playerFrame();
  }

  function focusPlayer() {
    if (!focusIsOurs()) return;
    const frame = playerFrame();
    if (!frame) return;
    try {
      frame.focus({ preventScroll: true });
    } catch (e) {
      /* не критично */
    }
  }

  let focusDeadline = 0;
  let focusTimer = null;

  function pingVideoFocus() {
    focusTimer = null;
    if (Date.now() > focusDeadline || !focusIsOurs()) return;

    const frame = playerFrame();
    if (frame && frame.contentWindow) {
      try {
        frame.contentWindow.postMessage({ type: FOCUS_MESSAGE }, '*');
      } catch (e) {
        /* фрейм ещё пересоздаётся — повторим */
      }
    }
    focusTimer = setTimeout(pingVideoFocus, FOCUS_PING_MS);
  }

  function requestVideoFocus() {
    focusDeadline = Date.now() + FOCUS_WINDOW_MS;
    if (focusTimer === null) pingVideoFocus();
  }

  // Лента серий — горизонтальный Sly-слайдер: без прокрутки выбранная серия
  // может уехать за край. Скрипт работает в контексте страницы (@grant none),
  // так что используем её же jQuery/Sly; если что-то не так — не страшно.
  function scrollStripTo(target) {
    try {
      window.jQuery('.playlists-videos .playlists-items').sly('toCenter', target);
    } catch (e) {
      /* лента не прокрутится, переключение от этого не зависит */
    }
  }

  // ==================== Псевдо-fullscreen ====================
  //
  // До <video> плеера отсюда не дотянуться (cross-origin), поэтому на весь
  // viewport растягиваем контейнер .playlists-iframe — iframe в нём
  // width/height 100% и тянется следом. Сайт пересоздаёт сам iframe на каждую
  // серию/плеер, а контейнер оставляет, так что режим переживает Ctrl+←/→.
  // Предков с transform/filter, которые сломали бы position: fixed, нет.
  let fsContainer = null;
  let savedStyle = null;

  function enterFullscreen() {
    const container = document.querySelector('.playlists-iframe');
    if (!container) return;

    savedStyle = container.getAttribute('style');
    Object.assign(container.style, {
      position: 'fixed',
      top: '0',
      left: '0',
      width: '100vw',
      height: '100vh',
      margin: '0',
      zIndex: '2147483647',
    });
    // animejoy-title-ui держит html { scrollbar-gutter: stable } — с overflow:
    // hidden место под полосу прокрутки остаётся пустой полосой справа поверх
    // плеера. Инлайн-стиль перебивает его на время режима.
    document.documentElement.style.overflow = 'hidden';
    document.documentElement.style.scrollbarGutter = 'auto';
    fsContainer = container;
    focusPlayer();
  }

  function exitFullscreen() {
    if (!fsContainer) return;
    if (savedStyle === null) fsContainer.removeAttribute('style');
    else fsContainer.setAttribute('style', savedStyle);
    document.documentElement.style.overflow = '';
    document.documentElement.style.scrollbarGutter = '';
    fsContainer = null;
  }

  function toggleFullscreen() {
    // Плейлист целиком могли перегрузить аяксом — старый контейнер уже не в DOM.
    if (fsContainer && !fsContainer.isConnected) exitFullscreen();
    fsContainer ? exitFullscreen() : enterFullscreen();
  }

  // Сообщение принимаем только из нашего плеера — в том числе из вложенного в
  // него фрейма (у некоторых плееров <video> на уровень глубже).
  function fromPlayer(source) {
    const frame = playerFrame();
    if (!frame || !source) return false;
    for (let w = source, i = 0; w && i < 5; w = w.parent, i++) {
      if (w === frame.contentWindow) return true;
      if (w === w.parent) break;
    }
    return false;
  }

  // 'switched' / 'boundary' / 'unavailable' (списка нет — хоткей не наш)
  function switchEpisode(delta) {
    const items = visibleEpisodes();
    if (items.length < 2) return 'unavailable';

    const idx = items.findIndex((li) => li.classList.contains('active'));
    if (idx === -1) return 'unavailable';

    let target = items[idx + delta];
    if (!target) {
      target = crossRange(items[idx], delta);
      if (!target) return 'boundary';
    }

    // Обработчик сайта требует event.target именно <li> (клик по значку
    // "просмотрено" внутри он игнорирует) — .click() на самом li это даёт.
    // После перехода в соседний диапазон вперёд его первую серию сайт уже
    // включил — второй клик перезагрузил бы плеер.
    if (!target.classList.contains('active')) target.click();
    scrollStripTo(target);

    focusPlayer();
    requestVideoFocus();
    setTimeout(focusPlayer, 1200);
    return 'switched';
  }

  // Списка серий на сайте нет (Alloha: один пункт на сезон) — просим плеер
  // переключить серию своими кнопками. false — плеера нет, хоткей не наш.
  function switchEpisodeInPlayer(delta) {
    const frame = playerFrame();
    if (!frame || !frame.contentWindow) return false;
    try {
      frame.contentWindow.postMessage({ type: PLAYER_NAV_MESSAGE, delta }, '*');
    } catch (e) {
      return false;
    }
    // Нажали на странице — переносим фокус в плеер, чтобы Space/стрелки дальше
    // шли ему. Если нажали в самом плеере, фокус там и так.
    focusPlayer();
    requestVideoFocus();
    return true;
  }

  // ==================== Родной fullscreen и смена серии ====================
  //
  // Родной fullscreen плеера (□ = f, кнопка плеера): в нашем документе
  // fullscreenElement — сам <iframe> плеера. Клик по серии сносит этот iframe,
  // Chrome выходит из полного экрана асинхронно, а новый плеер стартует
  // посреди выхода: OK (ok.ru) после этого показывает кнопку «выйти из полного
  // экрана», которая ничего не делает, и серия не запускается. Поэтому перед
  // сменой серии переводим в полный экран контейнер .playlists-iframe: он ложится
  // поверх iframe без выхода из полного экрана, сайт его не пересоздаёт, и
  // следующие серии открываются в том же полном экране. Жест для
  // requestFullscreen есть: нажатие внутри cross-origin iframe активирует и
  // родительские документы.
  //
  // Новый плеер о нашем полном экране не знает: f перехватывает мост
  // (installContainerFsBridge), а кнопка плеера или двойной клик просят полный
  // экран для себя — поверх контейнера. Для пользователя это «выйти», поэтому
  // по такому запросу выходим совсем — на обычную страницу. Не сразу: плеер
  // должен успеть увидеть свой вход, иначе его кнопка остаётся в «выйти».
  //
  // Запасной путь, если Chrome отказал: штатно выйти, дождаться окна, включить
  // псевдо-fullscreen и только потом переключить серию.
  const NATIVE_FS_SETTLE_MS = 300;
  const NATIVE_FS_TIMEOUT_MS = 1500;
  let leavingNativeFs = false;
  const PLAYER_FS_SETTLE_MS = 300;
  let containerFs = false; // полный экран держит наш контейнер

  // animejoy-title-ui держит html { scrollbar-gutter: stable }: без этого справа
  // от плеера в полном экране контейнера остаётся полоса под прокрутку.
  function addContainerFsStyle() {
    if (document.getElementById('aen-container-fs')) return;
    const style = document.createElement('style');
    style.id = 'aen-container-fs';
    style.textContent =
      'html:has(.playlists-iframe:fullscreen){overflow:hidden!important;scrollbar-gutter:auto!important}';
    document.head.append(style);
  }

  function setContainerFs(on) {
    if (containerFs === on) return;
    containerFs = on;
    const frame = playerFrame();
    if (frame && frame.contentWindow) {
      frame.contentWindow.postMessage({ type: CONTAINER_FS_MESSAGE, on }, '*');
    }
  }

  function leaveNativeFullscreen() {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        document.removeEventListener('fullscreenchange', onChange);
        resolve();
      };
      const onChange = () => {
        if (!document.fullscreenElement) setTimeout(finish, NATIVE_FS_SETTLE_MS);
      };
      document.addEventListener('fullscreenchange', onChange);
      setTimeout(finish, NATIVE_FS_TIMEOUT_MS);
      try {
        document.exitFullscreen().catch(finish);
      } catch (e) {
        finish();
      }
    });
  }

  // exitFullscreen снимает только верхний элемент — повторяем, пока под ним
  // остаётся контейнер.
  async function exitAllNativeFullscreen() {
    setContainerFs(false);
    for (let i = 0; i < 3 && document.fullscreenElement; i++) {
      try {
        await document.exitFullscreen();
      } catch (e) {
        break;
      }
    }
  }

  document.addEventListener('fullscreenchange', () => {
    const el = document.fullscreenElement;
    if (!el) setContainerFs(false);
    else if (containerFs && el === playerFrame()) {
      setContainerFs(false);
      setTimeout(exitAllNativeFullscreen, PLAYER_FS_SETTLE_MS);
    }
  });

  async function switchFromNativeFullscreen(delta) {
    const container = document.querySelector('.playlists-iframe');
    addContainerFsStyle();
    try {
      await container.requestFullscreen();
      setContainerFs(true);
    } catch (e) {
      await leaveNativeFullscreen();
      if (!fsContainer) enterFullscreen();
    }
    switchEpisode(delta);
  }

  function navigate(delta) {
    const frame = playerFrame();
    if (frame && document.fullscreenElement === frame && hasNeighbourEpisode(delta)) {
      // Повторные Ctrl+←/→, пока режим меняется, глотаем.
      if (leavingNativeFs) return true;
      leavingNativeFs = true;
      switchFromNativeFullscreen(delta).finally(() => {
        leavingNativeFs = false;
      });
      return true;
    }
    if (leavingNativeFs) return true;

    const result = switchEpisode(delta);
    if (result !== 'unavailable') return true;
    return switchEpisodeInPlayer(delta);
  }

  window.addEventListener('message', (e) => {
    const data = e.data;
    if (!data) return;

    if (data.type === FOCUS_ACK) {
      if (data.focused === true) {
        focusDeadline = 0;
        clearTimeout(focusTimer);
        focusTimer = null;
      }
      return;
    }

    if (data.type === FS_MESSAGE) {
      if (!fromPlayer(e.source)) return;
      data.action === 'exit' ? exitFullscreen() : toggleFullscreen();
      return;
    }

    if (data.type === CONTAINER_FS_MESSAGE) {
      if (!fromPlayer(e.source)) return;
      if (data.action === 'query') e.source.postMessage({ type: CONTAINER_FS_MESSAGE, on: containerFs }, '*');
      else if (data.action === 'exit' && containerFs) exitAllNativeFullscreen();
      return;
    }

    if (data.type !== NAV_MESSAGE) return;
    if (data.delta !== 1 && data.delta !== -1) return;
    navigate(data.delta);
  });

  // Серию выбрали кликом (мышью или курсором пульта): фокус остаётся на body,
  // и Space/стрелки дальше уходят странице, а не плееру. Переносим в плеер
  // так же, как после Ctrl+←/→. Сайт пересоздаёт iframe в своём обработчике
  // клика (делегирован на body) — поэтому после него, через setTimeout.
  document.addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted || !e.target.closest) return;
      if (!e.target.closest('.playlists-videos li')) return;
      setTimeout(() => {
        focusPlayer();
        requestVideoFocus();
      }, 0);
    },
    true
  );

  // ==================== Хоткеи ====================

  document.addEventListener(
    'keydown',
    (e) => {
      if (isRealTextInput(e.target)) return;

      if (e.key === 'F9') {
        e.preventDefault();
        e.stopPropagation();
        toggleFullscreen();
        return;
      }
      if (e.key === 'Escape' && fsContainer) {
        exitFullscreen();
        return;
      }

      if (isCaptionSizeKey(e)) {
        // Размер субтитров меняет сам плеер (Alloha) — пробрасываем ему.
        const frame = playerFrame();
        if (!frame || !frame.contentWindow) return;
        e.preventDefault();
        e.stopPropagation();
        frame.contentWindow.postMessage(
          { type: CAPTION_SIZE_MESSAGE, delta: e.key === 'ArrowUp' ? 1 : -1 },
          '*'
        );
        return;
      }

      if (!isNavKey(e)) return;
      if (navigate(e.key === 'ArrowRight' ? 1 : -1)) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );
})();
