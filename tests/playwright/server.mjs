// A test server for the Playwright specs. It serves the stylesheets and scripts that a real page loads,
// concatenated from source on every request, and fixture pages that copy the rendered markup.
// Where a spec checks one piece of markup, the fixture takes it from the template file itself (see README.md).
import { createServer } from "node:http"
import { readFileSync, readdirSync, existsSync, mkdtempSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { deflateSync } from "node:zlib"
import { conversations } from "./conversations.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const qwerty = resolve(process.env.QWERTY_DIR || join(here, "../.."))
const emissary = resolve(process.env.EMISSARY_DIR || join(qwerty, "../emissary"))
const templates = join(emissary, "_embed/templates")
const port = Number(process.argv[2] || 8777)

if (!existsSync(templates)) {
	console.error(`Emissary not found at ${emissary}; set EMISSARY_DIR`)
	process.exit(1)
}

// The episodes, in the list's order
const episodes = [
	{ id: "6ad24ab9c00dfca0c02cd451", title: "Episode Three: A Title Long Enough to Wrap Onto a Second Line" },
	{ id: "6ad24ab9c00dfca0c02cd450", title: "Episode Two" },
	{ id: "6ad24ab9c00dfca0c02cd452", title: "Episode One" },
]

// The Timeline entries, in the tab's order
const entries = [
	{ id: "6ad6445b9d33845fe83e2a01", title: "Declaration of Independence", date: "Thursday, July 4, 1776", short: "Jul 4, 1776" },
	{ id: "6ad6445b9d33845fe83e2a02", title: "Constitution Signed", date: "Monday, September 17, 1787", short: "Sep 17, 1787" },
	{ id: "6ad6445b9d33845fe83e2a03", title: "Constitution Ratified", date: "Saturday, June 21, 1788", short: "Jun 21, 1788" },
]

// The Calendar event, opened from its calendar
const calendarEvent = { id: "6ad7aa00094d4ab2cbcc8701", title: "Concert in the Park", date: "Saturday, July 18, 2026" }

// The photo posts the photo spec makes, keyed by post id, each holding its files in rank order.
// A collection id comes from the spec, so tests running at once never share a post.
const photoPosts = new Map()
let photoSerial = 0

// The files staged under the user by Add Photos, keyed by file id, until a Save adopts them
const stagedFiles = new Map()

// The limits of qwerty-photo's photos action
const photoMinimum = 1
const photoMaximum = 16

// The headers Emissary's as-modal sends
const modalHeaders = { "HX-Retarget": "aside", "HX-Reswap": "innerHTML", "HX-Push-Url": "false" }

// photoID mints a 24-hex id, shaped like Emissary's, under a prefix that tells posts from files
function photoID(prefix) {
	photoSerial++
	return prefix + photoSerial.toString(16).padStart(20, "0")
}

// newPhotoFile is one stored attachment
function newPhotoFile(file) {
	return { id: photoID("6ada"), name: file.name, type: file.type || "image/png" }
}

// newPhotoPost stores a post of these files in the collection, as the create action's include does, with its
// hashtags as the "#a #b" string the picker posts
function newPhotoPost(collection, files, tags = "") {
	const post = { id: photoID("6ad9"), collection, files: files.map(newPhotoFile), tags }
	photoPosts.set(post.id, post)
	return post
}

// postsIn lists a collection's posts, newest first, as the gallery does
function postsIn(collection) {
	return [...photoPosts.values()].filter((post) => post.collection == collection).reverse()
}

// reorderPhotos puts the named files first, in the order named, and keeps the rest after them,
// as Emissary's Attachment.Reorder does
function reorderPhotos(post, order) {
	const named = order.map((id) => post.files.find((file) => file.id == id)).filter((file) => file != null)
	post.files = [...new Set([...named, ...post.files])]
}

// crcTable, crc32, pngChunk, and png make a solid-color PNG, so every preview and slide is a real image
const crcTable = Array.from({ length: 256 }, (_, n) => {
	let c = n
	for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
	return c >>> 0
})

function crc32(buffer) {
	let c = 0xffffffff
	for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
	return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
	const length = Buffer.alloc(4)
	length.writeUInt32BE(data.length)
	const body = Buffer.concat([Buffer.from(type), data])
	const crc = Buffer.alloc(4)
	crc.writeUInt32BE(crc32(body))
	return Buffer.concat([length, body, crc])
}

function png(width, height, [r, g, b]) {
	const stride = width * 3 + 1
	const raw = Buffer.alloc(stride * height)
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) raw.set([r, g, b], y * stride + 1 + x * 3)
	}
	const header = Buffer.alloc(13)
	header.writeUInt32BE(width, 0)
	header.writeUInt32BE(height, 4)
	header[8] = 8
	header[9] = 2
	return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk("IHDR", header), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))])
}

function escapeHTML(text) {
	return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]))
}

// photoRow draws the tile row as Emissary's edit-attachments step does, with the limits as data attributes
function photoRow(post) {
	const url = `/${post.id}/photos`
	const tiles = post.files.map((file) => photoTile(post, url, file)).join("")
	return `<div class="upload-multiple-tiles" data-url="${url}" data-name="photos" data-accept="image/*" data-minimum="${photoMinimum}" data-maximum="${photoMaximum}" hx-params="photos,photos.order" hx-push-url="false" hx-sync="closest .upload-multiple:queue all" hx-encoding="multipart/form-data">${tiles}</div>`
}

// zone wraps what the step answers a GET with in the zone it draws, which the html-remote element's shell receives
function zone(inner) {
	return `<div class="upload-multiple" data-upload-multiple="true">${inner}</div>`
}

// readOnlyRow draws the row as the step does with ?readonly=true: the previews alone, marked so the script leaves it be
function readOnlyRow(post) {
	const tiles = post.files.map((file) => `<div class="upload-multiple-tile" data-value="${file.id}" data-group="image"><img src="/${post.id}/attachments/${file.id}?width=300" class="upload-multiple-preview" alt="${escapeHTML(file.name)}" draggable="false"></div>`).join("")
	return `<div class="upload-multiple-tiles" data-readonly="true">${tiles}</div>`
}

// stagingRow draws a create form's row as edit-attachments does on an unsaved post: empty, and wired to post each file back through the collection's add
function stagingRow(collection) {
	const url = `/${collection}/add?action=photos`
	return `<div class="upload-multiple-tiles" data-staging-url="${url}" data-name="photos" data-accept="image/*" data-minimum="${photoMinimum}" data-maximum="${photoMaximum}" hx-params="photos" hx-push-url="false" hx-sync="closest .upload-multiple:queue all" hx-encoding="multipart/form-data"></div>`
}

// controls draws what follows the row inside the zone, as Emissary's writeControls does: the plus, the hidden file input, and the status line
function controls() {
	return `<button id="upload-multiple-photos-add" type="button" class="upload-multiple-add" title="Add a file" aria-label="Add a file"><i class="bi bi-plus-lg"></i></button><input type="file" name="photos" id="upload-multiple-photos-input" accept="image/*" hidden="hidden" aria-label="Add a file"><div id="upload-multiple-photos-status" class="upload-multiple-status" role="status"></div>`
}

// photoTile is one saved file in the row: its preview, which is its handle, its X, and its place in the order
function photoTile(post, url, file) {
	return tile(`/${post.id}`, url, file, "photos.order", "closest .upload-multiple-tiles", "Delete this file?")
}

// stagedTile is one staged file, as edit-attachments draws it on an unsaved post: its X posts back through the collection's add and replaces the tile alone, with no confirm
function stagedTile(file, collection) {
	return tile("/@me", `/${collection}/add?action=photos`, file, file.field + ".order", "closest .upload-multiple-tile", "")
}

// tile draws one file as Emissary's drawTile does
function tile(base, url, file, orderName, target, confirm) {
	const name = escapeHTML(file.name)
	const confirmAttr = confirm == "" ? "" : ` hx-confirm="${confirm}"`
	// The delete's attachmentId follows the URL's own query when it has one, as a staged tile's does
	const deleteURL = `${url}${url.includes("?") ? "&amp;" : "?"}attachmentId=${file.id}`
	return `<div class="upload-multiple-tile hover-trigger" data-value="${file.id}" data-group="image" tabindex="0" aria-label="Move ${name}"><img src="${base}/attachments/${file.id}?width=300" class="upload-multiple-preview" alt="${name}" draggable="false"><button type="button" class="upload-multiple-remove hover-show" hx-post="${deleteURL}" hx-params="none"${confirmAttr} hx-target="${target}" hx-swap="outerHTML" hx-push-url="false" hx-sync="closest .upload-multiple:queue all" aria-label="Delete ${name}"><i class="bi bi-x-lg"></i></button><input type="hidden" name="${orderName}" value="${file.id}"></div>`
}

// photoFigure is a post's carousel, as qwerty-photo/photo-figure.html draws it for a post with no title or caption
function photoFigure(post) {
	const count = post.files.length
	const slides = post.files.map((file, index) => `<div class="qwerty-carousel-slide pos-relative"><img src="/${post.id}/attachments/${file.id}.webp?width=1600" alt="Photo ${index + 1} of ${count}" loading="${index == 0 ? "eager" : "lazy"}" draggable="false"></div>`).join("")
	const controls = count > 1 ? `<button type="button" class="qwerty-carousel-prev" data-carousel="prev" aria-label="Previous Photo" disabled><i class="bi bi-arrow-left"></i></button><button type="button" class="qwerty-carousel-next" data-carousel="next" aria-label="Next Photo"><i class="bi bi-arrow-right"></i></button><div class="qwerty-carousel-count text-xs" aria-live="polite">1 / ${count}</div>` : ""
	return `<figure class="margin-none"><div class="qwerty-carousel pos-relative"><div class="qwerty-carousel-stage"><div class="qwerty-carousel-track">${slides}</div></div>${controls}</div><script src="/.themes/qwerty-theme/carousel" defer></script><figcaption class="margin-top"></figcaption></figure>`
}

// cornerButtons is the pencil and X block of a photo's view, taken from the template file, with the id filled in
function cornerButtons(file, id) {
	const source = stripComments(read(join(qwerty, "qwerty-photo", file)))
	const block = source.match(/<div class="corner-pencil[\s\S]*?<\/div>/)[0]
	return icons(block.replace(/\{\{-? ?(if|end)[^}]*\}\}/g, "")).replaceAll("{{.StreamID}}", id)
}

function photoModal(post) {
	return read(join(here, "fixtures/photo-modal.html"))
		.replaceAll("${CORNER}", cornerButtons("modal.html", post.id))
		.replaceAll("${FIGURE}", photoFigure(post))
}

function photoEdit(post) {
	return read(join(here, "fixtures/photo-edit.html"))
		.replaceAll("${PENCIL}", cornerButtons("edit-pencil.html", post.id))
		.replaceAll("${ID}", post.id)
}

function photoCreate(collection) {
	return read(join(here, "fixtures/photo-create.html")).replaceAll("${COLLECTION}", collection)
}

// The hashtags a gallery lists, set by a spec through /lists, or galleryTags when none is set
const galleryLists = new Map()
const galleryTagsFor = (collection) => galleryLists.get(collection) ?? galleryTags

// parseTags reads the names out of a "#a #b" string, lower-cased, as the picker's template does
const parseTags = (tags) => tags.split(/\s+/).filter((word) => word.startsWith("#")).map((word) => word.slice(1).toLowerCase())

// tagOptions draws the hashtag picker as qwerty-item-base/tag-options.html does: the gallery's list as checkboxes, the
// post's own checked, the sentence above them naming the photo and its gallery, and the hidden data.tags input holding
// the checked values; a gallery with no list draws its note alone
function tagOptions(collection, tags) {
	const source = stripComments(read(join(qwerty, "qwerty-item-base/tag-options.html")))
	const picker = source.match(/<div class="qwerty-tag-picker"[\s\S]*?">/)[0]
	const note = source.match(/<div class="text-sm gray50">[\s\S]*?<\/div>/)[0].replaceAll("{{.ParentID}}", collection)
	const sentence = source.match(/<div class="margin-bottom-sm">[^<]*<\/div>/)[0].replace("{{$item}}", "photo").replace("{{$home}}", "gallery")
	const options = source.match(/<div class="multiselect"><div class="options"[^>]*>/)[0]
	const label = source.match(/<label for="tag-option-\{\{\$index\}\}">/)[0]
	const [checked, unchecked] = source.match(/<input type="checkbox"[^>]*>/g)
	const text = source.match(/<div><div>\{\{\$tag\}\}<\/div><\/div>/)[0]
	const hidden = source.match(/<input type="hidden"[^>]*>/)[0]
	const fill = (piece, index, tag) => piece.replaceAll("{{$index}}", index).replaceAll("{{$tag}}", tag)
	const mine = parseTags(tags)
	const list = galleryTagsFor(collection)
	const isMine = (tag) => mine.includes(tag.toLowerCase())
	const rows = list.map((tag, index) => fill(label, index, tag) + fill(isMine(tag) ? checked : unchecked, index, tag) + fill(text, index, tag) + "</label>").join("")
	const body = list.length == 0 ? note : sentence + options + rows + "</div></div>"
	const value = list.filter(isMine).map((tag) => "#" + tag).join(" ")
	return picker + body + hidden.replace("{{trim $value}}", escapeHTML(value)) + "</div>"
}

// galleryTiles draws a collection's posts for their owner, as qwerty-collection/gallery-tiles.html does,
// or the welcome of qwerty-collection/items-empty.html
function galleryTiles(collection) {
	const posts = postsIn(collection)
	if (posts.length == 0) {
		return `<div class="align-center margin-vertical-xl"><div class="text-2xl margin-none">Your Photo Gallery</div><div class="margin-vertical max-width-512 margin-horizontal-auto">This gallery shows off your photos, newest first.  Each post holds up to 16.  Add your first one now.</div><button class="primary turboclick margin-top-lg" hx-get="/${collection}/add" hx-push-url="false">+ Add Photos</button></div>`
	}
	const tiles = posts.map((post) => {
		const mark = post.files.length > 1 ? `<span class="qwerty-gallery-mark" aria-hidden="true"><i class="bi bi-images"></i></span>` : ""
		// A post seeded with no photo, short of its minimum, draws an empty tile
		const cover = post.files.length > 0 ? `<img src="/${post.id}/attachments/${post.files[0].id}.webp?width=480&height=480" alt="" loading="lazy">` : ""
		return `<div role="button" tabindex="0" class="qwerty-gallery-item hover-trigger turboclick" hx-get="/${post.id}/modal" hx-push-url="false" aria-label="Photo">${cover}${mark}<div class="hover-show pos-absolute-top-right"><button type="button" class="edit-circle turboclick" hx-get="/${post.id}/edit" hx-trigger="click consume" hx-push-url="false" aria-label="Edit" title="Edit"><i class="bi bi-pencil"></i></button></div></div>`
	}).join("")
	return `<div class="qwerty-gallery">${tiles}</div>`
}

// readBody collects a request's body
async function readBody(request) {
	const chunks = []
	for await (const chunk of request) chunks.push(chunk)
	return Buffer.concat(chunks)
}

// formData reads a POST body as htmx sends it, multipart or url-encoded
async function formData(request) {
	const type = request.headers["content-type"] || "application/x-www-form-urlencoded"
	return new Response(await readBody(request), { headers: { "content-type": type } }).formData()
}

// postedFiles returns the files a form posted under the name, leaving out empty fields
function postedFiles(form, name) {
	return form.getAll(name).filter((value) => typeof value != "string" && value.name != "")
}

// inlineError answers as Emissary's WrapInlineError does: 200, retargeted to the form's message span
function inlineError(response, message) {
	response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "HX-Reswap": "innerHTML", "HX-Retarget": "#htmx-response-message" })
	response.end(`<span class="warning">${escapeHTML(message)}</span>`)
}

function htmlResponse(response, body, headers = {}) {
	response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...headers })
	response.end(body)
}

function jsonResponse(response, value) {
	response.writeHead(200, { "Content-Type": "application/json" })
	response.end(JSON.stringify(value))
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// photosAction answers the photos action as edit-attachments does: GET draws the zone's contents, read-only on
// request, and a POST deletes one file, or stores the posted files and applies the posted order, then draws the row
async function photosAction(request, response, post, query) {

	if (request.method != "POST") {
		if (query.get("readonly") == "true") {
			return htmlResponse(response, zone(readOnlyRow(post)))
		}
		return htmlResponse(response, zone(photoRow(post) + controls()))
	}

	const attachmentId = query.get("attachmentId")

	if (attachmentId != null) {
		if (post.files.length - 1 < photoMinimum) {
			return inlineError(response, "At least 1 file is required")
		}
		if (!post.files.some((file) => file.id == attachmentId)) {
			response.writeHead(400)
			return response.end("Attachment is not on this object")
		}
		post.files = post.files.filter((file) => file.id != attachmentId)
		await sleep(200)
		return htmlResponse(response, photoRow(post))
	}

	const form = await formData(request)
	const files = postedFiles(form, "photos")

	// An add past the maximum is refused; a sort adds nothing, so it goes through even when the post is over
	if (files.length > 0 && post.files.length + files.length > photoMaximum) {
		return inlineError(response, `At most ${photoMaximum} files are allowed`)
	}

	for (const file of files) post.files.push(newPhotoFile(file))
	reorderPhotos(post, form.getAll("photos.order"))
	await sleep(200)
	htmlResponse(response, photoRow(post))
}

// stagingAction answers the collection's add with ?action= as Emissary's add-stream does: it runs the named action on
// the unsaved post, which is edit-attachments on photos and nothing else, since create includes only that action. GET
// draws a create form's zone, a POST stores the one posted file under the user and draws its tile alone, and
// ?attachmentId= deletes one staged file and answers nothing
async function stagingAction(request, response, query, collection) {

	// The picker on Add Photos, with nothing checked: the unsaved post has no hashtags yet
	if (query.get("action") == "tag-options" && request.method != "POST") {
		return htmlResponse(response, tagOptions(collection, ""))
	}

	if (query.get("action") != "photos") {
		response.writeHead(400)
		return response.end("The create action does not include this action")
	}

	if (request.method != "POST") {
		return htmlResponse(response, zone(stagingRow(collection) + controls()))
	}

	const attachmentId = query.get("attachmentId")

	if (attachmentId != null) {
		if (!stagedFiles.delete(attachmentId)) {
			response.writeHead(400)
			return response.end("Attachment is not on this object")
		}
		await sleep(200)
		return htmlResponse(response, "")
	}

	const form = await formData(request)
	const posted = [...form.entries()].filter(([, value]) => typeof value != "string" && value.name != "")

	if (posted.length != 1) {
		response.writeHead(400)
		return response.end("One file at a time")
	}

	const [field, upload] = posted[0]
	const file = { ...newPhotoFile(upload), field }
	stagedFiles.set(file.id, file)
	await sleep(200)
	htmlResponse(response, stagedTile(file, collection))
}

// adoptStaged takes the staged files the order names out of staging, in the order named, up to the room left, as the
// create action's include does; a file past the room stays staged
function adoptStaged(order, room) {
	const adopted = []
	for (const id of order) {
		if (adopted.length >= room) break
		const file = stagedFiles.get(id)
		if (file != null) {
			adopted.push({ name: file.name, type: file.type })
			stagedFiles.delete(id)
		}
	}
	return adopted
}

// photoRoute answers the photo spec's pages and actions, and returns false for any other path
async function photoRoute(request, response, path, query) {

	const hex = "[0-9a-f]{24}"
	let match

	// A staged file's preview, and the staged files for a spec to check
	if (path == "/staged") {
		jsonResponse(response, [...stagedFiles.values()])
		return true
	}

	// A photo's preview or slide: a solid-color image of its own
	if ((match = path.match(new RegExp(`^/(?:${hex}|@me)/attachments/(${hex})`)))) {
		const serial = parseInt(match[1].slice(-6), 16)
		response.writeHead(200, { "Content-Type": "image/png" })
		response.end(png(64, 48, [(serial * 70) % 256, (serial * 130) % 256, (serial * 190) % 256]))
		return true
	}

	if ((match = path.match(new RegExp(`^/gallery/(${hex})$`)))) {
		htmlResponse(response, page(read(join(here, "fixtures/gallery.html")).replaceAll("${COLLECTION}", match[1])))
		return true
	}

	if ((match = path.match(new RegExp(`^/(${hex})/tiles$`)))) {
		htmlResponse(response, galleryTiles(match[1]))
		return true
	}

	// The collection's add: the create form in a modal, and the POST that adopts the staged files its order names,
	// and stores any file posted with it, as the create action's include does; with ?action= it runs that action on
	// the unsaved post instead, which is where the widget stages each file before the Save
	if ((match = path.match(new RegExp(`^/(${hex})/add$`)))) {
		if (query.has("action")) {
			await stagingAction(request, response, query, match[1])
			return true
		}
		if (request.method != "POST") {
			htmlResponse(response, photoCreate(match[1]), modalHeaders)
			return true
		}
		// The Save keeps what fits under the maximum, the posted files first, and drops the rest
		const form = await formData(request)
		const posted = postedFiles(form, "photos").slice(0, photoMaximum)
		const files = [...posted, ...adoptStaged(form.getAll("photos.order"), photoMaximum - posted.length)]
		if (files.length < photoMinimum) {
			inlineError(response, "At least 1 file is required")
			return true
		}
		newPhotoPost(match[1], files, form.get("data.tags") ?? "")
		htmlResponse(response, "", { "HX-Trigger": '{"closeModal":"true","refreshPage":"true"}' })
		return true
	}

	// A saved post for a spec to start from, and a post's files for a spec to check
	if (path == "/seed" && request.method == "POST") {
		const body = JSON.parse((await readBody(request)).toString("utf8"))
		jsonResponse(response, newPhotoPost(body.collection, body.files.map((name) => ({ name, type: "image/png" })), body.tags ?? ""))
		return true
	}

	// A gallery's hashtag list, for the picker spec
	if (path == "/lists" && request.method == "POST") {
		const body = JSON.parse((await readBody(request)).toString("utf8"))
		galleryLists.set(body.collection, body.tags)
		jsonResponse(response, body.tags)
		return true
	}

	if ((match = path.match(new RegExp(`^/posts/(${hex})$`))) && photoPosts.has(match[1])) {
		jsonResponse(response, photoPosts.get(match[1]))
		return true
	}

	// Everything below belongs to one saved post
	match = path.match(new RegExp(`^/(${hex})/(modal|edit|photos|tag-options)$`))
	const post = match ? photoPosts.get(match[1]) : undefined

	if (post == null) {
		return false
	}

	switch (match[2]) {

		case "modal":
			htmlResponse(response, photoModal(post), modalHeaders)
			return true

		// Saving keeps the posted hashtags and answers as the edit action does: a 303 to the modal
		case "edit":
			if (request.method == "POST") {
				post.tags = (await formData(request)).get("data.tags") ?? ""
				response.writeHead(303, { "Location": `/${post.id}/modal` })
				response.end()
				return true
			}
			htmlResponse(response, photoEdit(post), modalHeaders)
			return true

		case "photos":
			await photosAction(request, response, post, query)
			return true

		case "tag-options":
			htmlResponse(response, tagOptions(post.collection, post.tags))
			return true
	}

	return false
}

// The Articles in a Custom collection, highest rank first, as their author sees the collection's tab
const articles = [
	{ id: "6ad24ab9c00dfca0c02cd471", token: "an-article", title: "An Article" },
	{ id: "6ad24ab9c00dfca0c02cd472", token: "the-second-article", title: "The Second Article" },
]

// The tags a Photo Gallery lists, in its author's order
const galleryTags = ["travel", "food"]

// concat joins every file in a folder, in name order, as a bundle does
function concat(folder) {
	return readdirSync(folder).filter((name) => !name.startsWith(".")).sort()
		.map((name) => readFileSync(join(folder, name), "utf8")).join("\n")
}

function read(path) {
	return readFileSync(path, "utf8")
}

// stripComments removes HTML comments, as the minifier does before Go parses a view
function stripComments(html) {
	return html.replace(/<!--[\s\S]*?-->/g, "")
}

// icons turns {{icon "name"}} into the Bootstrap icon it renders
function icons(html) {
	return html.replace(/\{\{icon "([^"]+)"\}\}/g, '<i class="bi bi-$1"></i>')
}

// arrow renders episode-arrow-back.html or episode-arrow-next.html: enabled for a neighbor, disabled for none
function arrow(file, neighbor) {
	const source = stripComments(read(join(qwerty, "qwerty-episode", file)))
	const [enabled, disabled] = source.split("{{- else -}}")
	const chosen = neighbor ? enabled : disabled
	return icons(chosen.replace(/\{\{-? ?(if|end)[^}]*\}\}/g, "")).trim()
}

// renderResponses draws a responses.html (the event's or the entry's) with its real partials, through render/main.go,
// which stands in for Emissary's builder only.  The program is built once, before the server starts listening, so the
// first modal a spec opens never waits on `go build`.  Building it on the first request took longer than a spec's
// 5 second expectation on a cold CI runner, and the first spec to open an event modal failed.
const renderer = process.env.QWERTY_RENDERER || (() => {
	const binary = join(mkdtempSync(join(tmpdir(), "qwerty-render-")), "render")
	execFileSync("go", ["build", "-o", binary, "."], { cwd: join(here, "render"), stdio: "inherit" })
	return binary
})()

function renderResponses(file, state) {
	return execFileSync(renderer, [qwerty], { input: JSON.stringify({ template: file, ...state }), encoding: "utf8" })
}

// The summary line Emissary's InteractionSummary writes for a post anyone can reply to and quote
const openSummary = "Anyone can reply · Anyone can quote"

// The quote posts of the Quotes spec: a public one that loads, one that is not public, and a public one whose post
// did not load.  Emissary's QuoteCount counts all three, and its .Quotes shows a visitor only the public ones.
const quoteDocuments = {
	"https://quotes.example/posts/1": { Name: "", Content: "A quote worth reading", Published: "2026-03-04T10:00:00Z", ActorID: "https://quotes.example/@quinn" },
	"https://quotes.example/@quinn": { Name: "Quinn Quoter" },
}
const quoteRows = () => [
	{ QuoteURI: "https://quotes.example/posts/1", QuoterActorID: "https://quotes.example/@quinn", QuoteAuthorizationID: "6ad9000000000000000000b1", QuoteIsPublic: true },
	{ QuoteURI: "https://quotes.example/posts/2", QuoterActorID: "https://quotes.example/@pat", QuoteAuthorizationID: "6ad9000000000000000000b2", QuoteIsPublic: false },
	{ QuoteURI: "https://quotes.example/posts/3", QuoterActorID: "https://quotes.example/@lee", QuoteAuthorizationID: "6ad9000000000000000000b3", QuoteIsPublic: true },
]

// The posts the Quotes spec opens, keyed by id: who is looking, and the quotes that have not been detached
const quotePosts = new Map()

function quotesState(id, tab) {
	const post = quotePosts.get(id)
	return {
		streamId: id,
		permalink: `https://example.social/${id}`,
		tab,
		isAuthor: post.viewer == "author",
		acceptsReplies: true,
		summary: "Anyone can reply · Followers can quote",
		quoteCount: post.quotes.length,
		quotes: post.quotes,
		documents: quoteDocuments,
	}
}

// heading is a title's opening tag, exactly as a modal.html writes it
function heading(file, tag) {
	const match = stripComments(read(join(qwerty, file))).match(new RegExp(`<${tag}[^>]*>`))
	return match[0]
}

// dateCell is the list's date cell from qwerty-collection/items-podcast.html, with the date filled in
function dateCell() {
	const source = stripComments(read(join(qwerty, "qwerty-collection/items-podcast.html")))
	const cell = source.match(/<td class="qwerty-podcast-date[\s\S]*?<\/td>/)[0]
	return cell.replace(/\{\{-? ?\.PublishDate[^}]*\}\}/, "Oct 9, 2025").replace(/\{\{[^}]*\}\}[^<]*<span[^>]*>[^<]*<\/span>\{\{[^}]*\}\}/, "")
}

function episodeModal(index) {
	const episode = episodes[index]
	const above = episodes[index - 1]
	const below = episodes[index + 1]
	const link = (kind, neighbor) => neighbor ? `<a class="qwerty-episode-${kind}" hidden aria-hidden="true" tabindex="-1" href="/${neighbor.id}" data-episode-id="${neighbor.id}" hx-get="/${neighbor.id}/modal" hx-target="aside" hx-push-url="false">${kind}</a>` : ""
	return read(join(here, "fixtures/episode-modal.html"))
		.replaceAll("${H2}", heading("qwerty-episode/modal.html", "h2"))
		.replaceAll("${ID}", episode.id)
		.replaceAll("${TITLE}", episode.title)
		.replaceAll("${BACK}", arrow("episode-arrow-back.html", above))
		.replaceAll("${NEXT}", arrow("episode-arrow-next.html", below))
		.replaceAll("${LINKS}", link("prev", above) + link("next", below))
}

// entryNeighbor is one link of qwerty-timeline-entry/entry-neighbors.html, the modal's previous and next entries
function entryNeighbor(direction, entry) {
	const arrow = `<span class="qwerty-entry-arrow"><i class="bi bi-arrow-${direction == "prev" ? "left" : "right"}"></i></span>`
	const text = `<span class="qwerty-entry-neighbor-text"><span class="text-xs text-gray">${entry.short}</span><span class="qwerty-entry-neighbor-title">${entry.title}</span></span>`
	const next = direction == "next" ? " qwerty-entry-neighbor-next" : ""
	return `<a class="qwerty-entry-neighbor${next} turboclick" data-modal-go="${direction}" href="/${entry.id}" hx-get="/${entry.id}/modal" hx-target="aside" hx-push-url="false">${direction == "prev" ? arrow + text : text + arrow}</a>`
}

function entryModal(index) {
	const entry = entries[index]
	const prev = entries[index - 1]
	const next = entries[index + 1]
	const links = (prev ? entryNeighbor("prev", prev) : "") + (next ? entryNeighbor("next", next) : "")
	return read(join(here, "fixtures/entry-modal.html"))
		.replaceAll("${H1}", heading("qwerty-timeline-entry/modal.html", "h1"))
		.replaceAll("${ID}", entry.id)
		.replaceAll("${TITLE}", entry.title)
		.replaceAll("${DATE}", entry.date)
		.replaceAll("${RESPONSES}", renderResponses("qwerty-timeline-entry/responses.html", { streamId: entry.id, permalink: `https://example.social/${entry.id}`, summary: openSummary }))
		.replaceAll("${NEIGHBORS}", `<div role="navigation" class="qwerty-entry-neighbors" aria-label="Timeline">${links}</div><script src="/.themes/qwerty-theme/carousel" defer></script>`)
}

function eventModal() {
	return read(join(here, "fixtures/event-modal.html"))
		.replaceAll("${H1}", heading("qwerty-event/modal.html", "h1"))
		.replaceAll("${ID}", calendarEvent.id)
		.replaceAll("${TITLE}", calendarEvent.title)
		.replaceAll("${DATE}", calendarEvent.date)
		.replaceAll("${RESPONSES}", renderResponses("qwerty-event/responses.html", { streamId: calendarEvent.id, permalink: `https://example.social/${calendarEvent.id}`, acceptsReplies: true, summary: openSummary }))
}

// modalFor renders the modal of the episode, entry, or event with this id, or "" when there is none
function modalFor(id) {
	const index = episodes.findIndex((episode) => episode.id == id)
	if (index >= 0) {
		return episodeModal(index)
	}
	const entryIndex = entries.findIndex((entry) => entry.id == id)
	if (entryIndex >= 0) {
		return entryModal(entryIndex)
	}
	if (calendarEvent.id == id) {
		return eventModal()
	}
	return ""
}

// listRoute answers the list spec's Save with every value it received, by name, in the order posted
async function listRoute(request, response, path) {

	if (path != "/list" || request.method != "POST") {
		return false
	}

	const posted = {}

	for (const [name, value] of (await formData(request)).entries()) {
		posted[name] = [...(posted[name] || []), value]
	}

	htmlResponse(response, escapeHTML(JSON.stringify(posted)))
	return true
}

// profileTabLink is one tab link of qwerty-common/profile-tabs.html, read from the template, for the collection $tabID on $userID's profile
function profileTabLink(label, tabID, userID, selected) {
	const link = stripComments(read(join(qwerty, "qwerty-common/profile-tabs.html"))).match(/<a [^>]*>/)[0]
	return link.replaceAll("{{$tabID}}", tabID).replaceAll("{{$userID}}", userID)
		.replace(/\{\{if [^}]*\}\}true\{\{else\}\}false\{\{end\}\}/, selected ? "true" : "false") + `${label}</a>`
}

// profileTab is the Articles tab link, selected, for the sorting spec's profile
function profileTab() {
	return profileTabLink("Articles", "articles", "author", true)
}

// profileFrame is qwerty-outbox/outbox.html's element around #profile-tabs, with the script that keeps <main>'s scroll across a swap, if it still has one
function profileFrame(tab) {
	const source = stripComments(read(join(qwerty, "qwerty-outbox/outbox.html")))
	const open = source.match(/<div class="margin-top"(?: script="[^"]*")?>/)[0]
	return `${open}${tab}</div>`
}

// sortForm is qwerty-common/layout.html's sortable branch up to its cards: the form's opening tag, and anything it loads first
function sortForm() {
	const source = stripComments(read(join(qwerty, "qwerty-common/layout.html")))
	const branch = source.split("{{- else -}}")[1].split('{{- template "layout-cards" $cards -}}')[0]
	return branch.replaceAll("{{$class}}", "cols-1").replaceAll("{{$sortURL}}", "/articles/sort").trim()
}

// articleCard is qwerty-common/layout-column.html's card for an Article, with its drag handle and without its pencil
function articleCard(article) {
	const source = stripComments(read(join(qwerty, "qwerty-common/layout-column.html")))
	const link = source.match(/<a href="\/\{\{\.Token\}\}"[^>]*>/)[0].replace("{{.Token}}", article.token)
	const handle = source.match(/\{\{- if \$canSort -\}\}([\s\S]*?)\{\{- end -\}\}/)[1].replace("{{.StreamID}}", article.id)
	return `<div class="pos-relative hover-trigger">${link}${article.title}</a>${icons(handle)}</div>`
}

// profileArticles is the Articles tab, as list.html swaps it into #profile-tabs, in Custom order
function profileArticles() {
	return `<div id="profile-tabs"><div role="tablist" class="pills">${profileTab()}</div>${sortForm()}${articles.map(articleCard).join("")}</form></div>`
}

// tagPills is qwerty-collection/tag-pills.html's row for a collection with $selected open, its row and pills taken from the template
function tagPills(selected, collection = "gallery", profile = "author") {
	const source = stripComments(read(join(qwerty, "qwerty-collection/tag-pills.html")))
	const row = source.match(/<div role="tablist"[^>]*>/)[0]
	const [all, tag] = source.match(/<a [^>]*>[^<]*<\/a>/g)
	const fill = (link, value) => link
		.replace(/\{\{if ne `` \$query\}\}[?&]\{\{\$query\}\}\{\{end\}\}/g, "")
		.replace(/\{\{if eq (``|\.) \$selected\}\}true\{\{else\}\}false\{\{end\}\}/, value == selected ? "true" : "false")
		.replaceAll("{{$collectionID}}", collection)
		.replaceAll("{{$profileTab}}", `/@${profile}?tab=${collection}`)
		.replaceAll("{{. | urlquery}}", encodeURIComponent(value))
		.replaceAll("{{.}}", value)
	return row + fill(all, "") + galleryTags.map((value) => fill(tag, value)).join("") + "</div>"
}

// galleryTab is the gallery's tab, as list.html swaps it into #profile-tabs, with photos taller than the window below the pills
function galleryTab(selected) {
	return `<div id="profile-tabs"><div role="tablist" class="pills"><a role="tab" aria-selected="true">Gallery</a></div>${tagPills(selected)}<div style="height: 2000px">${selected || "All"} photos</div></div>`
}

// essays are an Article collection's posts, tagged with the gallery's tags, few enough that the tab ends above the bottom of the window
const essays = [
	{ token: "on-travel", title: "On Travel", tags: ["travel"] },
	{ token: "on-food", title: "On Food", tags: ["food"] },
	{ token: "on-both", title: "On Both", tags: ["travel", "food"] },
]

// essayCard is qwerty-common/layout-column.html's card for an Article with no image, read from the template
function essayCard(essay) {
	const source = stripComments(read(join(qwerty, "qwerty-common/layout-column.html")))
	const card = source.match(/<a href="\/\{\{\.Token\}\}"[\s\S]*?<\/a>/)[0]
		.replace(/\{\{- if ne "" \.IconURL -\}\}[\s\S]*?\{\{- end -\}\}/, "")
		.replace("{{.Token}}", essay.token)
		.replace("{{.Name}}", essay.title)
		.replace("{{.Description}}", "A summary of the essay.")
		.replace("{{.PublishDate | shortDate}}", "Nov 6, 2026")
	return `<div class="pos-relative hover-trigger">${card}</div>`
}

// columnistTabs is the columnist's tab bar, as list.html draws it: the Essays and Scrapbook collections, with $open selected
function columnistTabs(open) {
	return `<div class="profile-tabs-row flex-row flex-wrap flex-align-center"><div role="tablist" class="pills">${profileTabLink("Essays", "essays", "columnist", open == "essays")}${profileTabLink("Scrapbook", "scrapbook", "columnist", open == "scrapbook")}</div></div>`
}

// essaysTab is an Article collection's tab, as list.html swaps it into #profile-tabs: its pills, then the cards $selected shows, in one column
function essaysTab(selected) {
	const shown = essays.filter((essay) => selected == "" || essay.tags.includes(selected))
	return `<div id="profile-tabs">${columnistTabs("essays")}${tagPills(selected, "essays", "columnist")}<div class="cols-1">${shown.map(essayCard).join("")}</div></div>`
}

// scrapbookTab is the columnist's other collection: no pills, and content taller than the window
function scrapbookTab() {
	return `<div id="profile-tabs">${columnistTabs("scrapbook")}<div style="height: 2000px">The scrapbook</div></div>`
}

// mapPlaces are a Map's places, tagged with the gallery's tags, and far enough apart that one tag's view leaves another place out
const mapPlaces = [
	{ token: "los-angeles", label: "Los Angeles", latitude: 34.05, longitude: -118.24, tags: ["travel"] },
	{ token: "san-francisco", label: "San Francisco", latitude: 37.77, longitude: -122.42, tags: ["food"] },
	{ token: "san-diego", label: "San Diego", latitude: 32.72, longitude: -117.16, tags: ["travel", "food"] },
]

// mapTab is a Map's tab, as list.html swaps it into #profile-tabs: its pills, then items-map.html from its map onward,
// read from the template, with no saved view and the places $selected shows
function mapTab(selected) {
	const shown = mapPlaces.filter((place) => selected == "" || place.tags.includes(selected))
	const markers = shown.map((place) => `<div class="qwerty-map-marker" data-latitude="${place.latitude}" data-longitude="${place.longitude}" data-label="${place.label}" data-modal-url="/${place.token}/modal"></div>`).join("")
	const source = stripComments(read(join(qwerty, "qwerty-collection/items-map.html")))

	// The markers replace the range over $places, which closes with its if's end and then its own
	const map = source.slice(source.indexOf(`<div class="qwerty-map `))
	const start = map.indexOf("{{- range $places -}}")
	const end = map.indexOf("{{- end -}}", map.indexOf("{{- end -}}", start) + 1) + "{{- end -}}".length
	const body = (map.slice(0, start) + markers + map.slice(end))
		.replace("{{$mapTiles.Href}}", "/tiles/{z}/{x}/{y}.png")
		.replace("{{$mapTiles.Description}}", "Tiles")
		.replace("{{if $location.HasGeocode}}{{$location.Latitude}}{{end}}", "")
		.replace("{{if $location.HasGeocode}}{{$location.Longitude}}{{end}}", "")
		.replace("{{.Data `zoom`}}", "")
		.replaceAll("{{$tag}}", selected)
		.replaceAll("{{.StreamID}}", "map")

	// A template change this copy cannot render fails here, not as a wrong map
	const action = body.match(/\{\{[^}]*\}\}/)
	if (action) {
		throw new Error(`items-map.html has an action mapTab does not render: ${action[0]}`)
	}
	return `<div id="profile-tabs"><div role="tablist" class="pills"><a role="tab" aria-selected="true">Map</a></div>${tagPills(selected, "map", "cartographer")}${body}</div>`
}

// mapRoute serves Leaflet's stylesheet, script, and marker images from Emissary's resources, and one gray tile for every map tile
function mapRoute(response, path) {

	const leafletPath = "/.themes/global/resources/leaflet-1.9.4/"
	if (path.startsWith(leafletPath)) {
		const file = join(templates, "theme-global/resources/leaflet-1.9.4", path.slice(leafletPath.length).replaceAll("..", ""))
		const types = { css: "text/css", js: "text/javascript", png: "image/png" }
		if (!existsSync(file)) {
			return false
		}
		response.writeHead(200, { "Content-Type": types[file.split(".").pop()] ?? "application/octet-stream" })
		response.end(readFileSync(file))
		return true
	}

	if (path.startsWith("/tiles/")) {
		response.writeHead(200, { "Content-Type": "image/png" })
		response.end(png(256, 256, [220, 220, 220]))
		return true
	}

	return false
}

// profileUsername is qwerty-outbox/profile-header.html's handle, whose Clipboard behavior copies the full @user@host
function profileUsername() {
	const block = stripComments(read(join(qwerty, "qwerty-outbox/profile-header.html"))).match(/<div id="profile-username"[\s\S]*?<\/div>/)[0]
	return icons(block.replaceAll("{{.Username}}", "author").replaceAll("{{.Hostname}}", "example.social"))
}

// page wraps a body in the shell, with the htmx-config meta that qwerty-theme/page.html carries, if it still does
function page(body) {
	const meta = read(join(qwerty, "qwerty-theme/page.html")).match(/<meta name="htmx-config"[^>]*>/)
	return read(join(here, "fixtures/shell.html")).replace("${HTMX_CONFIG}", meta ? meta[0] : "").replace("${BODY}", body)
}

// visualEditor renders an EditorJS editor template for a new Article, whose content is empty.
// qwerty-article's editor reads ContentEditable (the whole piece, Paywall included); Emissary's reads ContentRaw.
function visualEditor(file) {
	return stripComments(read(file))
		.replaceAll("{{.ContentEditable}}", "")
		.replaceAll("{{.ContentRaw}}", "")
		.replaceAll("{{.StreamID}}", "6ad24ab9c00dfca0c02cd460")
}

// welcomeOpener is qwerty-outbox/outbox.html's after-subscribe opener, read from the template, for the publication "publication".
// It is drawn whatever the query says, because the test asks for the page with ?checkout=complete as a checkout would.
function welcomeOpener() {
	const source = stripComments(read(join(qwerty, "qwerty-outbox/outbox.html")))
	return source.match(/<div hx-get="\/@\{\{\.UserID\}\}\/recommends\?after=subscribe"[^>]*><\/div>/)[0].replaceAll("{{.UserID}}", "publication")
}

// followOpener is qwerty-outbox/outbox.html's listener for a CamperJS follow of this profile, read from the template, for the
// publication "publication" at https://example.test/@publication
function followOpener() {
	const source = stripComments(read(join(qwerty, "qwerty-outbox/outbox.html")))
	return source.match(/<div hidden data-object="\{\{\.Permalink\}\}"[\s\S]*?end"><\/div>/)[0]
		.replaceAll("{{.Permalink}}", "https://example.test/@publication").replaceAll("{{.UserID}}", "publication")
}

// recommendsPosts holds what the Recommends list posted since the spec last read it, for each test by its "recommends" cookie,
// so tests running at once never read each other's posts
const recommendsPosts = new Map()

// recommendsTest reads the test's name for its posts from its cookie
function recommendsTest(request) {
	const match = (request.headers.cookie || "").match(/(?:^|;\s*)recommends=([^;]+)/)
	return match ? match[1] : ""
}

const routes = {
	"/healthz": () => ["text/plain", "ok"],
	"/css": () => ["text/css", [
		concat(join(templates, "theme-global/stylesheet")),
		concat(join(templates, "theme-default/stylesheet")),
		concat(join(qwerty, "qwerty-theme/stylesheet")),
		concat(join(qwerty, "qwerty-outbox/stylesheet")),
		concat(join(qwerty, "qwerty-conversations/stylesheet")),
	].join("\n")],
	"/js/htmx.js": () => ["text/javascript", read(join(templates, "theme-global/resources/htmx-1.9.12/htmx.min.js"))],
	"/js/hyperscript.js": () => ["text/javascript", read(join(templates, "theme-global/resources/hyperscript-0.9.93/_hyperscript.min.js"))],
	"/js/global.js": () => ["text/javascript", concat(join(templates, "theme-global/javascript"))],
	"/hs/global.hs": () => ["text/hyperscript", concat(join(templates, "theme-global/hyperscript"))],
	"/.themes/global/resources/sortable-1.15.7/Sortable.min.js": () => ["text/javascript", read(join(templates, "theme-global/resources/sortable-1.15.7/Sortable.min.js"))],
	"/episode": () => ["text/html", page(`<aside>${episodeModal(0)}</aside>`)],
	"/entry": () => ["text/html", page(`<aside>${entryModal(0)}</aside>`)],
	"/calendar": () => ["text/html", page(`<button id="open-event" hx-get="/${calendarEvent.id}/modal" hx-push-url="false">${calendarEvent.title}</button><aside></aside>`)],
	"/podcast-list": () => ["text/html", page(read(join(here, "fixtures/podcast-list.html")).replace("${DATE}", dateCell()))],
	"/list": () => ["text/html", page(read(join(here, "fixtures/list.html")))],
	"/tabs": () => ["text/html", page(read(join(here, "fixtures/tabs.html")))],
	"/recommends": () => ["text/html", page(read(join(here, "fixtures/recommends.html")))],
	"/@publication": () => ["text/html", page(`<main><h1>The Slow Hour</h1>${welcomeOpener()}</main><aside></aside>`)],
	"/@publication/follow": () => ["text/html", page(`<main><h1>The Slow Hour</h1>
		<div data-camper-object="https://example.test/@publication"><button type="button" data-follow="this">Follow The Slow Hour</button></div>
		<div data-camper-object="https://example.test/@someone-else"><button type="button" data-follow="other">Follow someone else</button></div>
		${followOpener()}</main><aside></aside>`)],
	"/editorjs": () => ["text/html", page(visualEditor(join(qwerty, "qwerty-article/edit-content-editorjs.html")))],
	"/editorjs-emissary": () => ["text/html", page(visualEditor(join(templates, "stream-article-editorjs/editor.html")))],
	"/@author": () => ["text/html", page(`<div hx-target="main" hx-swap="innerHTML"><main>${profileArticles()}</main></div>`)],
	"/articles/list": () => ["text/html", profileArticles()],
	"/@photographer": () => ["text/html", page(`<main><div><div style="height: 300px">The profile's header</div>${galleryTab("")}</div></main>`)],
	"/gallery/list": (url) => ["text/html", galleryTab(url.searchParams.get("tag") || "")],
	"/@columnist": (url) => ["text/html", page(`<main><div><div style="height: 300px">The profile's header</div>${profileFrame(url.searchParams.get("tab") == "scrapbook" ? scrapbookTab() : essaysTab(url.searchParams.get("tag") || ""))}</div></main>`)],
	"/essays/list": (url) => ["text/html", essaysTab(url.searchParams.get("tag") || "")],
	"/scrapbook/list": () => ["text/html", scrapbookTab()],
	"/@cartographer": (url) => ["text/html", page(`<main><div><div style="height: 300px">The profile's header</div>${mapTab(url.searchParams.get("tag") || "")}</div></main>`)],
	"/map/list": (url) => ["text/html", mapTab(url.searchParams.get("tag") || "")],
	"/.themes/qwerty-theme/carousel": () => ["text/javascript", concat(join(qwerty, "qwerty-theme/carousel"))],
	"/.themes/qwerty-theme/podcast": () => ["text/javascript", concat(join(qwerty, "qwerty-theme/podcast"))],
	"/.themes/qwerty-theme/maps": () => ["text/javascript", concat(join(qwerty, "qwerty-theme/maps"))],
	"/.themes/qwerty-theme/streams": () => ["text/javascript", concat(join(qwerty, "qwerty-theme/streams"))],
	"/handle": () => ["text/html", page(profileUsername())],
	...Object.fromEntries(articles.map((article) => [`/${article.token}`, () => ["text/html", `<h1>${article.title}</h1>`]])),
	...Object.fromEntries(essays.map((essay) => [`/${essay.token}`, () => ["text/html", `<h1>${essay.title}</h1>`]])),
}

/******************************************
 * Durable streams (streams.spec.mjs)
 *
 * The notification stream as Emissary's /@me/streams/notifications serves it: catch-up reads and SSE, offsets of
 * 20 digits, 410 for an offset that retention dropped, and the older /@me/sse/notifications route for the
 * fallback. Each test names its own stream in a cookie, so tests running at once never share one.  The
 * conversation stream (conversations.mjs) is served by the same serveStream, with entries of its own.
 ******************************************/

const streamStates = new Map()

// newStreamState is a stream with nothing in it
function newStreamState() {
	return { seq: 0, entries: [], retain: 0, legacy: false, refuseLegacy: 0, legacyOpens: 0, deny: false, failReads: 0, redirect: false, lifetime: 55000, live: new Set(), legacyLive: new Set(), badge: 0, unread: 2, redraws: 0, reads: [] }
}

// streamState returns the test's stream, made on first use
function streamState(id) {
	if (!streamStates.has(id)) {
		streamStates.set(id, newStreamState())
	}
	return streamStates.get(id)
}

// streamID reads the test's stream from its cookie
function streamID(request) {
	const match = (request.headers.cookie || "").match(/(?:^|;\s*)stream=([^;]+)/)
	return match ? match[1] : ""
}

const formatOffset = (sequence) => String(sequence).padStart(20, "0")

// streamBatch is everything after `after`, as a JSON array
function streamBatch(state, after) {
	return JSON.stringify(state.entries.filter((entry) => entry.seq > after))
}

// notificationEntry is an entry of the notification stream
const notificationEntry = (seq) => ({ seq, notificationId: seq.toString(16).padStart(24, "0"), type: "REPLY" })

// streamAppend adds entries (as `entry` makes them from their sequence number) and sends them to every live reader
function streamAppend(state, count, entry = notificationEntry) {
	for (let index = 0; index < count; index++) {
		state.seq++
		state.entries.push(entry(state.seq))
	}
	if (state.retain > 0) {
		state.entries = state.entries.slice(-state.retain)
	}
	for (const reader of state.live) {
		const fresh = state.entries.filter((entry) => entry.seq > reader.after)
		if (fresh.length > 0) {
			reader.response.write(`event: data\ndata: ${JSON.stringify(fresh)}\n\n`)
			reader.after = state.seq
			reader.response.write(`event: control\ndata: ${JSON.stringify({ streamNextOffset: formatOffset(state.seq), streamCursor: "1", upToDate: true })}\n\n`)
		}
	}
	for (const response of state.legacyLive) {
		response.write("data: notification\n\n")
	}
}

function streamRoute(request, response, path, query) {

	// The fixture page: the Notifications badge, taken from navigation-desktop.html itself
	if (path == "/streams") {
		const id = query.get("id")
		streamState(id)
		// ?owner= stands in for the signed-in account, which Emissary writes into data-qwerty-stream-owner
		const owner = (query.get("owner") || "account-a").replace(/[^a-z0-9-]/gi, "")
		// ?catchup=1 asks for the event once on connecting, as the conversation page does
		const catchup = query.get("catchup") == "1" ? ` data-qwerty-stream-catchup="true"` : ""
		const markup = read(join(qwerty, "qwerty-theme/navigation-desktop.html"))
			.match(/<div data-qwerty-stream[\s\S]*?<\/script>/)[0]
			.replace("{{.AuthenticatedID.Hex}}", owner)
			.replace(`data-qwerty-stream-event="qwerty:notifications"`, `data-qwerty-stream-event="qwerty:notifications"${catchup}`)
		response.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store", "Set-Cookie": `stream=${id}; Path=/` })
		response.end(page(`<span id="nav-notifications-badge" data-count="0"></span>${markup}`))
		return true
	}

	// The access fixture: a locked article's subscribe box, taken from view-subscribe.html itself, beside a stand-in
	// for view.html's refreshPage listener, which counts how often the article is redrawn
	if (path == "/access") {
		const id = query.get("id")
		streamState(id)
		const markup = read(join(qwerty, "qwerty-article/view-subscribe.html"))
			.match(/<div hidden\s+data-qwerty-stream[\s\S]*?<\/script>/)[0]
		const article = `<div id="article" data-count="0" hx-get="/access/article" hx-trigger="refreshPage from:window" hx-swap="outerHTML" hx-push-url="false"></div>`
		response.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store", "Set-Cookie": `stream=${id}; Path=/` })
		response.end(page(`${article}${markup}`))
		return true
	}

	// view.html's refreshPage redraws the article; this counts each redraw
	if (path == "/access/article") {
		const state = streamState(streamID(request))
		state.redraws++
		response.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" })
		response.end(`<div id="article" data-count="${state.redraws}" hx-get="/access/article" hx-trigger="refreshPage from:window" hx-swap="outerHTML" hx-push-url="false"></div>`)
		return true
	}

	// The test's controls: append entries, change settings, read what the server saw
	if (path == "/streams/append") {
		streamAppend(streamState(query.get("id")), Number(query.get("count") || 1))
		response.writeHead(204)
		response.end()
		return true
	}

	// A User with two unread notifications reads them all from another page.  As Emissary does, an entry is
	// appended only when the read cleared something, and a bulk read's entry names no notification.
	if (path == "/streams/read") {
		const state = streamState(streamID(request))
		if (state.unread > 0) {
			state.unread = 0
			streamAppend(state, 1, (seq) => ({ seq }))
		}
		response.writeHead(204)
		response.end()
		return true
	}

	// Another page deletes one notification.  An entry is appended only for a row that was unread.
	if (path == "/streams/delete") {
		const state = streamState(streamID(request))
		if (query.get("unread") == "1" && state.unread > 0) {
			state.unread--
			streamAppend(state, 1)
		}
		response.writeHead(204)
		response.end()
		return true
	}

	if (path == "/streams/config") {
		const state = streamState(query.get("id"))
		if (query.has("legacy")) state.legacy = query.get("legacy") == "1"
		// ?refuselegacy=N answers the next N opens of the older route with a 429 and Retry-After: 15, as Emissary does
		if (query.has("refuselegacy")) state.refuseLegacy = Number(query.get("refuselegacy"))
		if (query.has("deny")) state.deny = query.get("deny") == "1"
		if (query.has("retain")) state.retain = Number(query.get("retain"))
		if (query.has("lifetime")) state.lifetime = Number(query.get("lifetime"))
		if (query.has("redirect")) state.redirect = query.get("redirect") == "1"
		// ?failreads=N answers the next N plain reads with a 500, as a server that is briefly down does
		// ?dropLegacy=1 ends the older route's open connections, and the browser reconnects them by itself
		if (query.get("dropLegacy") == "1") for (const live of state.legacyLive) live.end()
		if (query.has("failreads")) state.failReads = Number(query.get("failreads"))
		response.writeHead(204)
		response.end()
		return true
	}

	if (path == "/streams/stats") {
		const state = streamState(query.get("id"))
		response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
		response.end(JSON.stringify({ badge: state.badge, unread: state.unread, redraws: state.redraws, reads: state.reads, live: state.live.size, legacyLive: state.legacyLive.size, legacyOpens: state.legacyOpens, seq: state.seq }))
		return true
	}

	// The badge the stream's event refreshes
	if (path == "/@me/notifications/badge") {
		const state = streamState(streamID(request))
		state.badge++
		response.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" })
		// As navigation-desktop.html does: the badge is hidden once nothing is unread
		response.end(`<span id="nav-notifications-badge" class="${state.unread > 0 ? "" : "hide"}" data-count="${state.badge}"></span>`)
		return true
	}

	// The older Emissary's plain SSE route
	if (path == "/@me/sse/notifications") {
		serveLegacyStream(streamState(streamID(request)), request, response)
		return true
	}

	// The notification stream and the access stream are served alike: the access stream's entries are only ever
	// counted, so it shares the test's state
	if (path != "/@me/streams/notifications" && path != "/@guest/streams/access") {
		return false
	}

	const state = streamState(streamID(request))

	// An expired session: Emissary's error handler redirects to the sign-in page, which fetch follows to a page that is no stream
	if (state.redirect) {
		response.writeHead(303, { Location: `/signin?next=${encodeURIComponent(request.url)}`, "Cache-Control": "no-store" })
		response.end()
		return true
	}

	serveStream(state, request, response, query)
	return true
}

// serveLegacyStream is the older Emissary's plain SSE route: one "data:" nudge per append
function serveLegacyStream(state, request, response) {
	state.legacyOpens++
	if (state.refuseLegacy > 0) {
		state.refuseLegacy--
		response.writeHead(429, { "Retry-After": "15", "Cache-Control": "no-store" })
		return response.end()
	}
	response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" })
	response.write(": open\n\n")
	state.legacyLive.add(response)
	request.on("close", () => state.legacyLive.delete(response))
}

// serveStream answers one read of a stream as Emissary's stream routes do: JSON from an offset, or SSE with live=sse
function serveStream(state, request, response, query) {
	const offset = query.get("offset") || "-1"
	const live = query.get("live") || ""
	state.reads.push(`offset=${offset}${live ? "&live=" + live : ""}`)

	// A visitor without a guest Identity: Emissary answers the access stream with a bare 401
	if (state.deny) {
		response.writeHead(401, { "Cache-Control": "no-store" })
		response.end()
		return
	}

	if (state.failReads > 0 && live != "sse") {
		state.failReads--
		response.writeHead(500, { "Cache-Control": "no-store" })
		response.end("unavailable")
		return
	}

	// An Emissary without the stream
	if (state.legacy) {
		response.writeHead(404)
		response.end("not found")
		return
	}

	let after = 0

	if (offset == "now") {
		after = state.seq
	} else if (/^\d{20}$/.test(offset)) {
		after = Number(offset)
	} else if (offset != "-1") {
		response.writeHead(400)
		response.end("bad offset")
		return
	}

	const earliest = state.entries.length > 0 ? state.entries[0].seq : 0

	if (after > state.seq || (earliest > 0 && after + 1 < earliest)) {
		response.writeHead(410, { "Cache-Control": "no-store" })
		response.end("gone")
		return
	}

	if (live == "sse") {
		response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" })
		const batch = JSON.parse(streamBatch(state, after))
		if (batch.length > 0) {
			response.write(`event: data\ndata: ${JSON.stringify(batch)}\n\n`)
		}
		response.write(`event: control\ndata: ${JSON.stringify({ streamNextOffset: formatOffset(state.seq), streamCursor: "1", upToDate: true })}\n\n`)
		const reader = { response, after: state.seq }
		state.live.add(reader)
		const timer = setTimeout(() => response.end(), state.lifetime)
		request.on("close", () => {
			clearTimeout(timer)
			state.live.delete(reader)
		})
		return
	}

	response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store", "Stream-Next-Offset": formatOffset(state.seq), "Stream-Up-To-Date": "true" })
	response.end(offset == "now" ? "[]" : streamBatch(state, after))
}

/******************************************
 * Polls (poll.spec.mjs)
 *
 * One Note in the Notes tab, with a poll that loads in place from the Note's poll action, as notes-list.html
 * draws it.  A GET answers with the ballot and a POST with the results, as Emissary's poll action does
 * (vote-poll, then view-html).  Each test names its own poll state in a cookie, so tests running at once never
 * share one.  The row's modal counts its opens, so a spec can prove that voting never opens it.
 ******************************************/

const pollNoteID = "6ad8b0000000000000000001"
const pollStates = new Map()

// pollState returns the test's poll state, made on first use
function pollState(request) {
	const match = (request.headers.cookie || "").match(/(?:^|;\s*)poll=([^;]+)/)
	const id = match ? match[1] : ""
	if (!pollStates.has(id)) {
		pollStates.set(id, { votes: [], modalOpens: 0 })
	}
	return pollStates.get(id)
}

// pollNoteRow is one Note's row, with its poll placeholder taken from notes-list.html itself
function pollNoteRow() {
	const source = stripComments(read(join(qwerty, "qwerty-collection/notes-list.html")))
	const placeholder = source.match(/<div class="qwerty-note-poll"[\s\S]*?<\/div>/)[0].replaceAll("{{.Token}}", pollNoteID)
	return `<div class="reading-column margin-top-xl card border padding"><div class="h-feed">
		<div class="flex-row qwerty-note pos-relative hover-trigger h-entry">
			<div id="note-row" hx-get="/${pollNoteID}/modal" hx-push-url="false" role="button" tabindex="0" class="flex-grow flex-row clickable turboclick">
				<div class="flex-shrink-0 qwerty-note-avatar hide sm:show"><div class="circle width-48 flex-center"><i class="bi bi-person"></i></div></div>
				<div class="flex-grow"><div class="e-content"><p>Tea or coffee?</p></div><div class="text-sm text-gray"><span class="dt-published">2 hours ago</span></div></div>
			</div>
			${icons(placeholder)}
		</div>
	</div></div>`
}

async function pollRoute(request, response, path) {

	// ?modal=1 also draws the same poll in the Note's modal, over the list, as the page does when the
	// Note is open: two copies of one poll on one page
	if (path == "/notes-poll") {
		const modal = new URL(request.url, "http://x").searchParams.get("modal") == "1"
		const aside = modal ? `<div id="modal"><div id="modal-window">${icons(read(join(here, "fixtures/poll-ballot.html")))}</div></div>` : ""
		response.writeHead(200, { "Content-Type": "text/html" })
		response.end(page(`<main>${pollNoteRow()}</main><aside>${aside}</aside>`))
		return true
	}

	if (path == "/notes-poll/stats") {
		response.writeHead(200, { "Content-Type": "application/json" })
		response.end(JSON.stringify(pollState(request)))
		return true
	}

	if (path == `/${pollNoteID}/modal`) {
		pollState(request).modalOpens++
		response.writeHead(200, { "Content-Type": "text/html", ...modalHeaders })
		response.end(`<div id="modal"><div id="modal-window">The Note</div></div>`)
		return true
	}

	if (path == `/${pollNoteID}/poll`) {
		if (request.method == "POST") {
			let body = ""
			for await (const chunk of request) body += chunk
			pollState(request).votes.push(new URLSearchParams(body).getAll("choice"))
			response.writeHead(200, { "Content-Type": "text/html" })
			response.end(icons(read(join(here, "fixtures/poll-results.html"))))
			return true
		}
		response.writeHead(200, { "Content-Type": "text/html" })
		response.end(icons(read(join(here, "fixtures/poll-ballot.html"))))
		return true
	}

	return false
}

const conversationsRoute = conversations({ page, render: (state) => renderResponses("", state), formData, stream: { newState: newStreamState, append: streamAppend, serve: serveStream, serveLegacy: serveLegacyStream } })

createServer(async (request, response) => {
	const url = new URL(request.url, "http://x")
	const path = url.pathname

	// The photo gallery, its posts, and their photos action
	if (await photoRoute(request, response, path, url.searchParams)) {
		return
	}

	// A Note's poll in the Notes tab
	if (await pollRoute(request, response, path)) {
		return
	}

	// The conversation view and its steps
	if (await conversationsRoute(request, response, path, url.searchParams)) {
		return
	}

	// The list spec's Save
	if (await listRoute(request, response, path)) {
		return
	}

	// The durable notification stream, its fallback, and the streams spec's controls
	if (streamRoute(request, response, path, url.searchParams)) {
		return
	}

	// The bootstrap icons, as static files
	if (path.startsWith("/icons/")) {
		const file = join(templates, "theme-global/resources/bootstrap-icons-1.13.1", path.slice(7).replace(/\.\./g, ""))
		if (existsSync(file)) {
			response.writeHead(200, { "Content-Type": file.endsWith(".css") ? "text/css" : "font/woff2" })
			return response.end(readFileSync(file))
		}
	}

	// Leaflet and the map tiles
	if (mapRoute(response, path)) {
		return
	}

	// An episode's, an entry's, or the event's modal, with the headers Emissary's as-modal sends
	const modal = path.match(/^\/([0-9a-f]{24})\/modal$/)
	const modalBody = modal ? modalFor(modal[1]) : ""
	if (modalBody != "") {
		response.writeHead(200, { "Content-Type": "text/html", "HX-Retarget": "aside", "HX-Reswap": "innerHTML", "HX-Push-Url": "false" })
		return response.end(modalBody)
	}

	// The Quotes spec's post, as its author or as a visitor (?viewer=), drawn by the real response templates
	if (path == "/quotes" && request.method == "GET") {
		const id = url.searchParams.get("id")
		if (!/^[0-9a-f]{24}$/.test(id || "")) {
			response.writeHead(400)
			return response.end("id must be 24 hex digits")
		}
		quotePosts.set(id, { viewer: url.searchParams.get("viewer") == "author" ? "author" : "visitor", quotes: quoteRows() })
		return htmlResponse(response, page(`<main>${renderResponses("qwerty-event/responses.html", quotesState(id, ""))}</main><aside></aside>`))
	}

	// One of that post's tabs, redrawn in place; and its Interactions sheet, which as-modal sends to the <aside>
	const quotePost = path.match(/^\/([0-9a-f]{24})\/(responses|interactions|detach-quote)$/)
	if (quotePost && quotePosts.has(quotePost[1])) {
		const [, id, action] = quotePost
		if (action == "responses") {
			return htmlResponse(response, renderResponses("qwerty-event/responses.html", quotesState(id, url.searchParams.get("tab") || "")))
		}
		if (action == "interactions") {
			return htmlResponse(response, `<div id="interactions-sheet">Interactions</div>`, modalHeaders)
		}

		// Detach revokes the posted quote, but only for the post's author, and draws the Quotes tab again with a 303
		const post = quotePosts.get(id)
		if (request.method != "POST" || post.viewer != "author") {
			request.resume()
			response.writeHead(403)
			return response.end("forbidden")
		}
		const posted = (await formData(request)).get("quoteAuthorizationId")
		post.quotes = post.quotes.filter((quote) => quote.QuoteAuthorizationID != posted)
		response.writeHead(303, { "Location": `/${id}/responses?tab=quotes` })
		return response.end()
	}

	// Saving an episode answers as its edit action does: a 303 to its modal, with no closeModal event
	const save = path.match(/^\/([0-9a-f]{24})\/edit$/)
	if (save && request.method == "POST") {
		request.resume()
		response.writeHead(303, { "Location": `/${save[1]}/modal` })
		return response.end()
	}

	// The after-subscribe sheet: the Recommends modal, with the headers as-modal sends
	if (path == "/@publication/recommends" && url.searchParams.get("after") == "subscribe") {
		return htmlResponse(response, read(join(here, "fixtures/recommends-modal.html")), modalHeaders)
	}

	// The list after a Fediverse follow, as the recommends action draws it with ?after=follow
	if (path == "/@publication/recommends" && url.searchParams.get("after") == "follow") {
		return htmlResponse(response, read(join(here, "fixtures/recommends-follow-modal.html")), modalHeaders)
	}

	// The Recommends settings list, and the Collections you are in: each change keeps what it posted, by name and in order, and answers with nothing to swap
	const recommends = path.match(/^\/@me\/(?:recommends-(sort|update|delete)|(featured-in-remove))$/)
	if (recommends && request.method == "POST") {
		const posted = {}
		for (const [name, value] of (await formData(request)).entries()) {
			posted[name] = [...(posted[name] || []), value]
		}
		const key = recommendsTest(request)
		recommendsPosts.set(key, [...(recommendsPosts.get(key) || []), { action: recommends[1] || recommends[2], posted }])
		response.writeHead(200, { "HX-Reswap": "none" })
		return response.end()
	}

	if (path == "/recommends/posts") {
		const key = recommendsTest(request)
		const body = JSON.stringify(recommendsPosts.get(key) || [])
		recommendsPosts.delete(key)
		response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
		return response.end(body)
	}

	// Posting a new order answers as Emissary's sort step does, with nothing to swap
	if (path == "/articles/sort" && request.method == "POST") {
		request.resume()
		response.writeHead(200, { "HX-Reswap": "none" })
		return response.end()
	}

	if (routes[path]) {
		const [type, body] = routes[path](url)
		response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" })
		return response.end(body)
	}

	response.writeHead(404)
	response.end("not found")
}).listen(port, "127.0.0.1", () => console.log(`fixtures on http://127.0.0.1:${port}`))
