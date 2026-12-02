Update 37: auto draft, notifications, account page, usage page, draft order
           record, who is in the draft room, pause button, no-cut events

This replaces updates 25 through 36. It is everything that has changed since
what is live on the site right now, so upload this one and ignore the earlier
zips whether or not you got to them.


WHAT TO UPLOAD (GitHub web UI, same as always)

  public/app.js            replaces public/app.js
  public/styles.css        replaces public/styles.css
  public/sw.js             replaces public/sw.js
  lib/api.mjs              replaces lib/api.mjs
  lib/backup.mjs           replaces lib/backup.mjs
  lib/scoring.mjs          replaces lib/scoring.mjs
  lib/winprob.mjs          replaces lib/winprob.mjs
  lib/push.mjs             new file, goes in lib/
  package.json             replaces package.json
  package-lock.json        replaces package-lock.json
  test/autodraft.test.mjs  new file, goes in test/
  test/format.test.mjs     new file, goes in test/
  test/nocut.test.mjs      new file, goes in test/
  test/order.test.mjs      new file, goes in test/
  test/presence.test.mjs   new file, goes in test/
  test/push.test.mjs       new file, goes in test/
  test/usage.test.mjs      new file, goes in test/
  test/fixtures/           new folder with two files, goes in test/

package.json and package-lock.json both have to go up, and they have to go up
together. The server now uses a library called web-push to send notifications,
and Netlify installs it from those two files on the next build. If only one of
them changes the build fails.

Do not upload the keys file I sent you. It has a private key in it and the
repo is public.


THEN, IN NETLIFY (one time, or notifications stay switched off)

Project configuration > Environment variables > Add a variable. Add all three
from that keys file:

  VAPID_PUBLIC_KEY
  VAPID_PRIVATE_KEY
  VAPID_SUBJECT

Redeploy after adding them. Until they are there the app hides the notification
settings and everything else works normally, so there is no rush and nothing
breaks if you wait.


1. AUTO DRAFT

A switch at the top of My list in the Draft tab: "Draft for me automatically."
Off until a manager turns it on, and only visible once they are logged in.

The picking happens on the server, so a manager can turn it on, close their
phone and go play golf. When their turn comes up the app takes the top golfer
on their list who is still available.

  - Turning it on while you are already on the clock drafts for you right away.
  - If several managers in a row have it on, all of those picks land at once.
  - If someone else takes a golfer off your list first, it moves down the list.
  - Empty or used up list: it does nothing and leaves you on the clock.
  - The switch is greyed out until you have starred at least one golfer.
  - Admin undo of an automatic pick switches that manager off, so the undo
    sticks instead of the app re-taking the same golfer a second later.
  - Every automatic pick is recorded as automatic in the pick data.


2. NOTIFICATIONS

Five of them, all sent from the server so they reach a phone that is closed:

  Draft starting        opens the Draft tab
  You're on the clock   opens the Draft tab
  You're up next        opens the Draft tab, fires one pick ahead
  Cut line is set       opens the Cut tab, says how many of yours survived
  Final results         opens Standings, says who won and where you finished

Each manager chooses which ones they want. The choice follows the person across
tournaments the same way their PIN does, and so does the sign-up itself, so
nobody has to do this again next major. One person can sign up several devices.

Tapping a notification reuses an open window instead of piling up tabs. A
subscription the phone has thrown away is dropped automatically the next time
something is sent to it.

IPHONE: this only works once the app is on the home screen and opened from that
icon. In Safari it will not work at all. That is Apple's rule. The account page
has the steps, and it tells anyone on an iPhone who has not done it yet.


3. ACCOUNT PAGE

Under More, called Account. Three sections: who you are, your PIN, and
notifications, with the home screen instructions at the bottom.

Change PIN moved here off the Draft tab, which now has an Account button next
to your name instead. The notification switches stay hidden until the device
itself is signed up, so nothing on screen claims to be on when no alert could
actually arrive.


4. YOUR ADMIN CONTROLS

  - Send me a test, on your own account page.
  - Nudge, in the clock banner next to Undo. Re-sends the on the clock alert to
    whoever is holding things up, and tells you if they have no device.
  - A Notifications card on the admin page listing who is reachable, and naming
    the ones who are not so you know who still needs a text.


5. EVENTS WITH NO CUT

A checkbox on the admin page, "This event has a cut", ticked by default. Untick
it for a limited field event where everyone plays all four rounds. It is set
per tournament, so the majors are unaffected.

With it off:
  - The Cut tab disappears from the bottom bar and the top nav.
  - The Projected Cutline strip drops off Standings.
  - An old link or bookmark to the cut page lands on Standings rather than a
    dead screen.
  - Standings stops asking the server for a cut projection it will never show.
  - Your cut numbers (top 65 and ties) are kept, not wiped, so ticking it back
    on restores what you had.

The real reason this needed doing: win chance was simulating a cut after round
2 and giving the golfers it decided had missed it the 80 stroke penalty for
rounds 3 and 4. At an event with no cut that is fiction, and it hit trailing
managers hardest, because the cut is exactly what would otherwise end their
comeback. That is now switched off along with the tab.


6. HOW THE DRAFT ORDER WAS DECIDED

Two buttons on the admin page instead of one. The arrows now just move the
list on screen, and the note under it says "Moved but not saved yet" until you
press Save this order. Randomize order saves straight away.

Either way the app records how the order came about, and every manager sees it
on a line above the draft board on their Draft tab:

  Randomized by the app on Dec 1, 2:18 PM.
  Order set by hand on Dec 1, 2:18 PM.

Re-rolls are counted. Randomize a second time and you get a confirmation box
first, and the managers' line reads "Randomized 3 times in all." That is
deliberate: the message is only worth something if the order cannot be quietly
re-rolled until the admin likes his own slot. Tell me if you would rather the
count came out and it only ever showed the date.

Saving the same order again does not restamp it, and the order still locks as
soon as the first pick is made.

The shuffle now uses the operating system's random source instead of
Math.random. It costs nothing and removes the one technical objection anyone
could raise.


7. WHO IS IN THE DRAFT ROOM

A small green dot next to a manager's name at the top of the draft board when
they have the app open, and a count above the board reading "4 of 8 here".

It rides on the poll the Draft tab already makes every couple of seconds, so it
costs no extra requests and no extra credits. One person's timestamp is only
rewritten every 20 seconds at most, however often they poll.

Someone counts as here if the app has checked in within the last 50 seconds.
Polling pauses when a phone locks or the app goes to the background, so the dot
goes out when someone actually puts their phone down, which is the useful
reading of it. The dots only appear before and during a draft.


8. PAUSE FROM THE DRAFT TAB

Pause now sits in the clock banner next to Nudge and Undo, so you can stop the
draft from the page you are already on instead of going to the admin page. When
it is paused the banner turns into Start again.

The wording changed too. Pausing used to put everyone back on "Draft hasn't
started. The admin will open the draft when everyone is ready", which with
forty picks on the board reads like the app lost the draft. It now says "Draft
paused", tells them how many picks are safe, and the status pill says Paused
instead of Setting up. A draft that genuinely has not begun still reads the old
way, and gets a Start draft button for you.

Starting a paused draft again no longer tells everyone "the draft is starting"
a second time. Only whoever is on the clock, and whoever is up next, hear
anything.


9. USAGE PAGE

A Usage button on the admin home page. It answers the question you are actually
asking the week before a draft: who is going to be a problem on the night.

The top is a chase list, and it only flags things that would genuinely stop
someone drafting: no PIN, locked out, never opened the app. Notifications get a
count instead of a warning, since they are a nice to have rather than a
blocker: "3 of 8 can be reached by notification."

The table shows, for each manager:
  - Last here, and how many visits. A visit is a stretch of use with at least
    half an hour since the last one, so twenty refreshes is not twenty visits.
  - PIN: set or not, locked out, and how many wrong tries so far.
  - Notifications: how many devices, and which alerts they have switched off.
  - Draft list: how many golfers starred, and whether auto draft is on. This is
    the one that tells you who is actually prepared.
  - Picks made.

Rows with a real problem get a red bar. There is also a collapsed "Other
people" section for anyone who has used the app but is not in the current
tournament, so a name does not vanish when the roster changes next year.

Cost: it rides on the page load the app already makes, so no extra requests,
and one person's record is rewritten at most once a minute however much they
click.

What it stores: a name, when they were last here, a visit count, and when they
first showed up. Nothing about what they looked at. Admin only.

It starts counting the day you deploy it, so expect it to say "never" for
everybody at first and fill in as people open the app.


10. ROTATE YOUR PHONE

Phones hide the round by round columns on Standings for room, and there was
nothing telling anyone those columns exist. A hint now sits above the team
cards: a tilted phone with a curved arrow on each side, and "Rotate your phone
for round scores".

It behaves itself:
  - Only on a phone, and only while the phone is upright. Turning the phone
    makes it disappear, which is the proof that it worked.
  - The phone in the icon travels the path the two arrows describe, three times,
    then stops rather than wiggling forever.
  - There is an x to dismiss it, and turning the phone also counts as having
    learned it, so it never comes back either way.
  - It stays still for anyone who has asked their phone to reduce motion.


11. "A NEW VERSION IS READY"

Until now nothing told anyone to reload after you uploaded a new version. The
app always asks the network for its code first, so anyone who fully closes it
and opens it again gets the new version. The gap was a page left open, which on
a home screen app can sit there for days running old code.

A small card now slides up from the bottom: "A new version is ready", a Reload
button, and an x for not now. On a phone it sits above the tab bar, so it never
covers the navigation, and it never blocks the page. Someone on the clock can
ignore it and keep drafting.

Underneath, the new version downloads quietly and then waits. It does not take
over on its own. That matters during a draft: nobody gets the app swapped out
from under them between tapping a golfer and confirming. It swaps only when
they tap Reload, and the page comes back where they were.

The app looks for a new version every fifteen minutes while it is open, and
again whenever someone switches back to it, so a phone left on a counter finds
out within a few minutes of your deploy.

Two things worth knowing:
  - The very first deploy after this one will not show the bar, because the
    copy already on people's phones does not have this code yet. From the deploy
    after that onwards it works.
  - It keys off a version marker in public/sw.js, which I bump on every release.
    Nothing changes in your upload routine, it is just why that file is in
    almost every zip.


12. FORMAT, ON THE MANAGE PAGE

The scoring settings were on the manage page already, but buried unlabelled at
the bottom of the Details card, and Rounds drafted was missing entirely. They
now have their own Format card with the same layout as the create page:

  Rounds drafted, Golfers who play, Scores that count, Missed round score,
  Course par, Cut: top and ties, This event has a cut

All of it can be changed at any time, including after the draft is over. The
standings are worked out from the picks every time anybody loads the page, so
correcting best 6 of 8 to best 5 of 8 on Sunday morning just works, and the
picks are untouched.

The one limit is Rounds drafted, which cannot shrink below the deepest round
already drafted, because those picks would have nowhere to sit. The card tells
you what that number is. It can grow freely, so a draft that was set up too
short can be extended and reopened.

Impossible combinations are still tidied up on save: more golfers playing than
rounds drafted, or more counting scores than golfers playing, are pulled back
to what fits.


13. A THIRD THEME, AND A NEW TAB BAR

MIDNIGHT. A dark theme built on iOS conventions: true black, surfaces instead
of outlined boxes, separators that start where the text starts, the system type
ramp, capsule buttons, and proper segmented controls. Green brightens to its
dark-mode variant so it stays legible, and orange is reserved for one job, on
the clock. A passive banner gets a deep green tint rather than a bright fill,
because a saturated green card on a black screen is a flashlight.

The Appearance row in the More menu is now a three-way picker, Golf, Arena and
Midnight, and it drops to its own line on a narrow phone. The theme button on
a wide screen steps through all three. On an iPhone home screen the status bar
colour follows the theme.

THE TAB BAR, on all three themes, is now a floating capsule with a raised pill
on the selected tab. The shape is shared but each theme supplies its own
colour, so Golf gets a deep green bar that matches its header, Arena purple,
Midnight grey glass. Targets are 46px, clearing Apple's 44 point minimum, and
the page reserves room underneath so the last card no longer slides under it.


14. LOADING PLACEHOLDERS

Tapping a tab now lights up that tab straight away and shows grey placeholder
bars in the shape of the page that is coming. Before this the old page sat
there until the new data arrived.

They only appear if the data takes longer than about a fifth of a second, so a
quick hop between tabs does not flash grey at you. The tournament name stays on
screen rather than being replaced by a grey bar.


15. SMALL FIXES

  - The draft page no longer throws a console error if its background refresh
    lands after you have already navigated away.
  - Tapping More during a slow page load no longer errors out.
  - Service worker cache version bumped to v3, so phones with the app on the
    home screen pick up this release cleanly.
  - npm test now runs the whole suite instead of two files.
  - The Cut tab no longer reappears on Past Winners and Admin for a tournament
    with no cut. Those pages only had the summary from your tournament list,
    which said nothing about the cut, so they assumed every tournament had one.
    The list now carries it, and one piece of code decides the tab everywhere.
  - The tick boxes on the admin page are bigger and coloured, so on the dark
    theme you can tell a ticked one from an empty one at a glance.
  - Snapshot IDs were built from a timestamp, so two backups taken in the same
    millisecond shared an ID and one quietly overwrote the other. Impossible in
    real use, but it made a test flaky, which is how it turned up.
  - The colour key on Standings moved below the team cards instead of sitting
    between them and the table. It explains the team cards, so it reads better
    under them. On a wide screen it now sits in the same grid as the cards, so
    it lines up with them and tucks into the gap beside the last one rather
    than stretching across the page on its own.


TESTS

  node --test test/*.test.mjs      94 passing

The notification tests run the real send path against a stand-in push service,
which is what the self-signed certificate in test/fixtures is for. It is only
used by the tests and never ships to anyone.

What I could not test from here is the last hop to Apple's own servers. First
real check should be you adding the app to your home screen, opening it from
that icon, and hitting Send me a test.
