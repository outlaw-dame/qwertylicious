// The conversation view's side of the test server (conversations.spec.mjs).
//
// Every page and fragment is drawn by qwerty-conversations' real views through render/main.go, which stands in for
// Emissary's Conversations builder only.  This file plays the builder's part: it holds one person's threads, answers
// the four steps (send, edit, vote, read) the way build/step_Conversation.go does, and hands the views what the
// builder would, so a change to a view is checked against the contract in Emissary's build/AGENTS.md.
//
// It also serves the conversation stream (/@me/streams/conversations) the way Emissary does, through the stream
// code server.mjs shares with the notification stream, and appends an entry wherever Emissary would: a message
// that arrives, a send or an edit, and a read that cleared something.  Entries carry no message text.
//
// Each test keeps its own threads and stream, named by a cookie, so tests running at once never share one.

const me = { actorUrl: "https://qwerty.test/@me", name: "Me", username: "me@qwerty.test", iconUrl: "" }
const bob = { actorUrl: "https://a.example/@bob", name: "Bob Archer", username: "bob@a.example", iconUrl: "" }
const cara = { actorUrl: "https://b.example/@cara", name: "Cara Lin", username: "cara@b.example", iconUrl: "" }
const evil = { actorUrl: "https://evil.example/@x", name: `<img src=x onerror="window.__xss=1">`, username: "x@evil.example", iconUrl: "" }

// The 500 characters Emissary allows a message and its content warning together
const limit = 500

// The signed-in User's ID, which Emissary writes into the stream element's owner attribute
export const userID = "6ad8b0000000000000000042"

const at = (day, time) => `2026-07-${day}T${time}:00Z`

// message is a message as the builder returns it.  html is what the service already sanitized, and plain is only
// this file's: the text a list row's snippet shows.
function message(token, author, plain, created, extra = {}) {
	return {
		token,
		author,
		mine: author === me,
		html: extra.html ?? `<p>${escape(plain)}</p>`,
		spoilerText: "",
		text: author === me ? plain : "",
		created,
		edited: null,
		unread: false,
		poll: null,
		plain,
		...extra,
	}
}

// poll is a poll message's PollView data: options with votes, as the viewer sees them
function poll(options, extra = {}) {
	return { options: options.map(([title, votes]) => ({ title, votes })), multiple: false, expired: false, endTime: "2026-12-03T12:00:00Z", voters: 0, isAuthor: false, ownChoices: [], ...extra }
}

function newState(stream) {
	return {
		log: { sends: [], edits: [], votes: [], reads: [], refreshes: [], lists: 0 },
		stream: stream.newState(),
		down: false,
		now: null,
		next: 1,
		threads: [
			{
				id: "c_bob", isGroup: false, participants: [bob], title: bob.name,
				messages: [
					message("r_b1", bob, "Are you free Saturday?", at("01", "18:00")),
					message("r_b2", bob, "We could try the market", at("01", "18:01")),
					message("m_b3", me, "Yes, see you there", at("01", "18:05")),
					message("m_b4", me, "Let me know what time", at("01", "18:06"), { edited: at("01", "18:10") }),
					message("r_b5", bob, "Dinner plans", at("02", "09:00"), { spoilerText: "Dinner spoiler", html: "<p>It is <strong>pasta</strong></p>", unread: true }),
				],
			},
			{
				id: "g_trip", isGroup: true, participants: [bob, cara], title: `${bob.name}, ${cara.name}`,
				messages: [
					message("r_g1", bob, "Train is at nine", at("03", "08:00")),
					message("r_g2", bob, "Platform four", at("03", "08:01")),
					message("r_g3", cara, "On my way", at("03", "08:05")),
					message("m_g4", me, "Save me a seat", at("03", "08:06")),
				],
			},
			{
				id: "c_poll", isGroup: false, participants: [bob], title: bob.name,
				messages: [
					message("r_p1", bob, "Coffee or tea?", at("04", "10:00"), { poll: poll([["Tea", 2], ["Coffee", 1], ["Neither", 0]], { voters: 3 }) }),
					message("r_p2", bob, "Lunch spot?", at("04", "10:01"), { poll: poll([["Noodles", 1], ["Tacos", 3]], { voters: 4, expired: true, ownChoices: [1] }) }),
					message("m_p3", me, "Which day works?", at("04", "10:02"), { poll: poll([["Mon", 1], ["Tue", 0]], { voters: 1, isAuthor: true }) }),
					message("r_p4", bob, "Toppings?", at("04", "10:03"), { poll: poll([["Cheese", 0], ["Olives", 0], ["Basil", 0]], { multiple: true }) }),
				],
			},
			{
				id: "c_evil", isGroup: false, participants: [evil], title: evil.name,
				messages: [
					message("r_e1", evil, `<script>window.__xss=1</script>`, at("05", "12:00"), {
						// The service escapes a message's text, so this is the markup it hands over for it
						html: "<p>&lt;script&gt;window.__xss=1&lt;/script&gt;</p>",
						spoilerText: `<img src=x onerror="window.__xss=1">`,
						poll: poll([[`<img src=x onerror="window.__xss=1">`, 1]], { voters: 1 }),
					}),
					message("m_e2", me, `</textarea><script>window.__xss=1</script>`, at("05", "12:01"), { html: "<p>&lt;/textarea&gt;&lt;script&gt;window.__xss=1&lt;/script&gt;</p>" }),
				],
			},
		],
	}
}

// escape is the text a sanitized message holds for plain text
function escape(text) {
	return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]))
}

// pollView is what model.PollView holds for the signed-in User
function pollView(source) {
	const voted = source.isAuthor || source.ownChoices.length > 0
	const top = Math.max(0, ...source.options.map((option) => option.votes))
	return {
		options: source.options.map((option, index) => ({
			index,
			title: option.title,
			votes: option.votes,
			percent: source.voters ? Math.round((option.votes / source.voters) * 100) : 0,
			chosen: source.ownChoices.includes(index),
			leading: top > 0 && option.votes === top,
		})),
		multiple: source.multiple,
		expired: source.expired,
		endTime: source.endTime,
		votersCount: source.voters,
		showTotals: true,
		onlyAuthor: false,
		isAuthor: source.isAuthor,
		voted,
		canVote: !source.expired && !voted,
		signedIn: true,
	}
}

// summary is a thread without its messages: a row of the list
function summary(thread) {
	const last = thread.messages.at(-1)
	return {
		id: thread.id,
		isGroup: thread.isGroup,
		participants: thread.participants,
		title: thread.title,
		snippet: last.plain,
		created: last.created,
		unread: thread.messages.some((item) => item.unread),
		latestMine: last.mine,
	}
}

function view(thread) {
	// The cursor is when the newest message was saved, in milliseconds, as service.ConversationView.Cursor is
	return { ...summary(thread), cursor: Date.parse(thread.messages.at(-1).created), messages: thread.messages.map((item) => ({ ...item, poll: item.poll ? pollView(item.poll) : null })) }
}

// The state a view is drawn from: the list, newest first, and every thread by ID
function viewState(state, name, query) {
	const threads = state.threads.map(summary).sort((a, b) => b.created.localeCompare(a.created))
	return { app: "conversations", conversations: { userId: userID, view: name, query, threads, views: Object.fromEntries(state.threads.map((thread) => [thread.id, view(thread)])) } }
}

// conversations returns the route for /@me/conversations and its steps, given what server.mjs provides
export function conversations({ page, render, formData, stream }) {

	const states = new Map()

	const cookie = (request) => (request.headers.cookie || "").match(/(?:^|;\s*)conv=([^;]+)/)?.[1]

	function stateFor(request) {
		const id = cookie(request) ?? "none"
		if (!states.has(id)) {
			states.set(id, newState(stream))
		}
		return states.get(id)
	}

	// announce appends the stream entry Emissary appends when the User's conversations change: seq and createDate, nothing else
	function announce(state) {
		stream.append(state.stream, 1, (seq) => ({ seq, createDate: Date.now() }))
	}

	// signedOut answers as Emissary's error handler does for an expired session: a 303 to /signin?next=<the address
	// asked for>, which a browser follows to the sign-in page.  The "same" mode redirects back to the same path with
	// another query instead, which a check of the path alone would take for the answer.
	function signedOut(state, request, response, path, query) {
		if (!state.expired) {
			return false
		}
		if (state.expired == "same" && query.has("signedout")) {
			html(response, `<p class="text-red">Signed out</p>`)
		} else {
			const location = state.expired == "same" ? `${path}?signedout=1` : `/signin?next=${encodeURIComponent(request.url)}`
			response.writeHead(303, { Location: location, "Cache-Control": "no-store" })
			response.end()
		}
		return true
	}

	// refusal answers as Emissary's WrapInlineError does: 200, retargeted to the page's message span
	function refusal(response, text) {
		response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "HX-Reswap": "innerHTML", "HX-Retarget": "#htmx-response-message" })
		response.end(`<span class="text-red">${escape(text)}</span>`)
	}

	function html(response, body) {
		response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
		response.end(body)
	}

	// find returns the message with this token, whoever wrote it, or null
	function find(state, token) {
		for (const thread of state.threads) {
			const found = thread.messages.find((item) => item.token === token)
			if (found) {
				return found
			}
		}
		return null
	}

	function check(text, spoiler) {
		if (text.trim() == "") {
			return "Write something to send"
		}
		if ([...text].length + [...spoiler].length > limit) {
			return `A message can have at most ${limit} characters`
		}
		return ""
	}

	// route answers a request for the conversation view, or returns false when the path is not its own.  A view that
	// fails to draw answers 500 with the reason, so the spec that asked fails and the server keeps running.
	return async function route(request, response, path, query) {
		try {
			return await answer(request, response, path, query)
		} catch (error) {
			response.writeHead(500, { "Content-Type": "text/plain" })
			response.end(String(error.message))
			return true
		}
	}

	async function answer(request, response, path, query) {

		if (path == "/conversations/log") {
			const { stream: live, log } = stateFor(request)
			response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
			response.end(JSON.stringify({ ...log, stream: { reads: live.reads, live: live.live.size, legacyLive: live.legacyLive.size, seq: live.seq } }))
			return true
		}

		// While this is on, the stream answers 404 as an Emissary without it does, and the page falls back to SSE
		if (path == "/conversations/legacy" && request.method == "POST") {
			stateFor(request).stream.legacy = String((await formData(request)).get("on")) == "true"
			response.writeHead(204)
			response.end()
			return true
		}

		// The stream, as Emissary serves it
		if (path == "/@me/streams/conversations" && (request.method == "GET" || request.method == "HEAD")) {
			const state = stateFor(request)
			if (!signedOut(state, request, response, path, query)) {
				stream.serve(state.stream, request, response, query)
			}
			return true
		}

		// The older Emissary's SSE route, which the stream script falls back to
		if (path == "/@me/sse/notifications" && cookie(request)) {
			stream.serveLegacy(stateFor(request).stream, request, response)
			return true
		}

		if (path == "/conversations/clock" && request.method == "POST") {
			stateFor(request).now = String((await formData(request)).get("now"))
			response.writeHead(204)
			response.end()
			return true
		}

		// A new message from Bob, as if he had just sent it to the thread.  seen=true is one already read on another device,
		// so reading it clears nothing and appends no stream entry.
		if (path == "/conversations/inbound" && request.method == "POST") {
			const form = await formData(request)
			const thread = stateFor(request).threads.find((item) => item.id == form.get("thread"))
			const created = new Date(Date.parse(thread.messages.at(-1).created) + 60000).toISOString().replace(".000", "")
			thread.messages.push(message(`r_in${stateFor(request).next++}`, bob, String(form.get("text")), created, { unread: form.get("seen") != "true" }))
			announce(stateFor(request))
			response.writeHead(204)
			response.end()
			return true
		}

		// While the server is down, a thread's live refresh answers 500 (the list's does not, so a test can tell them apart)
		if (path == "/conversations/outage" && request.method == "POST") {
			stateFor(request).down = String((await formData(request)).get("down")) == "true"
			response.writeHead(204)
			response.end()
			return true
		}

		// While this is on, a read takes three seconds to answer, so a test can look at what the page does meanwhile
		if (path == "/conversations/slow-read" && request.method == "POST") {
			stateFor(request).slowRead = String((await formData(request)).get("on")) == "true"
			response.writeHead(204)
			response.end()
			return true
		}

		// While this is on, every step and the stream answer as a signed-out session does: a redirect to the sign-in page
		// (mode "same": a redirect to the same path with another query)
		if (path == "/conversations/expire" && request.method == "POST") {
			const form = await formData(request)
			stateFor(request).expired = String(form.get("on")) == "true" ? (String(form.get("mode")) == "same" ? "same" : "signin") : ""
			response.writeHead(204)
			response.end()
			return true
		}

		if (path == "/signin") {
			html(response, page(`<main><h1>Sign in</h1><p>Your session ended</p></main><aside></aside>`))
			return true
		}

		const step = path.match(/^\/@me\/conversations(?:\/(send|edit|vote|read|refresh|list))?$/)
		if (!step) {
			return false
		}

		const state = stateFor(request)
		const params = { thread: query.get("thread") ?? "", message: query.get("message") ?? "", cursor: query.get("cursor") ?? "", after: query.get("after") ?? "" }

		if (step[1] && signedOut(state, request, response, path, query)) {
			return true
		}

		if (!step[1]) {
			html(response, page(`<main>${render(viewState(state, "index", params))}</main><aside></aside>`))
			return true
		}

		// The live refresh reads on GET, as the real actions do
		if (step[1] == "refresh" || step[1] == "list") {
			if (request.method != "GET") {
				response.writeHead(405)
				response.end()
				return true
			}
			if (step[1] == "list") {
				state.log.lists++
			} else {
				state.log.refreshes.push({ thread: params.thread, cursor: params.cursor, after: params.after, status: state.down ? 500 : 200 })
			}
			if (state.down && step[1] == "refresh") {
				response.writeHead(500, { "Content-Type": "text/plain" })
				response.end("down")
			} else {
				html(response, render(viewState(state, step[1] == "list" ? "conversations-list" : "conversations-live", params)))
			}
			return true
		}

		// The steps run on POST only and read the body, never the query string, as Emissary's do
		if (request.method != "POST") {
			response.writeHead(405)
			response.end()
			return true
		}

		const form = await formData(request)
		const field = (name) => String(form.get(name) ?? "")

		if (step[1] == "send") {
			const thread = state.threads.find((item) => item.id == field("thread"))
			const text = field("text")
			const spoiler = field("spoiler")
			const problem = check(text, spoiler)
			if (!thread) {
				refusal(response, "That conversation is not available")
			} else if (problem) {
				refusal(response, problem)
			} else {
				state.log.sends.push({ thread: thread.id, text, spoiler })
				// The server's clock: a minute after the thread's newest message unless the test set one (/conversations/clock)
				const created = state.now ?? new Date(Date.parse(thread.messages.at(-1).created) + 60000).toISOString().replace(".000", "")
				thread.messages.push(message(`m_new${state.next++}`, me, text, created, { spoilerText: spoiler }))
				announce(state)
				html(response, render(viewState(state, "conversations-sent", { thread: thread.id })))
			}
			return true
		}

		if (step[1] == "edit") {
			const target = find(state, field("message"))
			const problem = check(field("text"), field("spoiler"))
			if (!target || !target.mine || target.poll) {
				refusal(response, "That message is not available")
			} else if (problem) {
				refusal(response, problem)
			} else {
				state.log.edits.push({ message: target.token, text: field("text"), spoiler: field("spoiler") })
				Object.assign(target, { plain: field("text"), text: field("text"), html: `<p>${escape(field("text"))}</p>`, spoilerText: field("spoiler"), edited: state.now ?? at("06", "13:00") })
				announce(state)
				html(response, render(viewState(state, "conversations-one", params)))
			}
			return true
		}

		if (step[1] == "vote") {
			const target = find(state, field("message"))
			const choices = [...new Set(form.getAll("choice").map(Number))].filter((choice) => Number.isInteger(choice))
			if (!target?.poll || target.mine || target.poll.expired || target.poll.ownChoices.length > 0) {
				refusal(response, "You can't vote on that poll")
			} else if (choices.length == 0 || choices.some((choice) => choice < 0 || choice >= target.poll.options.length) || (!target.poll.multiple && choices.length > 1)) {
				refusal(response, "Choose an option to vote")
			} else {
				state.log.votes.push({ message: target.token, choices })
				for (const choice of choices) {
					target.poll.options[choice].votes++
				}
				target.poll.voters++
				target.poll.ownChoices = choices
				html(response, render(viewState(state, "conversations-one", params)))
			}
			return true
		}

		// read
		const thread = state.threads.find((item) => item.id == field("thread"))
		if (thread) {
			state.log.reads.push(thread.id)
			// Emissary announces a read only when it cleared something
			if (thread.messages.some((item) => item.unread)) {
				announce(state)
			}
			thread.messages.forEach((item) => { item.unread = false })
		}
		if (state.slowRead) {
			setTimeout(() => html(response, ""), 3000)
		} else {
			html(response, "")
		}
		return true
	}
}
