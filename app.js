import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, setDoc, updateDoc, deleteDoc, onSnapshot, writeBatch, query
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import {
  esc, sortLists, groupTasks, openCount, findListByName, parseAddParams,
  idsToDelete, toggleChanges, formatDue, firstLine,
  LIST_COLORS, ACCENT_KEYS, listLook, listStats, greeting, firstSymbol, agendaGroups, agendaCounts, googleCalendarUrl, canSee, canMakePrivate,
  REPEATS, repeatChanges, searchTasks, orderForMove, mineGroups, mineCount, nameFromEmail, activitySince, activitySummary, dayString, applyListOrder
} from "./logic.js";

const $ = (sel, root = document) => root.querySelector(sel);
const app = $("#app");

/* ---------- Setup ---------- */

const configured =
  firebaseConfig.apiKey && !Object.values(firebaseConfig).some((v) => String(v).includes("PASTE_HERE"));

let auth = null;
let db = null;
if (configured) {
  const fb = initializeApp(firebaseConfig);
  auth = getAuth(fb);
  try {
    // Keeps a copy on the phone so the app opens and works offline.
    db = initializeFirestore(fb, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
    });
  } catch (err) {
    console.warn("Offline cache unavailable, using plain Firestore.", err);
    db = getFirestore(fb);
  }
}

// A link like  ?add=Milk&list=Grocery  (from an NFC tag) adds a task.
let pendingAdd = parseAddParams(location.search);
if (pendingAdd) history.replaceState(null, "", location.pathname + location.hash);

const state = {
  user: undefined, // undefined = still checking, null = signed out
  lists: [],      // lists this person can see (shared ones, plus their own private ones)
  tasks: [],
  listsReady: false,
  tasksReady: false,
  fatal: null,
  route: parseRoute(),
  composer: { mode: "task", parentId: null },
  showDone: {},
  enter: true,       // play the entrance animation on the next real render
  pop: null,         // id of the task whose checkbox just changed
  pendingListId: null,
  members: new Map(),   // email -> { email, name }  (people who have opened the app)
  query: "",            // search text
  sinceSeen: {},        // listId -> when you last looked (ms), captured when you open the list
  dragging: false,
  reorder: false,       // home screen: reordering the list tiles (this phone only)
  agendaDone: new Set() // tasks checked off while viewing Today / Next 7 days (kept visible until you leave)
};
let shellBuilt = false;
let unsubLists = null;
let unsubTasks = null;
let unsubMembers = null;
let peopleMemo = { key: null, value: [] };

/* ---------- Device settings (theme, sort) ---------- */

function lsGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function lsSet(key, value) {
  try { localStorage.setItem(key, value); } catch { /* ignore */ }
}
const getMode = () => (["auto", "light", "dark"].includes(lsGet("theme-mode")) ? lsGet("theme-mode") : "auto");
const getAccent = () => (ACCENT_KEYS.includes(lsGet("theme-accent")) ? lsGet("theme-accent") : "grape");

function applyTheme() {
  const [c1, c2] = LIST_COLORS[getAccent()];
  const root = document.documentElement;
  root.dataset.mode = getMode();
  root.style.setProperty("--accent", c1);
  root.style.setProperty("--accent2", c2);
  const meta = $("#themeColorMeta");
  if (meta) meta.setAttribute("content", c1);
}
applyTheme();

// Sort choice (added order vs due date) is remembered per list on this phone.
const getSort = (listId) => (lsGet("sort:" + listId) === "due" ? "due" : "added");
const setSort = (listId, mode) => lsSet("sort:" + listId, mode);

/* ---------- Routing ---------- */

function parseRoute() {
  const a = location.hash.match(/^#a=(today|week|mine)$/);
  if (a) return { view: "agenda", tab: a[1], listId: null };
  if (location.hash === "#s") return { view: "search", listId: null };
  const m = location.hash.match(/^#l=(.+)$/);
  return m ? { view: "list", listId: decodeURIComponent(m[1]) } : { view: "lists", listId: null };
}
function go(listId) {
  location.hash = listId ? "#l=" + encodeURIComponent(listId) : "";
}
// The order of your list tiles is stored on THIS phone only; the other person keeps their own.
function getListOrder() { try { return JSON.parse(lsGet("list-order") || "[]"); } catch { return []; } }
function ordered(lists) { return applyListOrder(lists, getListOrder()); }

// Remembers when you last looked at each list (per phone) so we can tell you what the other person did.
const seenAt = (listId) => Number(lsGet("seen:" + listId)) || null;
const markSeen = (listId) => lsSet("seen:" + listId, String(Date.now()));
function onRouteChange(prev, next) {
  if (prev && prev.view === "list" && prev.listId) markSeen(prev.listId);
  if (next.view === "list" && next.listId) {
    state.sinceSeen[next.listId] = seenAt(next.listId);
    markSeen(next.listId);
  }
  if (next.view === "search" && (!prev || prev.view !== "search")) state.query = "";
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden && state.route.view === "list" && state.route.listId) markSeen(state.route.listId);
});

window.addEventListener("hashchange", () => {
  const prevRoute = state.route;
  const prevView = prevRoute.view;
  state.route = parseRoute();
  onRouteChange(prevRoute, state.route);
  state.reorder = false;
  if (state.route.view === "agenda" && prevView !== "agenda") state.agendaDone.clear();
  state.composer = { mode: "task", parentId: null };
  state.enter = true;
  renderAll();
});

/* ---------- Small UI helpers ---------- */

let toastTimer;
function toast(msg, ms = 2800) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), ms);
}

function handleError(err) {
  console.error(err);
  if (err && err.code === "permission-denied") {
    toast("Not allowed. Check the sign-in email matches your Firestore rules.", 5000);
  } else {
    toast((err && err.message) || "Something went wrong.", 4500);
  }
}

// Generic "ask, then resolve once" dialog helper used by every popup window.
function modal(dialog, { onOpen, setup }) {
  // If this dialog is somehow still waiting from a previous use, cancel that one first so its
  // handlers can never act on the new popup.
  if (dialog._finish) dialog._finish(null);
  return new Promise((resolve) => {
    let settled = false;
    const cleanups = [];
    const on = (el, ev, fn) => { el.addEventListener(ev, fn); cleanups.push(() => el.removeEventListener(ev, fn)); };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (dialog._finish === finish) dialog._finish = null;
      cleanups.forEach((c) => c());
      if (dialog.open) dialog.close();
      resolve(result);
    };
    on(dialog, "cancel", () => finish(null));
    on(dialog, "close", () => finish(null));
    dialog._finish = finish;
    setup({ on, finish });
    dialog.showModal();
    onOpen && onOpen();
  });
}

const dlg = $("#dialog");
const dlgForm = $("#dialogForm");
const dlgTitle = $("#dialogTitle");
const dlgMsg = $("#dialogMsg");
const dlgInput = $("#dialogInput");
const dlgOk = $("#dialogOk");
const dlgCancel = $("#dialogCancel");

// Confirm box. Resolves true if confirmed, null if cancelled.
function confirmBox(title, message, okLabel = "Delete", okClass = "btn-danger") {
  dlgTitle.textContent = title;
  dlgMsg.textContent = message;
  dlgMsg.hidden = !message;
  dlgInput.hidden = true;
  dlgOk.textContent = okLabel;
  dlgOk.className = okClass;
  return modal(dlg, {
    setup: ({ on, finish }) => {
      on(dlgForm, "submit", (e) => { e.preventDefault(); finish(true); });
      on(dlgCancel, "click", () => finish(null));
    }
  });
}

// Text prompt (reuses the confirm dialog). Resolves to the typed text, or null.
function askText(title, message, value, okLabel = "Save") {
  dlgTitle.textContent = title;
  dlgMsg.textContent = message;
  dlgMsg.hidden = !message;
  dlgInput.hidden = false;
  dlgInput.value = value || "";
  dlgOk.textContent = okLabel;
  dlgOk.className = "btn-primary";
  return modal(dlg, {
    onOpen: () => { dlgInput.focus(); dlgInput.select(); },
    setup: ({ on, finish }) => {
      on(dlgForm, "submit", (e) => { e.preventDefault(); finish(dlgInput.value.trim() || null); });
      on(dlgCancel, "click", () => finish(null));
    }
  });
}

/* ---------- Due-date notifications (push) ---------- */

const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isStandalone = () => (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// The service worker registration, without ever waiting forever.
async function swReg(quick) {
  if (quick) { const r = await Promise.race([navigator.serviceWorker.ready, new Promise((ok) => setTimeout(ok, 1200))]); if (!r) throw new Error("not ready"); return r; }
  const wait = (ms) => new Promise((_, no) => setTimeout(() => no(new Error("The background helper (service worker) isn't running yet. Close and reopen the app, then try again.")), ms));
  try { return await Promise.race([navigator.serviceWorker.ready, wait(4000)]); } catch (e) {
    const r = (await navigator.serviceWorker.getRegistration()) || (await navigator.serviceWorker.register("sw.js"));
    if (r.active) return r;
    await Promise.race([new Promise((ok) => { const w = r.installing || r.waiting; if (!w) return ok(); w.addEventListener("statechange", () => w.state === "activated" && ok()); }), wait(6000)]);
    return r;
  }
}

async function currentPushSub() {
  if (!pushSupported()) return null;
  try {
    const reg = await swReg(true);
    return await reg.pushManager.getSubscription();
  } catch { return null; }
}
function keyToBytes(b64url) {
  const pad = "=".repeat((4 - (b64url.length % 4)) % 4);
  const raw = atob((b64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
async function deviceDocId(endpoint) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40);
}

async function enableNotifications() {
  if (!pushSupported() || (isIOS() && !isStandalone())) {
    await confirmBox(
      isIOS() ? "Open it from your Home Screen" : "Notifications aren't available here",
      isIOS()
        ? "On iPhone, notifications only work in the app opened from its Home Screen icon (iOS 16.4 or newer). Open Our Lists from the icon, then try again."
        : "This browser doesn't support push notifications. Try Chrome on Android, or the installed app.",
      "OK", "btn-primary"
    );
    return;
  }
  // Must be the first thing awaited after the tap, or iPhone ignores the request.
  const perm = await Notification.requestPermission();
  if (perm !== "granted") {
    toast("Notifications are blocked. Allow them in your phone's settings for Our Lists.");
    return;
  }
  try {
    const { VAPID_PUBLIC_KEY } = await import("./push-config.js");
    const reg = await swReg();
    const sub = (await reg.pushManager.getSubscription()) ||
      (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyToBytes(VAPID_PUBLIC_KEY) }));
    const j = sub.toJSON();
    await setDoc(doc(db, "devices", await deviceDocId(sub.endpoint)), {
      email: myEmail(),
      subscription: { endpoint: sub.endpoint, keys: j.keys },
      platform: isIOS() ? "iPhone/iPad" : /Android/.test(navigator.userAgent) ? "Android" : "Computer",
      createdAt: Date.now()
    });
    toast("Notifications on 🔔 You'll get a 9am heads-up on due dates.");
  } catch (err) {
    console.warn("Could not turn on notifications", err);
    await confirmBox("Couldn't turn on notifications", `${err && err.name ? err.name + ": " : ""}${err && err.message ? err.message : err}\n\nTake a screenshot of this and send it to Claude.`, "OK", "btn-primary");
  }
}

async function disableNotifications() {
  try {
    const sub = await currentPushSub();
    if (sub) {
      const id = await deviceDocId(sub.endpoint);
      await sub.unsubscribe();
      await deleteDoc(doc(db, "devices", id));
    }
    toast("Notifications off for this device.");
  } catch (err) {
    console.warn("Could not turn off notifications", err);
    toast("Couldn't turn them off. Try again.");
  }
}

// Shows a notification right on this phone, to check permission and sound are working.
async function sendLocalTest() {
  try {
    const reg = await swReg();
    await reg.showNotification("Our Lists 🔔", { body: "This is a test. Due-date alerts will look like this.", icon: "icons/icon-192.png", tag: "test", data: { url: "./#a=today" } });
  } catch (err) {
    console.warn(err);
    toast("Couldn't show a test notification.");
  }
}

/* ---------- People (names, who can be assigned tasks) ---------- */

const myEmail = () => (state.user && state.user.email) || "";
function nameOf(email) {
  if (!email) return "";
  const m = state.members.get(email);
  if (m && m.name) return m.name;
  if (email === myEmail() && lsGet("my-name")) return lsGet("my-name");
  return nameFromEmail(email);
}
// Everyone seen in the app: people who registered, plus anyone who created a list or task.
function getPeople() {
  const key = [state.members, state.lists, state.tasks, myEmail()];
  if (peopleMemo.key && key.every((k, i) => k === peopleMemo.key[i])) return peopleMemo.value;
  const set = new Set(state.members.keys());
  const me = myEmail();
  if (me) set.add(me);
  for (const l of state.lists) if (l.createdBy) set.add(l.createdBy);
  for (const t of state.tasks) if (t.createdBy) set.add(t.createdBy);
  const value = [...set].sort((a, b) => (a === me ? -1 : b === me ? 1 : nameOf(a).localeCompare(nameOf(b))));
  peopleMemo = { key, value };
  return value;
}
const canAssign = () => getPeople().length >= 2;

function saveMyName(name) {
  const me = myEmail();
  if (!me || !name) return;
  lsSet("my-name", name);
  state.members.set(me, { email: me, name });
  setDoc(doc(db, "members", me), { email: me, name }, { merge: true }).catch((e) => console.warn("Could not save name", e));
  renderHeader();
  renderContent();
}
let askedName = false;
async function maybeAskName() {
  const me = myEmail();
  if (askedName || !me) return;
  const known = (state.members.get(me) || {}).name || lsGet("my-name");
  if (known) { askedName = true; return; }
  if (lsGet("name-asked") === "1") { askedName = true; return; }
  askedName = true;
  const v = await askText("What should we call you?", "Shown next to tasks assigned to you and in “what changed” notes.", nameFromEmail(me), "Save");
  lsSet("name-asked", "1");
  saveMyName(v || nameFromEmail(me));
}

// Edit a task's text, due date and note. Resolves to { text, due, note } or null.
const detDlg = $("#detailDialog");
const detText = $("#detailText");
const detDue = $("#detailDue");
const detNote = $("#detailNote");

// Opens Google Calendar with this task pre-filled as an all-day event.
function openCalendar(fields, listId) {
  const list = state.lists.find((l) => l.id === listId);
  const url = googleCalendarUrl(fields, list ? list.name : "");
  if (!url) return false;
  const a = document.createElement("a");
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  return true;
}

const detRepeat = $("#detailRepeat");
function openDetails(task) {
  detText.value = task.text;
  detDue.value = task.due || "";
  detNote.value = task.note || "";
  detRepeat.innerHTML = '<option value="">Never</option>' + Object.entries(REPEATS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
  detRepeat.value = task.repeat && REPEATS[task.repeat] ? task.repeat : "";
  $("#repeatField").style.display = task.parentId ? "none" : "";
  let assignee = task.assignee || null;
  const people = getPeople();
  const showAssign = people.length >= 2;
  $("#assignField").style.display = showAssign ? "" : "none";
  const drawAssign = () => {
    $("#detailAssign").innerHTML = [[null, "Nobody"], ...people.map((p) => [p, p === myEmail() ? "Me" : nameOf(p)])]
      .map(([val, label]) => `<button type="button" data-who="${esc(val || "")}" aria-pressed="${assignee === val}">${esc(label)}</button>`)
      .join("");
  };
  drawAssign();
  return modal(detDlg, {
    onOpen: () => detDlg.focus(), // don't pop the phone keyboard open until a field is tapped
    setup: ({ on, finish }) => {
      on($("#detailForm"), "submit", (e) => {
        e.preventDefault();
        const text = detText.value.trim();
        if (!text) { detText.focus(); return; }
        const repeat = detRepeat.value || null;
        // A repeating task needs a date to repeat from: default to today.
        const due = detDue.value || (repeat ? dayString(new Date()) : null);
        finish({ text, due, note: detNote.value.trim(), repeat, assignee });
      });
      on($("#detailAssign"), "click", (e) => {
        const b = e.target.closest("[data-who]");
        if (b) { assignee = b.dataset.who || null; drawAssign(); }
      });
      on($("#detailCancel"), "click", () => finish(null));
      on($("#detailClearDue"), "click", () => { detDue.value = ""; });
      on($("#detailCal"), "click", () => {
        const fields = { text: detText.value.trim() || task.text, due: detDue.value, note: detNote.value };
        if (!openCalendar(fields, task.listId)) {
          // No date yet: take her to the date field instead of failing silently.
          detDue.focus();
          if (detDue.showPicker) { try { detDue.showPicker(); } catch { /* needs a tap on some browsers */ } }
        }
      });
    }
  });
}

async function editDetails(task) {
  const r = await openDetails(task);
  if (!r) return;
  const changes = {};
  if (r.text !== task.text) changes.text = r.text;
  if (r.due !== (task.due || null)) changes.due = r.due;
  if (r.note !== (task.note || "")) changes.note = r.note;
  if (!task.parentId && r.repeat !== (task.repeat || null)) changes.repeat = r.repeat;
  if (r.assignee !== (task.assignee || null)) {
    changes.assignee = r.assignee;
    changes.assignedBy = r.assignee ? myEmail() : null;
    changes.assignedAt = r.assignee ? Date.now() : null;
  }
  if (Object.keys(changes).length) updateTask(task.id, changes);
}

// Create or edit a list: name, icon and color. Resolves to { name, emoji, color } or null.
const listDlg = $("#listDialog");
const listName = $("#listName");
const listEmoji = $("#listEmoji");
const EMOJIS = ["🛒", "🏠", "🧹", "🐱", "📚", "✈️", "🎁", "🍳", "💼", "💊", "🌿", "🎬", "🧾", "🐶", "🛠️", "🎉"];

function openListEditor({ title, list }) {
  const keys = Object.keys(LIST_COLORS);
  let color = list ? listLook(list).key : keys[state.lists.length % keys.length];
  let priv = !!(list && list.private);
  const me = state.user && state.user.email;
  const lockedShared = !!list && !list.private && !canMakePrivate(list, me); // someone else's shared list
  $("#listDialogTitle").textContent = title;
  listName.value = list ? list.name : "";
  listEmoji.value = list && list.emoji ? list.emoji : "";
  listEmoji.placeholder = "📋 Type or pick an emoji";
  $("#listSave").textContent = list ? "Save" : "Create";
  $("#emojiPicks").innerHTML = EMOJIS.map((e) => `<button type="button" data-emoji="${e}" aria-label="Use ${e}">${e}</button>`).join("");
  const drawColors = () => {
    $("#colorPicks").innerHTML = keys
      .map((k) => `<button type="button" data-color="${k}" aria-label="${k}" aria-pressed="${k === color}"
        style="--s1:${LIST_COLORS[k][0]};--s2:${LIST_COLORS[k][1]}"></button>`)
      .join("");
  };
  drawColors();
  const drawVis = () => {
    $("#visPicks").innerHTML = [[false, "Shared"], [true, "Only me"]]
      .map(([val, label]) => `<button type="button" data-priv="${val}" aria-pressed="${priv === val}" ${val && lockedShared ? "disabled" : ""}>${val ? "🔒 " : "👥 "}${label}</button>`)
      .join("");
    $("#visHint").textContent = lockedShared
      ? "Only the person who created this list can make it private."
      : priv
        ? "Hidden from the other person's app, including their Today and week views."
        : "Both of you can see and edit this list.";
  };
  drawVis();
  return modal(listDlg, {
    onOpen: () => { if (list) listDlg.focus(); else listName.focus(); },
    setup: ({ on, finish }) => {
      on($("#emojiPicks"), "click", (e) => {
        const b = e.target.closest("[data-emoji]");
        if (b) listEmoji.value = b.dataset.emoji;
      });
      on($("#colorPicks"), "click", (e) => {
        const b = e.target.closest("[data-color]");
        if (b) { color = b.dataset.color; drawColors(); }
      });
      on($("#visPicks"), "click", (e) => {
        const b = e.target.closest("[data-priv]");
        if (b && !b.disabled) { priv = b.dataset.priv === "true"; drawVis(); }
      });
      on($("#listForm"), "submit", (e) => {
        e.preventDefault();
        const name = listName.value.trim();
        if (!name) { listName.focus(); return; }
        finish({ name, emoji: firstSymbol(listEmoji.value), color, private: priv });
      });
      on($("#listCancel"), "click", () => finish(null));
    }
  });
}

// Appearance window: light/dark and accent color. Applies instantly.
const themeDlg = $("#themeDialog");
function openThemeDialog() {
  const body = $("#themeBody");
  const draw = () => {
    const mode = getMode();
    const accent = getAccent();
    body.innerHTML = `<h2>Appearance</h2>
      <div class="field"><span class="field-label">Mode</span>
        <div class="segmented">${["auto", "light", "dark"]
          .map((m) => `<button type="button" data-mode="${m}" aria-pressed="${m === mode}">${m[0].toUpperCase() + m.slice(1)}</button>`)
          .join("")}</div></div>
      <div class="field"><span class="field-label">Accent color</span>
        <div class="color-picks">${ACCENT_KEYS
          .map((k) => `<button type="button" data-accent="${k}" aria-label="${k}" aria-pressed="${k === accent}"
            style="--s1:${LIST_COLORS[k][0]};--s2:${LIST_COLORS[k][1]}"></button>`)
          .join("")}</div></div>
      <div class="dialog-buttons"><button type="button" class="btn-primary" data-done>Done</button></div>`;
  };
  draw();
  themeDlg.onclick = (e) => {
    if (e.target === themeDlg) { themeDlg.close(); return; }
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.mode) { lsSet("theme-mode", b.dataset.mode); applyTheme(); draw(); }
    else if (b.dataset.accent) { lsSet("theme-accent", b.dataset.accent); applyTheme(); draw(); }
    else if (b.hasAttribute("data-done")) themeDlg.close();
  };
  themeDlg.showModal();
  themeDlg.focus();
}

const sheet = $("#sheet");
const sheetBody = $("#sheetBody");
function openSheet(title, items) {
  sheetBody.innerHTML =
    `<div class="sheet-title">${esc(title)}</div>` +
    items
      .map((it, i) => `<button class="sheet-btn ${it.danger ? "danger" : ""}" data-i="${i}">${esc(it.label)}</button>`)
      .join("");
  sheet.onclick = (e) => {
    if (e.target === sheet) { sheet.close(); return; }
    const b = e.target.closest("[data-i]");
    if (!b) return;
    const item = items[Number(b.dataset.i)];
    sheet.close();
    item.run();
  };
  sheet.showModal();
  sheet.focus();
}

// A little celebration when the last task in a list is checked off.
function confetti() {
  if (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const cv = document.createElement("canvas");
  cv.className = "confetti";
  document.body.appendChild(cv);
  const dpr = window.devicePixelRatio || 1;
  const w = (cv.width = Math.floor(innerWidth * dpr));
  const h = (cv.height = Math.floor(innerHeight * dpr));
  const ctx = cv.getContext("2d");
  const colors = ["#7c4dff", "#ff5fa2", "#ffb020", "#22d3ee", "#34d399", "#ff7a59"];
  const bits = Array.from({ length: 120 }, () => ({
    x: w / 2, y: h * 0.7,
    vx: (Math.random() - 0.5) * 15 * dpr, vy: (-Math.random() * 17 - 8) * dpr,
    s: (Math.random() * 6 + 5) * dpr, r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.4,
    c: colors[Math.floor(Math.random() * colors.length)]
  }));
  const t0 = performance.now();
  const life = 2300;
  (function frame(t) {
    const el = t - t0;
    ctx.clearRect(0, 0, w, h);
    for (const p of bits) {
      p.vy += 0.5 * dpr; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.fillStyle = p.c;
      ctx.globalAlpha = Math.max(0, 1 - el / life);
      ctx.fillRect(-p.s / 2, -p.s / 2, p.s, p.s * 0.6);
      ctx.restore();
    }
    if (el < life) requestAnimationFrame(frame); else cv.remove();
  })(t0);
}

/* ---------- Data listeners ---------- */

function startListeners() {
  stopListeners();
  unsubLists = onSnapshot(
    query(collection(db, "lists")),
    (snap) => {
      const me = state.user && state.user.email;
      state.lists = ordered(sortLists(snap.docs.map((d) => ({ id: d.id, ...d.data() }))).filter((l) => canSee(l, me)));
      state.listsReady = true;
      state.fatal = null;
      for (const l of state.lists) if (!seenAt(l.id)) markSeen(l.id); // first sight: don't flag old tasks as new
      processPendingAdd(snap.metadata.fromCache);
      renderHeader();
      renderContent();
    },
    onListenError
  );
  unsubTasks = onSnapshot(
    query(collection(db, "tasks")),
    (snap) => {
      state.tasks = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      state.tasksReady = true;
      renderHeader();
      renderContent();
    },
    onListenError
  );
  // Names of the people using the app. If the Firestore rules don't allow this yet, the app still works
  // (names fall back to the start of each email).
  unsubMembers = onSnapshot(
    query(collection(db, "members")),
    (snap) => {
      state.members = new Map(snap.docs.map((d) => { const m = d.data(); return [m.email || d.id, { email: m.email || d.id, name: m.name || "" }]; }));
      renderHeader();
      renderContent();
      maybeAskName();
    },
    (err) => { console.warn("Members list unavailable (update the Firestore rules to enable shared names).", err); maybeAskName(); }
  );
}
function stopListeners() {
  if (unsubLists) unsubLists();
  if (unsubTasks) unsubTasks();
  if (unsubMembers) unsubMembers();
  unsubLists = unsubTasks = unsubMembers = null;
}
function onListenError(err) {
  console.error(err);
  state.fatal =
    err.code === "permission-denied"
      ? "Signed in, but this account isn't allowed to read the lists. Check the email addresses in your Firestore rules."
      : err.message || "Could not load your lists.";
  renderContent();
}

function processPendingAdd(fromCache) {
  if (!pendingAdd) return;
  const { item, list } = pendingAdd;
  let target = list ? findListByName(state.lists, list) : state.lists.length === 1 ? state.lists[0] : null;
  // The first snapshot can come from the phone's cache; wait for server data before giving up.
  if (!target && fromCache && navigator.onLine) return;
  pendingAdd = null;
  if (!target) {
    toast(list ? `No list named “${list}”` : "Add &list=ListName to the link so I know where it goes.", 5000);
    return;
  }
  addTask(target.id, item, null);
  toast(`Added “${item}” to ${target.name}`);
}

/* ---------- Data actions (writes are not awaited, so the UI stays instant offline) ---------- */

function addList({ name, emoji, color, private: isPrivate }) {
  const ref = doc(collection(db, "lists"));
  setDoc(ref, { name, emoji, color, private: !!isPrivate, order: Date.now(), createdBy: state.user.email }).catch(handleError);
  return ref.id;
}
function updateList(id, fields) {
  updateDoc(doc(db, "lists", id), fields).catch(handleError);
}
function commitDeletes(refs) {
  for (let i = 0; i < refs.length; i += 400) {
    const batch = writeBatch(db);
    refs.slice(i, i + 400).forEach((r) => batch.delete(r));
    batch.commit().catch(handleError);
  }
}
function deleteList(id) {
  const refs = state.tasks.filter((t) => t.listId === id).map((t) => doc(db, "tasks", t.id));
  refs.push(doc(db, "lists", id));
  commitDeletes(refs);
}
function addTask(listId, text, parentId) {
  const ref = doc(collection(db, "tasks"));
  const now = Date.now();
  setDoc(ref, {
    listId, parentId: parentId || null, text, done: false, order: now, createdAt: now, doneAt: null,
    createdBy: state.user.email
  }).catch(handleError);
}
function toggleTask(id) {
  const t = state.tasks.find((x) => x.id === id);
  // A repeating task moves to its next date instead of finishing.
  const rep = t && !t.done ? repeatChanges(state.tasks, id, new Date()) : null;
  if (rep) {
    state.pop = id;
    if (navigator.vibrate) navigator.vibrate(8);
    const now = Date.now();
    const rb = writeBatch(db);
    rep.changes.forEach((c, i) => {
      const fields = i === 0 ? { ...c.fields, lastDoneBy: myEmail(), lastDoneAt: now } : c.fields;
      rb.update(doc(db, "tasks", c.id), fields);
    });
    rb.commit().catch(handleError);
    const nd = formatDue(rep.due);
    toast(`Done ✓  Next: ${nd ? nd.label : rep.due} 🔁`);
    return;
  }
  const changes = toggleChanges(state.tasks, id);
  if (!changes.length) return;
  if (t && !t.done) {
    state.pop = id;
    if (navigator.vibrate) navigator.vibrate(8);
    if (state.route.view === "list" && !t.parentId && openCount(state.tasks, t.listId) === 1) confetti();
    if (state.route.view === "agenda") changes.forEach((c) => c.done && state.agendaDone.add(c.id));
  }
  const batch = writeBatch(db);
  for (const c of changes) batch.update(doc(db, "tasks", c.id), { done: c.done, doneAt: c.doneAt, doneBy: c.done ? myEmail() : null });
  batch.commit().catch(handleError);
}
function updateTask(id, fields) {
  updateDoc(doc(db, "tasks", id), fields).catch(handleError);
}
function deleteTask(id) {
  commitDeletes(idsToDelete(state.tasks, id).map((tid) => doc(db, "tasks", tid)));
}
function resetList(listId) {
  const refs = state.tasks.filter((t) => t.listId === listId && t.done);
  for (let i = 0; i < refs.length; i += 400) {
    const batch = writeBatch(db);
    refs.slice(i, i + 400).forEach((t) => batch.update(doc(db, "tasks", t.id), { done: false, doneAt: null, doneBy: null }));
    batch.commit().catch(handleError);
  }
}
function clearCompleted(listId) {
  commitDeletes(
    state.tasks.filter((t) => t.listId === listId && t.done).map((t) => doc(db, "tasks", t.id))
  );
}

/* ---------- Rendering ---------- */

function renderAll() {
  if (!configured) return renderConfigMissing();
  if (state.user === undefined) {
    shellBuilt = false;
    app.innerHTML = '<div class="empty"><span class="big">✅</span>Loading…</div>';
    return;
  }
  if (state.user === null) return renderAuth();
  if (!shellBuilt) {
    app.innerHTML = '<header id="hdr"></header><main id="content"></main><footer id="composer"></footer>';
    shellBuilt = true;
  }
  renderHeader();
  renderContent();
  renderComposer();
}

function renderConfigMissing() {
  shellBuilt = false;
  app.innerHTML = `<div class="setup-note">
    <h1>Almost there</h1>
    <p>The app isn't connected to Firebase yet. Open <code>firebase-config.js</code>,
    paste in your Firebase settings (SETUP.md, step 3), and upload it again.</p></div>`;
}

function renderAuth() {
  shellBuilt = false;
  app.style.removeProperty("--c1");
  app.style.removeProperty("--c2");
  app.innerHTML = `<form class="auth" id="authForm">
    <div class="logo">✓</div>
    <h1>Our Lists</h1>
    <p>Sign in to see your shared lists.</p>
    <input id="authEmail" type="email" placeholder="Email" autocomplete="username" autocapitalize="none" required>
    <input id="authPass" type="password" placeholder="Password" autocomplete="current-password" required>
    <p class="msg" id="authMsg"></p>
    <button class="btn-primary" id="authBtn" type="submit">Sign in</button>
  </form>`;
}

function authMessage(err) {
  switch (err && err.code) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
    case "auth/invalid-email":
      return "That email or password isn't right.";
    case "auth/too-many-requests":
      return "Too many tries. Wait a minute and try again.";
    case "auth/network-request-failed":
      return "No connection. Try again when you're online.";
    case "auth/operation-not-allowed":
      return "Email/password sign-in isn't turned on in Firebase yet.";
    default:
      return (err && err.message) || "Couldn't sign in.";
  }
}

function currentList() {
  return state.lists.find((l) => l.id === state.route.listId) || null;
}

function renderHeader() {
  const h = $("#hdr");
  if (!h) return;
  const offline = navigator.onLine ? "" : '<span class="chip">Offline</span>';

  // The search box lives in the header; don't rebuild it (and lose your typing) when data updates.
  if (state.route.view === "search" && h.dataset.view === "search") return;
  h.dataset.view = state.route.view;

  if (state.route.view === "search") {
    app.style.removeProperty("--c1");
    app.style.removeProperty("--c2");
    h.innerHTML = `<div class="banner">
      <div class="banner-top">
        <button class="icon-btn light back-btn" data-action="back" aria-label="Back to lists">‹ Lists</button>
        <span class="spacer"></span>
      </div>
      <div class="banner-title"><span class="big-emoji">🔍</span><h1>Search</h1></div>
      <input id="searchInput" class="search-input" type="search" placeholder="Search tasks, notes and lists" autocomplete="off" enterkeyhint="search" value="${esc(state.query)}">
    </div>`;
    $("#searchInput").focus();
    return;
  }

  if (state.route.view === "agenda" && state.route.tab === "mine") {
    app.style.removeProperty("--c1");
    app.style.removeProperty("--c2");
    const n = state.listsReady && state.tasksReady ? mineCount(state.tasks, state.lists, myEmail()) : null;
    h.innerHTML = `<div class="banner">
      <div class="banner-top">
        <button class="icon-btn light back-btn" data-action="back" aria-label="Back to lists">‹ Lists</button>
        <span class="spacer"></span>${offline ? offline.replace("chip", "chip light") : ""}
      </div>
      <div class="banner-title"><span class="big-emoji">🙋</span><h1>Assigned to me</h1></div>
      <div class="banner-sub">${n === null ? "" : n ? `${n} open` : "Nothing assigned to you"}</div>
    </div>`;
    return;
  }

  if (state.route.view === "agenda") {
    app.style.removeProperty("--c1");
    app.style.removeProperty("--c2");
    const tab = state.route.tab;
    let sub = "";
    if (state.listsReady && state.tasksReady) {
      const c = agendaCounts(state.tasks, state.lists);
      const n = tab === "today" ? c.today : c.week;
      const what = tab === "today" ? "due today" : "due this week";
      sub = n ? `${n} ${what}` : "Nothing due";
      if (c.overdue) sub += ` · ${c.overdue} overdue`;
    }
    h.innerHTML = `<div class="banner">
      <div class="banner-top">
        <button class="icon-btn light back-btn" data-action="back" aria-label="Back to lists">‹ Lists</button>
        <span class="spacer"></span>${offline ? offline.replace("chip", "chip light") : ""}
      </div>
      <div class="banner-title"><span class="big-emoji">${tab === "today" ? "☀️" : "📅"}</span><h1>${tab === "today" ? "Today" : "Next 7 days"}</h1></div>
      <div class="banner-sub">${esc(sub)}</div>
      <div class="segmented on-banner">
        <button type="button" data-action="agendaTab" data-tab="today" aria-pressed="${tab === "today"}">Today</button>
        <button type="button" data-action="agendaTab" data-tab="week" aria-pressed="${tab === "week"}">Next 7 days</button>
      </div>
    </div>`;
    return;
  }

  if (state.route.view === "lists") {
    app.style.removeProperty("--c1");
    app.style.removeProperty("--c2");
    let stats = "";
    if (state.listsReady && state.tasksReady) {
      let open = 0, overdue = 0;
      for (const l of state.lists) {
        const s = listStats(state.tasks, l.id);
        open += s.open;
        overdue += s.overdue;
      }
      stats = open ? ` · <b>${open}</b> to do` : " · All clear";
      if (overdue) stats += ` · <span class="warn">${overdue} overdue</span>`;
    }
    const date = new Date().toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
    const initial = esc((nameOf(myEmail()) || "?").charAt(0).toUpperCase());
    h.innerHTML = `<div class="hero">
      <div class="hero-text"><div class="greet">${greeting()}</div><div class="hero-sub">${esc(date)}${stats}</div></div>
      ${offline}
      <button class="hero-btn" data-action="openSearch" aria-label="Search">🔍</button>
      <button class="avatar" data-action="account" aria-label="Account and appearance">${initial}</button>
    </div>`;
    return;
  }

  const list = currentList();
  if (list) {
    const look = listLook(list);
    app.style.setProperty("--c1", look.c1);
    app.style.setProperty("--c2", look.c2);
    const s = listStats(state.tasks, list.id);
    const sub = !s.total ? "Nothing here yet" : `${s.open} to do${s.done ? ` · ${s.done} done` : ""}`;
    const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
    h.innerHTML = `<div class="banner">
      <div class="banner-top">
        <button class="icon-btn light back-btn" data-action="back" aria-label="Back to lists">‹ Lists</button>
        <span class="spacer"></span>${list.private ? '<span class="chip light">🔒 Only you</span>' : ""}${offline ? offline.replace("chip", "chip light") : ""}
        <button class="icon-btn light" data-action="listMenu" aria-label="List options">⋯</button>
      </div>
      <div class="banner-title"><span class="big-emoji">${esc(look.emoji)}</span><h1>${esc(list.name)}</h1></div>
      <div class="banner-sub">${esc(sub)}</div>
      <div class="progress"><span style="width:${pct}%"></span></div>
    </div>`;
  } else {
    h.innerHTML = `<div class="banner"><div class="banner-top">
      <button class="icon-btn light back-btn" data-action="back">‹ Lists</button></div></div>`;
  }
}

function rowHtml(t, isSub, opts = {}) {
  const cls = isSub ? "sub" : "task";
  const due = t.due && !opts.hideDue ? formatDue(t.due) : null;
  const meta = [];
  if (opts.extra) meta.push(opts.extra);
  if (due) meta.push(`<span class="due ${t.done ? "later" : due.status}">${esc(due.label)}</span>`);
  if (t.repeat && REPEATS[t.repeat]) meta.push(`<span class="rep">🔁 ${esc(REPEATS[t.repeat])}</span>`);
  if (t.assignee && canAssign()) {
    const mine = t.assignee === myEmail();
    meta.push(`<span class="who ${mine ? "me" : ""}"><i>${esc(nameOf(t.assignee).charAt(0).toUpperCase())}</i>${esc(mine ? "Me" : nameOf(t.assignee))}</span>`);
  }
  if (t.note) meta.push(`<span class="note-preview">${esc(firstLine(t.note))}</span>`);
  return `<div class="${cls} ${t.done ? "is-done" : ""}">
    <button class="check" data-action="toggle" data-id="${t.id}" aria-label="${t.done ? "Mark not done" : "Mark done"}"><span class="${state.pop === t.id ? "pop" : ""}">✓</span></button>
    <div class="task-text" data-action="details" data-id="${t.id}">
      <div>${esc(t.text)}</div>${meta.length ? `<div class="meta">${meta.join("")}</div>` : ""}
    </div>${opts.grip ? `<button class="grip" data-grip="${t.id}" aria-label="Drag to reorder" title="Drag to reorder">⠿</button>` : ""}`;
}

function agendaItemHtml({ task: t, list, parent }, i, hideDue, noChip) {
  const look = listLook(list);
  const chip = noChip ? "" : `<span class="list-chip">${esc(look.emoji)} ${esc(list.name)}</span>`;
  const via = parent ? `<span class="note-preview">↳ ${esc(parent.text)}</span>` : "";
  return `<li class="task-block" style="--c1:${look.c1};--c2:${look.c2};--i:${Math.min(i, 12)}">${rowHtml(t, false, { hideDue, extra: chip + via })}
      <button class="more" data-action="taskMenu" data-id="${t.id}" aria-label="More options">⋯</button></div></li>`;
}

function blockHtml(g, i, manual) {
  const t = g.task;
  const counter = g.subsTotal
    ? `<span class="sub-count">${g.subsTotal - g.subsOpen}/${g.subsTotal}</span>`
    : "";
  const subs = g.subs
    .map(
      (s) => `<li ${manual && !s.done ? `data-drag="${s.id}"` : ""}>${rowHtml(s, true, { grip: manual && !s.done && !t.done })}
        <button class="more" data-action="taskMenu" data-id="${s.id}" aria-label="More options">⋯</button></div></li>`
    )
    .join("");
  const drag = manual && !t.done;
  return `<li class="task-block" ${drag ? `data-drag="${t.id}"` : ""} style="--i:${Math.min(i, 12)}">${rowHtml(t, false, { grip: drag })}${counter}
      <button class="more" data-action="taskMenu" data-id="${t.id}" aria-label="More options">⋯</button></div>
      ${subs ? `<ul class="subs">${subs}</ul>` : ""}</li>`;
}

let renderAfterDrag = false;
function renderContent() {
  const c = $("#content");
  if (!c) return;
  if (state.dragging) { renderAfterDrag = true; return; }
  if (state.fatal) {
    c.innerHTML = `<div class="error-box">${esc(state.fatal)}</div>`;
    return;
  }
  if (!state.listsReady || !state.tasksReady) {
    c.innerHTML = '<div class="empty"><span class="big">✅</span>Loading…</div>';
    return;
  }

  if (state.route.view === "search") {
    const results = searchTasks(state.tasks, state.lists, state.query);
    if (!state.query.trim()) {
      c.innerHTML = '<div class="empty"><span class="big">🔍</span>Type to search every task, note and list.</div>';
    } else if (!results.length) {
      c.innerHTML = '<div class="empty"><span class="big">🤷</span>No matches.</div>';
    } else {
      c.innerHTML = `<div class="agenda"><div class="agenda-head"><span class="day-name">${results.length} result${results.length > 1 ? "s" : ""}</span></div>
        <ul class="tasks">${results.map((it, i) => agendaItemHtml(it, i, false)).join("")}</ul></div>`;
    }
    state.pop = null;
    return;
  }

  if (state.route.view === "agenda" && state.route.tab === "mine") {
    const enter = state.enter;
    state.enter = false;
    const groups = mineGroups(state.tasks, state.lists, myEmail(), state.agendaDone);
    if (!groups.length) {
      c.innerHTML = '<div class="empty"><span class="big">🙌</span>Nothing assigned to you.<br>Assign a task from its details.</div>';
      return;
    }
    let i = 0;
    c.innerHTML = `<div class="agenda ${enter ? "enter" : ""}">${groups
      .map((g) => {
        const look = listLook(g.list);
        return `<section class="agenda-day day">
          <div class="agenda-head"><span class="day-name">${esc(look.emoji)} ${esc(g.list.name)}</span><span class="day-date"></span><span class="day-count">${g.items.length}</span></div>
          <ul class="tasks">${g.items.map((it) => agendaItemHtml(it, i++, false, true)).join("")}</ul></section>`;
      })
      .join("")}</div>`;
    state.pop = null;
    return;
  }

  if (state.route.view === "agenda") {
    const enter = state.enter;
    state.enter = false;
    const groups = agendaGroups(state.tasks, state.lists, new Date(), state.route.tab, state.agendaDone);
    const total = groups.reduce((n, g) => n + g.items.length, 0);
    if (!total && state.route.tab === "today") {
      c.innerHTML = '<div class="empty"><span class="big">🎉</span>Nothing due today.<br>Enjoy the breathing room.</div>';
      return;
    }
    let i = 0;
    c.innerHTML = `<div class="agenda ${enter ? "enter" : ""}">${groups
      .map(
        (g) => `<section class="agenda-day ${g.status}">
          <div class="agenda-head"><span class="day-name">${esc(g.label)}</span>${g.date ? `<span class="day-date">${esc(g.date)}</span>` : ""}${g.items.length ? `<span class="day-count">${g.items.length}</span>` : ""}</div>
          ${g.items.length
            ? `<ul class="tasks">${g.items.map((it) => agendaItemHtml(it, i++, g.status !== "overdue")).join("")}</ul>`
            : '<div class="day-empty">Nothing due</div>'}
        </section>`
      )
      .join("")}</div>`;
    state.pop = null;
    return;
  }

  if (state.route.view === "lists") {
    if (!state.lists.length) {
      c.innerHTML = '<div class="empty"><span class="big">🗒️</span>No lists yet.<br>Tap “New list” to start one.</div>';
      return;
    }
    const enter = state.enter;
    state.enter = false;
    const ac = agendaCounts(state.tasks, state.lists);
    const smart = `<div class="smart ${enter ? "enter" : ""}">
      <button class="smart-card" data-action="openAgenda" data-tab="today" style="--c1:#ff7a59;--c2:#ff3d81">
        <span class="smart-icon">☀️</span><span class="smart-count">${ac.today}</span>
        <span class="smart-label">Due today</span>
        ${ac.overdue ? `<span class="smart-warn">${ac.overdue} overdue</span>` : ""}</button>
      <button class="smart-card" data-action="openAgenda" data-tab="week" style="--c1:#0ea5e9;--c2:#6366f1">
        <span class="smart-icon">📅</span><span class="smart-count">${ac.week}</span>
        <span class="smart-label">Next 7 days</span></button>
      ${canAssign() ? `<button class="smart-card wide" data-action="openAgenda" data-tab="mine" style="--c1:#10b981;--c2:#22d3ee">
        <span class="smart-icon">🙋</span><span class="smart-count">${mineCount(state.tasks, state.lists, myEmail())}</span>
        <span class="smart-label">Assigned to me</span></button>` : ""}
    </div>`;
    const head = state.lists.length > 1
      ? `<div class="tiles-head"><span>${state.reorder ? "Drag ⠿ to rearrange (only on this phone)" : "Your lists"}</span>
          <button data-action="toggleReorder">${state.reorder ? "Done" : "⇅ Reorder"}</button></div>`
      : "";
    c.innerHTML = `${smart}${head}<div class="tiles ${enter ? "enter" : ""}" id="tiles">${state.lists
      .map((l, i) => {
        const look = listLook(l);
        const s = listStats(state.tasks, l.id);
        const since = seenAt(l.id);
        const act = since ? activitySince(state.tasks, l.id, myEmail(), since) : null;
        const fresh = act ? act.added + act.finished + act.assigned : 0;
        const meta = (l.private ? "🔒 " : "") + (!s.total ? "Empty" : s.open ? `${s.open} to do` : "All done ✓") + (fresh ? ` · ✨ ${fresh} new` : "");
        const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
        const tag = state.reorder ? "div" : "button";
        return `<${tag} class="tile ${state.reorder ? "reorder" : ""}" style="--c1:${look.c1};--c2:${look.c2};--i:${Math.min(i, 12)}" ${state.reorder ? "" : 'data-action="openList"'} data-id="${l.id}">
          ${state.reorder ? '<span class="tile-grip" data-tilegrip aria-label="Drag to move" role="img">⠿</span>' : s.overdue ? `<span class="tile-badge">${s.overdue} overdue</span>` : ""}
          <span class="tile-emoji">${esc(look.emoji)}</span>
          <span class="tile-name">${esc(l.name)}</span>
          <span class="tile-meta">${meta}</span>
          <span class="progress"><span style="width:${pct}%"></span></span></${tag}>`;
      })
      .join("")}</div>`;
    return;
  }

  const list = currentList();
  if (!list) {
    if (state.pendingListId === state.route.listId) {
      c.innerHTML = '<div class="empty"><span class="big">✅</span>Loading…</div>';
      return;
    }
    toast("That list no longer exists.");
    go(null);
    return;
  }
  if (state.pendingListId === list.id) state.pendingListId = null;

  const manual = getSort(list.id) === "added";
  const { open, done } = groupTasks(state.tasks, list.id, getSort(list.id));
  const enter = state.enter;
  state.enter = false;
  let html = "";
  const since = state.sinceSeen[list.id];
  if (since) {
    const text = activitySummary(activitySince(state.tasks, list.id, myEmail(), since), nameOf);
    if (text) html += `<div class="activity"><span>✨ ${esc(text)}</span><button data-action="dismissActivity" aria-label="Dismiss">✕</button></div>`;
  }
  if (!open.length && !done.length) {
    html = `<div class="empty"><span class="big">${esc(listLook(list).emoji)}</span>Nothing here yet.<br>Add your first task below.</div>`;
  } else {
    if (open.length) html += `<ul class="tasks ${enter ? "enter" : ""}" id="openTasks">${open.map((g, i) => blockHtml(g, i, manual)).join("")}</ul>`;
    else html += '<div class="empty"><span class="big">🎉</span>All done!</div>';
    if (done.length) {
      const show = !!state.showDone[list.id];
      html += `<button class="section-toggle" data-action="toggleDone">${show ? "▾" : "▸"} Completed (${done.length})</button>`;
      if (show) html += `<ul class="tasks">${done.map((g, i) => blockHtml(g, i, false)).join("")}</ul>`;
    }
  }
  c.innerHTML = html;
  state.pop = null;
}

function renderComposer() {
  const c = $("#composer");
  if (!c) return;
  const noComposer = state.route.view === "agenda" || state.route.view === "search";
  c.hidden = noComposer;
  if (noComposer) { c.innerHTML = ""; return; }
  if (state.route.view === "lists") {
    c.innerHTML = '<button class="btn-primary btn-block" data-action="newList">＋ New list</button>';
    return;
  }
  const parent =
    state.composer.mode === "sub" ? state.tasks.find((t) => t.id === state.composer.parentId) : null;
  if (state.composer.mode === "sub" && !parent) state.composer = { mode: "task", parentId: null };
  c.innerHTML = `${
    parent
      ? `<div class="sub-mode">Subtask of <b>${esc(parent.text)}</b>
         <button type="button" data-action="cancelSub">Done</button></div>`
      : ""
  }<form class="composer-form" id="composerForm" autocomplete="off">
      <input id="composerInput" type="text" maxlength="200" enterkeyhint="done"
        autocapitalize="sentences" placeholder="${parent ? "Add a subtask" : "Add a task"}">
      <button class="btn-primary" type="submit">Add</button>
    </form>`;
  if (parent) $("#composerInput").focus();
}

/* ---------- Events ---------- */

app.addEventListener("submit", (e) => {
  if (e.target.id === "authForm") {
    e.preventDefault();
    const btn = $("#authBtn");
    const msg = $("#authMsg");
    btn.disabled = true;
    msg.textContent = "";
    signInWithEmailAndPassword(auth, $("#authEmail").value.trim(), $("#authPass").value)
      .catch((err) => {
        msg.textContent = authMessage(err);
        btn.disabled = false;
      });
    return;
  }
  if (e.target.id === "composerForm") {
    e.preventDefault();
    const input = $("#composerInput");
    const text = input.value.trim();
    if (!text) return;
    const listId = state.route.listId;
    if (state.composer.mode === "sub") {
      addTask(listId, text, state.composer.parentId);
    } else {
      addTask(listId, text, null);
    }
    input.value = "";
    input.focus();
  }
});

app.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const id = el.dataset.id;
  const task = id ? state.tasks.find((t) => t.id === id) : null;

  switch (el.dataset.action) {
    case "openList": go(id); break;
    case "openAgenda": location.hash = "#a=" + el.dataset.tab; break;
    case "openSearch": location.hash = "#s"; break;
    case "toggleReorder": state.reorder = !state.reorder; state.enter = false; renderContent(); break;
    case "dismissActivity":
      delete state.sinceSeen[state.route.listId];
      renderContent();
      break;
    case "agendaTab": location.replace("#a=" + el.dataset.tab); break;
    case "back": go(null); break;
    case "toggle": toggleTask(id); break;
    case "toggleDone": {
      const k = state.route.listId;
      state.showDone[k] = !state.showDone[k];
      renderContent();
      break;
    }
    case "newList": {
      const r = await openListEditor({ title: "New list" });
      if (r) {
        const newId = addList(r);
        state.pendingListId = newId; // so we don't mistake it for a deleted list while it syncs in
        go(newId);
      }
      break;
    }
    case "details": {
      if (!task) break;
      editDetails(task);
      break;
    }
    case "taskMenu": {
      if (!task) break;
      const items = [
        { label: "Edit details (due date, repeat, note)", run: () => editDetails(task) },
        {
          label: "Add to Google Calendar",
          run: () => {
            if (!openCalendar(task, task.listId)) toast("Add a due date first. Tap the task to set one.", 4000);
          }
        }
      ];
      if (state.route.view === "agenda" || state.route.view === "search") {
        items.push({ label: "Open list", run: () => go(task.listId) });
      }
      if (!task.parentId && state.route.view === "list") {
        items.push({
          label: "Add subtask",
          run: () => {
            state.composer = { mode: "sub", parentId: task.id };
            renderComposer();
          }
        });
      }
      items.push({
        label: "Delete",
        danger: true,
        run: async () => {
          const extra = state.tasks.filter((t) => t.parentId === task.id).length;
          const ok = await confirmBox(
            "Delete this task?",
            extra ? `This also deletes its ${extra} subtask${extra > 1 ? "s" : ""}.` : "",
            "Delete"
          );
          if (ok) deleteTask(task.id);
        }
      });
      openSheet(task.text, items);
      break;
    }
    case "cancelSub":
      state.composer = { mode: "task", parentId: null };
      renderComposer();
      break;
    case "listMenu": {
      const list = currentList();
      if (!list) break;
      const doneCount = state.tasks.filter((t) => t.listId === list.id && t.done).length;
      const sortMode = getSort(list.id);
      const items = [
        {
          label: "Edit list (name, icon, color)",
          run: async () => {
            const r = await openListEditor({ title: "Edit list", list });
            if (!r) return;
            const changes = {};
            if (r.name !== list.name) changes.name = r.name;
            if (r.emoji !== (list.emoji || "")) changes.emoji = r.emoji;
            if (r.color !== list.color) changes.color = r.color;
            if (r.private !== !!list.private) {
              changes.private = r.private;
              if (r.private && !list.createdBy) changes.createdBy = state.user.email;
            }
            if (Object.keys(changes).length) updateList(list.id, changes);
          }
        },
        {
          label: sortMode === "due" ? "Manual order (drag to reorder)" : "Sort by due date",
          run: () => {
            setSort(list.id, sortMode === "due" ? "added" : "due");
            renderContent();
          }
        }
      ];
      if (doneCount) {
        items.push({
          label: "Reset list (uncheck everything)",
          run: async () => {
            const ok = await confirmBox("Reset this list?", `All ${doneCount} finished item${doneCount > 1 ? "s" : ""} will be unchecked for both of you.`, "Reset");
            if (ok) { resetList(list.id); toast("List reset"); }
          }
        });
        items.push({
          label: `Clear completed (${doneCount})`,
          run: async () => {
            const ok = await confirmBox("Clear completed tasks?", `${doneCount} finished item${doneCount > 1 ? "s" : ""} will be deleted.`, "Clear");
            if (ok) clearCompleted(list.id);
          }
        });
      }
      items.push({
        label: "Delete list",
        danger: true,
        run: async () => {
          const n = state.tasks.filter((t) => t.listId === list.id).length;
          const ok = await confirmBox(
            `Delete “${list.name}”?`,
            n ? `This deletes the list and its ${n} item${n > 1 ? "s" : ""} for both of you.` : "",
            "Delete"
          );
          if (ok) { deleteList(list.id); go(null); }
        }
      });
      openSheet(`${listLook(list).emoji} ${list.name}`, items);
      break;
    }
    case "account": (async () => {
      let pushOn = false;
      let status = "";
      try {
        const sub = await currentPushSub();
        pushOn = !!sub && "Notification" in window && Notification.permission === "granted";
        status = `Permission: ${"Notification" in window ? Notification.permission : "n/a"} · This device: ${sub ? "registered" : "not registered"}`;
      } catch (e) { status = "Status unavailable"; }
      openSheet(`Signed in as ${state.user.email}`, [
        pushOn
          ? { label: "🔔 Due-date notifications: On (tap to turn off)", run: disableNotifications }
          : { label: "🔔 Turn on due-date notifications", run: enableNotifications },
        ...(pushOn ? [{ label: "Send a test notification to this phone", run: sendLocalTest }] : [{ label: status, run: () => {} }]),
        { label: `Your name: ${nameOf(myEmail())} (tap to change)`, run: async () => {
            const v = await askText("Your name", "Shown next to tasks assigned to you and in “what changed” notes.", nameOf(myEmail()), "Save");
            if (v) saveMyName(v);
          } },
        { label: "Appearance (light, dark, color)", run: openThemeDialog },
        { label: "Sign out", danger: true, run: () => signOut(auth).catch(handleError) }
      ]);
    })(); break;
  }
});

app.addEventListener("input", (e) => {
  if (e.target.id === "searchInput") {
    state.query = e.target.value;
    renderContent();
  }
});

// iPhone Safari can still scroll the page while you drag unless touchmove is cancelled explicitly.
app.addEventListener("touchmove", (e) => { if (state.dragging && e.cancelable) e.preventDefault(); }, { passive: false });

/* ---------- Drag list tiles (this phone only) ---------- */

app.addEventListener("pointerdown", (e) => {
  const grip = e.target.closest("[data-tilegrip]");
  if (!grip || (e.pointerType === "mouse" && e.button !== 0)) return;
  e.preventDefault();
  const tile = grip.closest(".tile");
  const grid = tile && tile.parentElement;
  if (!grid) return;
  const scroller = $("#content");
  const r = tile.getBoundingClientRect();
  const offX = e.clientX - r.left;
  const offY = e.clientY - r.top;
  // A floating copy follows the finger; the real tile (faded) slides into its new spot.
  const ghost = tile.cloneNode(true);
  ghost.classList.add("tile-ghost");
  ghost.style.cssText += `;width:${r.width}px;height:${r.height}px;left:${r.left}px;top:${r.top}px`;
  document.body.appendChild(ghost);
  tile.classList.add("moving");
  state.dragging = true;
  try { grip.setPointerCapture(e.pointerId); } catch { /* synthetic events in tests */ }
  if (navigator.vibrate) navigator.vibrate(6);
  let cx = e.clientX, cy = e.clientY;

  const place = () => {
    ghost.style.left = `${cx - offX}px`;
    ghost.style.top = `${cy - offY}px`;
    const tiles = [...grid.children];
    const over = tiles.find((t) => {
      if (t === tile) return false;
      const b = t.getBoundingClientRect();
      return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom;
    });
    if (over) grid.insertBefore(tile, tiles.indexOf(over) > tiles.indexOf(tile) ? over.nextSibling : over);
  };
  const timer = setInterval(() => {
    const b = scroller.getBoundingClientRect();
    if (cy < b.top + 70) scroller.scrollTop -= 12;
    else if (cy > b.bottom - 70) scroller.scrollTop += 12;
    else return;
    place();
  }, 16);
  const move = (ev) => { cx = ev.clientX; cy = ev.clientY; place(); };
  const end = (ev) => {
    clearInterval(timer);
    grip.removeEventListener("pointermove", move);
    grip.removeEventListener("pointerup", end);
    grip.removeEventListener("pointercancel", end);
    ghost.remove();
    tile.classList.remove("moving");
    state.dragging = false;
    if (ev.type === "pointerup") {
      lsSet("list-order", JSON.stringify([...grid.children].map((t) => t.dataset.id)));
      state.lists = ordered(state.lists);
    }
    renderContent();
  };
  grip.addEventListener("pointermove", move);
  grip.addEventListener("pointerup", end);
  grip.addEventListener("pointercancel", end);
});

/* ---------- Drag to reorder ---------- */

app.addEventListener("pointerdown", (e) => {
  const grip = e.target.closest(".grip");
  if (!grip || (e.pointerType === "mouse" && e.button !== 0)) return;
  e.preventDefault();
  const li = grip.closest("li[data-drag]");
  if (!li) return;
  const ul = li.parentElement;
  const sibs = [...ul.children].filter((x) => x.dataset.drag);
  const from = sibs.indexOf(li);
  if (from < 0) return;
  const scroller = $("#content");
  const docY = (ev) => ev.clientY + scroller.scrollTop;
  const mids = sibs.map((x) => x.offsetTop + x.offsetHeight / 2);
  const h = li.offsetHeight + 10; // card height + the gap between cards
  const startY = docY(e);
  const startTop = li.offsetTop;
  let to = from;
  let lastClientY = e.clientY;
  try { grip.setPointerCapture(e.pointerId); } catch { /* synthetic events in tests */ }
  state.dragging = true;
  li.classList.add("dragging");
  ul.classList.add("is-dragging");
  if (navigator.vibrate) navigator.vibrate(6);

  const place = () => {
    const dy = lastClientY + scroller.scrollTop - startY;
    li.style.transform = `translateY(${dy}px)`;
    const center = startTop + li.offsetHeight / 2 + dy;
    let idx = 0; // position among the others
    sibs.forEach((x, k) => { if (k !== from && mids[k] < center) idx++; });
    to = idx;
    sibs.forEach((x, k) => {
      if (k === from) return;
      const o = k < from ? k : k - 1; // index among the others
      let shift = 0;
      if (o >= from && o < to) shift = -h;
      else if (o < from && o >= to) shift = h;
      x.style.transform = shift ? `translateY(${shift}px)` : "";
    });
  };
  const scrollTimer = setInterval(() => {
    const r = scroller.getBoundingClientRect();
    if (lastClientY < r.top + 60) scroller.scrollTop -= 10;
    else if (lastClientY > r.bottom - 60) scroller.scrollTop += 10;
    else return;
    place();
  }, 16);
  const move = (ev) => { lastClientY = ev.clientY; place(); };
  const end = (ev) => {
    clearInterval(scrollTimer);
    grip.removeEventListener("pointermove", move);
    grip.removeEventListener("pointerup", end);
    grip.removeEventListener("pointercancel", end);
    sibs.forEach((x) => { x.style.transform = ""; });
    li.classList.remove("dragging");
    ul.classList.remove("is-dragging");
    state.dragging = false;
    if (ev.type === "pointerup" && to !== from) {
      const moved = state.tasks.find((t) => t.id === li.dataset.drag);
      const others = sibs.filter((x) => x !== li).map((x) => state.tasks.find((t) => t.id === x.dataset.drag)).filter(Boolean);
      if (moved && others.length === sibs.length - 1) {
        updateTask(moved.id, { order: orderForMove(others, moved.order, to) });
      }
    }
    renderAfterDrag = false;
    renderContent();
  };
  grip.addEventListener("pointermove", move);
  grip.addEventListener("pointerup", end);
  grip.addEventListener("pointercancel", end);
});

window.addEventListener("online", renderHeader);
window.addEventListener("offline", renderHeader);

/* ---------- Start ---------- */

if (configured) {
  onAuthStateChanged(auth, (user) => {
    state.user = user;
    if (user) {
      state.enter = true;
      onRouteChange(null, state.route);
      startListeners();
    } else {
      stopListeners();
      state.lists = [];
      state.tasks = [];
      state.members = new Map();
      askedName = false;
      state.listsReady = state.tasksReady = false;
      state.fatal = null;
    }
    renderAll();
  });
}
renderAll();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch((err) => console.warn("Service worker failed", err));
  });
}
