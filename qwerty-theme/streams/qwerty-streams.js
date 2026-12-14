// Resumable live updates from Emissary's Durable Streams (the `streams` bundle).
//
// An element with data-qwerty-stream="/@me/streams/notifications" asks for one stream. The script keeps one
// connection per stream URL for the whole page, however many elements name it and however often htmx swaps
// them, and fires data-qwerty-stream-event (for example "qwerty:notifications") on window for every batch of
// new entries. Markup listens with hx-trigger="qwerty:notifications from:window".
//
// The stream answers with an offset after every batch. It is saved in localStorage, so a tab that slept, a
// phone that backgrounded the page, or a dropped connection asks for exactly what it missed on reconnect, and
// one event covers all of it. data-qwerty-stream-owner (the signed-in account's ID) keeps each account's
// offsets apart on a shared browser. data-qwerty-stream-resume="false" keeps the offset in memory only, for a
// page that should react to changes after it was drawn and never to older ones (the access stream, which redraws
// an article when a purchase lands). A page like that has a gap between being drawn and the stream connecting, so
// data-qwerty-stream-catchup="true" fires the event once after the connection's first successful read, even when
// nothing was missed, and the page refreshes whatever it drew too early. A 401 or 403 stops the stream for good: a
// visitor without the right to read it is not retried. So does a redirect: Emissary answers an expired session with a
// 303 to the sign-in page, which fetch follows to a page that is not a stream. On a server without the stream (404), the
// element's data-qwerty-stream-fallback SSE URL is used instead, with the same event, so nothing else has to change.
// window.qwertyStreams.disconnect(url) closes a stream for a page that is done with it; connecting it again later
// starts a new connection.
//
// Protocol: https://github.com/durable-streams/durable-streams/blob/main/PROTOCOL.md (read path only)
;(function () {
	if (window.qwertyStreams) return

	var storagePrefix = "qwerty-stream:"
	var minimumDelay = 1000 // first retry after a failure
	var maximumDelay = 30000 // retries back off to this
	var fallbackMinimumDelay = 15000 // the fallback's first retry: Emissary refuses a stream with Retry-After: 15

	// connections, keyed by stream URL
	var connections = {}

	// storageKey names a saved offset by its account as well as its URL. Every account reads its own stream at
	// the same URL (/@me/...), so on a browser that two people sign in to, an offset keyed by URL alone would
	// resume one person's stream from the other's position.
	function storageKey(connection) {
		return storagePrefix + (connection.owner ? connection.owner + ":" : "") + connection.url
	}

	// read and write the saved offset; storage can be missing or throw (private windows), which only costs a resume.
	// A stream that does not resume keeps its offset in memory: it starts from "now" when the page is drawn, and
	// carries on from where it was after a reconnect or a hidden tab.
	function loadOffset(connection) {
		if (!connection.resume) return connection.offset || ""
		try {
			return window.localStorage.getItem(storageKey(connection)) || ""
		} catch (error) {
			return ""
		}
	}

	function saveOffset(connection, offset) {
		if (!connection.resume) return
		try {
			window.localStorage.setItem(storageKey(connection), offset)
		} catch (error) {}
	}

	function forgetOffset(connection) {
		if (!connection.resume) {
			connection.offset = ""
			return
		}
		try {
			window.localStorage.removeItem(storageKey(connection))
		} catch (error) {}
	}

	// fire tells the page that new entries arrived
	function fire(connection, entries) {
		window.dispatchEvent(new CustomEvent(connection.eventName, { detail: { url: connection.url, entries: entries } }))
	}

	// streamURL builds a read URL; offsets are opaque, so they are always encoded
	function streamURL(url, offset, live) {
		var separator = url.indexOf("?") < 0 ? "?" : "&"
		var result = url + separator + "offset=" + encodeURIComponent(offset || "now")
		if (live) result += "&live=" + live
		return result
	}

	// schedule runs `next` (open or start) after `delay` milliseconds, unless the page is hidden: then it waits to
	// be shown
	function schedule(connection, delay, next) {
		clearTimeout(connection.timer)
		connection.timer = setTimeout(function () {
			if (connection.stopped) return
			if (document.visibilityState == "hidden") {
				connection.waiting = true
				return
			}
			next(connection)
		}, delay)
	}

	// failed backs off: 1s, 2s, 4s ... 30s, with jitter so tabs do not reconnect in step. It retries the first
	// read, not the live connection, so the saved offset and the catch-up are not skipped.
	function failed(connection) {
		var delay = Math.min(maximumDelay, minimumDelay * Math.pow(2, connection.failures))
		connection.failures++
		schedule(connection, delay / 2 + Math.random() * (delay / 2), start)
	}

	// caughtUp fires the one catch-up event a page asked for (data-qwerty-stream-catchup), unless one already went
	// out for this connection
	function caughtUp(connection, entries) {
		if (!connection.catchup || connection.caughtUp) return
		connection.caughtUp = true
		fire(connection, entries)
	}

	// start checks that the stream exists, then opens it. A 404 means an older Emissary: use the fallback.
	function start(connection) {
		if (connection.stopped) return
		connection.backoff = false

		var offset = loadOffset(connection)

		fetch(streamURL(connection.url, offset || "now"), { method: "GET", credentials: "same-origin", headers: { Accept: "application/json" } })
			.then(function (response) {
				// disconnect() was called while this was on its way
				if (connection.stopped) return

				// An expired session is redirected to the sign-in page, which fetch followed to a 200 that is not a stream
				if (response.redirected) {
					connection.stopped = true
					return
				}

				if (response.status == 404 || response.status == 405) {
					fallback(connection)
					return
				}

				// Not allowed to read this stream (no guest Identity, or signed out): stop, and never retry
				if (response.status == 401 || response.status == 403) {
					connection.stopped = true
					return
				}

				// The saved offset is too old (or from another account): start again from the tail, and refresh once
				if (response.status == 410) {
					forgetOffset(connection)
					connection.caughtUp = true
					fire(connection, [])
					start(connection)
					return
				}

				if (!response.ok) {
					failed(connection)
					return
				}

				// A saved offset with entries after it means this page missed some: refresh once, then follow live
				var next = response.headers.get("Stream-Next-Offset")

				return response.json().then(function (entries) {
					if (connection.stopped) return
					if (offset && entries.length > 0) {
						connection.caughtUp = true
						fire(connection, entries)
					}
					caughtUp(connection, [])
					if (next) saveOffset(connection, next)
					connection.offset = next || offset
					open(connection)
				})
			})
			.catch(function () {
				failed(connection)
			})
	}

	// open follows the stream over SSE from the saved offset. The server closes each connection after about a
	// minute; EventSource would reconnect to the same URL (and the old offset), so this closes it and reopens
	// at the newest offset instead.
	function open(connection) {
		if (connection.stopped) return
		connection.waiting = false

		if (connection.source) connection.source.close()

		var source = new EventSource(streamURL(connection.url, connection.offset, "sse"), { withCredentials: true })
		var heard = false
		connection.source = source

		source.addEventListener("data", function (event) {
			var entries = []
			try {
				entries = JSON.parse(event.data)
			} catch (error) {}
			if (entries.length > 0) fire(connection, entries)
		})

		source.addEventListener("control", function (event) {
			var control = {}
			try {
				control = JSON.parse(event.data)
			} catch (error) {}
			if (control.streamNextOffset) {
				connection.offset = control.streamNextOffset
				saveOffset(connection, control.streamNextOffset)
			}
			heard = true
			connection.failures = 0
		})

		source.onerror = function () {
			source.close()
			if (connection.source === source) connection.source = null
			if (connection.stopped) return

			// A connection that delivered a control event ended normally: reopen at once. Otherwise back off,
			// and re-check the stream first (it may answer 410 for an offset that is gone).
			if (heard) {
				schedule(connection, 0, open)
			} else {
				clearTimeout(connection.timer)
				connection.timer = setTimeout(function () {
					start(connection)
				}, Math.min(maximumDelay, minimumDelay * Math.pow(2, connection.failures++)))
			}
		}
	}

	// fallback relays an older server's plain SSE nudges as the same window event. Only one source exists per
	// connection at a time.
	function fallback(connection) {
		if (connection.stopped || !connection.fallbackURL || connection.fallback) return
		var source = new EventSource(connection.fallbackURL, { withCredentials: true })
		connection.fallback = source
		// The browser reconnects a dropped EventSource itself and has no offset to replay, so a page that asked for
		// a catch-up gets one on every open: whatever happened while the connection was down is refreshed.
		source.onopen = function () {
			connection.failures = 0
			if (!connection.catchup) return
			connection.caughtUp = true
			fire(connection, [])
		}
		source.onmessage = function () {
			connection.failures = 0
			fire(connection, [])
		}
		// A dropped connection leaves the source CONNECTING and the browser retries it. A refusal (the 429 Emissary
		// answers with, a 403, a redirect) leaves it CLOSED for good, and the status is not readable here, so the
		// source is reopened after a backoff. The retry goes through start(), whose read does see a 401, 403 or
		// redirect and stops for good, and a 404 brings it back to this function.
		source.onerror = function () {
			if (source.readyState != EventSource.CLOSED) return
			source.close()
			if (connection.fallback === source) connection.fallback = null
			if (connection.stopped) return
			var delay = Math.min(maximumDelay, fallbackMinimumDelay * Math.pow(2, connection.failures++))
			connection.backoff = true
			schedule(connection, delay * (1 + Math.random() / 4), start)
		}
	}

	// RULE: a stream is opened only on this server's own stream routes, and only a qwerty: event is fired.  The
	// markup is the server's, but any element carrying these attributes would otherwise choose what this script
	// connects to and which window event it fires (refreshPage, closeModal), so both are checked here too.
	var streamPath = /^\/@[^\/?#]+\/(streams|sse)\/[A-Za-z0-9_-]+$/
	var streamEvent = /^qwerty:[a-z][a-z0-9-]*$/

	function isStreamPath(value) {
		return streamPath.test(value || "")
	}

	// connect starts one connection per stream URL named on the page
	function connect(root) {
		root = root || document
		var elements = Array.prototype.slice.call(root.querySelectorAll ? root.querySelectorAll("[data-qwerty-stream]") : [])
		if (root.hasAttribute && root.hasAttribute("data-qwerty-stream")) elements.unshift(root)

		for (var index = 0; index < elements.length; index++) {
			var element = elements[index]
			var url = element.getAttribute("data-qwerty-stream")
			if (!isStreamPath(url) || connections[url]) continue

			var eventName = element.getAttribute("data-qwerty-stream-event") || "qwerty:stream"
			var fallbackURL = element.getAttribute("data-qwerty-stream-fallback") || ""

			if (!streamEvent.test(eventName)) eventName = "qwerty:stream"
			if (!isStreamPath(fallbackURL)) fallbackURL = ""

			var connection = {
				url: url,
				owner: element.getAttribute("data-qwerty-stream-owner") || "",
				resume: element.getAttribute("data-qwerty-stream-resume") != "false",
				catchup: element.getAttribute("data-qwerty-stream-catchup") == "true",
				caughtUp: false,
				stopped: false,
				eventName: eventName,
				fallbackURL: fallbackURL,
				offset: "",
				failures: 0,
				timer: null,
				source: null,
				waiting: false,
				backoff: false,
			}

			connections[url] = connection
			start(connection)
		}
	}

	// disconnect closes a stream and forgets it, for a page that no longer shows what it drives. A request still on
	// its way finds the connection stopped and does nothing.
	function disconnect(url) {
		var connection = connections[url]
		if (!connection) return
		connection.stopped = true
		clearTimeout(connection.timer)
		if (connection.source) connection.source.close()
		if (connection.fallback) connection.fallback.close()
		delete connections[url]
	}

	// A page shown again (a background tab, or a restore from the back-forward cache) catches up at once
	function resume() {
		for (var url in connections) {
			var connection = connections[url]
			if (connection.stopped) continue
			if (connection.waiting || (!connection.source && !connection.fallback && !connection.backoff)) {
				clearTimeout(connection.timer)
				start(connection)
			}
		}
	}

	document.addEventListener("visibilitychange", function () {
		if (document.visibilityState == "visible") resume()
	})

	window.addEventListener("pageshow", function (event) {
		if (event.persisted) resume()
	})

	// Markup swapped in by htmx may name a stream too
	document.addEventListener("htmx:load", function (event) {
		connect(event.target)
	})

	window.qwertyStreams = { connect: connect, disconnect: disconnect, connections: connections }

	if (document.readyState == "loading") {
		document.addEventListener("DOMContentLoaded", function () {
			connect(document)
		})
	} else {
		connect(document)
	}
})()
