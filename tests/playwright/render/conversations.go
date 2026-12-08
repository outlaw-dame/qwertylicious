package main

import (
	"html/template"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// What follows stands in for Emissary's build.Conversations and the service types it returns
// (service.ConversationThread, ConversationView, and model.PollView).  Only the field names and methods the
// templates read are copied, and the server hands over every value, so a template change is checked against
// what the builder promises (see build/AGENTS.md in Emissary) and not against a copy of its output.

// Participant is one person in a thread
type Participant struct {
	ActorURL string `json:"actorUrl"`
	Name     string `json:"name"`
	Username string `json:"username"`
	IconURL  string `json:"iconUrl"`
}

// Label is the best name to show for the person, as service.ConversationParticipant.Label does
func (person Participant) Label() string {
	if person.Name != "" {
		return person.Name
	}
	if person.Username != "" {
		return "@" + person.Username
	}
	return person.ActorURL
}

// PollOption is one choice as model.PollViewOption has it
type PollOption struct {
	Index   int    `json:"index"`
	Title   string `json:"title"`
	Votes   int    `json:"votes"`
	Percent int    `json:"percent"`
	Chosen  bool   `json:"chosen"`
	Leading bool   `json:"leading"`
}

// PollView is what model.PollView holds for one viewer
type PollView struct {
	Options     []PollOption `json:"options"`
	Multiple    bool         `json:"multiple"`
	Expired     bool         `json:"expired"`
	EndTime     time.Time    `json:"endTime"`
	VotersCount int          `json:"votersCount"`
	ShowTotals  bool         `json:"showTotals"`
	OnlyAuthor  bool         `json:"onlyAuthor"`
	IsAuthor    bool         `json:"isAuthor"`
	Voted       bool         `json:"voted"`
	CanVote     bool         `json:"canVote"`
	SignedIn    bool         `json:"signedIn"`
}

// Message is service.ConversationMessage.  HTML is the service's sanitized markup, which the template prints as it is.
type Message struct {
	Token       string        `json:"token"`
	Author      Participant   `json:"author"`
	Mine        bool          `json:"mine"`
	HTML        template.HTML `json:"html"`
	SpoilerText string        `json:"spoilerText"`
	Text        string        `json:"text"`
	Created     time.Time     `json:"created"`
	Edited      time.Time     `json:"edited"`
	Unread      bool          `json:"unread"`
	Poll        *PollView     `json:"poll"`
}

// IsEdited is TRUE if the message was edited after it was sent
func (message Message) IsEdited() bool { return !message.Edited.IsZero() }

// Thread is service.ConversationThread
type Thread struct {
	ID           string        `json:"id"`
	IsGroup      bool          `json:"isGroup"`
	Participants []Participant `json:"participants"`
	Title        string        `json:"title"`
	Snippet      string        `json:"snippet"`
	Created      time.Time     `json:"created"`
	Unread       bool          `json:"unread"`
	LatestMine   bool          `json:"latestMine"`
}

// View is service.ConversationView: a thread and its messages, oldest first
type View struct {
	Thread
	Messages []Message `json:"messages"`
	Cursor   int64     `json:"cursor"`
}

// Change is service.ConversationChange: whether a thread has a newer message than the page's cursor
type Change struct {
	Cursor  int64
	Changed bool
}

// IsEmpty is TRUE when there is no such thread
func (view View) IsEmpty() bool { return view.ID == "" }

// ConversationsState is everything the stub builder answers: the signed-in User's ID, the list, each thread's view by ID, the query string,
// and the name of the view to draw.  A thread ID that is not in Views answers as Emissary does for one that is
// not the User's: an empty view.
type ConversationsState struct {
	UserID  string            `json:"userId"`
	View    string            `json:"view"`
	Query   map[string]string `json:"query"`
	Threads []Thread          `json:"threads"`
	Views   map[string]View   `json:"views"`
}

// ConversationsBuilder stands in for build.Conversations.  UserID is the signed-in User's ID, as hex text.
type ConversationsBuilder struct{ state ConversationsState }

func (b *ConversationsBuilder) QueryParam(key string) string { return b.state.Query[key] }
func (b *ConversationsBuilder) UserID() string               { return b.state.UserID }
func (b *ConversationsBuilder) Threads() []Thread            { return b.state.Threads }
func (b *ConversationsBuilder) Thread(id string) View        { return b.state.Views[id] }

// ThreadChange is build.Conversations.ThreadChange: the cursor is the query string's text, and a thread that is
// not the User's answers as an empty one does
func (b *ConversationsBuilder) ThreadChange(id string, cursor string) Change {
	view, found := b.state.Views[id]
	if !found {
		return Change{}
	}
	since, err := strconv.ParseInt(cursor, 10, 64)
	if err != nil || since < 0 {
		since = 0
	}
	return Change{Cursor: view.Cursor, Changed: view.Cursor != since}
}

// conversationFunctions are the stand-ins for the Emissary template functions the conversation views use, beside baseFunctions
func conversationFunctions() template.FuncMap {

	// Emissary's date functions read any time, and print an empty string for the zero time
	format := func(layout string) func(time.Time) string {
		return func(value time.Time) string {
			if value.IsZero() {
				return ""
			}
			return value.UTC().Format(layout)
		}
	}

	return template.FuncMap{
		"longDate":  format("Monday, January 2, 2006"),
		"shortTime": format("3:04 PM"),
		"dateTime":  format("January 2, 2006 3:04 PM"),
		"isoDate":   format(time.RFC3339),
		"tinyDate":  format("Jan 2"),
		// The real one is relative to the clock, which a test cannot pin
		"humanizeTime": format("Jan 2"),
		"subtract":     func(a, b int) int { return a - b },
		"inc":          func(a int) int { return a + 1 },
		// Emissary's logic helpers take booleans only, and replace the template language's own, so a template
		// that hands them anything else fails here as it does there
		"and": func(values ...bool) bool {
			for _, value := range values {
				if !value {
					return false
				}
			}
			return true
		},
		"or": func(values ...bool) bool {
			for _, value := range values {
				if value {
					return true
				}
			}
			return false
		},
	}
}

// renderConversations draws one of qwerty-conversations' views to stdout
func renderConversations(qwerty string, state State) {

	root := template.New("root").Funcs(baseFunctions()).Funcs(conversationFunctions())

	views, err := filepath.Glob(filepath.Join(qwerty, "qwerty-conversations", "*.html"))
	if err != nil || len(views) == 0 {
		fail("no views found in qwerty-conversations: %v", err)
	}
	parseFiles(root, views)

	name := strings.TrimSuffix(state.Conversations.View, ".html")
	if err := root.ExecuteTemplate(os.Stdout, name, &ConversationsBuilder{state.Conversations}); err != nil {
		fail("drawing %s: %v", name, err)
	}
}
