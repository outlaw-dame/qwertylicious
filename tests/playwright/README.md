# Playwright tests

Browser tests for qwertylicious's styles and scripts. Each spec runs four times: in Chromium and in WebKit (Safari's engine), each in light and dark mode.

## Running them

The conversation view (`/@me/conversations`) is drawn the same way, from `render/conversations.go`, with `conversations.mjs` playing the builder and its steps.  The event and Timeline entry modals and `/quotes` draw `qwerty-event/responses.html` and `qwerty-timeline-entry/responses.html` through their real `qwerty-replies` partials, using `render/main.go`, which stands in for Emissary's builder only. The server builds the helper with `go build` once when it starts, before it answers `/healthz`, so the first page is never slow. The server needs Go (1.22 or newer) on the PATH.

```sh
cd tests/playwright
npm install
npx playwright test               # every spec, every browser
npx playwright test --ui          # pick and watch tests in Playwright's UI
npx playwright test --project=webkit-dark
npx playwright show-report        # the HTML report of the last run
```

`@playwright/test` is pinned to 1.63.0, the version whose browsers are already installed. To move to a newer version, change it in `package.json`, then run `npx playwright install chromium webkit`.

## What the server serves

`playwright.config.mjs` starts `server.mjs` on port 8777. It reads its files from source on every request:

| Path | Source |
| --- | --- |
| `/css` | Emissary's `theme-global` and `theme-default` stylesheets, then `qwerty-theme/stylesheet`, `qwerty-outbox/stylesheet`, and `qwerty-conversations/stylesheet`, in the order a real page loads them |
| `/js/htmx.js`, `/js/hyperscript.js` | Emissary's htmx 1.9.12 and hyperscript 0.9.93 |
| `/js/global.js`, `/hs/global.hs` | Emissary's `theme-global` JavaScript and hyperscript bundles, including the `Modal`, `Share`, and `Clipboard` behaviors |
| `/.themes/qwerty-theme/streams` | `qwerty-theme/streams`, which the Notifications badge loads |
| `/streams?id=` | The Notifications badge from `qwerty-theme/navigation-desktop.html`, with a cookie naming the test's own stream |
| `/@me/streams/notifications`, `/@me/sse/notifications`, `/@me/notifications/badge` | The durable notification stream as Emissary serves it (catch-up, SSE, 410 behind retention), the older SSE route, and the badge, which counts its refreshes |
| `/access?id=`, `/access/article` | A locked Article's subscribe box from `qwerty-article/view-subscribe.html`, beside a stand-in for `view.html`'s `refreshPage` listener that counts each redraw |
| `/@guest/streams/access` | The access stream, served like the notification stream and sharing the test's state, or a bare 401 for a visitor without a guest Identity |
| `/streams/append`, `/streams/config`, `/streams/stats` | The streams spec's controls: append entries, set retention, SSE lifetime, an Emissary without the stream, or a 401 (`deny`), and read what the server saw |
| `/.themes/qwerty-theme/carousel`, `/.themes/qwerty-theme/podcast` | `qwerty-theme/carousel` and `qwerty-theme/podcast`, at the paths the photo figure, the Timeline entry's bar, the episode player, and the Podcast tab's list load them from |
| `/.themes/global/resources/sortable-1.15.7/Sortable.min.js` | Emissary's Sortable, at the path `sortContainer` and the `upload-multiple` script load it from, never cached so that every load is a request |
| `/episode` | A page with the first of three episodes open in its modal |
| `/entry` | A page with the first of three Timeline entries open in its modal |
| `/quotes?viewer=&id=` | A post's response bar, as its author or as a visitor (`viewer=author`), with three quotes: one public, one not public, and one whose post did not load. `/{id}/responses?tab=` redraws a tab, `/{id}/interactions` answers with `as-modal`'s headers, and `/{id}/detach-quote` revokes one quote for the author and answers 303 to the Quotes tab |
| `/calendar` | A page with one button that opens a Calendar event's modal |
| `/{id}/modal` | An episode's, an entry's, the event's, or a photo post's modal, with the headers Emissary's `as-modal` sends |
| `/podcast-list` | One row of a podcast's episode list |
| `/gallery/{collectionId}` | A Photo Gallery's tab for its owner: the Add Photos button, and the posts the spec has made in that collection |
| `/{collectionId}/add` | Add Photos in a modal; its POST stores any file posted with it and adopts the staged photos its `photos.order` values name, in that order, keeping the first 16 and leaving the rest staged, as the `create` action's `include` does. With `?action=photos` it is the `photos` action run on the unsaved post, as Emissary's `add-stream` runs it: a GET draws a create form's zone, a POST stores the one posted file under the user and draws its tile alone, and `?attachmentId=` deletes one staged file and answers nothing |
| `/@me/attachments/{id}` | A staged file's preview |
| `/staged` | The files staged under the user and not yet adopted, for the photo spec |
| `/{id}/edit` | Edit Photo in a modal; its POST answers a 303 to the modal, as the edit action does |
| `/{id}/photos` | The post's `photos` action, answered as Emissary's `edit-attachments` step does: GET draws the row of tiles, and a POST deletes one file (`?attachmentId=`) or stores the posted files and applies the posted order, then draws the row again |
| `/{id}/tag-options`, `/{collectionId}/add?action=tag-options` | The post's `tag-options` action, drawn from `qwerty-item-base/tag-options.html`: the gallery's hashtags as checkboxes, the post's own checked, and the hidden `data.tags` input; through the gallery's add, nothing is checked. A POST to `/{id}/edit` or `/{collectionId}/add` keeps the `data.tags` it carries |
| `/lists` | A gallery's hashtag list from JSON, for the picker spec; a gallery with none set lists `travel` and `food` |
| `/list` | The `list` widget's fixture inside a form; its POST answers with every value it received, by name, in the order posted |
| `/tabs` | A two-tab form, General and Hashtags, as `layout-tabs` draws one |
| `/recommends` | A publication's Recommends list in Settings, from `fixtures/recommends.html`: two rows and one that opted out |
| `/@me/recommends-sort`, `-update`, `-delete` | The list's changes: each keeps what it posted, by name and in order, under the test's `recommends` cookie, and answers with nothing to swap |
| `/recommends/posts` | What the test's list posted since it last asked, then forgets it |
| `/@publication` | A publication's page with `outbox.html`'s after-subscribe opener, read from the template |
| `/@publication/recommends?after=subscribe` | The after-subscribe sheet, from `fixtures/recommends-modal.html`, with the headers `as-modal` sends |
| `/@publication/follow` | Two follow buttons, one for this profile and one for another, beside `outbox.html`'s CamperJS follow listener, read from the template |
| `/@publication/recommends?after=follow` | The list after a Fediverse follow, from `fixtures/recommends-follow-modal.html` |
| `/seed`, `/posts/{id}` | A post stored from JSON, and a post's files in rank order, for the photo spec |
| `/editorjs` | `qwerty-article/edit-content-editorjs.html` for a new Article, read from the template itself |
| `/editorjs-emissary` | Emissary's `stream-article-editorjs/editor.html`, the same way |
| `/@author` | A profile with its Articles tab open in Custom order, as the author sees it: two Articles, each with its drag handle |
| `/articles/list` | That tab, as a tab click swaps it into `#profile-tabs` |
| `/an-article` | The Article's page, as a fragment |
| `/articles/sort` | Posting a new order, answered as Emissary's `sort` step does, with `HX-Reswap: none` |
| `/@photographer` | A profile with a Photo Gallery tab open below a 300px header, its pill row tagged `travel` and `food`, and photos taller than the window |
| `/gallery/list` | That tab, as a pill swaps it into `#profile-tabs`, with `?tag=` selecting a pill |
| `/@columnist` | A profile with two collections below a 300px header, Essays and Scrapbook, inside the profile frame. Essays is open: an Articles tab whose pill row is tagged `travel` and `food`, with three cards, few enough that the tab ends above the bottom of the window. `?tag=` selects a pill, and `?tab=scrapbook` opens Scrapbook instead |
| `/essays/list` | That tab, as a pill or the Essays tab swaps it into `#profile-tabs` |
| `/scrapbook/list` | The Scrapbook tab: no pills, and content taller than the window |
| `/@cartographer` | A profile with a Map tab open below a 300px header: three places in California, tagged `travel` and `food`, with no saved view. `?tag=` selects a pill |
| `/map/list` | That tab, as a pill swaps it into `#profile-tabs` |
| `/.themes/global/resources/leaflet-1.9.4/…` | Emissary's Leaflet stylesheet, script, and marker images |
| `/.themes/qwerty-theme/maps` | `qwerty-theme/maps` |
| `/tiles/…` | One gray square for every map tile |
| `/handle` | A profile's handle, which copies the full `@author@example.social` |
| `/notes-poll` | One Note in the Notes tab, its poll placeholder taken from `qwerty-collection/notes-list.html`; the row's button opens `/{id}/modal`, which counts its opens. `?modal=1` also draws the same poll in an open modal, so the page holds two copies of it |
| `/{id}/poll` | The Note's poll action: a GET answers `fixtures/poll-ballot.html`, a POST records the posted `choice` values and answers `fixtures/poll-results.html`, as Emissary's `vote-poll` and `view-html` do |
| `/notes-poll/stats` | The votes the poll action received and the modal's opens, for the test's own `poll` cookie |
| `/@me/conversations` | The conversation view, with `?thread=` naming one of four threads (`c_bob`, `g_trip`, `c_poll`, `c_evil`). Drawn by the real `qwerty-conversations` views through `render/conversations.go`, from the threads `conversations.mjs` holds for the test's own `conv` cookie |
| `/@me/conversations/{send,edit,vote,read}` | The four steps, POST only, as Emissary's steps answer: each changes the test's threads, then answers the fragment the real action draws (`conversations-sent`, `conversations-one`), or a refusal in `#htmx-response-message` |
| `/@me/conversations/{refresh,list}` | The live refresh's two GET actions, drawing the real `conversations-live` and `conversations-list` views; `ThreadChange` is played by `render/conversations.go` |
| `/conversations/log`, `/conversations/clock` | What the steps received (sends, edits, votes, reads, and each refresh with its query and status), and a POST that sets the time new messages are stamped with |
| `/conversations/inbound`, `/conversations/outage` | A POST that adds a message from Bob to a thread, and one that makes `refresh` answer 500 until it is turned off |

The photo routes keep their posts in memory, under the collection id the spec makes up, so tests running at once never share a post.

It finds Emissary at `../emissary` beside this repo. Set `EMISSARY_DIR` to use another checkout. The two editor pages load EditorJS from jsdelivr, as the real editors do, so `editorjs.spec.mjs` needs network access.

## The fixtures copy rendered markup

The server can't run Go templates, so `fixtures/` holds the markup the templates render. **When a template's markup changes, update its fixture**, or the tests keep checking the old markup.

The pieces a test is about come from the template files themselves:

- the skip buttons, from `qwerty-episode/episode-arrow-back.html` and `episode-arrow-next.html`;
- the episode title's `<h2>` tag, from `qwerty-episode/modal.html`;
- the entry title's `<h1>` tag, from `qwerty-timeline-entry/modal.html`;
- the event title's `<h1>` tag, from `qwerty-event/modal.html`;
- the Share button, from `qwerty-event/responses.html` and `qwerty-timeline-entry/responses.html`;
- the date cell, from `qwerty-collection/items-podcast.html`;
- the tab link, from `qwerty-common/profile-tabs.html`;
- the profile frame around `#profile-tabs`, with the script that keeps `<main>`'s scroll across a swap, from `qwerty-outbox/outbox.html`;
- the tag pill row and its All and tag pills, from `qwerty-collection/tag-pills.html`;
- a Map tab from its map onward, including its scripts, from `qwerty-collection/items-map.html`, where an action the server does not fill in stops the server;
- the profile's handle and its copy button, from `qwerty-outbox/profile-header.html`;
- the sortable branch up to its cards, from `qwerty-common/layout.html`;
- the Article card's link and drag handle, and an essay's whole card, from `qwerty-common/layout-column.html`;
- the `htmx-config` meta in every page's `<head>`, from `qwerty-theme/page.html`, so the specs run htmx with the theme's settings;
- a photo's pencil and X, from `qwerty-photo/modal.html` and `edit-pencil.html`.

`fixtures/list.html` holds benpate/form's `list` widget as it draws three lists in a `layout-vertical`: one of at most 4 values, an empty one, and one of at least 2. Render it again from the form library whenever the widget's markup changes. `fixtures/tabs.html` holds a `layout-tabs` form drawn the same way, with a text field on General and a `list` on Hashtags.

`fixtures/photo-create.html` and `fixtures/photo-edit.html` copy Add Photos and Edit Photo as Emissary's `edit` step renders them from `qwerty-photo/template.hjson`, with their two `html-remote` elements' own markup, empty shells that load the photo zone and the hashtag picker from `server.mjs`; `fixtures/photo-modal.html` holds the modal around the carousel, which `server.mjs` draws from the post's files as `qwerty-photo/photo-figure.html` does.

## Waiting for a modal, a request, or an animation

A test that reads the page waits for the state it checks, never for a length of time. Under load, WebKit starts a 200ms fade late, and a request can come back sooner than the next line of the test runs. Three tests passed alone and failed under a full parallel run until 2026-12-01: 8 of 414 runs of the WebKit projects at 16 workers, and 0 after the fixes.

- **A modal is read once it rests.** `modalSettled` in `helpers.mjs` waits for `#modal.ready`, then for every finite transition and animation inside `#modal` to finish. A fixed `waitForTimeout(400)` read the backdrop at 56% of its fade.
- **A per-frame sampler stops when the test says so.** A sampler with a deadline of its own ran out before a slow modal arrived, and left nothing to check.
- **A state that exists only while a request is in flight is checked with the request held.** `page.route` holds it until the checks have run. Otherwise the answer can redraw the page first. The photo editor's sort cleared its "d.png, 1 of 4" announcement and released its X buttons before the test read either.

## Checking that a test catches its bug

Set `QWERTY_DIR` to a copy of this repo with the fix undone, and the test should fail:

```sh
EMISSARY_DIR=../../../emissary QWERTY_DIR=/path/to/broken-copy CI=1 npx playwright test
```

`CI=1` starts a fresh server instead of reusing one already running from the real repo.

## The specs

`conversations.spec.mjs` checks the conversation view (`qwerty-conversations`):

- **The thread's look.** Your messages sit on the right in the accent color and everyone else's on the left in gray, and both bubbles' text has 4.5:1 contrast in light and dark. A bubble in a run has a tail and a picture only on its last, a new day starts a run and a day heading, and a group names the sender above a run.
- **Edited and spoilers.** An edited message says Edited with the time as its title. A content warning hides the text behind a disclosure that opens from the keyboard.
- **The thread on load.** It is scrolled to its newest message, its list is a `role="log"`, and each bubble tells a screen reader who wrote it.
- **The list and the layout.** Newest first, with a plain snippet and an unread dot, and a thread is marked read once when it opens. A thread that is not there answers like one that is not yours. Two panes on a wide screen, one at a time with a way back on a phone, 44px controls, and no fade under `prefers-reduced-motion`.
- **Polls.** A ballot (radios, or checkboxes when a poll takes several) where the viewer can vote and results where they cannot, a closed poll labelled Closed, the author's totals, a vote that swaps only its own bubble, and a refused vote shown in the alert. A poll message has no editor.
- **Edit.** Edit is on the User's own text messages in a conversation and in a group, and on no one else's. It opens with the text and the focus in it, a save swaps the bubble and marks it Edited, a refusal shows in the alert and leaves the message, and the keyboard and Cancel work.
- **Reply.** A send appends the message, clears the box, scrolls to it, and takes the tail from the message before it without redrawing that message (a MutationObserver sees one added node and none removed, an open edit on it survives, and focus returns to Edit after a save). The box is read-only while the send is on its way. Ctrl+Enter sends and Enter alone does not, a refusal keeps what was typed, and a new day gets its heading.
- **Live refresh.** On a clock the test moves: a new message arrives without a reload and takes the tail, nothing is asked while the tab is hidden and a check runs as soon as it is shown, each failed check doubles the wait up to five minutes and one answer resets it, a half-typed reply keeps its text and focus, an open edit is not drawn over, a reader who scrolled up stays put, a send and a refresh that cross draw the message once and leave one day heading, a redirect to sign-in draws nothing and stops polling, a page whose last message is gone gets the whole log again, a thread that is not yours answers nothing, and the list is redrawn unless a row has focus. Each guard in the script fails one of these when it is taken out.
- **The phone layout.** With the theme's real menu button on the page, the view starts at the top and is the screen's height, and each header is at least as tall as the button and keeps its title clear of it, at several values of `--rhythm`. The view is the window's height without `dvh`, and follows a stand-in `visualViewport` when the keyboard shrinks it (the real iOS keyboard is only checked in WebKit by hand).
- **Hostile content.** A name, a content warning, a poll choice, and a message made of `<script>` and `<img onerror>` stay text, and nothing runs. Without the template's escaping, or with a name printed raw, it fails.

`access.spec.mjs` checks the following:

- **A purchase.** Each change on the access stream redraws a locked Article once.
- **No replays.** A page drawn after a change does not redraw for it, every page starts from `now`, and nothing is saved for the access stream. Without `data-qwerty-stream-resume="false"`, the page resumed from a saved offset.
- **Reconnects.** After the server closes a live connection, the page reconnects from its last offset, never from `now`, so a change between connections still arrives.
- **A refusal.** A 401 is asked once and never retried. Without the stop, the client retried with backoff indefinitely.

`podcast.spec.mjs` checks the following:

- **Hover colors.** The skip and play buttons darken on hover in light mode and lighten in dark mode.
- **Disabled skip buttons.** A disabled one keeps its light circle on hover.
- **The title's size.** An arriving episode's title keeps one size on every frame. Without `id="modal-title"`, it went from 24px to 32px.
- **The fade.** Moving between episodes uses a CSS fade, not a view transition, and the underlay keeps its blur on every frame.
- **Saving.** Submitting the edit form brings the view back into the modal, which stays open.
- **The X.** The X beside the pencil closes the modal.
- **The backdrop.** It is a black veil: 60% in light mode, 70% in dark mode.
- **The hovered row.** A list row is one color from end to end, and no cell is translucent.

`timeline.spec.mjs` checks the following:

- **The layout between entries.** While the next entry arrives, its title keeps one size and one position, and the body below it stays put. Without `id="modal-title"`, the title went from 40px to 32px and the body moved up 8px.
- **The previous and next entries.** Their bar starts at the modal's top edge, ends before the pencil and X, and keeps its place while a long entry scrolls under it.

`event.spec.mjs` checks the following:

- **The title's size.** The event's title keeps one size on every frame while its modal opens. Without `id="modal-title"`, it went from 40px to 32px.
- **One font size in the responses bar.** The Reply, Like, Boost, and Share buttons match the Replies, Likes, and Boosts tabs. The bar's markup is copied into `fixtures/event-modal.html`, so this checks qwerty-theme's stylesheet, not the template. Without the rule in `03-app.css`, the buttons were 12.8px and the tabs 14.4px.

`photo.spec.mjs` drives a photo post's photo zone, with Emissary's script and styles served from source, and checks the following:

- **Add Photos.** Three files dropped on the form one at a time are each staged at once, as tiles before the plus with the single-select input left empty; the X on a staged tile removes it with no confirm, and the server forgets it; Home on a focused tile moves it to the front with no request; the Save posts the two staged IDs in tile order, the modal closes, the gallery shows the new post with its several-photos mark, the post holds the two in that order and nothing stays staged, and its modal is a carousel of the two.
- **A post with no photo is refused.** The Save answers the step's inline message, and the form stays open.
- **No file during the Save.** While Add Photos' Save is held in flight, the plus is disabled and a drop is refused in the status line; once the Save is refused, the plus returns, the message clears, and a drop uploads again.
- **Edit Photo.** The row loads the saved photos; a drop uploads at once, after them, with the plus still after the row; Home on a focused tile moves it to the front and saves the order; the X deletes a saved photo after its confirm; and Save returns to the modal, whose carousel shows the photos in the new order.
- **The last photo cannot be deleted.** Its X is disabled, and says to add another file first.

`list.spec.mjs` drives the `list` form widget, with Emissary's `ListWidget` behavior and styles served from source (emissary-specs `projects/LIST-WIDGET.md` §1.3), and checks the following:

- **The rows.** An empty list draws one blank row, and the add button carries the list's `add-label`.
- **Enter and the add button.** Enter adds a row below and moves to it without submitting the form; the add button adds one at the bottom, and goes at the maximum, where Enter adds nothing and says why.
- **Backspace.** In an empty row it removes the row and moves to the end of the row above; in a row with text it deletes a letter.
- **Moving.** Alt with Up, Down, Home, or End moves the row, keeps the selection, and announces the new place; a drag from the grip moves it too.
- **The X.** It removes its row, and clears the only row instead.
- **Repeats.** A row that repeats an earlier one, ignoring case and outer spaces, is marked while it is typed and unmarked when it changes.
- **The minimum.** The Xs are disabled at the list's minimum, and a Save with fewer values is stopped by the browser until another is typed.
- **The Save.** It posts every row of every list in its order.
- **The row's ring.** A focused row is ringed whole, grip and X included, and its cell is not ringed on its own.
- **The X's look.** It is a round button in the theme's button colors, at rest and under the mouse.

`tabs.spec.mjs` drives the form library's tabs, with Emissary's `TabContainer` behavior served from source (emissary-specs `projects/LIST-WIDGET.md` §1.6), and checks the following:

- **The tab on load.** The first tab is selected and the focus stays where it was.
- **A click.** It shows the tab's panel and moves the focus to the panel's first control.
- **Enter.** On a focused tab, it selects the tab and moves the focus into its panel.

`share.spec.mjs` checks Emissary's `Share` behavior on the Share button in the event and entry modals:

- **No share menu.** Where the browser has no `navigator.share`, the button stays hidden.
- **Sharing.** Where it has one, the button shows, both in a modal htmx swaps in and on a page that arrives whole, and a click passes the share menu the button's `data-share-url`. Like the real menu, the stand-in refuses a call that is not made on `navigator`.
- **The title and text.** The menu gets them only when the button carries them. Without that check, the menu was handed `title: null` and `text: null`, which a browser turns into the word "null".
- **Closing the menu.** An `AbortError` logs nothing. Without the behavior's `catch`, every closed menu logged an error.
- **A failed share.** Any other rejection is logged to the console.

`clipboard.spec.mjs` checks Emissary's `Clipboard` behavior on the profile's handle:

- **Copying.** A click copies the full handle, swaps the handle for "Copied", and brings the handle back after 1.5 seconds.
- **A refused copy.** It shows no "Copied", and the refusal is logged.
- **Plain http.** With no clipboard API, the behavior copies from a hidden, read-only textarea and then removes it. When that copy fails, it shows no "Copied" and logs the failure.

`tags.spec.mjs` checks a tagged gallery's pill row:

- **The labels.** Each pill shows its bare tag, with no `#`.
- **Scrolling.** A tag pill, and All after it, scroll the pill row to the top of the window as the tab redraws. With `show:none` in their `hx-swap`, the row stayed where it was.

`map.spec.mjs` checks a Map tab's pills:

- **The map stays.** A pill keeps the same canvas and live map, and redraws only the markers. Before `hx-preserve`, every pill drew a new map.
- **The view.** A tag fits the map to its places, and All to every place, even when it is clicked while the last zoom is still animating. Without the wait for `zoomend`, All left the map on the tag's view.
- **A link with `?tag=`.** The map opens fitted to that tag.
- **Back.** It brings back a live map, which a pill can still filter. With a `data-drawn` attribute, the restored map could not be dragged.
- **The marker images.** Every marker's image loads, before and after a pill. When Leaflet guessed the folder before leaflet.css loaded, Chromium drew broken markers.

`editorjs.spec.mjs` checks the following, in qwertylicious's editor and in Emissary's:

- **A line break pasted into a paragraph.** Pasting `one<br>two` saves `one<br>two`. Without `ColorPickerKeepingBreaks`, EditorJS saved `onetwo`.
- **A line break inside pasted paragraphs.** Pasting two `<p>` elements saves two blocks, and the first keeps its `<br>`.

`articles.spec.mjs` checks the following, in an Article collection set to Custom order:

- **Switching tabs.** A tab replaces the address and adds no history.
- **Opening an article.** It pushes the article's address, so a reload stays on it and Back returns to the tab. Without `hx-disinherit="hx-push-url"` on the sort form, the card inherited the form's `hx-push-url="false"` and the address stayed on the tab.
- **Posting a new order.** It leaves the address alone. Without the form's own `hx-push-url="false"`, it pushed `/articles/sort`.
- **Dragging an article.** `sortContainer` passes the form's handle and draggable on to Sortable, and dragging the second card above the first posts both keys in their new order.
- **Loading Sortable.** Opening the tab three times requests Sortable.js once. With a `<script src>` in `layout.html`, it was requested on every visit.
