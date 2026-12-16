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
  esc, dayString, formatDue, firstLine, firstSymbol, nameFromEmail, parseAddParams,
  LIST_COLORS, ACCENT_KEYS, listLook, listStats, sortLists, applyListOrder, findListByName, canSee, canMakePrivate,
  groupTasks, openCount, idsToDelete, toggleChanges, REPEATS, repeatChanges, orderForMove,
  agendaGroups, agendaCounts, mineGroups, mineCount, searchTasks, activitySince, activitySummary, googleCalendarUrl
} from "./logic.js";
import { LOOKS, DEFAULT_LOOK, lookVars } from "./looks.js";

const $ = (sel, root = document) => root.querySelector(sel);
const app = $("#app");
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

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
  user: undefined,       // undefined = still checking, null = signed out
  lists: [],             // lists this person can see (shared ones, plus their own private ones)
  tasks: [],
  members: new Map(),    // email -> name, for people who have opened the app
  listsReady: false,
  tasksReady: false,
  fatal: null,
  route: parseRoute(),
  subtaskOf: null,       // id of the task the composer is adding subtasks to
  showDone: {},          // listId -> is the Completed section open
  pop: null,             // id of the task whose checkbox just changed
  pendingListId: null,   // a list just created here that hasn't synced in yet
  query: "",
  sinceSeen: {},         // listId -> when you last looked (ms), captured when you open the list
  dragging: false,
  reorder: false,        // home screen: reordering the lists (this phone only)
  agendaDone: new Set()  // tasks checked off in Today / Next 7 days / Assigned to me, kept visible until you leave
};
const dataReady = () => state.listsReady && state.tasksReady;
const myEmail = () => (state.user && state.user.email) || "";
const findTask = (id) => state.tasks.find((t) => t.id === id) || null;
const currentList = () => state.lists.find((l) => l.id === state.route.listId) || null;

let shellBuilt = false;
let unsubscribers = [];

/* ---------- Device settings (look, sort, list order) ---------- */

function lsGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function lsSet(key, value) {
  try { localStorage.setItem(key, value); } catch { /* storage blocked or full */ }
}
const getMode = () => (["light", "dark"].includes(lsGet("theme-mode")) ? lsGet("theme-mode") : "auto");
const getLook = () => (Object.hasOwn(LOOKS, lsGet("theme-look")) ? lsGet("theme-look") : DEFAULT_LOOK);
// Null means the look's own accent. An accent saved before there were looks is ignored.
const getAccent = () => (lsGet("theme-look") && ACCENT_KEYS.includes(lsGet("theme-accent")) ? lsGet("theme-accent") : null);
const getLayout = () => (lsGet("list-layout") === "rows" ? "rows" : "tiles");
const darkPhone = matchMedia("(prefers-color-scheme: dark)");
const isDark = () => getMode() === "dark" || (getMode() === "auto" && darkPhone.matches);
const listColor = (key) => `var(--list-${key})`;

function applyTheme() {
  const root = document.documentElement;
  const vars = lookVars(getLook(), isDark());
  vars["accent-text"] = vars.accent;
  const own = LIST_COLORS[getAccent()];
  if (own) {
    vars.accent = own;
    vars["accent-ink"] = "#fff";
    vars["accent-text"] = `color-mix(in srgb, ${own}, ${isDark() ? "#fff 55%" : "#000 25%"})`;
  }
  root.dataset.mode = getMode();
  root.dataset.look = getLook();
  root.style.colorScheme = isDark() ? "dark" : "light";
  for (const [name, value] of Object.entries(vars)) root.style.setProperty("--" + name, value);
  matchStatusBar();
}
// The strip behind the phone's clock takes the color of the header below it.
function matchStatusBar() {
  $("#themeColorMeta").content = getComputedStyle($("#hdr") || document.body).backgroundColor;
}
applyTheme();
darkPhone.addEventListener("change", applyTheme);

const getSort = (listId) => (lsGet("sort:" + listId) === "due" ? "due" : "added");
const setSort = (listId, mode) => lsSet("sort:" + listId, mode);

// List order is kept on this phone only; the other person has their own.
function ordered(lists) {
  let saved = [];
  try { saved = JSON.parse(lsGet("list-order") || "[]"); } catch { /* unreadable: use the normal order */ }
  return applyListOrder(lists, saved);
}

// When you last looked at each list, so we can tell you what the other person did since.
const seenAt = (listId) => Number(lsGet("seen:" + listId)) || null;
const markSeen = (listId) => lsSet("seen:" + listId, String(Date.now()));

/* ---------- Routing ---------- */

function parseRoute() {
  const hash = location.hash;
  const agenda = hash.match(/^#a=(today|week|mine)$/);
  if (agenda) return { view: "agenda", tab: agenda[1] };
  if (hash === "#s") return { view: "search" };
  if (hash.startsWith("#l=")) {
    try { return { view: "list", listId: decodeURIComponent(hash.slice(3)) }; } catch { /* malformed link */ }
  }
  return { view: "lists" };
}
function go(listId) {
  location.hash = listId ? "#l=" + encodeURIComponent(listId) : "";
}

function onRouteChange(prev, next) {
  if (prev && prev.view === "list") markSeen(prev.listId);
  if (next.view === "list") {
    state.sinceSeen[next.listId] = seenAt(next.listId);
    markSeen(next.listId);
  }
  if (next.view !== "search") state.query = "";
  if (next.view !== "agenda") state.agendaDone.clear();
}

let homeScroll = 0;
window.addEventListener("hashchange", () => {
  const prev = state.route;
  const content = $("#content");
  if (content && prev.view === "lists") homeScroll = content.scrollTop;
  state.route = parseRoute();
  onRouteChange(prev, state.route);
  state.reorder = false;
  state.subtaskOf = null;
  renderAll();
  if (content) content.scrollTop = state.route.view === "lists" ? homeScroll : 0;
});

let shownDay = dayString(new Date());
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (state.route.view === "list") markSeen(state.route.listId);
  } else if (shownDay !== dayString(new Date())) {
    // Left open overnight: "Today" and "Overdue" have moved on.
    renderData();
  }
});

/* ---------- Toast and popups ---------- */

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
  if (err.code === "permission-denied") {
    toast("Not allowed. Check the sign-in email matches your Firestore rules.", 5000);
  } else {
    toast(err.message || "Something went wrong.", 4500);
  }
}

// Opens a dialog and resolves once, with whatever is passed to finish() (null if dismissed).
function modal(dialog, { onOpen, setup }) {
  // If this dialog is still waiting from a previous use, cancel that one first so its
  // handlers can never act on the new popup.
  if (dialog._finish) dialog._finish(null);
  return new Promise((resolve) => {
    const listeners = new AbortController();
    const on = (el, event, fn) => el.addEventListener(event, fn, { signal: listeners.signal });
    const finish = (result) => {
      if (listeners.signal.aborted) return;
      listeners.abort();
      dialog._finish = null;
      if (dialog.open) dialog.close();
      resolve(result);
    };
    dialog._finish = finish;
    on(dialog, "close", () => finish(null));
    setup({ on, finish });
    dialog.showModal();
    if (onOpen) onOpen();
  });
}

const dlg = $("#dialog");
const dlgInput = $("#dialogInput");

function fillDialog({ title, message, okLabel, okClass, withInput }) {
  $("#dialogTitle").textContent = title;
  $("#dialogMsg").textContent = message;
  $("#dialogMsg").hidden = !message;
  dlgInput.hidden = !withInput;
  $("#dialogOk").textContent = okLabel;
  $("#dialogOk").className = okClass;
}

// Resolves true if confirmed, null if cancelled.
function confirmBox(title, message, okLabel, okClass = "btn-danger") {
  fillDialog({ title, message, okLabel, okClass, withInput: false });
  return modal(dlg, {
    setup: ({ on, finish }) => {
      on($("#dialogForm"), "submit", (e) => { e.preventDefault(); finish(true); });
      on($("#dialogCancel"), "click", () => finish(null));
    }
  });
}

// Resolves to the typed text, or null if cancelled or left empty.
function askText(title, message, value) {
  fillDialog({ title, message, okLabel: "Save", okClass: "btn-primary", withInput: true });
  dlgInput.value = value;
  return modal(dlg, {
    onOpen: () => { dlgInput.focus(); dlgInput.select(); },
    setup: ({ on, finish }) => {
      on($("#dialogForm"), "submit", (e) => { e.preventDefault(); finish(dlgInput.value.trim() || null); });
      on($("#dialogCancel"), "click", () => finish(null));
    }
  });
}

const sheet = $("#sheet");
function openSheet(title, items) {
  if (sheet.open) return;
  $("#sheetBody").innerHTML =
    `<h2 class="sheet-title">${esc(title)}</h2>` +
    items
      .map((it, i) => `<button type="button" class="sheet-btn ${it.danger ? "danger" : ""}" data-i="${i}">${esc(it.label)}</button>`)
      .join("");
  sheet.onclick = (e) => {
    if (e.target === sheet) { sheet.close(); return; }
    const b = e.target.closest("[data-i]");
    if (!b) return;
    sheet.close();
    items[Number(b.dataset.i)].run();
  };
  sheet.showModal();
  sheet.focus();
}

/* ---------- Due-date notifications (push) ---------- */

const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// The active service worker registration, without ever waiting forever.
async function serviceWorker() {
  if (!(await navigator.serviceWorker.getRegistration())) await navigator.serviceWorker.register("sw.js");
  const tooSlow = new Promise((_, reject) => setTimeout(
    () => reject(new Error("The app is still setting itself up. Close and reopen it, then try again.")), 10000));
  return Promise.race([navigator.serviceWorker.ready, tooSlow]);
}

async function currentPushSub() {
  if (!pushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? await reg.pushManager.getSubscription() : null;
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
  if (isIOS() && !(isStandalone() && pushSupported())) {
    await confirmBox(
      "Open it from your Home Screen",
      "On iPhone, notifications only work in the app opened from its Home Screen icon (iOS 16.4 or newer). Open Our Lists from the icon, then try again.",
      "OK", "btn-primary"
    );
    return;
  }
  if (!pushSupported()) {
    await confirmBox(
      "Notifications aren't available here",
      "This browser doesn't support push notifications. Try Chrome on Android, or the installed app.",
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
    const reg = await serviceWorker();
    const sub = (await reg.pushManager.getSubscription()) ||
      (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyToBytes(VAPID_PUBLIC_KEY) }));
    await setDoc(doc(db, "devices", await deviceDocId(sub.endpoint)), {
      email: myEmail(),
      subscription: { endpoint: sub.endpoint, keys: sub.toJSON().keys },
      platform: isIOS() ? "iPhone/iPad" : /Android/.test(navigator.userAgent) ? "Android" : "Computer",
      createdAt: Date.now()
    });
    toast("Notifications on. You'll hear about due tasks at 9am.");
  } catch (err) {
    console.warn("Could not turn on notifications", err);
    await confirmBox("Couldn't turn on notifications", err.message || String(err), "OK", "btn-primary");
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
    toast("Notifications off for this device");
  } catch (err) {
    console.warn("Could not turn off notifications", err);
    toast("Couldn't turn them off. Try again.");
  }
}

// Shown by this phone itself, to check permission and sound.
async function sendLocalTest() {
  try {
    const reg = await serviceWorker();
    await reg.showNotification("Our Lists", { body: "This is a test. Due-date alerts will look like this.", icon: "icons/icon-192.png", tag: "test", data: { url: "./#a=today" } });
  } catch (err) {
    console.warn(err);
    toast("Couldn't show a test notification.");
  }
}

/* ---------- People (names, who can be assigned tasks) ---------- */

function nameOf(email) {
  return state.members.get(email) || (email === myEmail() && lsGet("my-name")) || nameFromEmail(email);
}
const initialOf = (email) => nameOf(email).charAt(0).toUpperCase();
const personHtml = (email) => `<span class="person ${email === myEmail() ? "me" : ""}" aria-hidden="true">${esc(initialOf(email))}</span>`;

// Everyone seen in the app: people who registered, plus anyone who created a list or task.
// Remembered until the data changes, because every task row asks.
let people = { from: [], value: [] };
function getPeople() {
  const from = [state.members, state.lists, state.tasks, myEmail()];
  if (from.every((x, i) => x === people.from[i])) return people.value;
  const me = myEmail();
  const emails = new Set([me, ...state.members.keys(), ...state.lists.map((l) => l.createdBy), ...state.tasks.map((t) => t.createdBy)].filter(Boolean));
  const value = [...emails].sort((a, b) => (a === me ? -1 : b === me ? 1 : nameOf(a).localeCompare(nameOf(b))));
  people = { from, value };
  return value;
}
const canAssign = () => getPeople().length >= 2;

const NAME_HINT = "Shown next to tasks assigned to you, and when the other person sees what changed.";
function saveMyName(name) {
  const me = myEmail();
  if (!me) return;
  lsSet("my-name", name);
  state.members = new Map(state.members).set(me, name);
  setDoc(doc(db, "members", me), { email: me, name }, { merge: true }).catch((e) => console.warn("Could not save name", e));
  renderData();
}
let askedName = false;
async function maybeAskName() {
  const me = myEmail();
  if (askedName || !me) return;
  askedName = true;
  if (state.members.get(me) || lsGet("my-name") || lsGet("name-asked") === "1") return;
  const name = await askText("What should we call you?", NAME_HINT, nameFromEmail(me));
  lsSet("name-asked", "1");
  saveMyName(name || nameFromEmail(me));
}

/* ---------- Task details ---------- */

// Opens Google Calendar with this task filled in as an all-day event. False if it has no due date.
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

const detDlg = $("#detailDialog");
const detText = $("#detailText");
const detDue = $("#detailDue");
const detNote = $("#detailNote");
const detRepeat = $("#detailRepeat");
const detAssign = $("#detailAssign");
detRepeat.innerHTML = '<option value="">Never</option>' +
  Object.entries(REPEATS).map(([k, label]) => `<option value="${k}">${label}</option>`).join("");

// Resolves to { text, due, note, repeat, assignee } or null.
function openDetails(task) {
  detText.value = task.text;
  detDue.value = task.due || "";
  detNote.value = task.note || "";
  detRepeat.value = REPEATS[task.repeat] ? task.repeat : "";
  $("#repeatField").hidden = !!task.parentId;
  $("#assignField").hidden = !canAssign();
  let assignee = task.assignee || null;
  const drawAssign = () => {
    detAssign.innerHTML = [[null, "Nobody"], ...getPeople().map((p) => [p, p === myEmail() ? "Me" : nameOf(p)])]
      .map(([val, label]) => `<button type="button" data-who="${esc(val)}" aria-pressed="${assignee === val}">${esc(label)}</button>`)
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
      on(detAssign, "click", (e) => {
        const b = e.target.closest("[data-who]");
        if (!b) return;
        assignee = b.dataset.who || null;
        drawAssign();
        $('[aria-pressed="true"]', detAssign).focus();
      });
      on($("#detailCancel"), "click", () => finish(null));
      on($("#detailClearDue"), "click", () => { detDue.value = ""; });
      on($("#detailCal"), "click", () => {
        const fields = { text: detText.value.trim() || task.text, due: detDue.value, note: detNote.value };
        if (openCalendar(fields, task.listId)) return;
        // No date yet: go to the date field instead of failing silently.
        detDue.focus();
        try { detDue.showPicker(); } catch { /* not supported, or the browser wants a direct tap */ }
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

/* ---------- List editor and appearance ---------- */

const EMOJIS = ["🛒", "🏠", "🧹", "🐱", "📚", "✈️", "🎁", "🍳", "💼", "💊", "🌿", "🎬", "🧾", "🐶", "🛠️", "🎉"];
$("#emojiPicks").innerHTML = EMOJIS.map((e) => `<button type="button" data-emoji="${e}" aria-label="Use ${e}">${e}</button>`).join("");

const swatches = (keys, selected) => keys
  .map((k) => `<button type="button" data-color="${k}" aria-label="${k}" aria-pressed="${k === selected}" style="--c:${listColor(k)}"></button>`)
  .join("");

const listDlg = $("#listDialog");
const listName = $("#listName");
const listEmoji = $("#listEmoji");

// Create a list, or edit the one given. Resolves to { name, emoji, color, private } or null.
function openListEditor(list = null) {
  const keys = Object.keys(LIST_COLORS);
  let color = list ? listLook(list).key : keys[state.lists.length % keys.length];
  let isPrivate = !!(list && list.private);
  const lockedShared = !!list && !list.private && !canMakePrivate(list, myEmail()); // someone else's shared list
  $("#listDialogTitle").textContent = list ? "Edit list" : "New list";
  $("#listSave").textContent = list ? "Save" : "Create";
  listName.value = list ? list.name : "";
  listEmoji.value = (list && list.emoji) || "";
  const drawColors = () => { $("#colorPicks").innerHTML = swatches(keys, color); };
  const drawVisibility = () => {
    $("#visPicks").innerHTML = [[false, "Shared"], [true, "Only me"]]
      .map(([val, label]) => `<button type="button" data-priv="${val}" aria-pressed="${isPrivate === val}" ${val && lockedShared ? "disabled" : ""}>${label}</button>`)
      .join("");
    $("#visHint").textContent = lockedShared
      ? "Only the person who created this list can make it private"
      : isPrivate
        ? "Hidden from the other person's app, including their Today and week views"
        : "Both of you can see and edit this list";
  };
  drawColors();
  drawVisibility();
  return modal(listDlg, {
    onOpen: () => (list ? listDlg : listName).focus(),
    setup: ({ on, finish }) => {
      on($("#emojiPicks"), "click", (e) => {
        const b = e.target.closest("[data-emoji]");
        if (b) listEmoji.value = b.dataset.emoji;
      });
      on($("#colorPicks"), "click", (e) => {
        const b = e.target.closest("[data-color]");
        if (!b) return;
        color = b.dataset.color;
        drawColors();
        $('#colorPicks [aria-pressed="true"]').focus();
      });
      on($("#visPicks"), "click", (e) => {
        const b = e.target.closest("[data-priv]");
        if (!b) return;
        isPrivate = b.dataset.priv === "true";
        drawVisibility();
        $('#visPicks [aria-pressed="true"]').focus();
      });
      on($("#listForm"), "submit", (e) => {
        e.preventDefault();
        const name = listName.value.trim();
        if (!name) { listName.focus(); return; }
        finish({ name, emoji: firstSymbol(listEmoji.value), color, private: isPrivate });
      });
      on($("#listCancel"), "click", () => finish(null));
    }
  });
}

async function editList(list) {
  const r = await openListEditor(list);
  if (!r) return;
  const changes = {};
  if (r.name !== list.name) changes.name = r.name;
  if (r.emoji !== (list.emoji || "")) changes.emoji = r.emoji;
  if (r.color !== list.color) changes.color = r.color;
  if (r.private !== !!list.private) {
    changes.private = r.private;
    if (r.private && !list.createdBy) changes.createdBy = myEmail();
  }
  if (Object.keys(changes).length) updateDoc(doc(db, "lists", list.id), changes).catch(handleError);
}

// Look, light/dark, list layout and accent color. Applies as you tap, on this phone only.
const themeDlg = $("#themeDialog");
function openThemeDialog() {
  const choices = (name, options, selected) => options
    .map(([value, label]) => `<button type="button" data-${name}="${value}" aria-pressed="${value === selected}">${label}</button>`)
    .join("");
  const draw = () => {
    $("#lookPicks").innerHTML = Object.entries(LOOKS).map(([key, look]) => {
      const { head, accent, list } = isDark() ? look.dark : look.light;
      const colors = [head, accent, list.sunset, list.sun, list.forest].map((c) => `<i style="background:${c}"></i>`).join("");
      return `<button type="button" data-look="${key}" aria-pressed="${key === getLook()}"><span class="swatch">${colors}</span>${esc(look.name)}${icon("check")}</button>`;
    }).join("");
    $("#modePicks").innerHTML = choices("mode", [["auto", "Auto"], ["light", "Light"], ["dark", "Dark"]], getMode());
    $("#layoutPicks").innerHTML = choices("layout", [["tiles", "Tiles"], ["rows", "Rows"]], getLayout());
    const own = lookVars(getLook(), isDark()).accent;
    $("#accentPicks").innerHTML =
      `<button type="button" data-color="" aria-label="This look's own color" aria-pressed="${!getAccent()}" style="--c:${own}"></button>` +
      ACCENT_KEYS.map((k) => `<button type="button" data-color="${k}" aria-label="${k}" aria-pressed="${k === getAccent()}" style="--c:${LIST_COLORS[k]}"></button>`).join("");
  };
  draw();
  themeDlg.onclick = (e) => {
    if (e.target === themeDlg || e.target.closest("#themeDone")) { themeDlg.close(); return; }
    const b = e.target.closest("#themeBody button");
    if (!b) return;
    const { look, mode, layout, color } = b.dataset;
    if (look) {
      lsSet("theme-look", look);
      lsSet("theme-accent", ""); // each look starts with its own accent
    } else if (mode) lsSet("theme-mode", mode);
    else if (layout) lsSet("list-layout", layout);
    else {
      lsSet("theme-look", getLook());
      lsSet("theme-accent", color);
    }
    const group = b.parentElement;
    applyTheme();
    if (layout) renderContent();
    draw();
    $('[aria-pressed="true"]', group).focus();
  };
  themeDlg.showModal();
  themeDlg.focus();
}

// Plays when the last task in a list is checked off.
function confetti() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const cv = document.createElement("canvas");
  cv.className = "confetti";
  document.body.appendChild(cv);
  const dpr = window.devicePixelRatio || 1;
  const w = (cv.width = Math.floor(innerWidth * dpr));
  const h = (cv.height = Math.floor(innerHeight * dpr));
  const ctx = cv.getContext("2d");
  const vars = lookVars(getLook(), isDark());
  const colors = Object.keys(LIST_COLORS).map((k) => vars["list-" + k]);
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
    ctx.globalAlpha = Math.min(1, Math.max(0, 1 - el / life));
    for (const p of bits) {
      p.vy += 0.5 * dpr; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.fillStyle = p.c;
      ctx.fillRect(-p.s / 2, -p.s / 2, p.s, p.s * 0.6);
      ctx.restore();
    }
    if (el < life) requestAnimationFrame(frame); else cv.remove();
  })(t0);
}

/* ---------- Data listeners ---------- */

function startListeners() {
  stopListeners();
  const listen = (name, onDocs, onError) => onSnapshot(query(collection(db, name)), (snap) => {
    onDocs(snap.docs.map((d) => ({ id: d.id, ...d.data() })), snap.metadata.fromCache);
    renderData();
  }, onError);

  unsubscribers = [
    listen("lists", (docs, fromCache) => {
      state.lists = ordered(sortLists(docs).filter((l) => canSee(l, myEmail())));
      state.listsReady = true;
      state.fatal = null;
      for (const l of state.lists) if (!seenAt(l.id)) markSeen(l.id); // first sight: don't flag old tasks as new
      processPendingAdd(fromCache);
    }, onListenError),
    listen("tasks", (docs) => {
      state.tasks = docs;
      state.tasksReady = true;
    }, onListenError),
    // If the Firestore rules don't allow this one, names fall back to the start of each email.
    listen("members", (docs) => {
      state.members = new Map(docs.map((m) => [m.email || m.id, m.name || ""]));
      maybeAskName();
    }, (err) => {
      console.warn("Members list unavailable (update the Firestore rules to enable shared names).", err);
      maybeAskName();
    })
  ];
}
function stopListeners() {
  unsubscribers.forEach((unsubscribe) => unsubscribe());
  unsubscribers = [];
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
  const target = list ? findListByName(state.lists, list) : state.lists.length === 1 ? state.lists[0] : null;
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

const taskRef = (id) => doc(db, "tasks", id);

// Firestore caps the size of one batch, so long lists of writes are split up.
function commitInBatches(items, write) {
  for (let i = 0; i < items.length; i += 400) {
    const batch = writeBatch(db);
    for (const item of items.slice(i, i + 400)) write(batch, item);
    batch.commit().catch(handleError);
  }
}
const deleteRefs = (refs) => commitInBatches(refs, (batch, ref) => batch.delete(ref));
const updateTasks = (changes) => commitInBatches(changes, (batch, c) => batch.update(taskRef(c.id), c.fields));

function addList(fields) {
  const ref = doc(collection(db, "lists"));
  setDoc(ref, { ...fields, order: Date.now(), createdBy: myEmail() }).catch(handleError);
  return ref.id;
}
function deleteList(id) {
  const tasks = state.tasks.filter((t) => t.listId === id).map((t) => taskRef(t.id));
  deleteRefs([...tasks, doc(db, "lists", id)]);
}
function addTask(listId, text, parentId) {
  const now = Date.now();
  setDoc(doc(collection(db, "tasks")), {
    listId, parentId, text, done: false, order: now, createdAt: now, doneAt: null, createdBy: myEmail()
  }).catch(handleError);
}
function updateTask(id, fields) {
  updateDoc(taskRef(id), fields).catch(handleError);
}
function deleteTask(id) {
  deleteRefs(idsToDelete(state.tasks, id).map(taskRef));
}
const doneIn = (listId) => state.tasks.filter((t) => t.listId === listId && t.done);
function resetList(listId) {
  updateTasks(doneIn(listId).map((t) => ({ id: t.id, fields: { done: false, doneAt: null, doneBy: null } })));
}
function clearCompleted(listId) {
  deleteRefs(doneIn(listId).map((t) => taskRef(t.id)));
}

function toggleTask(task) {
  if (!task.done) {
    state.pop = task.id;
    if (navigator.vibrate) navigator.vibrate(8);
  }
  // A repeating task moves to its next date instead of finishing.
  const repeat = repeatChanges(state.tasks, task.id);
  if (repeat) {
    const [main, ...subtasks] = repeat.changes;
    Object.assign(main.fields, { lastDoneBy: myEmail(), lastDoneAt: Date.now() });
    updateTasks([main, ...subtasks]);
    toast(`Done, next: ${formatDue(repeat.due).label}`);
    return;
  }
  const changes = toggleChanges(state.tasks, task.id);
  if (!task.done) {
    if (state.route.view === "list" && !task.parentId && openCount(state.tasks, task.listId) === 1) confetti();
    if (state.route.view === "agenda") changes.forEach((c) => state.agendaDone.add(c.id));
  }
  updateTasks(changes.map(({ id, done, doneAt }) => ({ id, fields: { done, doneAt, doneBy: done ? myEmail() : null } })));
}

/* ---------- Rendering ---------- */

const ICONS = {
  back: "M15 5l-7 7 7 7",
  check: "M5.5 12.5l4.2 4.2 8.8-9.4",
  chevron: "M9 6l6 6-6 6",
  close: "M6 6l12 12M18 6L6 18",
  grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  plus: "M12 5v14M5 12h14",
  repeat: "M4 11V9a3 3 0 0 1 3-3h12M16 3l3 3-3 3M20 13v2a3 3 0 0 1-3 3H5M8 21l-3-3 3-3",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16 16l4.5 4.5"
};
const icon = (name) => `<svg class="icon icon-${name}" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;
const emptyHtml = (title, hint = "") => `<div class="empty"><strong>${title}</strong>${hint ? `<p>${hint}</p>` : ""}</div>`;
const LOADING = '<div class="empty"><p>Loading…</p></div>';
const progressHtml = (s) => `<span class="progress" aria-hidden="true"><span style="width:${s.total ? Math.round((s.done / s.total) * 100) : 0}%"></span></span>`;

function renderAll() {
  if (!configured || !state.user) {
    shellBuilt = false;
    app.innerHTML = !configured ? CONFIG_MISSING : state.user === undefined ? LOADING : AUTH_FORM;
    matchStatusBar();
    return;
  }
  if (!shellBuilt) {
    app.innerHTML = '<header id="hdr"></header><main id="content"></main><footer id="composer"></footer>';
    shellBuilt = true;
  }
  renderData();
  renderComposer();
}

function renderData() {
  shownDay = dayString(new Date());
  renderHeader();
  renderContent();
}

const CONFIG_MISSING = `<div class="setup-note">
  <h1>Almost there</h1>
  <p>The app isn't connected to Firebase yet. Open <code>firebase-config.js</code>,
  paste in your Firebase settings (SETUP.md, step 3), and upload it again.</p></div>`;

const AUTH_FORM = `<form class="auth" id="authForm">
  <img src="icons/icon-192.png" alt="" width="64" height="64">
  <h1>Our Lists</h1>
  <p>Sign in to see your shared lists</p>
  <label>Email <input id="authEmail" type="email" autocomplete="username" autocapitalize="none" required></label>
  <label>Password <input id="authPass" type="password" autocomplete="current-password" required></label>
  <p class="msg" id="authMsg" role="alert"></p>
  <button class="btn-primary" id="authBtn" type="submit">Sign in</button>
</form>`;

function authMessage(err) {
  switch (err.code) {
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
      return err.message || "Couldn't sign in.";
  }
}

const OFFLINE = '<span class="offline-tag">Offline</span>'; // shown by CSS when <html> has .is-offline

function renderHeader() {
  const h = $("#hdr");
  if (!h) return;
  const { view, tab } = state.route;
  // The search box lives in the header; don't rebuild it (and lose your typing) when data updates.
  if (view === "search" && $("#searchInput")) return;

  const list = view === "list" ? currentList() : null;
  app.classList.toggle("in-list", !!list);
  if (list) app.style.setProperty("--c", listColor(listLook(list).key));
  matchStatusBar();
  const focused = keyboardFocus(h);

  if (view === "lists") h.innerHTML = homeHeader();
  else if (view === "list") h.innerHTML = list ? listHeader(list) : screenHeader({ title: "" });
  else if (view === "search") {
    h.innerHTML = screenHeader({
      title: "Search",
      below: `<input id="searchInput" type="search" aria-label="Search" placeholder="Tasks, notes and lists" autocomplete="off" enterkeyhint="search">`
    });
    $("#searchInput").focus();
  } else if (tab === "mine") {
    const n = dataReady() ? mineCount(state.tasks, state.lists, myEmail()) : null;
    h.innerHTML = screenHeader({ title: "Assigned to me", sub: n ? `${n} open` : "" });
  } else h.innerHTML = agendaHeader(tab);
  if (focused && $(focused, h)) $(focused, h).focus();
}

function screenHeader({ title, emoji = "", sub = "", tags = "", menu = "", below = "" }) {
  return `<div class="bar">
      <button class="back-btn" data-action="back">${icon("back")}Lists</button>
      <span class="spacer"></span>${tags}${OFFLINE}${menu}
    </div>
    <div class="title">
      ${emoji ? `<span class="list-emoji">${esc(emoji)}</span>` : ""}
      <div><h1>${esc(title)}</h1>${sub ? `<p class="subtitle">${esc(sub)}</p>` : ""}</div>
    </div>${below}`;
}

function homeHeader() {
  let sub = "";
  if (dataReady()) {
    const open = state.lists.reduce((n, l) => n + listStats(state.tasks, l.id).open, 0);
    sub = open ? ` · ${open} to do` : " · Nothing to do";
  }
  const now = new Date();
  const weekday = now.toLocaleDateString("en-US", { weekday: "long" });
  const date = now.toLocaleDateString("en-US", { month: "long", day: "numeric" });
  return `<div class="title home-title">
    <div><h1>${weekday}</h1><p class="subtitle">${date}${sub}</p></div>
    ${OFFLINE}
    <button class="icon-btn" data-action="openSearch" aria-label="Search">${icon("search")}</button>
    <button class="avatar" data-action="account" aria-label="Account and appearance">${esc(initialOf(myEmail()))}</button>
  </div>${dataReady() && state.lists.length ? summaryHtml() : ""}`;
}

function summaryHtml() {
  const counts = agendaCounts(state.tasks, state.lists);
  const shortcut = (tab, n, label, late = 0) => `<button data-action="openAgenda" data-tab="${tab}">
    <b>${n}</b><span>${label}</span>${late ? `<span class="late">${late} overdue</span>` : ""}</button>`;
  return `<div class="summary">
    ${shortcut("today", counts.today, "Due today", counts.overdue)}
    ${shortcut("week", counts.week, "Next 7 days")}
    ${canAssign() ? shortcut("mine", mineCount(state.tasks, state.lists, myEmail()), "For me") : ""}
  </div>`;
}

function listHeader(list) {
  const s = listStats(state.tasks, list.id);
  return screenHeader({
    title: list.name,
    emoji: listLook(list).emoji,
    sub: s.total ? `${s.open} to do${s.done ? ` · ${s.done} done` : ""}` : "",
    tags: list.private ? `<span class="private-tag">${icon("lock")}Only you</span>` : "",
    menu: `<button class="icon-btn" data-action="listMenu" aria-label="List options">${icon("more")}</button>`,
    below: progressHtml(s)
  });
}

function agendaHeader(tab) {
  let sub = "";
  if (dataReady()) {
    const c = agendaCounts(state.tasks, state.lists);
    const n = tab === "today" ? c.today : c.week;
    sub = (n ? `${n} due` : "Nothing due") + (c.overdue ? ` · ${c.overdue} overdue` : "");
  }
  const tabs = [["today", "Today"], ["week", "Next 7 days"]]
    .map(([t, label]) => `<button type="button" data-action="agendaTab" data-tab="${t}" aria-pressed="${t === tab}">${label}</button>`)
    .join("");
  return screenHeader({ title: tab === "today" ? "Today" : "Next 7 days", sub, below: `<div class="segmented">${tabs}</div>` });
}

function renderContent() {
  const c = $("#content");
  if (!c || state.dragging) return;
  const { view, tab, listId } = state.route;
  if (state.fatal) {
    c.innerHTML = `<div class="error-box" role="alert">${esc(state.fatal)}</div>`;
    return;
  }
  if (!dataReady()) {
    c.innerHTML = LOADING;
    return;
  }

  let html;
  if (view === "lists") html = homeHtml();
  else if (view === "search") html = searchHtml();
  else if (view === "agenda") html = tab === "mine" ? mineHtml() : agendaHtml(tab);
  else {
    const list = currentList();
    if (list) {
      if (state.pendingListId === listId) state.pendingListId = null;
      html = listHtml(list);
    } else if (state.pendingListId === listId) {
      html = LOADING;
    } else {
      toast("That list no longer exists");
      go(null);
      return;
    }
  }

  const focused = keyboardFocus(c);
  c.innerHTML = html;
  if (focused && $(focused, c)) $(focused, c).focus();
  state.pop = null;
}

// Redrawing replaces every button, which would throw keyboard users back to the top of the page.
// This gives a selector for the button they were on, so it can be focused again.
function keyboardFocus(root) {
  const el = document.activeElement;
  if (!root.contains(el) || !el.matches("button:focus-visible")) return null;
  return ["action", "id", "tab", "grip"]
    .filter((k) => el.dataset[k])
    .map((k) => `[data-${k}="${CSS.escape(el.dataset[k])}"]`)
    .join("");
}

function homeHtml() {
  if (!state.lists.length) return emptyHtml("No lists yet", "Tap “New list” to start one");
  const head = `<div class="section-head"><h2>Lists</h2>${state.reorder ? "<span>Order is saved on this phone only</span>" : ""}
    ${state.lists.length > 1 ? `<button class="text-btn" data-action="toggleReorder">${state.reorder ? "Done" : "Reorder"}</button>` : ""}</div>`;
  return `${head}<ul class="lists ${getLayout() === "tiles" && !state.reorder ? "tiles" : ""}" id="lists">${state.lists.map(listRowHtml).join("")}</ul>`;
}

function listRowHtml(l) {
  const look = listLook(l);
  const s = listStats(state.tasks, l.id);
  const since = seenAt(l.id);
  const act = since ? activitySince(state.tasks, l.id, myEmail(), since) : null;
  const fresh = act ? act.added + act.finished + act.assigned : 0;
  const meta = [
    s.open ? `${s.open} to do` : s.total ? "All done" : "Empty",
    s.overdue ? `<span class="late">${s.overdue} overdue</span>` : "",
    fresh ? `<span class="fresh">${act.who.map(personHtml).join("")}${fresh} new</span>` : ""
  ].filter(Boolean).map((part) => part.startsWith("<") ? part : `<span>${part}</span>`).join(" ");
  const body = `<span class="list-emoji">${esc(look.emoji)}</span>
    <span class="list-main"><span class="list-name">${esc(l.name)}${l.private ? `<span class="sr-only"> (only you)</span>${icon("lock")}` : ""}</span>
    <span class="list-meta">${meta}</span></span>`;
  return `<li style="--c:${listColor(look.key)}" data-drag="${l.id}">${
    state.reorder
      ? `<div class="list-row">${body}${gripHtml(l.id, l.name)}</div>`
      : `<button class="list-row" data-action="openList" data-id="${l.id}">${body}${s.done ? progressHtml(s) : ""}</button>`
  }</li>`;
}

const gripHtml = (id, name) => `<button type="button" class="grip" data-grip="${id}" aria-label="Move ${esc(name)} (drag, or use the arrow keys)">${icon("grip")}</button>`;

function taskRowHtml(t, { grip = false, hideDue = false, before = "", count = "" } = {}) {
  const meta = [before];
  const due = hideDue ? null : formatDue(t.due);
  if (due) meta.push(`<span class="due ${t.done ? "" : due.status}">${esc(due.label)}</span>`);
  if (REPEATS[t.repeat]) meta.push(`<span>${icon("repeat")}${REPEATS[t.repeat]}</span>`);
  if (t.assignee && canAssign()) {
    const mine = t.assignee === myEmail();
    meta.push(`<span class="who">${personHtml(t.assignee)}${esc(mine ? "Me" : nameOf(t.assignee))}</span>`);
  }
  if (t.note) meta.push(`<span class="clip">${esc(firstLine(t.note))}</span>`);
  const metaHtml = meta.join("");
  return `<div class="task ${t.parentId ? "sub" : ""} ${t.done ? "is-done" : ""}">
    <button class="check ${state.pop === t.id ? "pop" : ""}" data-action="toggle" data-id="${t.id}" aria-label="${t.done ? "Mark not done" : "Mark done"}: ${esc(t.text)}"><span>${icon("check")}</span></button>
    <button class="task-text" data-action="details" data-id="${t.id}"><span class="task-name">${esc(t.text)}</span>${metaHtml ? `<span class="meta">${metaHtml}</span>` : ""}</button>
    ${count}${grip ? gripHtml(t.id, t.text) : ""}
    <button class="icon-btn" data-action="taskMenu" data-id="${t.id}" aria-label="Options for ${esc(t.text)}">${icon("more")}</button>
  </div>`;
}

// A task shown outside its own list (Today, Next 7 days, Assigned to me, Search).
function strayTaskHtml({ task, list, parent }, { hideDue = false, hideList = false } = {}) {
  const look = listLook(list);
  const before =
    (hideList ? "" : `<span class="clip">${esc(look.emoji)} ${esc(list.name)}</span>`) +
    (parent ? `<span class="clip">in ${esc(parent.text)}</span>` : "");
  return `<li>${taskRowHtml(task, { hideDue, before })}</li>`;
}

function groupHtml({ title, date = "", status = "", items, options }) {
  return `<section class="group ${status}">
    <div class="section-head"><h2>${title}</h2>${date ? `<span>${date}</span>` : ""}${items.length ? `<span class="count">${items.length}</span>` : ""}</div>
    ${items.length ? `<ul class="panel">${items.map((it) => strayTaskHtml(it, options)).join("")}</ul>` : '<p class="nothing">Nothing due</p>'}
  </section>`;
}

function searchHtml() {
  if (!state.query.trim()) return emptyHtml("Search everything", "Finds tasks by their text, note or list");
  const results = searchTasks(state.tasks, state.lists, state.query);
  if (!results.length) return emptyHtml("No matches");
  return groupHtml({ title: "Results", items: results });
}

function mineHtml() {
  const groups = mineGroups(state.tasks, state.lists, myEmail(), state.agendaDone);
  if (!groups.length) return emptyHtml("Nothing assigned to you", "You can assign a task from its details");
  return groups
    .map((g) => groupHtml({ title: `${esc(listLook(g.list).emoji)} ${esc(g.list.name)}`, items: g.items, options: { hideList: true } }))
    .join("");
}

function agendaHtml(tab) {
  const groups = agendaGroups(state.tasks, state.lists, new Date(), tab, state.agendaDone);
  if (tab === "today" && !groups.some((g) => g.items.length)) return emptyHtml("Nothing due today");
  return groups
    .map((g) => groupHtml({ title: g.label, date: g.date, status: g.status, items: g.items, options: { hideDue: g.key !== "overdue" } }))
    .join("");
}

function listHtml(list) {
  const sort = getSort(list.id);
  const { open, done } = groupTasks(state.tasks, list.id, sort);
  const since = state.sinceSeen[list.id];
  const act = since ? activitySince(state.tasks, list.id, myEmail(), since) : null;
  const news = act ? activitySummary(act, nameOf) : "";
  let html = news
    ? `<div class="activity">${act.who.map(personHtml).join("")}<span class="news">${esc(news)}</span><button class="icon-btn" data-action="dismissActivity" aria-label="Dismiss">${icon("close")}</button></div>`
    : "";
  if (open.length) html += `<ul class="panel">${open.map((g) => taskBlockHtml(g, sort === "added")).join("")}</ul>`;
  else html += done.length ? emptyHtml("All done") : emptyHtml("Nothing here yet", "Add your first task below");
  if (done.length) {
    const show = !!state.showDone[list.id];
    html += `<button class="done-toggle" data-action="toggleDone" aria-expanded="${show}">${icon("chevron")}Completed (${done.length})</button>`;
    if (show) html += `<ul class="panel">${done.map((g) => taskBlockHtml(g, false)).join("")}</ul>`;
  }
  return html;
}

// A task with its subtasks. Unfinished ones can be dragged when the list is in manual order.
function taskBlockHtml({ task, subs, subsOpen, subsTotal }, canDrag) {
  const count = subsTotal ? `<span class="count">${subsTotal - subsOpen}/${subsTotal}</span>` : "";
  const item = (t, options, inner = "") => {
    const grip = canDrag && !t.done;
    return `<li ${grip ? `data-drag="${t.id}"` : ""}>${taskRowHtml(t, { ...options, grip })}${inner}</li>`;
  };
  return item(task, { count }, subs.length ? `<ul class="subs">${subs.map((s) => item(s)).join("")}</ul>` : "");
}

function renderComposer() {
  const c = $("#composer");
  const { view } = state.route;
  c.hidden = view === "agenda" || view === "search";
  if (c.hidden) { c.innerHTML = ""; return; }
  if (view === "lists") {
    c.innerHTML = `<button class="btn-primary btn-block" data-action="newList">${icon("plus")}New list</button>`;
    return;
  }
  const parent = findTask(state.subtaskOf);
  const label = parent ? "Add a subtask" : "Add a task";
  c.innerHTML = `${
    parent
      ? `<div class="sub-mode"><span class="clip">Subtask of <b>${esc(parent.text)}</b></span>
         <button type="button" class="text-btn" data-action="cancelSub">Done</button></div>`
      : ""
  }<form id="composerForm" autocomplete="off">
      <input id="composerInput" type="text" maxlength="200" enterkeyhint="done"
        autocapitalize="sentences" aria-label="${label}" placeholder="${label}">
      <button class="btn-primary" type="submit">Add</button>
    </form>`;
  if (parent) $("#composerInput").focus();
}

/* ---------- Menus ---------- */

async function openAccountMenu() {
  const pushOn = !!(await currentPushSub()) && Notification.permission === "granted";
  openSheet(`Signed in as ${myEmail()}`, [
    { label: "Appearance", run: openThemeDialog },
    ...(pushOn
      ? [
          { label: "Turn off due-date notifications", run: disableNotifications },
          { label: "Send a test notification to this phone", run: sendLocalTest }
        ]
      : [{ label: "Turn on due-date notifications", run: enableNotifications }]),
    {
      label: `Change your name (${nameOf(myEmail())})`,
      run: async () => {
        const name = await askText("Your name", NAME_HINT, nameOf(myEmail()));
        if (name) saveMyName(name);
      }
    },
    { label: "Sign out", danger: true, run: () => signOut(auth).catch(handleError) }
  ]);
}

function openTaskMenu(task) {
  const inList = state.route.view === "list";
  openSheet(task.text, [
    { label: "Edit details", run: () => editDetails(task) },
    {
      label: "Add to Google Calendar",
      run: () => {
        if (!openCalendar(task, task.listId)) toast("Add a due date first. Tap the task to set one.", 4000);
      }
    },
    ...(inList ? [] : [{ label: "Open list", run: () => go(task.listId) }]),
    ...(inList && !task.parentId
      ? [{ label: "Add subtask", run: () => { state.subtaskOf = task.id; renderComposer(); } }]
      : []),
    {
      label: "Delete",
      danger: true,
      run: async () => {
        const subtasks = state.tasks.filter((t) => t.parentId === task.id).length;
        const ok = await confirmBox("Delete this task?", subtasks ? `This also deletes its ${plural(subtasks, "subtask")}.` : "", "Delete");
        if (ok) deleteTask(task.id);
      }
    }
  ]);
}

function openListMenu(list) {
  const doneCount = doneIn(list.id).length;
  const byDue = getSort(list.id) === "due";
  openSheet(`${listLook(list).emoji} ${list.name}`, [
    { label: "Edit list", run: () => editList(list) },
    {
      label: byDue ? "Sort by hand (drag to reorder)" : "Sort by due date",
      run: () => { setSort(list.id, byDue ? "added" : "due"); renderContent(); }
    },
    ...(doneCount
      ? [
          {
            label: "Reset list (uncheck everything)",
            run: async () => {
              const ok = await confirmBox("Reset this list?", `${plural(doneCount, "finished item")} will be unchecked for everyone who can see this list.`, "Reset", "btn-primary");
              if (ok) { resetList(list.id); toast("List reset"); }
            }
          },
          {
            label: `Clear completed (${doneCount})`,
            run: async () => {
              const ok = await confirmBox("Clear completed tasks?", `${plural(doneCount, "finished item")} will be deleted.`, "Clear");
              if (ok) clearCompleted(list.id);
            }
          }
        ]
      : []),
    {
      label: "Delete list",
      danger: true,
      run: async () => {
        const n = state.tasks.filter((t) => t.listId === list.id).length;
        const whose = list.private ? "" : " for both of you";
        const ok = await confirmBox(`Delete “${list.name}”?`, n ? `This deletes the list and its ${plural(n, "item")}${whose}.` : "", "Delete");
        if (ok) { deleteList(list.id); go(null); }
      }
    }
  ]);
}

/* ---------- Events ---------- */

app.addEventListener("submit", (e) => {
  e.preventDefault();
  if (e.target.id === "authForm") {
    const btn = $("#authBtn");
    const msg = $("#authMsg");
    btn.disabled = true;
    msg.textContent = "";
    signInWithEmailAndPassword(auth, $("#authEmail").value.trim(), $("#authPass").value)
      .catch((err) => {
        msg.textContent = authMessage(err);
        btn.disabled = false;
      });
  } else if (e.target.id === "composerForm") {
    const input = $("#composerInput");
    const text = input.value.trim();
    if (!text) return;
    if (state.subtaskOf && !findTask(state.subtaskOf)) {
      // The other person deleted the parent task while this was being typed.
      state.subtaskOf = null;
      renderComposer();
      $("#composerInput").value = text;
      toast("That task was deleted, so this will be added as its own task.", 4000);
      return;
    }
    addTask(state.route.listId, text, state.subtaskOf);
    input.value = "";
    input.focus();
  }
});

const actions = {
  openList: (el) => go(el.dataset.id),
  openAgenda: (el) => { location.hash = "#a=" + el.dataset.tab; },
  agendaTab: (el) => location.replace("#a=" + el.dataset.tab),
  openSearch: () => { location.hash = "#s"; },
  back: () => go(null),
  account: openAccountMenu,
  toggleReorder: () => { state.reorder = !state.reorder; renderContent(); },
  newList: async () => {
    const fields = await openListEditor();
    if (!fields) return;
    state.pendingListId = addList(fields); // so we don't mistake it for a deleted list while it syncs in
    go(state.pendingListId);
  },
  listMenu: () => { const list = currentList(); if (list) openListMenu(list); },
  dismissActivity: () => { delete state.sinceSeen[state.route.listId]; renderContent(); },
  toggleDone: () => { state.showDone[state.route.listId] = !state.showDone[state.route.listId]; renderContent(); },
  cancelSub: () => { state.subtaskOf = null; renderComposer(); }
};
const taskActions = { toggle: toggleTask, details: editDetails, taskMenu: openTaskMenu };

app.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const { action, id } = el.dataset;
  if (actions[action]) actions[action](el);
  else if (findTask(id)) taskActions[action](findTask(id));
});

app.addEventListener("input", (e) => {
  if (e.target.id !== "searchInput") return;
  state.query = e.target.value;
  renderContent();
});

/* ---------- Drag to reorder (lists on the home screen, tasks and subtasks in a list) ---------- */

const draggables = (li) => [...li.parentElement.children].filter((x) => x.dataset.drag);

function moveItem(li, to) {
  const siblings = draggables(li).filter((x) => x !== li).map((x) => x.dataset.drag);
  const id = li.dataset.drag;
  if (li.parentElement.id === "lists") {
    siblings.splice(to, 0, id);
    lsSet("list-order", JSON.stringify(siblings));
    state.lists = ordered(state.lists);
    return;
  }
  const others = siblings.map(findTask);
  const moved = findTask(id);
  // Skip the move if the other person deleted one of these mid-drag.
  if (moved && others.every(Boolean)) updateTask(id, { order: orderForMove(others, moved.order, to) });
}

app.addEventListener("pointerdown", (e) => {
  const grip = e.target.closest("[data-grip]");
  if (!grip || (e.pointerType === "mouse" && e.button !== 0)) return;
  e.preventDefault();
  const li = grip.closest("[data-drag]");
  const items = draggables(li);
  const from = items.indexOf(li);
  const scroller = $("#content");
  const middles = items.map((x) => x.offsetTop + x.offsetHeight / 2);
  const gap = items.length > 1 ? items[1].offsetTop - items[0].offsetTop - items[0].offsetHeight : 0;
  const height = li.offsetHeight + gap;
  const startY = e.clientY + scroller.scrollTop;
  let to = from;
  let clientY = e.clientY;
  try { grip.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
  state.dragging = true;
  li.classList.add("dragging");
  li.parentElement.classList.add("is-dragging");
  if (navigator.vibrate) navigator.vibrate(6);

  const place = () => {
    const dy = clientY + scroller.scrollTop - startY;
    li.style.transform = `translateY(${dy}px)`;
    const center = middles[from] + dy;
    to = middles.filter((m, k) => k !== from && m < center).length;
    items.forEach((x, k) => {
      if (k === from) return;
      const shift = k > from && k <= to ? -height : k < from && k >= to ? height : 0;
      x.style.transform = shift ? `translateY(${shift}px)` : "";
    });
  };
  const scrollTimer = setInterval(() => {
    const r = scroller.getBoundingClientRect();
    if (clientY < r.top + 60) scroller.scrollTop -= 10;
    else if (clientY > r.bottom - 60) scroller.scrollTop += 10;
    else return;
    place();
  }, 16);
  const move = (ev) => { clientY = ev.clientY; place(); };
  const end = (ev) => {
    clearInterval(scrollTimer);
    grip.removeEventListener("pointermove", move);
    grip.removeEventListener("pointerup", end);
    grip.removeEventListener("pointercancel", end);
    state.dragging = false;
    if (ev.type === "pointerup" && to !== from) moveItem(li, to);
    renderData();
  };
  grip.addEventListener("pointermove", move);
  grip.addEventListener("pointerup", end);
  grip.addEventListener("pointercancel", end);
});

app.addEventListener("keydown", (e) => {
  const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
  const grip = step && e.target.closest("[data-grip]");
  if (!grip) return;
  e.preventDefault();
  const li = grip.closest("[data-drag]");
  const items = draggables(li);
  const to = items.indexOf(li) + step;
  if (to < 0 || to >= items.length) return;
  moveItem(li, to);
  renderContent();
});

// iPhone Safari can still scroll the page while you drag unless touchmove is cancelled explicitly.
app.addEventListener("touchmove", (e) => { if (state.dragging && e.cancelable) e.preventDefault(); }, { passive: false });

/* ---------- Start ---------- */

const showOnline = () => document.documentElement.classList.toggle("is-offline", !navigator.onLine);
window.addEventListener("online", showOnline);
window.addEventListener("offline", showOnline);
showOnline();

if (configured) {
  onAuthStateChanged(auth, (user) => {
    state.user = user;
    if (user) {
      onRouteChange(null, state.route);
      startListeners();
    } else {
      stopListeners();
      state.lists = [];
      state.tasks = [];
      state.members = new Map();
      state.listsReady = state.tasksReady = false;
      state.fatal = null;
      askedName = false;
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
