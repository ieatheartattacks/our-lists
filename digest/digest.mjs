// Runs on GitHub (see .github/workflows/due-digest.yml). Reads the lists, tasks and phones
// that turned notifications on, then sends each person their "due today" heads-up.
import admin from "firebase-admin";
import webpush from "web-push";
import { nyNow, shouldSendNow, buildDigest } from "./lib.mjs";

const mode = (process.env.MODE || "auto").trim().toLowerCase(); // auto | force | test

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();
webpush.setVapidDetails(process.env.VAPID_SUBJECT, process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);

async function send(device, payload) {
  try {
    await webpush.sendNotification(device.data.subscription, JSON.stringify(payload), { TTL: 6 * 3600, urgency: "normal" });
    return true;
  } catch (err) {
    if (err.statusCode === 404 || err.statusCode === 410) {
      console.log(`  removing a dead device (${device.data.platform || "unknown"})`);
      await db.collection("devices").doc(device.id).delete();
    } else {
      console.warn(`  could not send to a ${device.data.platform || "unknown"} device: ${err.statusCode || ""} ${err.body || err.message}`);
    }
    return false;
  }
}

const devices = (await db.collection("devices").get()).docs.map((d) => ({ id: d.id, data: d.data() }));
console.log(`${devices.length} device(s) have notifications on.`);
if (!devices.length) process.exit(0);

if (mode === "test") {
  let ok = 0;
  for (const d of devices) if (await send(d, { title: "Our Lists", body: "Test from GitHub. Due-date alerts are working.", tag: "test", url: "./" })) ok++;
  console.log(`Test sent to ${ok} of ${devices.length}.`);
  process.exit(0);
}

const now = nyNow();
const metaRef = db.collection("meta").doc("digest");
const last = ((await metaRef.get()).data() || {}).day;
if (mode !== "force" && !shouldSendNow(now, last)) {
  console.log(`Not sending: it's ${now.hour}:xx in New York and the last digest was ${last || "never"} (today is ${now.day}).`);
  process.exit(0);
}

const lists = (await db.collection("lists").get()).docs.map((d) => ({ id: d.id, ...d.data() }));
const tasks = (await db.collection("tasks").where("due", "==", now.day).get()).docs.map((d) => ({ id: d.id, ...d.data() }));

const byEmail = new Map();
for (const d of devices) byEmail.set(d.data.email, [...(byEmail.get(d.data.email) || []), d]);

let sent = 0;
for (const [email, theirs] of byEmail) {
  const digest = buildDigest({ lists, tasks, email, today: now.day });
  if (!digest) { console.log(`${email}: nothing due today.`); continue; }
  console.log(`${email}: ${digest.count} due today, sending to ${theirs.length} device(s).`);
  for (const d of theirs) if (await send(d, digest)) sent++;
}
if (mode === "auto") await metaRef.set({ day: now.day, at: Date.now() });
console.log(`Done. ${sent} notification(s) sent.`);
