// Who can quote a post: the Quotes tab, the Detach form, and the Interactions button, drawn by the real
// qwerty-event/responses.html and qwerty-replies partials (render/main.go stands in for Emissary's builder only);
// and the Interactions sheet and Edit Artifact forms, which are form definitions, read from the real template.hjson files.
// Each runs in Chromium and WebKit, light and dark (playwright.config.mjs).
import { test, expect } from "@playwright/test"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import Hjson from "hjson"

const qwerty = join(dirname(fileURLToPath(import.meta.url)), "../..")

// One post's id per test and project, so tests running at once never share a post
let serial = 0
function postID(testInfo) {
	serial++
	return (testInfo.workerIndex.toString(16) + serial.toString(16)).padStart(24, "a")
}

test.describe("a post's Quotes tab", () => {

	test("its author sees every quote, counted and listed, and one whose post did not load shows the quoter's address", async ({ page }, testInfo) => {
		await page.goto(`/quotes?viewer=author&id=${postID(testInfo)}`)
		const tab = page.getByRole("tab", { name: /Quote/ })
		await expect(tab).toHaveText("3 Quotes")

		await tab.click()
		await expect(page.getByRole("tab", { name: /Quote/ })).toHaveAttribute("aria-selected", "true")
		await expect(page.locator(".qwerty-quote")).toHaveCount(3)
		await expect(page.locator(".qwerty-quote").first()).toContainText("Quinn Quoter")
		await expect(page.locator(".qwerty-quote").first()).toContainText("A quote worth reading")
		await expect(page.locator(".qwerty-quote").nth(2)).toContainText("https://quotes.example/@lee")
	})

	test("a visitor's count and list agree, and neither shows a quote that is not public", async ({ page }, testInfo) => {
		await page.goto(`/quotes?viewer=visitor&id=${postID(testInfo)}`)
		const tab = page.getByRole("tab", { name: /Quote/ })
		await expect(tab).toHaveText("2 Quotes")

		await tab.click()
		await expect(page.locator(".qwerty-quote")).toHaveCount(2)
		await expect(page.locator("#modal, main")).not.toContainText("@pat")
		await expect(page.getByText("No quotes yet.")).toHaveCount(0)
		await expect(page.getByRole("button", { name: /Detach/ })).toHaveCount(0)
	})

	test("a visitor gets the summary as text, not as a button", async ({ page }, testInfo) => {
		await page.goto(`/quotes?viewer=visitor&id=${postID(testInfo)}`)
		await expect(page.locator(".qwerty-interactions")).toHaveText("Anyone can reply · Followers can quote")
		await expect(page.locator("button.qwerty-interactions")).toHaveCount(0)
	})

	test("Detach asks first, takes the quote out of the list, and stays on the Quotes tab", async ({ page }, testInfo) => {
		await page.goto(`/quotes?viewer=author&id=${postID(testInfo)}`)
		await page.getByRole("tab", { name: /Quote/ }).click()
		await expect(page.locator(".qwerty-quote")).toHaveCount(3)

		// Dismissing the confirm leaves the quote alone
		page.once("dialog", (dialog) => dialog.dismiss())
		await page.getByRole("button", { name: "Detach my post from this quote" }).first().click()
		await expect(page.locator(".qwerty-quote")).toHaveCount(3)

		let message = ""
		page.once("dialog", (dialog) => { message = dialog.message(); dialog.accept() })
		await page.getByRole("button", { name: "Detach my post from this quote" }).first().click()
		await expect(page.locator(".qwerty-quote")).toHaveCount(2)
		expect(message).toContain("The quote stays, without your post.")
		await expect(page.getByRole("tab", { name: /Quote/ })).toHaveText("2 Quotes")
		await expect(page.getByRole("tab", { name: /Quote/ })).toHaveAttribute("aria-selected", "true")
		await expect(page.locator(".qwerty-quote").first()).not.toContainText("Quinn Quoter")
	})
})

test.describe("the Interactions button", () => {

	test("says what it opens, and its name keeps the summary it shows", async ({ page }, testInfo) => {
		await page.goto(`/quotes?viewer=author&id=${postID(testInfo)}`)
		const button = page.locator("button.qwerty-interactions")
		await expect(button).toHaveAttribute("aria-haspopup", "dialog")
		await expect(page.getByRole("button", { name: "Anyone can reply · Followers can quote. Change who can reply and quote." })).toBeVisible()
		await expect(button).toContainText("Anyone can reply · Followers can quote")
	})

	test("opens its sheet in the modal area, not in the place of the responses it sits in", async ({ page }, testInfo) => {
		await page.goto(`/quotes?viewer=author&id=${postID(testInfo)}`)
		await page.locator("button.qwerty-interactions").click()

		// as-modal answers with HX-Retarget and HX-Reswap, which win over the hx-target and hx-swap the button inherits
		await expect(page.locator("aside #interactions-sheet")).toBeVisible()
		await expect(page.locator(".qwerty-responses button.qwerty-interactions")).toBeVisible()
		await expect(page.getByRole("tab", { name: /Quote/ })).toBeVisible()
	})
})

// The form definitions are read as data: every object of the tree, with the path to it
function* walk(node, trail = []) {
	if (node && typeof node == "object") {
		yield [node, trail]
		for (const [key, child] of Object.entries(node)) yield* walk(child, [...trail, key])
	}
}

const definition = (folder) => Hjson.parse(readFileSync(join(qwerty, folder, "template.hjson"), "utf8"))

// Every edit step whose form has a "quotePolicy" select: {file, step, select, form}
function quoteForms() {
	const found = []
	for (const folder of ["qwerty-replies", "qwerty-article", "qwerty-collection"]) {
		for (const [node] of walk(definition(folder))) {
			if ((node.do == "edit") && node.form) {
				const select = [...walk(node.form)].map(([child]) => child).find((child) => child.path == "quotePolicy")
				if (select) found.push({ folder, step: node, select, form: node.form })
			}
		}
	}
	return found
}

const elements = (form) => [...walk(form)].map(([child]) => child).filter((child) => child.type)

test.describe("the quote forms", () => {

	test("every quote select offers the same three choices, plus the inherited one first", () => {
		const forms = quoteForms()
		// the Interactions sheet, two Article forms, and six Edit Artifact forms
		expect(forms.map((form) => form.folder).sort()).toEqual([...Array(6).fill("qwerty-collection"), ...Array(2).fill("qwerty-article"), "qwerty-replies"].sort())

		for (const { select } of forms) {
			expect(select.options.enum.map((choice) => choice.value)).toEqual(["", "everyone", "followers", "nobody"])
			expect(select.options.enum.slice(1).map((choice) => choice.label)).toEqual(["Anyone", "Followers only", "Just me"])
		}
	})

	test("a private post or artifact is not offered the choice, and is told why", () => {
		for (const { step, select, form } of quoteForms()) {
			expect(step.options.some((option) => option.startsWith("private:")), "the step sets the private option").toBe(true)
			expect(select.options["hide-if-option"]).toBe("private")
			expect(elements(form).some((element) => element.type == "html" && element.options?.["show-if-option"] == "private")).toBe(true)
		}
	})

	test("a post's own select shows what 'Same as this artifact' means, from InheritedQuotePolicy", () => {
		const posts = quoteForms().filter(({ folder }) => folder != "qwerty-collection")
		expect(posts).toHaveLength(3)

		for (const { step, select, form } of posts) {
			expect(select.options.enum[0].label).toBe("Same as this artifact")
			for (const [policy, label] of [["everyone", "Anyone"], ["followers", "Followers only"], ["nobody", "Just me"]]) {
				expect(step.options.some((option) => option.startsWith(`inherits-${policy}:`) && option.includes("InheritedQuotePolicy"))).toBe(true)
				const hint = elements(form).find((element) => element.type == "html" && element.options?.["show-if-option"] == `inherits-${policy}`)
				expect(hint.options["hide-if-option"]).toBe("private")
				expect(hint.description).toContain(`Same as this artifact means ${label}.`)
			}
			expect(select.description ?? "").not.toContain("free part")
		}
	})

	test("an Edit Artifact form groups its reply toggle and quote select as Interactions, and names where its default is set", () => {
		const artifacts = quoteForms().filter(({ folder }) => folder == "qwerty-collection")
		expect(artifacts).toHaveLength(6)

		for (const { form, select } of artifacts) {
			const group = [...walk(form)].map(([child]) => child).find((child) => child.type == "layout-group" && child.label == "Interactions")
			expect(group.children.map((child) => child.path)).toEqual(["allowReplies", "quotePolicy", undefined])
			expect(select.options.enum[0].label).toBe("My default")
			expect(select.description).toContain("set in Publish")
		}
	})

	test("an Edit Artifact form shows the owner's actual default from OwnerQuotePolicy, and the generic wording when it is empty", () => {
		const artifacts = quoteForms().filter(({ folder }) => folder == "qwerty-collection")
		expect(artifacts).toHaveLength(6)

		for (const { step, select, form } of artifacts) {
			for (const [policy, label] of [["everyone", "Anyone"], ["followers", "Followers only"], ["nobody", "Just me"]]) {
				expect(step.options.some((option) => option.startsWith(`owner-${policy}:`) && option.includes("OwnerQuotePolicy") && option.includes(`\`${policy}\``))).toBe(true)
				const hint = elements(form).find((element) => element.type == "html" && element.options?.["show-if-option"] == `owner-${policy}`)
				expect(hint.options["hide-if-option"]).toBe("private")
				expect(hint.description).toContain(`My default is currently ${label}.`)
			}
			// an empty policy matches none of the three, so no hint shows and the label and description stay generic
			expect(select.options.enum[0].label).toBe("My default")
			expect(select.description).toContain("My default is the one set in Publish")
		}
	})

	test("every Edit Artifact form with a reply toggle, but Notes' (see AGENTS.md), has the quote select, and the artifact's schema allows its values", () => {
		const collection = definition("qwerty-collection")
		const withReplies = [...walk(collection)].map(([node]) => node).filter((node) => (node.do == "edit") && node.form && elements(node.form).some((element) => element.path == "allowReplies" && !element.options.text.includes("Notes")))
		expect(withReplies.length).toBeGreaterThan(0)
		for (const step of withReplies) expect(elements(step.form).some((element) => element.path == "quotePolicy")).toBe(true)

		const schema = [...walk(collection)].map(([node]) => node).find((node) => node.quotePolicy?.type == "string")
		expect(schema.quotePolicy.enum).toEqual(["", "everyone", "followers", "nobody"])
	})

	test("Publish's account default offers the three choices and no inherited one", () => {
		const select = [...walk(definition("qwerty-outbox"))].map(([node]) => node).find((node) => node.path == "quotePolicy")
		expect(select.options.enum.map((choice) => choice.value)).toEqual(["everyone", "followers", "nobody"])
	})
})
