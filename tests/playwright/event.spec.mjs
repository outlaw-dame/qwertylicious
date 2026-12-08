// The Calendar event modal: its title keeps one size while it opens, and its responses bar uses one font size.
// Each runs in Chromium and WebKit, light and dark (playwright.config.mjs).
import { test, expect } from "@playwright/test"
import { modalSettled } from "./helpers.mjs"

// openEvent opens the event's modal from its calendar and waits for the Modal behavior to finish opening it
async function openEvent(page) {
	await page.locator("#open-event").click()
	await expect(page.locator("#modal.ready")).toBeVisible()
	await modalSettled(page)
}

test.describe("calendar event modal", () => {

	test("the title keeps one size while the modal opens", async ({ page }) => {
		await page.goto("/calendar")

		// Sample the title's size on every frame, from before the click until the modal has settled.  The sampling stops
		// when the test says so, never after a fixed time: under load the modal can arrive after any deadline, which
		// left no samples at all.
		await page.evaluate(() => {
			window.sizes = []
			window.sampling = true
			const tick = () => {
				const title = document.querySelector("#modal h1")
				if (title) window.sizes.push(getComputedStyle(title).fontSize)
				if (window.sampling) requestAnimationFrame(tick)
			}
			requestAnimationFrame(tick)
		})
		await openEvent(page)

		// Keep watching for 800ms and at least 10 frames after the modal settles, so a late resize is still caught
		const sizes = await page.evaluate(async () => {
			const start = performance.now()
			for (let frame = 0; frame < 10 || performance.now() - start < 800; frame++) await new Promise(requestAnimationFrame)
			window.sampling = false
			return window.sizes
		})
		expect(sizes.length).toBeGreaterThan(0)
		expect(new Set(sizes), `sizes seen: ${[...new Set(sizes)].join(", ")}`).toEqual(new Set([sizes.at(-1)]))
	})

	test("the Reply, Like, Boost, and Share buttons use the same font size as the tabs beside them", async ({ page }) => {
		await page.goto("/calendar")
		await openEvent(page)

		const sizes = await page.locator("#modal .qwerty-responses-row").evaluate((row) => ({
			buttons: [...row.querySelectorAll("button")].map((button) => getComputedStyle(button).fontSize),
			tabs: [...row.querySelectorAll("[role=tab]")].map((tab) => getComputedStyle(tab).fontSize),
		}))
		// Reply, Like, and Boost each draw a second, hidden button for CamperJS, beside "Manage Accounts" and Share
		expect(sizes.buttons.length).toBeGreaterThanOrEqual(4)
		expect(sizes.tabs).toHaveLength(4)
		expect(new Set([...sizes.buttons, ...sizes.tabs]), `buttons ${sizes.buttons.join(", ")}; tabs ${sizes.tabs.join(", ")}`).toEqual(new Set([sizes.tabs[0]]))
	})

	test("the Quotes tab sits with the others, and one line says who can reply and quote", async ({ page }) => {
		await page.goto("/calendar")
		await openEvent(page)

		await expect(page.locator("#modal .qwerty-responses-row [role=tab]").last()).toHaveText("0 Quotes")
		await expect(page.locator("#modal .qwerty-interactions")).toHaveText("Anyone can reply · Anyone can quote")
	})
})
