UPDATE 7: 9am push notifications for tasks due today
=====================================================

How it works: a small job on GitHub (free) wakes up each morning, looks at your lists, and
sends a push notification to each phone that turned notifications on. You get a heads-up
for tasks due TODAY that are either unassigned or assigned to you. Private lists only
notify the person who owns them.

PART A. Upload the files to GitHub (repo: our-lists)
  1. Extract this zip. Open the "update-7" folder.
  2. In your GitHub repo click Add file > Upload files.
  3. Drag in these items from inside update-7 (all at the top level of the repo):
       index.html, app.js, logic.js, style.css, sw.js, push-config.js
       the folder named digest
       the folder named .github
     Do NOT upload firebase-config.js. Click Commit changes.
  If the .github folder doesn't upload (some computers hide it), do this instead:
     Add file > Create new file. In the name box type exactly:
        .github/workflows/due-digest.yml
     Open workflow-copy-and-paste.txt, copy everything, paste it in the big box, Commit.

PART B. Let the app save phones in Firebase (1 minute)
  Firebase console > Firestore Database > Rules. After the "members" block, add:

      match /devices/{id} {
        allow read, write: if allowed();
      }

  Click Publish.

PART C. Get a key so GitHub can read your lists (2 minutes)
  1. Firebase console > the gear icon next to "Project Overview" > Project settings.
  2. Click the "Service accounts" tab > "Generate new private key" > Generate key.
     A small .json file downloads. Keep it private. Never upload it to GitHub's files.
  3. Open that .json file with Notepad and keep it handy for Part D.

PART D. Save two secrets in GitHub (2 minutes)
  Repo > Settings > Secrets and variables > Actions > New repository secret.
  Make two secrets (the name must match exactly):
     Name: FIREBASE_SERVICE_ACCOUNT
     Secret: the ENTIRE contents of the .json file (Ctrl+A, Ctrl+C in Notepad, paste)

     Name: VAPID_PRIVATE_KEY
     Secret: the private key Claude gave you in the chat message

PART E. Turn on the schedule
  Repo > Actions tab. If you see a green button saying "I understand my workflows, go ahead
  and enable them", click it.

PART F. Turn notifications on, on each phone
  1. Fully close and reopen the app (so it updates).
  2. iPhone: open Our Lists from its HOME SCREEN ICON (not Safari). Needs iOS 16.4 or newer.
  3. Tap your initial (top right) > "Turn on due-date notifications" > Allow.
  4. Tap your initial again > "Send a test notification to this phone" to check it works.

PART G. Test the real thing
  Repo > Actions > "Due date notifications" > Run workflow > leave mode as "test" > Run.
  After about a minute, every phone with notifications on gets "Test from GitHub".
  To see an actual digest right now: run it again with mode "force".

GOOD TO KNOW
  - Normal runs send once a day, at 9am New York time or shortly after if GitHub is busy.
  - GitHub pauses scheduled jobs if the repo has had no changes for 60 days. It emails you a
    warning; click Enable on the Actions tab (or upload any small change) to restart.
  - Tasks only have a date, not a time, so everything due that day arrives together at 9am.
  - To stop: turn notifications off in the same account menu on each phone.
