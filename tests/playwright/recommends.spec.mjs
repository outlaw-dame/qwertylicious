// A publication's Recommends list in Settings: each change posts only what it means to (see AGENTS.md, "A publication's
// Recommends list is Emissary's"), an opted-out row is drawn in a recessed box with no border, each shown row says whether
// other servers see it, and Remove me from a Collection on another server posts only that agreement.
// Each runs in Chromium and WebKit, light and dark (playwright.config.mjs).
import { test, expect } from "@playwright/test"
import { rgba } from "./helpers.mjs"

// posts reads what the list posted since the last read, as [{action, posted: {name: [values]}}]
async function posts(page) {
	return (await page.request.get("/recommends/posts")).json()
}

// waitForPost waits for the list to post to one of its actions
function waitForPost(page, action) {
	return page.waitForResponse((response) => response.url().endsWith(`/@me/recommends-${action}`) && response.request().method() == "POST")
}

test.describe("recommends settings", () => {

	// Each test names its own posts in a cookie, which the page's requests and the spec's reads both carry
	test.beforeEach(async ({ page, context }, testInfo) => {
		await context.addCookies([{ name: "recommends", value: testInfo.testId, url: testInfo.project.use.baseURL }])
		await page.goto("/recommends")
	})

	test("a new order posts the rows' ids alone, in the order on screen", async ({ page }) => {
		const posted = waitForPost(page, "sort")

		// Move the last row to the top, as a drag does, then fire Sortable's update event
		await page.locator("tbody").evaluate((tbody) => {
			tbody.prepend(tbody.querySelector("[data-row=marco]"))
			tbody.dispatchEvent(new CustomEvent("update", { bubbles: true }))
		})
		await posted

		const [sort] = await posts(page)
		expect(sort.action).toBe("sort")
		expect(sort.posted).toEqual({ recommendationId: ["r-marco", "r-noor", "r-theo", "r-ida"] })
	})

	test("a row's note posts that row's id and note, and nothing of the other rows", async ({ page }) => {
		const row = page.locator("[data-row=theo]")
		await row.getByLabel("Your note").fill("Start with the desk essay.")

		const posted = waitForPost(page, "update")
		await row.getByRole("button", { name: "Save note" }).click()
		await posted

		const [update] = await posts(page)
		expect(update.action).toBe("update")
		expect(update.posted).toEqual({ recommendationId: ["r-theo"], note: ["Start with the desk essay."] })
	})

	test("removing an opted-out row posts only its id", async ({ page }) => {
		const posted = waitForPost(page, "delete")
		await page.locator("[data-row=marco] .recommends-notice").getByRole("button", { name: "Remove" }).click()
		await posted

		const [remove] = await posts(page)
		expect(remove.action).toBe("delete")
		expect(remove.posted).toEqual({ recommendationId: ["r-marco"] })
	})

	test("each shown row says whether other servers see it too, and an opted-out row does not", async ({ page }) => {
		await expect(page.locator("[data-row=noor] .recommends-consent")).toHaveAttribute("data-consent", "authorized")
		await expect(page.locator("[data-row=theo] .recommends-consent")).toHaveAttribute("data-consent", "pending")
		await expect(page.locator("[data-row=theo] .recommends-consent")).toContainText("Shown here meanwhile")
		await expect(page.locator("[data-row=marco] .recommends-consent")).toHaveCount(0)
	})

	test("only a listed member who is off search engines carries the not-read notice", async ({ page }) => {
		const notice = page.locator("[data-row=ida] .recommends-consent")
		await expect(notice).toHaveAttribute("data-consent", "not-read")
		await expect(notice).toContainText("not read into saved Collections")
		await expect(notice).toContainText("It is still on your list.")
		// The row stays a normal one: it can still be edited and removed
		await expect(page.locator("[data-row=ida]").getByRole("button", { name: "Save note" })).toBeVisible()
		for (const row of ["noor", "theo", "marco"]) {
			await expect(page.locator(`[data-row=${row}]`).getByText("not read into saved Collections")).toHaveCount(0)
		}
	})

	test("Remove me from a Collection on another server posts only that agreement's id, after a confirm", async ({ page }) => {
		const posted = page.waitForResponse((response) => response.url().endsWith("/@me/featured-in-remove") && response.request().method() == "POST")
		// The confirm must appear and name the Collection; accepting it is what sends the post
		const dialog = page.waitForEvent("dialog").then(async (dialog) => {
			expect(dialog.type()).toBe("confirm")
			expect(dialog.message()).toContain("Local news")
			await dialog.accept()
		})
		await page.getByRole("button", { name: "Remove me from Local news" }).click()
		await dialog
		await posted

		const [remove] = await posts(page)
		expect(remove.action).toBe("featured-in-remove")
		expect(remove.posted).toEqual({ featureAuthorizationId: ["fa-2"] })
	})

	test("an opted-out row sits in a recessed box with no border, unlike the card around it", async ({ page }) => {
		const notice = page.locator(".recommends-notice")
		await expect(notice).toBeVisible()
		await expect(notice).toContainText("Others don’t see them here")

		const box = await notice.evaluate((element) => {
			const style = getComputedStyle(element)
			return { border: style.borderTopWidth, radius: parseFloat(style.borderTopLeftRadius), display: style.display }
		})
		expect(box.border).toBe("0px")
		expect(box.radius).toBeGreaterThan(0)
		expect(box.display).toBe("flex")

		const [noticeColor, cardColor] = [await rgba(notice), await rgba(page.locator(".card"))]
		expect(noticeColor[3]).toBeGreaterThan(0)
		expect(noticeColor.slice(0, 3)).not.toEqual(cardColor.slice(0, 3))
	})
})

test.describe("after subscribing", () => {

	test("a checkout that returns with ?checkout=complete opens the sheet once, with nothing picked", async ({ page }) => {
		await page.goto("/@publication?tab=articles&checkout=complete")

		const modal = page.locator("#modal")
		await expect(modal.getByRole("heading", { name: "The Slow Hour recommends" })).toBeVisible()
		await expect(modal).toContainText("You’re subscribed to The Slow Hour")

		// Nothing is ticked or pre-selected: one Subscribe per publication, and no checkbox anywhere
		await expect(modal.getByRole("link", { name: /^Subscribe to / })).toHaveCount(2)
		await expect(modal.locator("input[type=checkbox]")).toHaveCount(0)

		// The address loses ?checkout= and keeps everything else, so a reload does not open the sheet again
		await expect(page).toHaveURL(/\/@publication\?tab=articles$/)

		await modal.getByRole("button", { name: "Done" }).click()
		await expect(page.getByRole("heading", { name: "The Slow Hour recommends" })).toHaveCount(0)
	})
})

test.describe("after a Fediverse follow", () => {

	// intent fires camper:intent from a button, as CamperJS does before it opens the visitor's own server
	async function intent(page, which, kind) {
		await page.locator(`[data-follow=${which}]`).evaluate((button, kind) => {
			button.dispatchEvent(new CustomEvent("camper:intent", { bubbles: true, cancelable: true, detail: { url: "https://home.example/follow", intent: kind, username: "@reader@home.example" } }))
		}, kind)
	}

	test("following this profile opens its recommendations, worded so the follow is not claimed done", async ({ page }) => {
		await page.goto("/@publication/follow")
		await intent(page, "this", "follow")

		const modal = page.locator("#modal")
		await expect(modal.getByRole("heading", { name: "The Slow Hour recommends" })).toBeVisible()
		await expect(modal).toContainText("Finish following The Slow Hour in the window that opened")
		await expect(modal).not.toContainText("You’re subscribed")
		await expect(modal.locator("input[type=checkbox]")).toHaveCount(0)
	})

	test("another profile's follow, or an intent that is not a follow, opens nothing", async ({ page }) => {
		const requests = []
		page.on("request", (request) => { if (request.url().includes("/recommends")) requests.push(request.url()) })
		await page.goto("/@publication/follow")

		await intent(page, "other", "follow")
		await intent(page, "this", "like")
		await page.waitForTimeout(800)

		expect(requests).toEqual([])
		await expect(page.locator("#modal")).toHaveCount(0)
	})
})
