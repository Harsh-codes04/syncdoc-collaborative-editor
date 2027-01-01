# SyncDoc

SyncDoc is a collaborative technical spec editor built around a nested block AST instead of a flat text area. Multiple people can edit the same document in real time over Yjs and Socket.IO, lock individual blocks while typing, keep sensitive specs behind an access key, and export documents to HTML, PDF, or Markdown.

## What it does

- **Nested block editor:** Headings (`H1`-`H3`), paragraphs, code blocks with language selection and copy button, callouts, quotes, and lists/list items. Every block keeps a `parentId`, `order`, and UUID `blockId` validated on save.
- **Real-time sync:** Edits merge through Yjs CRDTs over Socket.IO, with debounced persistence to MongoDB and automatic block-level locking so two people don't overwrite the same block at once.
- **Cursor and outline navigation:** Tracks active line, column, local selection range, and document-wide character bounds across nested blocks. Remote collaborators' active blocks and cursor positions show inline.
- **Private specs:** Documents marked `private` stay out of the main index. Access keys (6-256 characters) are hashed with `scrypt` and verified with `timingSafeEqual`. Keys stay in `sessionStorage` for the current tab, and the editor includes a quick lock button that scrubs local state.
- **Exports:** Download any accessible document as standalone HTML (with CSP header and a table of contents for multi-heading docs), PDF 1.4 (with bookmarks, wrapped headings, and page footers), or Markdown.
- **Input hardening:** Uses DOMPurify (multi-pass decoding and tag/URI stripping) on both client and server, strips `$`/dotted/prototype keys from requests and CRDT maps, enforces rate limits, and hides credential fields from API responses and exports.

## Stack

- **Frontend:** React 19, Vite 8, Tailwind CSS 4, React Router 7, Yjs, Socket.IO Client, DOMPurify, Lucide icons
- **Backend:** Express 5, Socket.IO 4, Yjs, Mongoose 9, MongoDB, DOMPurify + jsdom, Helmet, express-rate-limit

## Project layout

```text
client/
  src/
    api/          REST and export helpers (access key storage, downloads)
    components/   BlockRenderer
    hooks/        useCollaborativeDoc (Socket.IO + Yjs session)
    pages/        Dashboard, EditorPage
    types/        AST helpers, cursor bounds, client Yjs bridge
  tests/          node --test unit tests
server/
  src/
    config/       MongoDB connection setup
    controllers/  Document CRUD, unlock, and export handlers
    middleware/   Key stripping and rate limiters
    models/       Mongoose schema with pre-save sanitization/validation
    realtime/     Socket.IO gateway, block lock manager, server Yjs bridge
    routes/       /api/documents routes
    utils/        AST validator, sanitizer, Markdown mapper, HTML/PDF exporter
  tests/          Unit and MongoDB-backed integration tests
```

## Running locally

You need Node.js (with `node --test` support) and a running MongoDB instance.

### 1. Start the backend

```bash
cd server
npm install
```

Create `server/.env` if you want to override defaults:

```env
PORT=5000
MONGO_URI=mongodb://127.0.0.1:27017/syncdoc
CLIENT_ORIGIN=http://localhost:5173
```

Then start the server:

```bash
npm run dev
```

`MONGO_URI` defaults to `mongodb://127.0.0.1:27017/syncdoc` when unset. If you pass a MongoDB Atlas URI without a database name in the path, it automatically connects to the `syncdoc` database.

### 2. Start the frontend

In a second terminal:

```bash
cd client
npm install
npm run dev
```

Open `http://localhost:5173`. In local dev, Vite proxies `/api` and `/socket.io` requests to `http://localhost:5000` (see `client/vite.config.js`), so you don't need `VITE_API_URL` locally.

## Environment variables

| App | Variable | Purpose |
| --- | --- | --- |
| `server` | `PORT` | HTTP and WebSocket port (default `5000`) |
| `server` | `MONGO_URI` | MongoDB connection string |
| `server` | `CLIENT_ORIGIN` | Comma-separated allowed frontend origins (added to `localhost:5173`) |
| `client` | `VITE_API_URL` | Backend base URL when frontend and backend are hosted separately |

## API endpoints

All document routes are mounted under `/api/documents`. Private documents require the `x-doc-access-key` header (except `/unlock`, which reads `accessKey` from the JSON body).

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Server health and MongoDB connection state |
| `GET` | `/api/documents` | List workspace specs (private specs are excluded) |
| `POST` | `/api/documents` | Create a workspace or private spec |
| `GET` | `/api/documents/:id` | Fetch a document and its AST |
| `POST` | `/api/documents/:id/unlock` | Verify a private document's access key |
| `PUT` | `/api/documents/:id` | Update title, owner, visibility, key, or AST |
| `DELETE` | `/api/documents/:id` | Delete a document and disconnect active room sockets |
| `GET` | `/api/documents/:id/export?format=html\|pdf\|markdown` | Download rendered document |

## Keyboard shortcuts

- `Ctrl/Cmd + S` saves or flushes the current document to the server.
- `ArrowLeft` / `ArrowRight` at the start or end of a block moves to the previous or next editable block.
- `ArrowUp` / `ArrowDown` on the first or last line of a block moves across blocks while keeping the preferred column.
- `Ctrl/Cmd + Home` and `Ctrl/Cmd + End` jump to the first and last editable blocks.
- Inside the AST outline panel, `ArrowUp`, `ArrowDown`, `Home`, and `End` move between items.
- Inside the Export menu, `ArrowUp`, `ArrowDown`, `Home`, `End`, and `Escape` handle menu navigation.

## Tests and build

Server unit tests (no MongoDB required):

```bash
npm --prefix server run test:unit
```

Server integration tests (requires local MongoDB on `127.0.0.1:27017`):

```bash
npm --prefix server run test:integration
```

Client unit tests and production build:

```bash
npm --prefix client test
npm --prefix client run build
```

## Deployment notes

- **Frontend (Vercel):** Set the root directory to `client`, configure `VITE_API_URL` to your deployed backend URL, and redeploy. `client/vercel.json` already handles SPA fallback rewrites for `/documents/:id`.
- **Backend (Render / Node host):** Set the root directory to `server`, start command `npm start`, and configure `MONGO_URI` and `CLIENT_ORIGIN` (your frontend origin). Make sure your host's IP/network is allowed in MongoDB Atlas.
