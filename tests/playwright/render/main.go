// Command render draws one of qwertylicious's real response templates (qwerty-event/responses.html and its
// qwerty-replies partials) with Go's html/template, from a state given as JSON on stdin, so that a Playwright spec
// checks the templates themselves and not a copy of their output.
//
// Only the builder is stubbed: Emissary's methods (.Quotes, .QuoteCount, .ActivityStream, and so on) answer from
// the state, and Emissary's template functions are small stand-ins.  The stand-ins follow the Emissary builder
// where the templates depend on it; see Quotes below.
package main

import (
	"encoding/json"
	"fmt"
	"html"
	"html/template"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// Link is one like or boost the template lists
type Link struct{ URI string }

// Quote is a QuoteAuthorization as the templates read it
type Quote struct {
	QuoteURI             string
	QuoterActorID        string
	QuoteAuthorizationID ObjectID
	QuoteIsPublic        bool
}

// ObjectID answers .Hex, as a MongoDB ObjectID does
type ObjectID string

func (id ObjectID) Hex() string { return string(id) }

// Icon is an actor's icon
type Icon struct{ Href string }

func (icon Icon) IsNil() bool { return icon.Href == "" }

// Reference is a document's link to another
type Reference struct{ ID string }

// Document is what .ActivityStream returns: the fields the templates read, and zero values for a document that
// failed to load, as Emissary answers
type Document struct {
	Name         string
	Content      string
	Published    time.Time
	ActorID      string
	AttributedTo Reference
	Icon         Icon
}

// State is everything the stub builder answers
type State struct {
	// App is "conversations" for the conversation view (conversations.go), and empty for the replies partials
	App              string              `json:"app"`
	Template         string              `json:"template"`
	StreamID         string              `json:"streamId"`
	Permalink        string              `json:"permalink"`
	Tab              string              `json:"tab"`
	IsAuthor         bool                `json:"isAuthor"`
	IsAuthenticated  bool                `json:"isAuthenticated"`
	AcceptsReplies   bool                `json:"acceptsReplies"`
	Summary          string              `json:"summary"`
	QuoteCount       int                 `json:"quoteCount"`
	OwnerQuotePolicy string              `json:"ownerQuotePolicy"`
	Quotes           []Quote             `json:"quotes"`
	Documents        map[string]Document `json:"documents"`
	Conversations    ConversationsState  `json:"conversations"`
}

// Builder stands in for Emissary's build.Stream
type Builder struct{ state State }

func (b *Builder) StreamID() string  { return b.state.StreamID }
func (b *Builder) Permalink() string { return b.state.Permalink }
func (b *Builder) QueryParam(key string) string {
	if key == "tab" {
		return b.state.Tab
	}
	return ""
}
func (b *Builder) IsAuthor() bool                     { return b.state.IsAuthor }
func (b *Builder) IsAuthenticated() bool              { return b.state.IsAuthenticated }
func (b *Builder) AcceptsReplies() bool               { return b.state.AcceptsReplies }
func (b *Builder) RepliesClosed() bool                { return false }
func (b *Builder) InteractionSummary() string         { return b.state.Summary }
func (b *Builder) ReplyCount() int                    { return 0 }
func (b *Builder) LikeCount() int                     { return 0 }
func (b *Builder) ShareCount() int                    { return 0 }
func (b *Builder) QuoteCount() int                    { return b.state.QuoteCount }
func (b *Builder) OwnerQuotePolicy() string           { return b.state.OwnerQuotePolicy }
func (b *Builder) UserCan(string) bool                { return false }
func (b *Builder) View(string) string                 { return "" }
func (b *Builder) LikeLinksAfter(string, int) []Link  { return nil }
func (b *Builder) ShareLinksAfter(string, int) []Link { return nil }

// Quotes follows build.Stream.Quotes: a viewer who is not the author is not shown a quote that is not public
func (b *Builder) Quotes() []Quote {
	result := []Quote{}
	for _, quote := range b.state.Quotes {
		if b.state.IsAuthor || quote.QuoteIsPublic {
			result = append(result, quote)
		}
	}
	return result
}

func (b *Builder) ActivityStream(uri string) Document { return b.state.Documents[uri] }

// glyphs are the Bootstrap names of the icons the templates use whose Emissary name differs (Emissary's service/icons.go)
var glyphs = map[string]string{"announce": "rocket-takeoff", "cancel": "x-lg", "settings": "gear", "share": "arrow-up-right-square"}

var comments = regexp.MustCompile(`(?s)<!--.*?-->`)

func main() {

	if len(os.Args) != 2 {
		fail("usage: render <qwerty directory>  (state as JSON on stdin)")
	}

	var state State
	if err := json.NewDecoder(os.Stdin).Decode(&state); err != nil {
		fail("reading the state: %v", err)
	}

	if state.App == "conversations" {
		renderConversations(os.Args[1], state)
		return
	}

	root := template.New("root").Funcs(baseFunctions())
	files := []string{filepath.Join(os.Args[1], state.Template)}
	for _, partial := range []string{"responses-tabs", "responses-list", "responses-quote", "responses-actor"} {
		files = append(files, filepath.Join(os.Args[1], "qwerty-replies", partial+".html"))
	}

	parseFiles(root, files)

	// A page of replies is a different spec's concern; the item here has none
	root.New("replies-list").Parse("")

	if err := root.ExecuteTemplate(os.Stdout, "responses", &Builder{state}); err != nil {
		fail("drawing %s: %v", state.Template, err)
	}
}

// baseFunctions are the stand-ins for Emissary's template functions that every template here may use
func baseFunctions() template.FuncMap {
	return template.FuncMap{
		"icon": func(name string) template.HTML {
			return template.HTML(`<i class="bi bi-` + html.EscapeString(name) + `"></i>`)
		},
		"pluralize": func(count int, one, many string) string { return map[bool]string{true: one, false: many}[count == 1] },
		"shortDate": func(date time.Time) string { return date.Format("Jan 2, 2006") },
		"array":     func(items ...any) []any { return items },
		// Emissary's htmlMinimal sanitizes; this stand-in escapes everything, which is stricter
		"htmlMinimal": func(content string) template.HTML { return template.HTML(html.EscapeString(content)) },
	}
}

// parseFiles parses each file as the template named for its file name without the extension, which is the name
// Emissary gives a view.  Comments are stripped first, as the minifier does before Go parses a view.
func parseFiles(root *template.Template, files []string) {
	for _, file := range files {
		source, err := os.ReadFile(file)
		if err != nil {
			fail("reading %s: %v", file, err)
		}

		name := strings.TrimSuffix(filepath.Base(file), ".html")
		if _, err := root.New(name).Parse(comments.ReplaceAllString(string(source), "")); err != nil {
			fail("parsing %s: %v", file, err)
		}
	}
}

func fail(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "render: "+format+"\n", args...)
	os.Exit(1)
}
