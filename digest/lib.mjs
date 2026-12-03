// Pure helpers for the 9am due-date digest (no network, easy to test).

// Today's date and hour in New York, no matter where the server runs.
export function nyNow(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23"
    }).formatToParts(date).map((p) => [p.type, p.value])
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

// Send once a day, any time from 9:00 to 11:59am New York (covers a late-running job), never twice.
export function shouldSendNow(now, lastSentDay) {
  return now.hour >= 9 && now.hour < 12 && lastSentDay !== now.day;
}

const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// What one person should be told about tasks due today, or null if nothing.
// You hear about: tasks in shared lists and your own private lists, that are not finished,
// and that are either unassigned or assigned to you.
export function buildDigest({ lists, tasks, email, today }) {
  const visible = new Map();
  for (const l of lists) {
    if (!l.private || (l.createdBy && l.createdBy === email)) visible.set(l.id, l);
  }
  const due = tasks.filter((t) =>
    t.due === today && !t.done && visible.has(t.listId) && (!t.assignee || t.assignee === email)
  );
  if (!due.length) return null;
  due.sort((a, b) => (a.order || 0) - (b.order || 0));
  const shown = due.slice(0, 5).map((t) => `• ${clip(t.text || "", 60)} · ${clip(visible.get(t.listId).name || "", 24)}`);
  if (due.length > 5) shown.push(`+ ${due.length - 5} more`);
  return {
    count: due.length,
    title: due.length === 1 ? "📅 1 task due today" : `📅 ${due.length} tasks due today`,
    body: shown.join("\n"),
    url: "./#a=today",
    tag: "due-" + today
  };
}
