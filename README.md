# CodeRoom: Real-Time Collaborative Code Editor

Several people edit the same code at once, see each other's cursors, and never overwrite each other.

![Two users editing one room](docs/two-users.jpg)

## Features

- **Rooms**: create one or join by code; "Copy invite link" shares it.
- **Live, conflict-free editing** using a CRDT (Yjs).
- **Presence**: list of people in the room, named and coloured remote cursors and selections.
- **Per-user undo/redo**: Ctrl+Z / Ctrl+Y only affects your own edits.
- **Offline tolerance**: keep typing while disconnected (with the tab open); edits merge on reconnect.
- **Syntax highlighting** for JavaScript, TypeScript, Python, Java, C/C++, HTML and CSS, shared by the room.
- **Persistence**: rooms are saved in `data/` and survive a server restart.

## Run it

Needs Node.js 18 or newer (tested on 24.11).

```bash
npm install     # also builds the browser bundle
npm start       # http://localhost:3000
```

Open the address, create a room, and open the invite link in a second window to act as a second user.
Set the `PORT` environment variable to use another port.

To let another device on the same network join, open `http://<your-computer's-IP>:3000` (allow it through the firewall if asked).

## Test it

```bash
npm test
```

This starts the real server, connects real clients and checks: text syncs, simultaneous edits end up identical,
offline edits merge, presence appears and disappears, rooms are isolated, state survives a restart,
and unsafe room names are rejected.

### Two-user check in the browser

Open one room in two tabs and give each a different name.

1. Type in one: the text appears in the other, with a labelled cursor, and both names are listed.
2. In the second tab, type at the top, then press Ctrl+Z: only that user's text is undone.
3. Change the language in one tab: the other follows.
4. Stop the server and keep typing: the status shows it is reconnecting. Start it again: the edits reach the other tab.

## How it works

```
 Browser A                        Server (Node)                     Browser B
 CodeMirror <-> Y.Doc  <--WebSocket-->  Y.Doc per room  <--WebSocket-->  Y.Doc <-> CodeMirror
                                             |
                                        data/<room>.bin
```

**Why there are no conflicts.** The text is a Yjs `Y.Text`, a CRDT (conflict-free replicated data type).
Instead of "insert at position 5", every character has a unique ID and remembers its neighbours.
Updates can therefore arrive late, repeated or in any order, and every copy still converges to the same text.
No locking is needed and the server never has to decide who wins. If two people type at the same spot,
both pieces of text are kept.

**Sync.** On connect, each side sends a summary of what it already has and receives only what is missing.
After that, each edit is sent as a small binary update.

**Cursors and presence.** These use Yjs "awareness": short-lived data (name, colour, cursor position) that is
broadcast to the room and removed when someone leaves. It is not saved. Cursor positions are anchored to
characters, not line numbers, so they stay put while others type above them.

| File | Purpose |
|---|---|
| `server.js` | Serves the page, runs the WebSocket sync, saves rooms |
| `src/main.js` | Editor, rooms, presence |
| `public/` | HTML and CSS (the bundle is built here) |
| `test/sync.test.js` | End-to-end sync tests |

Libraries: [Yjs](https://github.com/yjs/yjs), [y-websocket](https://github.com/yjs/y-websocket),
[CodeMirror 6](https://codemirror.net/), [y-codemirror.next](https://github.com/yjs/y-codemirror.next), esbuild.

## Limitations

- No accounts or access control: anyone who can reach the server and knows a room code can read and edit it.
  Do not expose it to the public internet as it is.
- No code execution and one file per room.
- One server process; scaling to several would need shared storage and message passing.
