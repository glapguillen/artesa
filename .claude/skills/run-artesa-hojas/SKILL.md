---
name: run-artesa-hojas
description: Build, run, test and drive "Artesa · Hojas de producción" (Express + PostgreSQL web app that reads production-sheet photos, plus the pg-backup Go service). Use when asked to start or run the app, run its tests, take a screenshot of its UI, capture/upload a sheet photo, check Órdenes/Reportes/Insights/Catálogo/Base de datos, or run/test pg-backup.
---

Express server (`server.js`) on PostgreSQL, with a vanilla-JS page in `public/`. To drive it,
start Postgres and the server, then pipe commands to the Playwright REPL
`.claude/skills/run-artesa-hojas/driver.mjs`. It logs in, uploads photos, fills in the review
form, saves, opens tabs and takes screenshots. All paths are relative to the repo root on
branch `ccr-b43cdb47-ahk9z9`, where this app lives (`main` is empty).

## Prerequisites

Verified in the Claude Code cloud container (Ubuntu 24.04): Node 22, PostgreSQL 16, Go 1.24,
`age`, `pg_dump` and a global Playwright with Chromium were already installed. `chromium-cli`
is **not** installed, which is why the driver uses Playwright directly.

## Setup (once per container)

```bash
service postgresql start
su postgres -c "psql -c \"CREATE ROLE artesa LOGIN PASSWORD 'artesa'\""
su postgres -c "createdb -O artesa artesa"
npm ci
```

The server creates the tables on startup (`schema.sql` via `migrar()`). `db.js` defaults to
`postgres://artesa:artesa@localhost:5432/artesa`, so no `.env` is needed.

## Run (agent path)

Start the server in free-reading mode (no AI keys), with a password so the login screen is exercised:

```bash
(APP_PASSWORD=prueba LECTURA=local PORT=3000 nohup node server.js > /tmp/artesa-server.log 2>&1 &)
timeout 30 bash -c 'until curl -sf localhost:3000/salud >/dev/null; do sleep 0.5; done' && echo UP
```

Drive it. This is the full capture flow: generate a synthetic printed sheet, upload it, let
the in-browser OCR read it, fill in the "handwritten" fields, save, then check the order:

```bash
node .claude/skills/run-artesa-hojas/driver.mjs <<'EOF'
open
login
hoja-ejemplo /tmp/hoja-ejemplo.png 0076660 TRAZADO
subir /tmp/hoja-ejemplo.png
revision
campo operario1 Ana Perez
registro hoy 12 07:00 09:30 2
ss revision
guardar
orden 0076660
ss orden
tab reportes
ss reportes
errores
EOF
```

Expected output includes `foto 1: Orden 0076660 · TRAZADO | Por revisar | lectura gratuita · 1 s`
and `Hoja guardada: orden 0076660, sección TRAZADO.` Screenshots land in `/tmp/artesa-shots/NN-<name>.png`
(override with `ARTESA_SHOTS`). Set `ARTESA_MOVIL=1` to emulate a Pixel 7, the app's real
target.

Interactive, one command at a time under tmux (reuses `/tmp/hoja-ejemplo.png` from the heredoc above). Old `listo>` prompts stay on screen, so poll
for the output you expect, not for the prompt:

```bash
tmux new-session -d -s artesa -x 200 -y 50 -c "$PWD"
tmux send-keys -t artesa 'node .claude/skills/run-artesa-hojas/driver.mjs' Enter
timeout 30 bash -c 'until tmux capture-pane -t artesa -p | grep -q "listo>"; do sleep 0.2; done'
tmux send-keys -t artesa 'open' Enter; tmux send-keys -t artesa 'login' Enter
tmux send-keys -t artesa 'subir /tmp/hoja-ejemplo.png' Enter
timeout 60 bash -c 'until tmux capture-pane -t artesa -p | grep -q "Por revisar"; do sleep 0.3; done'
tmux send-keys -t artesa 'quit' Enter; tmux kill-session -t artesa
```

| command | what it does |
|---|---|
| `open [ruta]` | go to `ARTESA_URL` (default `http://localhost:3000`) + ruta |
| `login [clave]` | submit the password form (`APP_PASSWORD`, default `prueba`); no-op if already in |
| `tab <capturar\|ordenes\|reportes\|insights\|catalogo\|base>` | open a tab and wait until it stops saying "Cargando…" |
| `hoja-ejemplo <png> [orden] [seccion]` | render a synthetic printed sheet (today's date) that the OCR reads fully |
| `subir <foto...>` | upload via "Cargar varias", wait for the read to finish, print each photo's state |
| `cola` / `revision` | print the photo queue / the review form fields and the "Revisa estos datos" notes |
| `campo <name> <valor>` | fill a review field (`operario1`, `ruta`, `malas`, ...; first article) |
| `registro <fecha\|hoy> <cant> <inicio> <fin> [personas]` | fill the last record row of the first article |
| `guardar` | click "Guardar hoja", print the resulting message |
| `orden <numero>` | open an order's detail in Órdenes and print it |
| `ss [name]` | full-page screenshot |
| `texto [sel]`, `click <sel>`, `fill <sel> <v>`, `eval <js>`, `api <ruta>` | low-level helpers; `api` GETs with the browser's session |
| `errores` | console errors, page errors and `/api/` responses >= 400 since the last call |

API-only checks with curl:

```bash
curl -s -c /tmp/artesa.cookies -H 'Content-Type: application/json' -d '{"clave":"prueba"}' localhost:3000/api/entrar
curl -s -b /tmp/artesa.cookies localhost:3000/api/ordenes
curl -s -b /tmp/artesa.cookies -o /tmp/base.xlsx -w '%{http_code}\n' localhost:3000/api/base.xlsx
```

Stop the server, and reset the sample order so the next run starts clean (deletes cascade to its sheets and records):

```bash
lsof -ti:3000 -sTCP:LISTEN | xargs -r kill
psql postgres://artesa:artesa@localhost/artesa -c "DELETE FROM ordenes WHERE numero = '0076660'"
```

## Direct invocation (no server, no browser)

Most commits touch `db.js`, `extraer.js`, `public/lectura-local.js` or `public/metricas.js`.
The `public/` modules have no DOM dependencies and import fine in Node:

```bash
node --input-type=module -e '
import { interpretar } from "./public/lectura-local.js";
const d = interpretar("CLIENTE: ANDRADE PATRICIO\nSeccion DECORADO\nORDEN No 0076660\n0944 626 BANDEJA HOJA 12 240,00\nGIRASOL AZUL ruta STDE");
console.log(d.numero_orden, d.seccion, d.cliente, JSON.stringify(d.articulos[0]));'
node --input-type=module -e '
import { datosReportes, pool } from "./db.js";
import { calcular, insights } from "./public/metricas.js";
console.log(insights(calcular(await datosReportes("2026-01-01", "2026-12-31"))).map((i) => i.titulo));
await pool.end();'
```

## Test

```bash
node --test 'test/*.test.js'
```

13/13 pass. They need the Postgres from Setup, and they create and delete order `TEST-0076660`.
**Don't use `npm test`**: see Gotchas.

## Run: pg-backup (Go service in `pg-backup/`)

Builds and runs natively against the local Postgres (no Docker needed):

```bash
(cd pg-backup && go build -o /tmp/pg-backup ./cmd/pg-backup)
rm -f /tmp/agekey.txt && age-keygen -o /tmp/agekey.txt
TOKEN=$(openssl rand -hex 32)
(CLIENTE=ARTESA DB_NAME=artesa-local DATABASE_URL=postgres://artesa:artesa@localhost:5432/artesa BACKUP_TOKEN=$TOKEN AGE_RECIPIENT=$(age-keygen -y /tmp/agekey.txt) PORT=18080 nohup /tmp/pg-backup > /tmp/pg-backup.log 2>&1 &)
timeout 20 bash -c 'until curl -sf localhost:18080/health >/dev/null; do sleep 0.3; done' && curl -s localhost:18080/health
curl -s -H "Authorization: Bearer $TOKEN" localhost:18080/check
curl -s -D /tmp/pgb-headers.txt -H "Authorization: Bearer $TOKEN" -X POST localhost:18080/backup -o /tmp/respaldo.dump.age -w '%{http_code}\n'
age -d -i /tmp/agekey.txt /tmp/respaldo.dump.age > /tmp/respaldo.dump && pg_restore --list /tmp/respaldo.dump | grep -c 'TABLE DATA'
lsof -ti:18080 -sTCP:LISTEN | xargs -r kill
```

Expect `/check` → `"ok":true`, `/backup` → `200`, an `X-Backup-Sha256` header equal to
`sha256sum /tmp/respaldo.dump.age`, and 8 tables. A POST without the token returns 401.
`pg-backup/test/e2e.sh` and `test/n8n-e2e.sh` need a Docker daemon. The cloud container has
none, so they were **not** run.

## Run (human path)

`npm start` → http://localhost:3000; stop it with Ctrl-C. Without `APP_PASSWORD` there's no
login screen, and startup prints `Aviso: sin APP_PASSWORD cualquiera que abra la página puede usarla.`
With `NODE_ENV=production` and no password, it exits 1 (`Falta APP_PASSWORD…`).

## Gotchas

- **`npm test` fails 3 "tests" that aren't tests.** It runs bare `node --test`, which also
  collects every `.js` under any `test/` folder, including `pg-backup/test/n8n/*.js`. Those
  are CommonJS n8n helpers that crash under the root `"type": "module"`
  (`require is not defined in ES module scope`). Run `node --test 'test/*.test.js'`. Passing
  the folder (`node --test test/`) doesn't work on Node 22; it tries to load `test` as a module.
- **ESM can't `import "playwright"` here.** It's installed globally and ESM ignores
  `NODE_PATH` (`ERR_MODULE_NOT_FOUND`). The driver loads it with `createRequire`. Don't add
  Playwright to `package.json` just for this.
- **Table borders break the free OCR.** A synthetic sheet drawn as a bordered table reads as
  noise (`-——nmmeuo — |Propucia|…`) and gets no articles. `#2` is read as `£2`, which then
  loses "producir" and "tiempo". `hoja-ejemplo` therefore prints plain lines without `#`;
  the catalog restores the name `BANDEJA HOJA #2` from code 0944.
- **An expected 404 in `errores`.** For an order that's not in the database yet, the free
  reading calls `GET /api/ordenes/<n>` to reuse a known order's data and gets 404. That's
  normal. For an order that already exists, the notes say "Orden ya conocida: cliente y
  artículos se tomaron de la base de datos."
- **Saving the same order + section again replaces it.** Review shows "ya se registraron…
  se reemplaza". Use the `DELETE FROM ordenes` above to start fresh.
- **The free OCR takes ~1–2 s per synthetic sheet in headless Chromium.** It's Tesseract WASM
  served from `node_modules` under `/vendor/tesseract*`, so `npm ci` must have run.
  `subir` waits up to 180 s per batch.
- **Reportes defaults to the last month.** A record dated outside that range won't show up
  without changing "Desde/Hasta".
- **AI reading (`/api/extraer`) was not exercised.** It needs a real `ANTHROPIC_API_KEY` or
  `GEMINI_API_KEY`. With `LECTURA=local`, or with no keys, it returns `409 {"sin_ia":true}`
  and the page falls back to the free OCR. The cloud container also has
  `ANTHROPIC_BASE_URL` set in its environment, which the Anthropic SDK reads, so unset it
  before testing with a real key.
- **pg-backup always connects with `sslmode=require`**, even to localhost. This worked here
  because Ubuntu's Postgres cluster ships with `ssl = on` (snakeoil certificate); check
  `su postgres -c "psql -tAc 'show ssl'"` if `/check` fails.

## Troubleshooting

- **`npm test` → `not ok … pg-backup/test/n8n/mock-google.js … require is not defined in ES module scope`**: see the first Gotcha. Use `node --test 'test/*.test.js'`.
- **`node --test test/` → `Cannot find module '/home/user/artesa/test'`**: Node 22 treats the argument as a file. Quote a glob: `node --test 'test/*.test.js'`.
- **`ERR_MODULE_NOT_FOUND` for `playwright` in a new `.mjs` script**: use `createRequire(import.meta.url)("playwright")`, as the driver does.
- **`age-keygen: error: failed to open output file "/tmp/agekey.txt": … file exists`**: `age-keygen` won't overwrite. The pg-backup block runs `rm -f` first.
- **`subir` reads the sheet but `revision` shows no articles or empty Producir/Tiempo**: the image has table borders or `#` in the article line (see Gotchas). Regenerate it with `hoja-ejemplo`.
- **A `spa.traineddata` file appears in the repo root**: running tesseract.js in **Node** from the repo caches the language file in the current folder. Delete it. The driver's in-browser OCR doesn't do this.
