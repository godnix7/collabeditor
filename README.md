# CodeRoom: Real-Time Collaborative Code Editor

Several people edit one project at the same time, see each other's cursors and mouse pointers, run the code
in a sandbox, and never overwrite each other. Final-year engineering project.

![The room screen with two people](docs/screens/room-dark.png)

## Features

| Area | What works |
|---|---|
| Editor | Monaco (the VS Code engine): highlighting, completion, minimap, multi-cursor, find/replace, format document, dark and light themes, keyboard shortcuts |
| Projects | Files and folders: create, rename, delete, drag to move; tabs; quick open; all synced live |
| Presence | Named, coloured cursors and selections; live mouse pointers; avatar list; which file each person has open; follow mode; typing indicators |
| Run | JavaScript, Python, C++ and Java in Docker containers with time and memory limits and no network; shared terminal with input |
| Talk | Room chat, comments pinned to lines, voice chat (WebRTC) |
| Accounts | Sign up, log in, password reset; owner, editor and viewer roles; invite links; lock room; remove people |
| History | Automatic snapshots, named versions, compare, restore; undo only your own edits; download as zip |
| Reliability | Offline editing that merges on reconnect; edits made offline are kept in the browser even if the tab is closed, and sync the next time the room is opened online; SQLite storage; works across a local network |

## Run it

If Docker Desktop on Windows refuses to start with "The file cannot be accessed by the system" for a `.sock`
file, quit it, rename the folder that holds that file (it is recreated), and start it again.

### With npm

Needs **Node.js 22.13 or newer**. To run code you also need Docker (Docker Desktop on Windows and macOS).

```bash
npm install     # also builds the browser bundle
npm start       # http://localhost:3000
```

On the first start the server downloads four language images (`node:22-slim`, `python:3.12-slim`, `gcc:14`,
`eclipse-temurin:21-jdk`, about 2 GB). Run is available per language as each finishes.

**Without Docker** the editor works fully and Run is switched off. For a demo on your own computer you can run
code directly instead, using the `node`, `python`, `g++` and `javac` installed on it:

```powershell
$env:UNSAFE_LOCAL_RUNNER='1'; npm start
```

This is **not a sandbox**: anyone in the room can run anything with your permissions. The app shows a
"Not sandboxed" warning. Never use it with people you do not trust.

### With Docker Compose

```bash
docker compose up --build
```

The app container starts run containers through `/var/run/docker.sock`. That gives the server full control of
Docker on the host, so run it only on a machine where that is acceptable.

### Two people, two devices

1. Sign up, create a room, press **Invite** (copies a link).
2. The second person opens the link, signs up and lands in the same room.
3. From another device on the same network, use the server's Wi-Fi or Ethernet address: run `ipconfig` and take the
   IPv4 address of the adapter you are connected with. The server also prints addresses of virtual adapters
   (VirtualBox `192.168.56.x`, VPNs `100.x`), which other laptops cannot reach. Allow Node through the firewall if asked. Build the invite link from that address, not `localhost`.

Voice chat and one-click copying need a secure page, which `localhost` is but `http://192.168.x.x` is not.
For other devices, create a certificate and start over HTTPS (accept the browser warning once):

```bash
sh scripts/cert.sh 192.168.1.20          # your computer's address
HTTPS_CERT=certs/cert.pem HTTPS_KEY=certs/key.pem npm start
```

### Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 3000 | HTTP port |
| `DATA_DIR` | `./data` | Database and signing key |
| `APP_URL` | `http://localhost:PORT` | Address used in password reset links |
| `SMTP_URL` | none | **Needs your mail account.** For example `smtps://user:app-password@smtp.gmail.com`. Without it, reset links are printed in the server console |
| `MAIL_FROM` | CodeRoom | Sender of reset mail |
| `JWT_SECRET` | generated | Signing key for sessions |
| `ICE_SERVERS` | `[]` | JSON list of STUN/TURN servers, needed for voice across different networks |
| `RUN_TIMEOUT_S` | 30 | Time limit per run |
| `SNAPSHOT_S` | 120 | Seconds between automatic snapshots |

## Screenshots

| | |
|---|---|
| ![Homepage](docs/screens/home-desktop.png) Homepage | ![Light theme](docs/screens/room-light.png) Light theme |
| ![Sign up](docs/screens/signup-desktop.png) Sign up | ![Log in](docs/screens/login-desktop.png) Log in |
| ![Forgot password](docs/screens/forgot-desktop.png) Forgot password | ![Reset password](docs/screens/reset-desktop.png) Reset password |
| ![Your rooms](docs/screens/dashboard-desktop.png) Your rooms | ![No rooms yet](docs/screens/dashboard-empty.png) Empty state |
| ![Settings](docs/screens/settings-desktop.png) Settings | ![Not found](docs/screens/not-found-desktop.png) 404 |
| ![Chat](docs/screens/room-chat.png) Chat | ![Comments](docs/screens/room-comments.png) Comments |
| ![History](docs/screens/room-history.png) History | |

Mobile:

<img src="docs/screens/home-mobile.png" width="200" alt="Homepage on a phone"> <img src="docs/screens/dashboard-mobile.png" width="200" alt="Rooms on a phone"> <img src="docs/screens/room-mobile.png" width="200" alt="Editor on a phone"> <img src="docs/screens/room-explorer-mobile.png" width="200" alt="File explorer on a phone"> <img src="docs/screens/room-panel-mobile.png" width="200" alt="People panel on a phone">

Regenerate them with `npm run screenshots`.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    M[Monaco] <--> Y[(Y.Doc)]
    Y <--> I[(IndexedDB)]
    UI[Chat, pointers, terminal]
  end
  subgraph Server["Node server"]
    A[HTTP API: accounts, rooms]
    S[/sync socket: Yjs protocol/]
    H[/room socket: JSON messages/]
    R[Runner]
    D[(SQLite)]
  end
  Y <--binary updates--> S
  UI <--JSON--> H
  UI --HTTPS--> A
  A --> D
  S --> D
  H --> D
  H --> R
  R --> C[Docker container per run]
  Browser <-. WebRTC audio .-> P[Other browsers]
```

Two sockets per person, on purpose:

- **`/sync/<room>`** carries only the shared document (files and text) and presence.
- **`/room/<room>`** carries everything the server must control: chat, comments, run requests, roles, kicks,
  history, mouse pointers and voice signalling. Ownership, roles, locks and bans live in SQLite and are never
  in the shared document, because any editor can write to that.

| Path | Purpose |
|---|---|
| `server.js` | Static files, security headers, socket upgrade checks |
| `lib/api.js` | Accounts, rooms, invites |
| `lib/sync.js` | Yjs sync server and persistence; drops viewers' edits |
| `lib/hub.js` | Room channel |
| `lib/runner.js` | Sandboxed code execution |
| `lib/db.js`, `lib/auth.js`, `lib/mail.js` | Schema, hashing and tokens, reset mail |
| `shared/` | Project tree model and formatter, used by server and browser |
| `src/` | Browser app (plain JavaScript, no framework) |
| `DESIGN.md` | Design rules |

## How the sync works

**The problem.** Two people type at once. "Insert at position 5" means different things to each of them by
the time it arrives.

**CRDT.** The project is a Yjs document. Every inserted character gets a permanent ID (which client, which
number) and remembers its neighbours. An insert says "between these two characters", a delete says "that
character". Such operations give the same result whatever order they arrive in, and applying one twice does
nothing. So there is no locking, and the server never picks a winner.

**The model.**

```
files:    Map<id, { name, parent, type }>     rename or move changes only this entry
contents: Map<id, Text>                       the text of each file
```

Files are identified by ID, not path, so renaming a file while someone types in it loses nothing.
If two people move two folders into each other at the same moment, the tree reader shows both at the top
level instead of losing them.

**The protocol.** On connect each side sends a *state vector* (how much it has from each client) and receives
only what is missing. After that each change is a small binary update. That is also how offline work merges:
edits are stored in IndexedDB and exchanged on reconnect.

**Presence** (cursor, open file, scroll position) uses Yjs *awareness*: short-lived state that is broadcast and
forgotten when the person leaves. Cursors are stored relative to characters, so they stay put while others
type above. The server overwrites the name and colour with the signed-in user's, so nobody can pose as
another person.

**Undo** uses a `Y.UndoManager` that tracks only your editor's changes, so Ctrl+Z never removes a
teammate's work.

**Restore** is applied as a new edit on top of the current document. Replacing the document itself would not
work: browsers still holding the newer state would merge it straight back.

**Mouse pointers** are sent about 30 times a second as "which region, where in it" (over code: line and
column), and smoothed on arrival, so they point at the same thing on screens of different sizes.

## Security

- Passwords: scrypt with a random salt, compared in constant time.
- Sessions: HS256 JWT in an `HttpOnly`, `SameSite=Lax` cookie; a password change or reset ends old sessions.
- Cross-site requests and socket hijacking: the `Origin` header must match the host.
- Every socket checks membership; viewers' document updates are discarded on the server.
- Rate limits on sign-in, API calls, chat, comments and runs; a message cap on both sockets (a flooding sync socket is closed, which forces a clean resync); size limits on requests,
  socket messages, documents and run output.
- Strict Content Security Policy; user text is only ever inserted as text.
- Run containers: no network, 256 MB memory, 1 CPU, 128 processes, read-only filesystem, unprivileged user,
  no Linux capabilities, hard time limit.
- The terminal is the program's input and output only. There is no shell on the server.

## Tests

```bash
npm test          # unit and integration tests against the real server
npm run e2e       # two real browsers (needs Chrome, or set PW_CHANNEL=msedge)
```

`npm test` covers convergence, offline merge, roles, lock, kick, restore, restart, authentication, origin and
path checks, password reset and the runner. The Docker network and memory test runs only when Docker is up.

`npm run e2e` drives two browsers through: sign up, invite, live editing and cursors, per-user undo, mouse
pointer position, running code with input from the other person, folders, drag to move, rename, chat,
comments, follow, restore, offline merge, zip download, viewer role, removal, voice connection (with a
generated audio track instead of a microphone), 404 and form errors, and fails on any browser console error.
An accessibility scan (axe, WCAG 2 A and AA) covers the main pages in both themes; the insides of the editor and
terminal widgets are excluded.

Verified with Docker 29.7 on Windows: all four languages, the no-network and memory limits, and
`docker compose up` running a program in a sandbox container.

## Limitations

- One server process. Several would need shared storage and message passing between them.
- Voice is a mesh, sensible up to about six people; across networks it needs a TURN server.
- Format document for C++ and Java re-indents by brackets only; for Python it only tidies whitespace.
- Completion for Python, Java and C++ offers words and a few snippets, not full language intelligence.
- A run is one program from the project: no package installation, and Java files must not declare a `package`.
- On phones the editor works for reading and small edits; Monaco is not designed for touch.

## Viva questions and answers

**Why a CRDT and not operational transformation (OT)?**
OT needs a central server to transform every operation against the others in order, and the transform rules are
hard to get right. A CRDT converges by construction, in any order, so the server only relays and stores, and
offline editing comes for free. The price is some metadata per character.

**What exactly makes two copies converge?**
Operations are commutative and idempotent: each character has a unique ID and position relative to its
neighbours, and ties between concurrent inserts are broken by client ID, the same way on every copy.

**What happens if two people type at the same position?**
Both texts are kept, one after the other. Neither is lost.

**What if one person deletes a file while another edits it?**
The delete wins for the file's entry. A snapshot is taken before a delete from the explorer, so it can be restored.

**Why WebSockets?**
Both sides need to push at any time with low delay. HTTP polling would add delay and overhead.

**Why is WebRTC used only for voice?**
Audio should go directly between browsers with low latency. Code goes through the server because it must be
stored and permissions must be enforced.

**How is a viewer stopped from editing? The browser can be modified.**
The editor is read-only for comfort, but the real check is on the server: a viewer's document updates are
never applied.

**How are passwords stored?**
Only as scrypt hashes with a per-user salt. scrypt is deliberately slow and memory-hard, which makes guessing
expensive.

**What is in the JWT, and why in a cookie?**
The user ID, a token version and an expiry, signed with HMAC-SHA256. An `HttpOnly` cookie cannot be read by
scripts and is sent automatically when a WebSocket opens. Because cookies are sent automatically, the server
also checks the `Origin` header.

**Why is running code dangerous, and what protects the server?**
A program can read files, use the network, fill memory or loop forever. Each run gets a fresh container with no
network, read-only root, limited memory, CPU and processes, an unprivileged user and a time limit, and the
container is removed afterwards. Containers share the host kernel, so a public service should add stronger
isolation such as gVisor or a virtual machine.

**How do files get into the container without sharing a folder?**
They are streamed to its standard input: a small script reads each file by its exact byte length, and what is
left on the input goes to the program.

**Why SQLite?**
One server, modest writes, no separate service to set up. Node includes it. PostgreSQL would be the choice for
several servers.

**How does it scale, and what would you change?**
Today one process holds each open document in memory. To scale: route each room to one server, or share updates
through Redis, move storage to PostgreSQL, and run code on separate worker machines through a queue.

**What was the hardest bug?**
Writing presence while the editor was still processing a keystroke made the cursor renderer call itself. The fix
was to redraw remote cursors after the editor finishes its own events (`src/room/editor.js`).
