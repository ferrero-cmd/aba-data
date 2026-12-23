// Live data collection (one big tile per target) and the finished-session summary.
import * as db from "./db.js";
import { feedbackOn, feedbackSheet } from "./feedback.js";
import { abcBehaviors, abcOptions, activeMs, DBR_ITEMS, fmtLength, initials, intervalsLength, isRunning, INTERVAL_TYPES, parseOption, recordedAfter, targetSpec, TYPES, wallAt } from "./model.js";
import { durationOpen, fmtClock, fmtDate, fmtTime, intervalInfo, intervalResult, latencyOpen, periodAt, sessionMs, stateOn, summarize } from "./summary.js";
import { celebrate, confirmSheet, flash, h, icon, sheet, toast } from "./ui.js";

// ======================================================================
// Session timer picker (start sheet, and the timer button during a session)
// ======================================================================
// Lengths are for the whole session, so only ones past the time already elapsed are offered.
// value() → ms, null for no timer, or undefined (after a toast) if the custom minutes aren't usable.
const TIMER_MINUTES = [15, 30, 45, 60, 120];
const MAX_TIMER_MINUTES = 600;
export function timerPicker(current = null, elapsed = 0) {
  const presets = TIMER_MINUTES.map((m) => m * 60000).filter((ms) => ms > elapsed);
  let pick = current == null || presets.includes(current) ? current : "custom";
  const minutes = h("input", { class: "input", type: "number", inputmode: "numeric", min: 1, max: MAX_TIMER_MINUTES,
    placeholder: "Minutes", "aria-label": "Session length in minutes", value: pick === "custom" ? Math.ceil(current / 60000) : null });
  const chips = h("div", { class: "chips wrap" });
  const draw = () => {
    chips.replaceChildren(...[[null, "No timer"], ...presets.map((ms) => [ms, fmtLength(ms)]), ["custom", "Other"]].map(([v, label]) =>
      h("button", { class: `chip ${pick === v ? "on" : ""}`, type: "button", "aria-pressed": pick === v ? "true" : "false",
        onclick: () => { pick = v; draw(); if (v === "custom") minutes.focus(); } }, label)));
    minutes.hidden = pick !== "custom";
  };
  draw();
  return { el: h("div", { class: "timer-picker" }, chips, minutes), value() {
    if (pick !== "custom") return pick;
    const min = Math.floor(elapsed / 60000) + 1;
    const n = Math.round(Number(minutes.value));
    if (n >= min && n <= MAX_TIMER_MINUTES) return n * 60000;
    toast(`Session length: ${min}–${MAX_TIMER_MINUTES} minutes`);
    minutes.focus();
    return undefined;
  } };
}

// ======================================================================
// Live session
// ======================================================================
export async function liveSession(root, id, { go, settings, guard }) {
  const session = await db.get("sessions", id);
  if (!session) { go("#/"); return; }
  if (session.status !== "active") { go(`#/r/${id}`, true); return; }
  const client = await db.get("clients", session.clientId);
  session.undo ??= [];

  const e = () => activeMs(session);
  const save = () => db.saveSession(session).catch(() => toast("Couldn't save — storage full?"));
  // Period tagging is opt-in per client; a session that already has a period log keeps showing it.
  const usePeriods = !!client.periods || (session.periodLog || []).length > 0;
  session.periodLog ??= [];
  const period = () => periodAt(session, e());

  // When and in which period something happened. Sheets (ABC, DBR) take this when they open, so a
  // minute spent picking chips doesn't move the entry into a later interval or period.
  const stamp = () => { const p = period(); return { t: Date.now(), e: e(), ...(p ? { p } : {}) }; };
  function addEvent(i, ev, label, at = stamp()) {
    const tr = session.trackers[i];
    tr.events.push({ ...at, ...ev });
    pushUndo({ i, kind: "ev", label: `${label} · ${tr.name}` });
  }
  function setInterval_(i, idx, value, label) {
    const tr = session.trackers[i];
    tr.iv ??= {};
    pushUndo({ i, kind: "iv", idx, prev: tr.iv[idx] ?? null, label: `${label} · ${tr.name}` });
    if (value == null) delete tr.iv[idx]; else tr.iv[idx] = value;
  }
  function pushUndo(entry) {
    session.undo.push(entry);
    if (session.undo.length > 60) session.undo.shift();
    save();
    refresh();
  }
  function undo() {
    const u = session.undo.pop();
    if (!u) return;
    if (u.kind === "ev") session.trackers[u.i].events.pop();
    else if (u.kind === "iv") { const iv = session.trackers[u.i].iv; if (u.prev == null) delete iv[u.idx]; else iv[u.idx] = u.prev; }
    else if (u.kind === "period") session.periodLog.pop();
    save();
    renderPeriods();
    refresh();
    toast(`Undid ${u.label}`);
  }

  // ---------- header ----------
  const clock = h("div", { class: "live-clock" }, "0:00");
  const pauseBtn = h("button", { class: "pill-btn", onclick: togglePause });
  const undoBar = h("div", { class: "undo-bar" });
  // Interval questions waiting for an answer on a card that's scrolled out of view: a pinned pill says so,
  // and tapping it scrolls to the card. Kept as one element (only its text changes) so a tap never misses.
  let dueTarget = null;
  const duePill = h("button", { class: "due-pill", hidden: true, onclick: () => dueTarget?.scrollIntoView({ block: "center", behavior: "smooth" }) });
  const undoSlot = h("div", { class: "undo-slot" });
  undoBar.append(duePill, undoSlot);
  const periodRow = usePeriods ? h("div", { class: "period-row" }) : null;

  function renderPeriods() {
    if (!periodRow) return;
    const current = period();
    const names = [...new Set([...(settings.periods || []), ...session.periodLog.map((p) => p.name)])].filter(Boolean);
    periodRow.replaceChildren(...names.map((n) => h("button", {
      class: `chip ${n === current ? "on" : ""}`,
      onclick: () => {
        if (n === period()) return;
        session.periodLog.push({ e: e(), t: Date.now(), name: n });
        pushUndo({ kind: "period", label: `period ${n}` });
        renderPeriods();
        toast(`Now: ${n}`);
      },
    }, n)));
    periodRow.querySelector(".on")?.scrollIntoView?.({ inline: "center", block: "nearest" });
  }

  function togglePause() {
    const now = Date.now();
    if (isRunning(session)) {
      session.segments.at(-1).e = now;
      toast("Paused — intervals and timers are on hold");
    } else {
      session.segments.push({ s: now });
    }
    save();
    refresh();
  }

  // ---------- session timer ----------
  // When the planned time is reached the screen flashes and a bar over the clock asks whether to keep going.
  // It's a bar and not a sheet so the tiles still work: the last interval's question or a behavior that's
  // under way can be recorded before answering.
  const timerBtn = h("button", { class: "timer-btn", type: "button", onclick: timerSheet });
  const timeUpTitle = h("b", {});
  const timeUpEnd = h("button", { class: "btn danger-fill", type: "button", onclick: () => {
    if (justShown()) return;
    endSession({ confirmed: true, at: limitEnd() ?? undefined });
  } });
  const timeUpBar = h("div", { class: "timeup", role: "alert", hidden: true },
    h("div", { class: "timeup-text" }, timeUpTitle, h("span", {}, "Do you want to keep going?")),
    h("div", { class: "timeup-btns" },
      h("button", { class: "btn primary", type: "button", onclick: () => {
        if (justShown()) return;
        session.limitMs = null;
        save();
        refresh();
        toast("Still going. Tap Set a timer to be asked again");
      } }, "Keep going"),
      timeUpEnd));
  const REFLASH_MS = 20000; // flash again this often until it's answered
  let shownAt = 0;
  let lastCue = 0;
  // The bar can appear under a finger that was about to tap something else.
  const justShown = () => Date.now() - shownAt < 700;
  const timeUp = (ms = e()) => session.limitMs != null && ms >= session.limitMs;
  // If nothing was recorded after the time ran out, the session can end exactly there, so noticing the
  // prompt late doesn't stretch the observation time and lower the rates. Otherwise null (= end now).
  const limitEnd = () => (timeUp() && !recordedAfter(session, session.limitMs) ? wallAt(session, session.limitMs) : null);
  function drawTimer(ms) {
    const limit = session.limitMs;
    const label = limit == null ? "Set a timer" : `${fmtClock(limit - ms + 999)} left of ${fmtLength(limit)}`;
    if (timerBtn.textContent !== label) timerBtn.textContent = label;
    const up = timeUp(ms);
    if (up && timeUpBar.hidden) shownAt = Date.now();
    if (up) {
      const title = `${intervalsLength(session.trackers) === limit ? "All intervals done" : "Time's up"} · ${fmtLength(limit)}`;
      if (timeUpTitle.textContent !== title) timeUpTitle.textContent = title;
      const end = limitEnd() != null ? `End at ${fmtClock(limit)}` : `End now · ${fmtClock(ms)}`;
      if (timeUpEnd.textContent !== end) timeUpEnd.textContent = end;
    } else lastCue = 0;
    timeUpBar.hidden = !up;
  }
  function timerSheet() {
    const picker = timerPicker(session.limitMs ?? null, e());
    sheet("Session timer", (close) => h("div", { class: "stack" },
      h("p", { class: "muted" }, `How long should the whole session be? ${fmtClock(e())} so far. The screen flashes when the time is up and asks if you want to keep going.`),
      picker.el,
      h("button", { class: "btn big primary", type: "button", onclick: () => {
        const ms = picker.value();
        if (ms === undefined) return;
        if (ms != null && ms <= e()) { toast("The session is already past that"); return; }
        session.limitMs = ms;
        save();
        refresh();
        close();
      } }, "Save")));
  }

  // ---------- tiles ----------
  const grid = h("div", { class: `tile-grid ${session.trackers.length === 1 ? "single" : ""}` });
  const tiles = session.trackers.map((tr, i) => buildTile(tr, i));
  grid.append(...tiles.map((t) => t.el));

  function buildTile(tr, i) {
    const name = h("div", { class: "tile-name" }, tr.name);
    // The type name is shown in capitals, the interval length isn't ("MTS · 15s", not "15S").
    const [specType, ...specRest] = targetSpec(tr).split(" · ");
    const spec = h("div", { class: "tile-spec" }, specType, specRest.length ? h("span", { class: "spec-len" }, ` · ${specRest.join(" · ")}`) : null);
    const stat = h("div", { class: "tile-stat" });
    const head = h("div", { class: "tile-head" }, h("div", { class: "grow" }, name, spec), stat);
    const T = (cls, ...kids) => h("div", { class: `tile t-${tr.type} ${cls}` }, ...kids);
    const bump = (el) => { el.classList.remove("bump"); void el.offsetWidth; el.classList.add("bump"); };

    switch (tr.type) {
      case "frequency": {
        const big = h("div", { class: "tile-big" }, "0");
        const el = h("button", { class: `tile t-frequency tap`, onclick: () => { addEvent(i, { k: "tap" }, "+1"); bump(el); } },
          head, big, h("div", { class: "tile-cta" }, "Tap +1"));
        return { el, update(ms) {
          const n = tr.events.filter((x) => x.k === "tap").length;
          big.textContent = n;
          stat.textContent = ms > 30000 ? `${Math.round((n / (ms / 60000)) * 60 * 10) / 10}/hr` : "";
        } };
      }
      case "duration": {
        const big = h("div", { class: "tile-big mono" }, "0:00");
        const cta = h("div", { class: "tile-cta" });
        const el = h("button", { class: `tile t-duration tap`, onclick: () => {
          const open = durationOpen(tr);
          addEvent(i, { k: open ? "stop" : "start" }, open ? "stop" : "start");
          bump(el);
        } }, head, big, cta);
        return { el, update(ms) {
          const open = durationOpen(tr);
          el.classList.toggle("running", !!open);
          const s = summarize(tr, session, ms);
          big.textContent = open ? fmtClock(ms - open.e) : s.details[0][1];
          stat.textContent = open ? `Total ${s.details[0][1]}` : `${s.metrics[2].value} ep`;
          cta.textContent = open ? "Tap when it stops" : "Tap when it starts";
        } };
      }
      case "latency": {
        const big = h("div", { class: "tile-big mono" }, "—");
        const btns = h("div", { class: "btn-row" });
        const el = T("span2", head, big, btns);
        const sd = h("button", { class: "act primary", onclick: () => addEvent(i, { k: "sd" }, "instruction") }, "Instruction given");
        const resp = h("button", { class: "act ok", onclick: () => { addEvent(i, { k: "resp" }, "response"); bump(el); } }, "Responded");
        const none = h("button", { class: "act ghost", onclick: () => addEvent(i, { k: "noresp" }, "no response") }, "No response");
        return { el, update(ms) {
          const open = latencyOpen(tr);
          const s = summarize(tr, session, ms);
          el.classList.toggle("running", !!open);
          big.textContent = open ? fmtClock(ms - open.e) : (s.metrics[0].value != null ? `${s.metrics[0].value} s` : "—");
          stat.textContent = `${s.metrics[2].value} trials`;
          const want = open ? [resp, none] : [sd];
          if (btns.children[0] !== want[0]) btns.replaceChildren(...want);
        } };
      }
      // PIR: tap marks this interval. "Still going" carries the behavior across intervals (each one it
      // touches counts) until the tile is tapped again. WIR: tap when it stops, tap when it starts again;
      // every interval the stop touches is broken, so one tap covers a long stop.
      case "pir": {
        const ring = ringEl();
        const state = h("div", { class: "tile-state" });
        const ongoing = () => stateOn(tr, "on", "off");
        const carry = h("button", { class: "carry-btn", type: "button", onclick: (ev) => {
          ev.stopPropagation();
          if (intervalInfo(tr, e()).current == null || ongoing()) return;
          addEvent(i, { k: "on" }, "still going");
          bump(el);
        } }, "Still going");
        const el = h("div", { class: "tile t-pir tap", role: "button", tabindex: "0", onclick: () => {
          const info = intervalInfo(tr, e());
          if (info.current == null) return;
          if (ongoing()) addEvent(i, { k: "off" }, "stopped");
          else {
            const marked = tr.iv?.[info.current] === 1;
            setInterval_(i, info.current, marked ? null : 1, marked ? "clear" : "occurred");
          }
          bump(el);
        } }, head, h("div", { class: "ring-wrap" }, ring.el, state), carry);
        return { el, update(ms) {
          const info = intervalInfo(tr, ms);
          const s = summarize(tr, session, ms);
          stat.textContent = s.metrics[0].value == null ? "" : `${s.metrics[0].value}%`;
          if (info.finished) { ring.set(1, "✓"); state.textContent = `Done · ${info.completed} intervals`; el.classList.add("finished"); carry.hidden = true; return; }
          ring.set(1 - info.remaining / info.L, `#${info.current + 1}`);
          const on = ongoing();
          const tapped = tr.iv?.[info.current] === 1;
          const marked = on || intervalResult(tr, info.current, ms) === 1;
          el.classList.toggle("marked", marked);
          carry.hidden = on;
          state.textContent = on ? "Ongoing ✓ — tap when it ends" : tapped ? "Occurred ✓ (tap to clear)" : marked ? "Occurred ✓" : "Tap if it happens";
        } };
      }
      case "wir": {
        const ring = ringEl();
        const state = h("div", { class: "tile-state" });
        const stopped = () => stateOn(tr, "off", "on");
        const el = h("button", { class: "tile t-wir tap", onclick: () => {
          if (intervalInfo(tr, e()).current == null) return;
          if (stopped()) addEvent(i, { k: "on" }, "started again");
          else addEvent(i, { k: "off" }, "stopped");
          bump(el);
        } }, head, h("div", { class: "ring-wrap" }, ring.el, state));
        return { el, update(ms) {
          const info = intervalInfo(tr, ms);
          const s = summarize(tr, session, ms);
          stat.textContent = s.metrics[0].value == null ? "" : `${s.metrics[0].value}%`;
          if (info.finished) { ring.set(1, "✓"); state.textContent = `Done · ${info.completed} intervals`; el.classList.add("finished"); return; }
          ring.set(1 - info.remaining / info.L, `#${info.current + 1}`);
          const off = stopped();
          const broken = intervalResult(tr, info.current, ms) === 0;
          el.classList.toggle("marked", off || broken);
          state.textContent = off ? "Stopped ✗ — tap if it restarts" : broken ? "Back on — counts from next interval" : "Happening — tap if it stops";
        } };
      }
      case "mts":
      case "placheck":
      case "rating": {
        const ring = ringEl();
        const prompt = h("div", { class: "tile-prompt" });
        const controls = h("div", { class: "moment-controls" });
        // Pinned to the card's top-right corner so new marks never change the card's height.
        const missedEl = h("div", { class: "missed-marks", "aria-live": "polite" });
        // The answer buttons take the place of the text beside the ring (same height), and the question
        // replaces the spec line, so the card never grows when an interval needs answering.
        const many = tr.type === "rating" && (tr.config.ratingMax || 5) > 6;
        const el = T(`span2 ${many ? "many-controls" : ""}`, missedEl, head,
          h("div", { class: "moment" }, h("div", { class: "ring-wrap small" }, ring.el), prompt, controls));
        const specNodes = [...spec.childNodes];
        let asking = null;
        let shownFor = -2;
        let shownMissed = -1;
        // Intervals whose answer window has passed without a tap (the pending one isn't missed yet).
        const drawMissed = (info, idx) => {
          let n = 0;
          const upto = idx == null ? info.completed : idx;
          for (let k = 0; k < upto; k++) if (tr.iv?.[k] == null) n++;
          if (n === shownMissed) return;
          shownMissed = n;
          // Up to 10 single marks; past that, one mark and the total ("✕ 12") so the row never gets long.
          const MAX = 10;
          missedEl.replaceChildren(...(n > MAX
            ? [h("i", { class: "miss" }), h("span", { class: "miss-count" }, n)]
            : Array.from({ length: n }, () => h("i", { class: "miss" }))));
          // Keep a long target name from running underneath the marks.
          name.style.paddingRight = n ? `${missedEl.offsetWidth + 8}px` : "";
          missedEl.title = n ? `${n} interval${n === 1 ? "" : "s"} missed (not scored)` : "";
          missedEl.setAttribute("aria-label", missedEl.title);
        };
        let count = null;
        const pendingIdx = (ms) => {
          const info = intervalInfo(tr, ms);
          const last = info.completed - 1;
          return last >= 0 && tr.iv?.[last] == null ? last : null;
        };
        const answer = (idx, value, label) => { setInterval_(i, idx, value, label); bump(el); };
        const drawControls = (idx) => {
          if (idx == null) { controls.replaceChildren(); return; }
          if (tr.type === "mts") {
            controls.replaceChildren(
              h("button", { class: "act ok", onclick: () => answer(idx, 1, "yes") }, "Yes"),
              h("button", { class: "act no", onclick: () => answer(idx, 0, "no") }, "No"));
          } else if (tr.type === "rating") {
            const max = tr.config.ratingMax || 5;
            controls.replaceChildren(...Array.from({ length: max }, (_, k) =>
              h("button", { class: "act num", onclick: () => answer(idx, k + 1, `rated ${k + 1}`) }, k + 1)));
          } else {
            const n = tr.config.groupSize || 5;
            const prev = [...Object.values(tr.iv || {})].at(-1);
            count = Math.min(n, prev?.engaged ?? n);
            const label = h("div", { class: "stepper-val" });
            const draw = () => { label.replaceChildren(h("b", {}, count), `of ${n}`); };
            draw();
            controls.replaceChildren(h("div", { class: "stepper" },
              h("button", { class: "act step", onclick: () => { count = Math.max(0, count - 1); draw(); }, "aria-label": "One fewer" }, "−"),
              label,
              h("button", { class: "act step", onclick: () => { count = Math.min(n, count + 1); draw(); }, "aria-label": "One more" }, "+")),
            h("button", { class: "act ok wide", onclick: () => answer(idx, { engaged: count, n }, `${count}/${n}`) }, "Save"));
          }
        };
        return { el, update(ms) {
          const info = intervalInfo(tr, ms);
          const s = summarize(tr, session, ms);
          const m = s.metrics[0].value;
          stat.textContent = m == null ? "" : tr.type === "rating" ? `${m} avg` : `${m}%`;
          const idx = pendingIdx(ms);
          drawMissed(info, idx);
          el.classList.toggle("pending", idx != null);
          const q = tr.type === "mts" ? "Happening right now?" : tr.type === "rating" ? "Rate the interval" : "How many engaged?";
          const askNow = idx != null ? `${q} · #${idx + 1}` : null;
          if (askNow !== asking) {
            asking = askNow;
            spec.replaceChildren(...(askNow ? [askNow] : specNodes));
            spec.classList.toggle("ask", !!askNow);
          }
          if (info.finished && idx == null) {
            ring.set(1, "✓"); prompt.textContent = `Done · ${info.completed} intervals`; el.classList.add("finished");
          } else {
            ring.set(info.finished ? 1 : 1 - info.remaining / info.L, info.finished ? "✓" : fmtClock(info.remaining + 999));
            if (prompt.textContent) prompt.textContent = "";
          }
          if (idx !== shownFor) { shownFor = idx; drawControls(idx); }
        } };
      }
      case "abc": {
        const big = h("div", { class: "tile-big" }, "0");
        const el = h("button", { class: "tile t-abc tap", onclick: () => abcSheet(i) }, head, big, h("div", { class: "tile-cta" }, "Tap to log ABC"));
        return { el, update() { big.textContent = tr.events.filter((x) => x.k === "abc").length; } };
      }
      case "compliance": {
        const el = T("span2", head, h("div", { class: "btn-row three" },
          h("button", { class: "act ok", onclick: () => { addEvent(i, { k: "comply" }, "complied"); bump(el); } }, "Complied"),
          h("button", { class: "act warn", onclick: () => { addEvent(i, { k: "prompted" }, "after prompt"); bump(el); } }, "After prompt"),
          h("button", { class: "act no", onclick: () => { addEvent(i, { k: "noncomply" }, "did not comply"); bump(el); } }, "Did not")));
        return { el, update(ms) {
          const s = summarize(tr, session, ms);
          stat.textContent = s.metrics[2].value ? `${s.metrics[0].value}% · ${s.metrics[2].value}` : "";
        } };
      }
      case "dbr": {
        const big = h("div", { class: "tile-big small" }, "—");
        const el = h("button", { class: "tile t-dbr tap", onclick: () => dbrSheet(i) }, head, big, h("div", { class: "tile-cta" }, "Tap to rate"));
        return { el, update() {
          const last = tr.events.filter((x) => x.k === "dbr").at(-1);
          big.textContent = last ? DBR_ITEMS.map((it) => `${it.key.toUpperCase()} ${last[it.key]}`).join(" ") : "—";
          stat.textContent = `${tr.events.filter((x) => x.k === "dbr").length}×`;
        } };
      }
      default:
        return { el: T("", head), update() {} };
    }
  }

  // ---------- ABC + DBR sheets ----------
  // The Behavior row lists this ABC target's own behaviors (never other trackers' names).
  // Several can be picked when they happen together; they're saved as one entry.
  function abcSheet(i) {
    const tr = session.trackers[i];
    const at = stamp();
    const own = abcBehaviors(tr);
    // Behaviors typed under "Other" during this session join the chips (this session only, not the target).
    tr.adhoc = tr.adhoc || [];
    const behaviors = () => [...own, ...tr.adhoc.filter((b) => !own.includes(b))];
    const opts = abcOptions(settings, client);
    const pick = { a: null, c: null, b: new Set(own.length === 1 && !tr.adhoc.length ? own : []) };
    const note = h("textarea", { class: "input", rows: 2, placeholder: "Notes (optional)" });
    const other = h("input", { class: "input abc-other", placeholder: "Describe the behavior, then tap return", maxlength: 60, hidden: true, enterkeyhint: "done" });
    const rows = {};
    const title = (key, text) => h("div", { class: "abc-title" }, h("span", { class: "abc-letter" }, key.toUpperCase()), text);
    const row = (key, text, options) => {
      const wrap = h("div", { class: "chips wrap" });
      const draw = () => wrap.replaceChildren(...options.map((opt) =>
        h("button", { class: `chip ${pick[key] === opt ? "on" : ""}`, type: "button",
          onclick: () => { pick[key] = pick[key] === opt ? null : opt; rows[key].classList.remove("need"); draw(); } }, parseOption(opt).label)));
      draw();
      return (rows[key] = h("div", { class: "abc-row" }, title(key, text), wrap));
    };
    const bWrap = h("div", { class: "chips wrap" });
    const drawB = () => {
      bWrap.replaceChildren(...[...behaviors(), "Other"].map((b) =>
        h("button", { class: `chip ${pick.b.has(b) ? "on" : ""}`, type: "button", onclick: () => {
          pick.b.has(b) ? pick.b.delete(b) : pick.b.add(b);
          rows.b.classList.remove("need");
          drawB();
          if (b === "Other" && pick.b.has(b)) other.focus();
        } }, b)));
      other.hidden = !pick.b.has("Other");
    };
    // Turn the typed "Other" text into its own chip (selected), leaving "Other" free for the next one.
    const commitOther = () => {
      const text = other.value.trim();
      if (!text) return false;
      const existing = behaviors().find((b) => b.toLowerCase() === text.toLowerCase());
      const name = existing || text;
      if (!existing) tr.adhoc.push(name);
      pick.b.delete("Other");
      pick.b.add(name);
      other.value = "";
      rows.b.classList.remove("need");
      save();
      drawB();
      return true;
    };
    other.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter") return;
      ev.preventDefault();
      if (commitOther()) other.blur();
    });
    rows.b = h("div", { class: "abc-row" }, title("b", "Behavior · pick all that happened"), bWrap, other);
    drawB();
    sheet("Log ABC", (close) => h("div", {},
      row("a", "Antecedent", opts.a),
      rows.b,
      row("c", "Consequence", opts.c),
      note), { className: "tall", footer: (close) =>
      h("button", { class: "btn big primary", onclick: () => {
        commitOther();
        pick.b.delete("Other");
        const bs = behaviors().filter((b) => pick.b.has(b));
        const missing = [["a", "an antecedent", pick.a], ["b", "a behavior", bs.length], ["c", "a consequence", pick.c]].filter((m) => !m[2]);
        if (missing.length) {
          missing.forEach(([k]) => { rows[k].classList.remove("need"); void rows[k].offsetWidth; rows[k].classList.add("need"); });
          rows[missing[0][0]].scrollIntoView({ block: "center", behavior: "smooth" });
          const names = missing.map((m) => m[1]);
          toast(`Pick ${names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names.at(-1) : names[0]}`);
          return;
        }
        addEvent(i, { k: "abc", a: parseOption(pick.a).label, b: bs.join(" + "), bs, c: pick.c, note: note.value.trim() }, "ABC", at);
        close();
        toast("ABC saved");
      } }, "Save ABC") });
  }

  function dbrSheet(i, after) {
    const at = stamp();
    const vals = {};
    const rows = DBR_ITEMS.map((it) => {
      const wrap = h("div", { class: "dbr-scale" });
      const draw = () => wrap.replaceChildren(...Array.from({ length: 11 }, (_, n) =>
        h("button", { class: `dbr-n ${vals[it.key] === n ? "on" : ""}`, type: "button", onclick: () => { vals[it.key] = n; draw(); } }, n)));
      draw();
      return h("div", { class: "dbr-item" }, h("div", { class: "dbr-label" }, h("b", {}, it.label), h("span", { class: "muted small" }, ` · ${it.hint}`)), wrap,
        h("div", { class: "dbr-ends small muted" }, h("span", {}, "0 Never"), h("span", {}, "5 Sometimes"), h("span", {}, "10 Always")));
    });
    sheet(period() ? `Rate · ${period()}` : "Rate this session", h("div", {}, ...rows), { className: "tall", footer: (close) =>
      h("button", { class: "btn big primary", onclick: () => {
        if (DBR_ITEMS.some((it) => vals[it.key] == null)) { toast("Rate all three"); return; }
        addEvent(i, { k: "dbr", ...vals }, "DBR", at);
        close();
        after?.();
      } }, after ? "Save & end session" : "Save rating") });
  }

  // ---------- end ----------
  // Leaving (back arrow or swipe back) always asks: Yes ends the session, No keeps it going. Both go to the client.
  const leave = (hash, replace = false) => { guard(null); go(hash, replace); };
  let leaving = false;
  function leaveSheet() {
    if (leaving) return;
    leaving = true;
    sheet("End this session?", (close) => h("div", { class: "stack" },
      h("p", { class: "muted" }, isRunning(session)
        ? `${fmtClock(e())} so far. If you choose No, the session keeps running and you can return to it any time.`
        : `${fmtClock(e())} so far (paused). If you choose No, you can return to it any time.`),
      h("button", { class: "btn big danger-fill", onclick: () => { close(); endSession({ confirmed: true, to: `#/c/${client.id}` }); } }, "Yes"),
      h("button", { class: "btn big", onclick: () => { close(); leave(`#/c/${client.id}`); } }, "No")),
    { noClose: true, onClose: () => { leaving = false; } });
  }
  guard(leaveSheet);

  async function endSession({ confirmed = false, to = null, at } = {}) {
    const finish = () => finishTo(to, at);
    const unrated = session.trackers.findIndex((t) => t.type === "dbr" && !t.events.some((x) => x.k === "dbr"));
    if (unrated >= 0) {
      sheet("End session", (close) => h("div", { class: "stack" },
        h("p", { class: "muted" }, `${session.trackers[unrated].name} hasn't been rated yet.`),
        h("button", { class: "btn big primary", onclick: () => { close(); dbrSheet(unrated, finish); } }, "Rate now, then end"),
        h("button", { class: "btn big", onclick: () => { close(); finish(); } }, "End without rating"),
        h("button", { class: "btn big ghost", onclick: close }, "Keep collecting")), { noClose: true });
      return;
    }
    if (confirmed) { finish(); return; }
    if (await confirmSheet("End session?", `Observation time ${fmtClock(e())}. Email it later from the client's Sessions tab.`, "End session")) finish();
  }
  // at: when the session really ended (normally now; earlier when a forgotten session is ended at its last
  // data, or when the timer ran out and nothing was recorded after it).
  async function finishTo(to, at = Date.now()) {
    const now = at;
    session.segments = session.segments.filter((s) => s.s <= now);
    session.segments.forEach((s) => { if (s.e > now) s.e = now; });
    const endE = activeMs(session, now);
    const p = periodAt(session, endE);
    session.trackers.forEach((tr) => {
      // A rating given while ending belongs to the session, not to a time after it.
      if (tr.type === "dbr") tr.events.forEach((ev) => { if (ev.e > endE) { ev.e = endE; ev.t = now; } });
      if (tr.type === "duration" && durationOpen(tr)) tr.events.push({ t: now, e: endE, ...(p ? { p } : {}), k: "stop" });
    });
    const seg = session.segments.at(-1);
    if (seg && seg.e == null) seg.e = now;
    session.status = "done";
    session.endedAt = now;
    delete session.undo;
    await db.saveSession(session);
    leave(to || `#/r/${session.id}`, true);
    celebrate(session.observer || settings.observer || "");
  }

  // ---------- refresh / tick ----------
  const lastCompleted = session.trackers.map((tr) => (INTERVAL_TYPES.has(tr.type) ? intervalInfo(tr, e()).completed : 0));
  function refresh() {
    const ms = e();
    const running = isRunning(session);
    clock.textContent = fmtClock(ms);
    root.classList.toggle("paused", !running);
    pauseBtn.replaceChildren(running ? icon.pause() : icon.play(), running ? "Pause" : "Resume");
    tiles.forEach((t) => t.update(ms));
    const u = session.undo.at(-1);
    const undoKey = u ? `${session.undo.length}|${u.label}` : "";
    if (undoSlot.dataset.key !== undoKey) {
      undoSlot.dataset.key = undoKey;
      undoSlot.replaceChildren(...(u ? [h("button", { class: "undo-btn", onclick: undo }, icon.undo(), h("span", {}, "Undo ", h("b", {}, u.label)))] : []));
    }
    drawTimer(ms);
    drawDue();
    // The bottom bar only appears when there's something in it.
    undoBar.hidden = !u && duePill.hidden;
  }
  function drawDue() {
    const cover = timeUpBar.hidden ? root.querySelector(".view.live > .topbar") : timeUpBar;
    const top = (cover?.getBoundingClientRect().bottom ?? 0) + 4;
    const bottom = (undoBar.hidden ? window.innerHeight : undoBar.getBoundingClientRect().top) - 4;
    const hiddenDue = tiles.map((t, i) => [t.el, i]).filter(([el]) => {
      if (!el.classList.contains("pending")) return false;
      const r = el.getBoundingClientRect();
      return r.top < top || r.bottom > bottom;
    });
    dueTarget = hiddenDue[0]?.[0] || null;
    duePill.hidden = !dueTarget;
    if (!dueTarget) return;
    const below = dueTarget.getBoundingClientRect().top > top;
    const text = hiddenDue.length > 1 ? `${hiddenDue.length} intervals to answer` : `Answer ${session.trackers[hiddenDue[0][1]].name}`;
    const label = `${text} ${below ? "↓" : "↑"}`;
    if (duePill.textContent !== label) duePill.textContent = label;
  }
  function tick() {
    if (session.status !== "active") return; // ended, still saving
    const ms = e();
    let crossed = false;
    session.trackers.forEach((tr, i) => {
      if (!INTERVAL_TYPES.has(tr.type)) return;
      const c = intervalInfo(tr, ms).completed;
      if (c > lastCompleted[i]) crossed = true;
      lastCompleted[i] = c;
    });
    if (timeUp(ms) && Date.now() - lastCue > REFLASH_MS) { lastCue = Date.now(); flash("alarm"); }
    else if (crossed) flash();
    refresh();
  }

  // ---------- assemble ----------
  root.append(h("main", { class: "view live" },
    h("header", { class: "topbar" },
      h("button", { class: "back-btn", onclick: leaveSheet }, icon.back(), initials(client)),
      h("div", { class: "grow" }),
      pauseBtn,
      h("button", { class: "pill-btn danger", onclick: () => endSession() }, icon.stop(), "End")),
    h("div", { class: "live-head" }, clock, h("div", { class: "live-sub muted" }, `Started ${fmtTime(session.startedAt)}`),
      h("div", { class: "live-btns" }, timerBtn,
        feedbackOn() ? h("button", { class: "timer-btn", type: "button", onclick: () => feedbackSheet("Live session", settings.observer) }, "Feedback") : null)),
    periodRow,
    grid,
    timeUpBar,
    undoBar));
  renderPeriods();
  refresh();
  const timer = setInterval(tick, 250);
  checkForgotten();

  // A session left running for an hour or more with nothing recorded was probably forgotten (e.g. left on
  // overnight). Offer to end it at the last data so the observation time and rates stay right.
  function checkForgotten() {
    const last = session.updatedAt || session.startedAt;
    if (!isRunning(session) || Date.now() - last < 60 * 60000) return;
    // A quiet hour inside the planned time is expected, and once it's up the timer's own prompt asks.
    if (session.limitMs != null && (!timeUp() || limitEnd() != null)) return;
    const seg = session.segments.at(-1);
    const at = Math.max(last, seg.s);
    sheet("Still collecting?", (close) => h("div", { class: "stack" },
      h("p", { class: "muted" }, `Nothing has been recorded since ${hm(last)}${isoDay(last) !== isoDay(Date.now()) ? ` on ${fmtDate(last)}` : ""}, but the clock is still running.`),
      h("button", { class: "btn big primary", onclick: () => { close(); finishTo(null, at); } }, `End it at ${hm(at)}`),
      h("button", { class: "btn big", onclick: close }, "Keep collecting")), { noClose: true });
  }

  // Keep the screen on while collecting.
  let lock = null;
  const wake = async () => { try { if (document.visibilityState === "visible") lock = await navigator.wakeLock?.request("screen"); } catch { /* not supported */ } };
  const onVis = () => { if (document.visibilityState === "visible") { wake(); tick(); } };
  document.addEventListener("visibilitychange", onVis);
  wake();

  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onVis);
    lock?.release?.().catch(() => {});
  };
}

const hm = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const isoDay = (t) => new Date(t).toDateString();

function ringEl() {
  const NS = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("viewBox", "0 0 64 64");
  s.setAttribute("class", "ring");
  s.innerHTML = `<circle cx="32" cy="32" r="28" class="ring-bg"/><circle cx="32" cy="32" r="28" class="ring-fg" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"/>`;
  const label = h("div", { class: "ring-label" });
  const el = h("div", { class: "ring-box" }, s, label);
  const fg = s.querySelector(".ring-fg");
  return { el, set(frac, text) { fg.setAttribute("stroke-dashoffset", String(100 - Math.max(0, Math.min(1, frac)) * 100)); label.textContent = text; } };
}

// ======================================================================
// Session summary (after End, or opening a past session)
// ======================================================================
export async function sessionSummary(root, id, { go }) {
  const session = await db.get("sessions", id);
  if (!session) { go("#/"); return; }
  if (session.status === "active") { go(`#/s/${id}`, true); return; }
  const client = await db.get("clients", session.clientId);
  const e = sessionMs(session);
  const allSessions = await db.sessionsFor(client.id);

  const notes = h("textarea", { class: "input", rows: 3, placeholder: "Session notes (setting, staff, anything unusual)…", value: session.notes || "" });
  let t;
  notes.addEventListener("input", () => {
    clearTimeout(t);
    t = setTimeout(async () => { session.notes = notes.value; await db.saveSession(session); }, 500);
  });

  const periods = [...new Set((session.periodLog || []).map((p) => p.name).filter(Boolean))];
  root.append(h("main", { class: "view" },
    h("header", { class: "topbar" },
      h("button", { class: "back-btn", onclick: () => go(`#/c/${client.id}`) }, icon.back(), initials(client))),
    h("div", { class: "hero" },
      h("div", { class: "eyebrow" }, fmtDate(session.startedAt)),
      h("h1", {}, `${hm(session.startedAt)} – ${hm(session.endedAt)}`),
      h("div", { class: "muted" }, `${fmtClock(e)} observed${periods.length ? ` · ${periods.join(", ")}` : ""}`)),
    h("section", { class: "card" }, h("div", { class: "field-label" }, "Notes"), notes),
    ...session.trackers.map((tr) => {
      const s = summarize(tr, session, e);
      return h("section", { class: "card result" },
        h("div", { class: "result-head" },
          h("div", { class: "grow" }, h("div", { class: "result-name" }, tr.name), h("div", { class: "muted small" }, TYPES[tr.type].label + (INTERVAL_TYPES.has(tr.type) ? ` · ${targetSpec(tr)}` : ""))),
          h("div", { class: "result-headline" }, s.headline)),
        h("dl", { class: "kv" }, ...s.details.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, String(v))])));
    }),
    h("button", { class: "link-btn danger", onclick: async () => {
      if (await confirmSheet("Delete this session?", "Its data will be removed from this phone. This can't be undone.", "Delete session", { danger: true })) {
        await db.deleteSession(session.id);
        go(`#/c/${client.id}`, true);
      }
    } }, "Delete session")));
}

