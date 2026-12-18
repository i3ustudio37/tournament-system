/* S3 靜態頁殼：不依賴 Next；磁碟格式與 offline-snapshots.ts 同步。 */
(() => {
  'use strict';
  const DB_NAME = 'viewer-offline';
  const DB_VERSION = 1;
  const SNAPSHOTS = 'snapshots';
  const TOMBSTONES = 'tombstones';
  const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
  const MAX_TOURNAMENTS = 30;
  const CODE_PATTERN = /^[a-z0-9-]{6,64}$/;
  const TEAM_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const VIEWS = { now: '現在', schedule: '賽程', standings: '排名', info: '資訊' };
  const MISSING = '這場賽事還沒有離線資料，連上網路後再看';
  const object = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
  const objectArray = (value) => Array.isArray(value) && value.every(object);
  const timestamp = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
  // 與 apps/participant/src/model/outcome.ts 共用測試案例。
  function matchOutcome({ status, scoreA, scoreB }) {
    if (status !== 'done' || scoreA === null || scoreB === null) return null;
    if (scoreA === scoreB) return 'draw';
    return scoreA > scoreB ? 'a' : 'b';
  }
  function normalizeCode(code) {
    if (typeof code !== 'string') return null;
    const normalized = code.toLowerCase();
    return CODE_PATTERN.test(normalized) ? normalized : null;
  }
  const parseView = (view) => Object.hasOwn(VIEWS, view) ? view : 'now';
  function route(pathname, search) {
    const match = /^\/p\/([^/]+)\/?$/.exec(pathname);
    return { home: pathname === '/', code: match ? normalizeCode(match[1]) : null,
      view: parseView(new URLSearchParams(search).get('view')) };
  }
  function publicHref(code, view = 'now') {
    const normalized = normalizeCode(code);
    if (normalized === null) return null;
    const selected = parseView(view);
    return `/p/${normalized}${selected === 'now' ? '' : `?view=${selected}`}`;
  }

  // 與 S1 相同：驗證會走訪的集合，保留對新增欄位／enum 的相容性。
  function validSnapshot(value) {
    if (!object(value) || value.contractVersion !== 1 || !timestamp(value.readAt)
      || value.timeZone !== 'Asia/Taipei' || !object(value.tournament)
      || !object(value.schedule) || !object(value.results)) return false;
    const { tournament, schedule, results } = value;
    if (typeof tournament.code !== 'string' || normalizeCode(tournament.code) === null
      || typeof tournament.id !== 'string' || typeof tournament.name !== 'string'
      || (tournament.venue !== null && typeof tournament.venue !== 'string')
      || !object(tournament.units)
      || !Object.values(tournament.units).every((units) => Array.isArray(units) && units.every((unit) => typeof unit === 'string'))) return false;
    if (!objectArray(schedule.days) || !schedule.days.every((day) => objectArray(day.breaks))
      || !objectArray(schedule.courts) || !objectArray(schedule.divisions)
      || !schedule.divisions.every((division) => Array.isArray(division.courtNos)
        && Array.isArray(division.dayIndexes) && objectArray(division.dayWindows))) return false;
    if (!objectArray(value.teams) || !value.teams.every((team) => typeof team.id === 'string'
      && typeof team.name === 'string' && object(team.staff) && Array.isArray(team.staff.members)
      && team.staff.members.every((member) => typeof member === 'string'))
      || !objectArray(value.stages) || !objectArray(value.matches)) return false;
    if (!objectArray(results.standings) || !results.standings.every((table) => objectArray(table.rows)
      && Array.isArray(table.tiebreakers))
      || !objectArray(results.finalPlacements) || !results.finalPlacements.every((placement) => placement.places === null || objectArray(placement.places))
      || !objectArray(results.champions) || !objectArray(results.overallPlacements)
      || !results.overallPlacements.every((placement) => objectArray(placement.places))) return false;
    return objectArray(value.summary) && value.summary.every((summary) => Array.isArray(summary.tiebreakers)
      && objectArray(summary.stages) && summary.stages.every((stage) => objectArray(stage.items)));
  }
  function decodeRecord(value) {
    if (!object(value) || typeof value.code !== 'string' || normalizeCode(value.code) !== value.code
      || !timestamp(value.readAt) || !timestamp(value.savedAt) || !validSnapshot(value.snapshot)
      || value.readAt !== value.snapshot.readAt
      || value.code !== normalizeCode(value.snapshot.tournament.code)) return null;
    const snapshot = { ...value.snapshot };
    delete snapshot.rules;
    return { code: value.code, snapshot, readAt: value.readAt, savedAt: value.savedAt };
  }

  function openDatabase(factory = globalThis.indexedDB) {
    return new Promise((resolve) => {
      if (!factory) { resolve(null); return; }
      let unavailable = false;
      try {
        // 不指定版本；不存在時 abort，建庫僅由 S1 負責。
        const request = factory.open(DB_NAME);
        request.onupgradeneeded = () => {
          unavailable = true;
          request.transaction.abort();
          resolve(null);
        };
        request.onerror = () => resolve(null);
        request.onblocked = () => { unavailable = true; resolve(null); };
        request.onsuccess = () => {
          const db = request.result;
          if (unavailable || db.version !== DB_VERSION
            || !db.objectStoreNames.contains(SNAPSHOTS) || !db.objectStoreNames.contains(TOMBSTONES)) {
            db.close(); resolve(null); return;
          }
          db.onversionchange = () => db.close();
          resolve(db);
        };
      } catch { resolve(null); }
    });
  }
  const requestResult = (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  function indexedStorage(factory) {
    return {
      clear() {
        return new Promise((resolve) => {
          try {
            const idb = factory ?? globalThis.indexedDB;
            if (!idb) { resolve(true); return; }
            const request = idb.deleteDatabase(DB_NAME);
            request.onsuccess = () => resolve(true);
            request.onerror = request.onblocked = () => resolve(false);
          } catch { resolve(false); }
        });
      },
      async run(work) {
        const db = await openDatabase(factory);
        if (!db) throw new Error('本機資料不可用');
        try {
          const tx = db.transaction([SNAPSHOTS, TOMBSTONES], 'readwrite');
          const completed = new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onabort = tx.onerror = () => reject(tx.error || new Error('讀取失敗'));
          });
          const result = (async () => {
            try {
              return await work({
                get: (store, code) => requestResult(tx.objectStore(store).get(code)),
                getAll: (store) => requestResult(tx.objectStore(store).getAll()),
                put: (store, value) => requestResult(tx.objectStore(store).put(value)),
                delete: (store, code) => requestResult(tx.objectStore(store).delete(code)),
                clear: (store) => requestResult(tx.objectStore(store).clear()),
              });
            } catch (error) {
              try { tx.abort(); } catch { /* 交易已結束。 */ }
              throw error;
            }
          })();
          return (await Promise.all([result, completed]))[0];
        } finally { db.close(); }
      },
    };
  }
  function createReader(storage = indexedStorage()) {
    async function unexpired(tx, raw, now) {
      const record = decodeRecord(raw);
      if (!record) return null;
      if (now.getTime() - Date.parse(record.savedAt) > MAX_AGE) {
        await tx.delete(SNAPSHOTS, record.code);
        return null;
      }
      return record;
    }
    return {
      async get(code, now = new Date()) {
        const normalized = normalizeCode(code);
        if (normalized === null) return null;
        try { return await storage.run(async (tx) => unexpired(tx, await tx.get(SNAPSHOTS, normalized), now)); }
        catch { return null; }
      },
      async list(now = new Date()) {
        try {
          return await storage.run(async (tx) => {
            const records = [];
            for (const raw of await tx.getAll(SNAPSHOTS)) {
              const record = await unexpired(tx, raw, now);
              if (record) records.push(record);
            }
            return records;
          });
        } catch { return []; }
      },
      async clear() {
        try {
          if (storage.clear) return await storage.clear();
          await storage.run(async (tx) => { await tx.clear(SNAPSHOTS); await tx.clear(TOMBSTONES); });
          return true;
        } catch { return false; }
      },
    };
  }

  function decodeFollows(text) {
    const empty = () => ({ schemaVersion: 1, tournaments: [], legacyMigrated: false });
    let value;
    try { value = JSON.parse(text); } catch { return empty(); }
    if (!object(value) || value.schemaVersion !== 1 || !Array.isArray(value.tournaments)) return empty();
    const seen = new Set();
    const tournaments = [];
    for (const raw of value.tournaments) {
      if (tournaments.length >= MAX_TOURNAMENTS) break;
      if (!object(raw) || typeof raw.code !== 'string' || !CODE_PATTERN.test(raw.code) || seen.has(raw.code)) continue;
      seen.add(raw.code);
      tournaments.push({ code: raw.code, name: typeof raw.name === 'string' ? raw.name.slice(0, 200) : '',
        teamIds: Array.isArray(raw.teamIds) ? [...new Set(raw.teamIds.filter((id) => typeof id === 'string' && TEAM_UUID.test(id)))].slice(0, 20) : [],
        addedAt: typeof raw.addedAt === 'string' ? raw.addedAt : '' });
    }
    return { schemaVersion: 1, tournaments, legacyMigrated: value.legacyMigrated === true };
  }
  function clockParts(iso) {
    return Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', year: 'numeric',
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
  }
  function formatClock(iso, now, alwaysDate = false) {
    if (!timestamp(iso)) return '時間待定';
    const parts = clockParts(iso);
    const today = clockParts(now.toISOString());
    const sameDay = ['year', 'month', 'day'].every((key) => parts[key] === today[key]);
    return `${alwaysDate || !sameDay ? `${parts.month}/${parts.day} ` : ''}${parts.hour}:${parts.minute}`;
  }
  function compareMatches(a, b) {
    const time = (match) => timestamp(match.scheduledAt) ? Date.parse(match.scheduledAt) : Infinity;
    if (time(a) !== time(b)) return time(a) - time(b);
    const court = (match) => typeof match.courtNo === 'number' ? match.courtNo : Infinity;
    if (court(a) !== court(b)) return court(a) - court(b);
    return (a.matchNo ?? Infinity) - (b.matchNo ?? Infinity);
  }
  const playable = (match) => !match.bye && !match.voided && !match.reserved;
  // 對齊公開頁 selectPublicNowRounds：已配對且排定時間／場地的最早一輪。
  function nowMatches(snapshot) {
    const ready = snapshot.matches.filter((match) => playable(match) && match.teamAId != null && match.teamBId != null);
    const pending = ready.filter((match) => match.status === 'pending' && timestamp(match.scheduledAt) && typeof match.courtNo === 'number');
    const firstTime = Math.min(...pending.map((match) => Date.parse(match.scheduledAt)));
    const byCourt = (a, b) => (a.courtNo ?? Infinity) - (b.courtNo ?? Infinity) || compareMatches(a, b);
    return { now: ready.filter((match) => match.status === 'playing').sort(byCourt),
      next: pending.filter((match) => Date.parse(match.scheduledAt) === firstTime).sort(byCourt) };
  }
  function focusMatches(snapshot, ids) {
    const selected = new Map();
    for (const id of ids) {
      const own = snapshot.matches.filter((match) => playable(match) && (match.teamAId === id || match.teamBId === id)).sort(compareMatches);
      const done = own.filter((match) => match.status === 'done');
      const match = own.find((entry) => entry.status === 'playing') || own.find((entry) => entry.status === 'pending') || done[done.length - 1];
      if (match) selected.set(match.id, match);
    }
    const order = { playing: 0, pending: 1, done: 2 };
    return [...selected.values()].sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || compareMatches(a, b));
  }

  // 僅顯示純文字；公開資料中的網址不轉連結，規程完全不呈現。
  function renderApp(env = globalThis, reader = createReader(), now = new Date()) {
    const doc = env.document;
    const root = doc.getElementById('offline-content');
    const banner = doc.getElementById('offline-status');
    const clear = doc.getElementById('offline-clear');
    const selection = route(env.location.pathname, env.location.search);
    let cleared = false;
    function el(tag, text, className) {
      const node = doc.createElement(tag);
      if (typeof text === 'string' || typeof text === 'number') node.textContent = String(text);
      if (className) node.className = className;
      return node;
    }
    const line = (parent, text, className) => parent.append(el('p', text, className));
    function link(text, href) {
      const node = el('a', text);
      // 只允許已驗證的站內路徑；外部網址只接受 https:。
      if (href === '/' || /^\/p\/[a-z0-9-]{6,64}(?:\?view=(?:now|schedule|standings|info))?$/.test(href)) node.setAttribute('href', href);
      else {
        try { const url = new URL(href); if (url.protocol === 'https:') node.setAttribute('href', url.href); } catch { /* 無效網址不組連結。 */ }
      }
      return node;
    }
    function missing(parent) { line(parent, MISSING); parent.append(link('回首頁', '/')); }
    const prefix = () => banner.dataset.connectionMode === 'server' ? '伺服器暫時無法回應' : '離線';
    function status(readAt) { banner.textContent = readAt ? `${prefix()}，資料更新於 ${formatClock(readAt, now)}` : `${prefix()}，沒有可用的本機資料`; }
    function heading(parent, title) {
      const section = el('section'); section.append(el('h2', title)); parent.append(section); return section;
    }
    function teamName(snapshot, id) { return snapshot.teams.find((team) => team.id === id)?.name ?? '待定'; }
    function slotName(label) {
      return typeof label === 'string' && label ? label.replace(/^(?:場次\s+|#)(\d+)\s+([勝敗]隊)$/, '#$1$2') : '待定';
    }
    function stageName(snapshot, id) {
      const stage = snapshot.stages.find((entry) => entry.id === id);
      const division = snapshot.schedule.divisions.find((entry) => entry.id === stage?.divisionId);
      return [snapshot.schedule.divisions.length > 1 ? division?.name : null, stage?.name].filter((name) => typeof name === 'string').join(' · ');
    }
    function matchCard(parent, snapshot, match, ids, focus = false) {
      const card = el('article'); parent.append(card);
      const labels = { playing: '進行中', pending: focus ? '下一場' : '未開始', done: focus ? '最近一場' : '已結束' };
      const special = match.bye ? '輪空' : match.voided ? '不用打' : match.reserved ? '預留時段' : labels[match.status] ?? '狀態待定';
      const context = [special, typeof match.matchNo === 'number' ? `場次 ${match.matchNo}` : null, stageName(snapshot, match.stageId), match.label];
      card.append(el('h3', context.filter((part) => typeof part === 'string' && part).join(' · ')));
      const teams = el('p');
      teams.append(el('span', match.teamAId == null ? slotName(match.slotALabel) : teamName(snapshot, match.teamAId), ids.includes(match.teamAId) ? 'followed' : ''),
        el('span', ' 對 '), el('span', match.teamBId == null ? slotName(match.slotBLabel) : teamName(snapshot, match.teamBId), ids.includes(match.teamBId) ? 'followed' : ''));
      card.append(teams);
      if (typeof match.scoreA === 'number' || typeof match.scoreB === 'number') {
        if (matchOutcome(match) === 'draw') {
          const score = el('p', undefined, 'draw-score');
          for (const text of [match.scoreA, '和', match.scoreB]) score.append(el('span', text));
          card.append(score);
        } else line(card, `${match.scoreA ?? '—'} : ${match.scoreB ?? '—'}`);
      }
      const court = snapshot.schedule.courts.find((entry) => entry.courtNo === match.courtNo);
      const place = typeof match.courtNo === 'number' ? `場地 ${match.courtNo}${typeof court?.name === 'string' ? ` · ${court.name}` : ''}` : '場地待定';
      const time = timestamp(match.scheduledAt) ? `${match.exactTime ? '' : '約 '}${formatClock(match.scheduledAt, now, true)}` : '時間待定';
      line(card, `${time} · ${place}`, 'muted');
    }
    function table(parent, headers, rows) {
      const wrapper = el('div', undefined, 'table-scroll');
      wrapper.tabIndex = 0; wrapper.setAttribute('role', 'region'); wrapper.setAttribute('aria-label', '排名表，可左右捲動');
      const node = el('table'); const head = el('thead'); const header = el('tr');
      for (const text of headers) { const cell = el('th', text); cell.setAttribute('scope', 'col'); header.append(cell); }
      head.append(header); node.append(head);
      const body = el('tbody');
      for (const values of rows) { const row = el('tr'); for (const value of values) row.append(el('td', value ?? '—')); body.append(row); }
      node.append(body); wrapper.append(node); parent.append(wrapper);
    }
    function renderAnnouncements(snapshot, latestOnly) {
      if (!Array.isArray(snapshot.announcements)) return;
      const valid = snapshot.announcements.filter((entry) => entry && typeof entry.id === 'string'
        && typeof entry.body === 'string' && typeof entry.createdAt === 'string');
      if (!valid.length) return;
      const section = heading(root, '賽事公告');
      for (const entry of latestOnly ? valid.slice(0, 1) : valid) {
        const article = el('article');
        const date = new Date(entry.createdAt);
        if (Number.isFinite(date.getTime())) {
          const taipei = new Date(date.getTime() + 8 * 60 * 60 * 1000);
          const pad = (n) => String(n).padStart(2, '0');
          const time = el('time', `${taipei.getUTCFullYear()}/${pad(taipei.getUTCMonth() + 1)}/${pad(taipei.getUTCDate())} ${pad(taipei.getUTCHours())}:${pad(taipei.getUTCMinutes())}`);
          time.setAttribute('datetime', entry.createdAt); article.append(time);
        }
        const body = el('p', entry.body); body.style.whiteSpace = 'pre-line'; body.style.overflowWrap = 'anywhere';
        article.append(body); section.append(article);
      }
      line(section, '公告由主辦方發布', 'muted');
    }
    function renderBoard(record, view, follows) {
      if (cleared) return;
      const snapshot = record.snapshot;
      const ids = (follows.find((follow) => follow.code === record.code)?.teamIds ?? []).filter((id) => snapshot.teams.some((team) => team.id === id));
      root.replaceChildren(el('h1', snapshot.tournament.name), link('回首頁', '/'));
      status(record.readAt);
      const nav = el('nav'); nav.setAttribute('aria-label', '賽況分頁'); root.append(nav);
      for (const [key, label] of Object.entries(VIEWS)) {
        const href = publicHref(record.code, key);
        const tab = link(label, href);
        if (key === view) tab.setAttribute('aria-current', 'page');
        tab.addEventListener('click', (event) => {
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault(); env.history.replaceState(null, '', href); renderBoard(record, key, follows);
        });
        nav.append(tab);
      }
      if (view === 'now' || view === 'info') renderAnnouncements(snapshot, view === 'now');
      if (view === 'now') {
        const current = nowMatches(snapshot);
        for (const [title, matches] of [
          ['進行中', current.now],
          ['下一場', current.next],
          ['最近一場', snapshot.matches.filter((match) => playable(match) && match.status === 'done').sort(compareMatches).slice(-5).reverse()],
        ]) {
          const section = heading(root, title);
          if (!matches.length) line(section, '目前沒有場次');
          for (const match of matches) matchCard(section, snapshot, match, ids);
        }
        for (const champion of snapshot.results.champions) {
          if (champion.teamId == null) continue;
          const division = snapshot.schedule.divisions.find((entry) => entry.id === champion.divisionId);
          line(root, `${division?.name ?? ''} 冠軍：${teamName(snapshot, champion.teamId)}`);
        }
      } else if (view === 'schedule') {
        const section = heading(root, '賽程');
        if (!snapshot.matches.length) line(section, '尚無賽程');
        for (const match of [...snapshot.matches].sort(compareMatches)) matchCard(section, snapshot, match, ids);
      } else if (view === 'standings') {
        const results = snapshot.results;
        const section = heading(root, '排名');
        if (!results.standings.length && !results.finalPlacements.length && !results.overallPlacements.length) line(section, '尚無排名');
        for (const standing of results.standings) {
          section.append(el('h3', [stageName(snapshot, standing.stageId), standing.groupLabel ? `${standing.groupLabel} 組` : null, standing.outstanding > 0 ? '暫定' : '已完成'].filter(Boolean).join(' · ')));
          const draws = standing.rows.some((row) => typeof row.points === 'number');
          table(section, ['名次', '隊伍', '場數', ...(draws ? ['積分'] : []), '勝', ...(draws ? ['和'] : []), '敗', '得分', '失分', '分差'], standing.rows.map((row) =>
            [row.rank, teamName(snapshot, row.teamId), row.played, ...(draws ? [row.points] : []), row.won, ...(draws ? [row.drawn ?? 0] : []), row.lost, row.pointsFor, row.pointsAgainst, row.pointsDiff]));
          line(section, standing.tiebreakers.filter((text) => typeof text === 'string').join(' → '), 'muted');
        }
        for (const placement of results.finalPlacements) {
          section.append(el('h3', `${stageName(snapshot, placement.stageId)} · 最終名次（${placement.complete ? '已完成' : '暫定'}）`));
          if (placement.places === null) line(section, '名次待定');
          else table(section, ['名次', '隊伍'], placement.places.map((place) => [place.place, teamName(snapshot, place.teamId)]));
        }
        for (const placement of results.overallPlacements) {
          const division = snapshot.schedule.divisions.find((entry) => entry.id === placement.divisionId);
          section.append(el('h3', `${division?.name ?? ''} · 總名次（${placement.complete ? '已完成' : '暫定'}）`));
          table(section, ['名次', '隊伍'], placement.places.map((place) => [typeof place.bandEnd === 'number' ? `${place.place}–${place.bandEnd}` : place.place, teamName(snapshot, place.teamId)]));
        }
      } else {
        const section = heading(root, '資訊');
        line(section, `地點：${snapshot.tournament.venue ?? '待定'}`);
        const dates = snapshot.schedule.days.map((day) => day.date).filter((date) => typeof date === 'string');
        line(section, `日期：${dates.length ? dates.join('、') : '待定'}`);
        const unitLabels = { supervisor: '指導', host: '主辦', executor: '承辦', coHost: '協辦', sponsor: '贊助' };
        for (const [key, label] of Object.entries(unitLabels)) {
          const units = snapshot.tournament.units[key]; if (units?.length) line(section, `${label}：${units.join('、')}`);
        }
        line(section, `參賽隊伍：${snapshot.teams.length} 隊`);
        for (const summary of snapshot.summary) {
          const division = snapshot.schedule.divisions.find((entry) => entry.id === summary.divisionId);
          if (division) section.append(el('h3', division.name));
          for (const stage of summary.stages) {
            section.append(el('h3', [stage.name, stage.formatLabel].filter((text) => typeof text === 'string').join(' · ')));
            line(section, stage.formatLine);
            for (const item of stage.items) {
              if (typeof item.label === 'string' && typeof item.value === 'string') line(section, `${item.label}：${item.value}`);
            }
            if (typeof stage.estimateNote === 'string') line(section, stage.estimateNote, 'muted');
          }
          const tiebreakers = summary.tiebreakers.filter((text) => typeof text === 'string');
          if (tiebreakers.length) line(section, `比序：${tiebreakers.join(' → ')}`);
          if (typeof summary.tiebreakNote === 'string') line(section, summary.tiebreakNote, 'muted');
        }
      }
    }
    async function render() {
      let follows = [];
      try { follows = decodeFollows(env.localStorage.getItem('public-follows.v1')).tournaments; } catch { /* 儲存不可用。 */ }
      if (!selection.home) {
        const record = selection.code ? await reader.get(selection.code, now) : null;
        if (cleared) return;
        if (record) renderBoard(record, selection.view, follows);
        else { root.replaceChildren(el('h1', '離線賽況')); status(null); missing(root); }
        return;
      }
      const records = await reader.list(now);
      if (cleared) return;
      root.replaceChildren(el('h1', '我的賽況'));
      const followedRecords = records.filter((record) => follows.some((follow) => follow.code === record.code));
      // 多場資料時間各別列出；頂端用最早時間，避免誤稱全部都是最新的。
      status(followedRecords.sort((a, b) => Date.parse(a.readAt) - Date.parse(b.readAt))[0]?.readAt);
      if (!follows.length) line(root, '尚未加入賽事，連上網路後加入並追蹤隊伍');
      for (const follow of follows) {
        const record = records.find((entry) => entry.code === follow.code);
        const section = heading(root, record?.snapshot.tournament.name ?? (follow.name || follow.code));
        section.append(link('查看賽況', publicHref(follow.code)));
        if (!record) { missing(section); continue; }
        line(section, `離線，資料更新於 ${formatClock(record.readAt, now)}`, 'muted');
        const snapshot = record.snapshot;
        const ids = follow.teamIds.filter((id) => snapshot.teams.some((team) => team.id === id));
        if (!follow.teamIds.length) line(section, '尚未追蹤隊伍');
        if (ids.length !== follow.teamIds.length) line(section, '部分追蹤隊伍已不在名單，連上網路後再確認');
        const matches = focusMatches(snapshot, ids);
        for (const match of matches) matchCard(section, snapshot, match, ids, true);
        for (const id of ids) {
          if (!matches.some((match) => match.teamAId === id || match.teamBId === id)) line(section, `${teamName(snapshot, id)}：尚無賽程`);
        }
      }
    }
    clear.addEventListener('click', async () => {
      clear.disabled = true;
      if (await reader.clear()) {
        cleared = true; root.replaceChildren(el('h1', '已清除離線資料'), link('回首頁', '/')); banner.textContent = `${prefix()}，已清除離線資料`;
      } else { banner.textContent = `${prefix()}，清除失敗，請再試一次`; }
      clear.disabled = false;
    });
    return render();
  }
  function connectOnline(env = globalThis) {
    const setMode = (mode) => {
      const banner = env.document?.getElementById('offline-status');
      if (!banner) return;
      banner.dataset.connectionMode = mode;
      banner.textContent = banner.textContent.replace(/^(離線|伺服器暫時無法回應)/, mode === 'server' ? '伺服器暫時無法回應' : '離線');
    };
    let checking = false;
    let retryTimer = null;
    let stopped = false;
    let withdrawn = false;
    const clearRetry = () => {
      if (retryTimer !== null) env.clearTimeout(retryTimer);
      retryTimer = null;
    };
    const online = async () => {
      if (withdrawn) return;
      stopped = false;
      clearRetry();
      if (checking) return;
      checking = true;
      let reachable = false;
      try {
        const response = await env.fetch(env.location.href, { method: 'HEAD', cache: 'no-store' });
        if (response.status === 404) {
          const url = new URL(env.location.href);
          const code = route(url.pathname, url.search).code;
          if (code) {
            withdrawn = true;
            stopped = true;
            try {
              await indexedStorage(env.indexedDB).run(async (tx) => {
                const now = new Date();
                const previous = await tx.get(TOMBSTONES, code);
                const purgedAt = object(previous) && timestamp(previous.purgedAt)
                  && Date.parse(previous.purgedAt) > now.getTime() ? previous.purgedAt : now.toISOString();
                await tx.delete(SNAPSHOTS, code);
                await tx.put(TOMBSTONES, { code, purgedAt });
              });
            } catch { /* 儲存不可用時仍移除畫面上的撤回資料。 */ }
            const root = env.document?.getElementById('offline-content');
            if (root) root.replaceChildren('這場賽事已撤回');
            const banner = env.document?.getElementById('offline-status');
            if (banner) banner.textContent = '這場賽事已撤回';
            return;
          }
        }
        if (response.status >= 500) setMode('server');
        reachable = response.ok;
        if (reachable) env.location.reload();
      } catch { setMode('offline'); }
      finally {
        checking = false;
        if (!reachable && !stopped && env.navigator.onLine) {
          retryTimer = env.setTimeout(() => {
            retryTimer = null;
            if (!stopped && env.navigator.onLine) void online();
          }, 5000);
        }
      }
    };
    env.addEventListener('online', online);
    env.addEventListener('offline', () => { stopped = true; clearRetry(); setMode('offline'); });
    if (env.navigator.onLine) void online();
    return online;
  }
  // 可注入 IDB／DOM 的測試入口；不需打包或安裝 IDB 套件。
  globalThis.__offlineTest = { DB_NAME, DB_VERSION, SNAPSHOTS, TOMBSTONES, MAX_AGE, MAX_TOURNAMENTS,
    matchOutcome, normalizeCode, route, parseView, publicHref, decodeRecord, decodeFollows,
    openDatabase, indexedStorage, createReader, formatClock, focusMatches, nowMatches, renderApp, connectOnline };
  if (globalThis.document?.getElementById('offline-content')) {
    renderApp();
    connectOnline();
  }
})();
