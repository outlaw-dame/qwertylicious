// Resumable live updates from Emissary's Durable Streams (the `streams` bundle).
//
// An element with data-qwerty-stream="/@me/streams/notifications" asks for one stream. The script keeps one
// connection per stream URL for the whole page, however many elements name it and however often htmx swaps
// them, and fires data-qwerty-stream-event (for example "qwerty:notifications") on window for every batch of
// new entries. Markup listens with hx-trigger="qwerty:notifications from:window".
//
// The stream answers with an offset after every batch. It is saved in localStorage, so a tab that slept, a
// phone that backgrounded the page, or a dropped connection asks for exactly what it missed on reconnect, and
// one event covers all of it. On a server without the stream (404), the element's
// data-qwerty-stream-fallback SSE URL is used instead, with the same event, so nothing else has to change.
//
// Protocol: https://github.com/durable-streams/durable-streams/blob/main/PROTOCOL.md (read path only)
;(function () {
	if (window.qwertyStreams) return

	var storagePrefix = "qwerty-stream:"
	var minimumDelay = 1000 // first retry after a failure
	var maximumDelay = 30000 // retries back off to this

	// connections, keyed by stream URL
	var connections = {}

	// read and write the saved offset; storage can be missing or throw (private windows), which only costs a resume
	function loadOffset(url) {
		try {
			return window.localStorage.getItem(storagePrefix + url) || ""
		} catch (error) {
			return ""
		}
	}

	function saveOffset(url, offset) {
		try {
			window.localStorage.setItem(storagePrefix + url, offset)
		} catch (error) {}
	}

	function forgetOffset(url) {
		try {
			window.localStorage.removeItem(storagePrefix + url)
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

	// schedule reconnects after `delay` milliseconds, unless the page is hidden: then it waits to be shown
	function schedule(connection, delay) {
		clearTimeout(connection.timer)
		connection.timer = setTimeout(function () {
			if (document.visibilityState == "hidden") {
				connection.waiting = true
				return
			}
			open(connection)
		}, delay)
	}

	// failed backs off: 1s, 2s, 4s ... 30s, with jitter so tabs do not reconnect in step
	function failed(connection) {
		var delay = Math.min(maximumDelay, minimumDelay * Math.pow(2, connection.failures))
		connection.failures++
		schedule(connection, delay / 2 + Math.random() * (delay / 2))
	}

	// start checks that the stream exists, then opens it. A 404 means an older Emissary: use the fallback.
	function start(connection) {
		var offset = loadOffset(connection.url)

		fetch(streamURL(connection.url, offset || "now"), { method: "GET", credentials: "same-origin", headers: { Accept: "application/json" } })
			.then(function (response) {
				if (response.status == 404 || response.status == 405) {
					fallback(connection)
					return
				}

				// The saved offset is too old (or from another account): start again from the tail, and refresh once
				if (response.status == 410) {
					forgetOffset(connection.url)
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
					if (offset && entries.length > 0) fire(connection, entries)
					if (next) saveOffset(connection.url, next)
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
				saveOffset(connection.url, control.streamNextOffset)
			}
			heard = true
			connection.failures = 0
		})

		source.onerror = function () {
			source.close()
			if (connection.source === source) connection.source = null

			// A connection that delivered a control event ended normally: reopen at once. Otherwise back off,
			// and re-check the stream first (it may answer 410 for an offset that is gone).
			if (heard) {
				schedule(connection, 0)
			} else {
				clearTimeout(connection.timer)
				connection.timer = setTimeout(function () {
					start(connection)
				}, Math.min(maximumDelay, minimumDelay * Math.pow(2, connection.failures++)))
			}
		}
	}

	// fallback relays an older server's plain SSE nudges as the same window event
	function fallback(connection) {
		if (!connection.fallbackURL) return
		connection.fallback = new EventSource(connection.fallbackURL, { withCredentials: true })
		connection.fallback.onmessage = function () {
			fire(connection, [])
		}
	}

	// connect starts one connection per stream URL named on the page
	function connect(root) {
		root = root || document
		var elements = Array.prototype.slice.call(root.querySelectorAll ? root.querySelectorAll("[data-qwerty-stream]") : [])
		if (root.hasAttribute && root.hasAttribute("data-qwerty-stream")) elements.unshift(root)

		for (var index = 0; index < elements.length; index++) {
			var element = elements[index]
			var url = element.getAttribute("data-qwerty-stream")
			if (!url || connections[url]) continue

			var connection = {
				url: url,
				eventName: element.getAttribute("data-qwerty-stream-event") || "qwerty:stream",
				fallbackURL: element.getAttribute("data-qwerty-stream-fallback") || "",
				offset: "",
				failures: 0,
				timer: null,
				source: null,
				waiting: false,
			}

			connections[url] = connection
			start(connection)
		}
	}

	// A page shown again (a background tab, or a restore from the back-forward cache) catches up at once
	function resume() {
		for (var url in connections) {
			var connection = connections[url]
			if (connection.waiting || (!connection.source && !connection.fallback)) {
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

	window.qwertyStreams = { connect: connect, connections: connections }

	if (document.readyState == "loading") {
		document.addEventListener("DOMContentLoaded", function () {
			connect(document)
		})
	} else {
		connect(document)
	}
})()
