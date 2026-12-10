// REPL driver for "Artesa · Hojas de producción" (headless Chromium via Playwright).
// Reads one command per line from stdin (pipe a heredoc, or run under tmux), prints
// "listo>" after each command. Run from the repo root:
//   node .claude/skills/run-artesa-hojas/driver.mjs <<'EOF'
//   open
//   login
//   ss inicio
//   EOF
// Commands: `help` lists them. Screenshots go to $ARTESA_SHOTS (default /tmp/artesa-shots).
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";

// `import "playwright"` fails (ESM ignores NODE_PATH); createRequire finds the global install.
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const URL_APP = process.env.ARTESA_URL || "http://localhost:3000";
const SHOTS = process.env.ARTESA_SHOTS || "/tmp/artesa-shots";
const CLAVE = process.env.APP_PASSWORD || "prueba";
const TABS = ["capturar", "ordenes", "reportes", "insights", "catalogo", "base"];
mkdirSync(SHOTS, { recursive: true });

const { devices } = require("playwright");
const browser = await chromium.launch({ args: ["--no-sandbox"] });
// ARTESA_MOVIL=1 emula un celular (la app se usa sobre todo desde el teléfono).
const context = await browser.newContext(process.env.ARTESA_MOVIL
  ? { ...devices["Pixel 7"], locale: "es-EC" }
  : { viewport: { width: 900, height: 1000 }, locale: "es-EC" });
const page = await context.newPage();
const errores = [];
page.on("console", (m) => { if (m.type() === "error") errores.push("console: " + m.text()); });
page.on("pageerror", (e) => errores.push("pageerror: " + e.message));
page.on("response", (r) => { if (r.status() >= 400 && r.url().includes("/api/")) errores.push(`http ${r.status()} ${r.request().method()} ${r.url()}`); });
let nShot = 0;

const log = (...a) => console.log(...a);
const hoy = () => new Date().toISOString().slice(0, 10);

// Estado del primer elemento de la cola de fotos ("En espera", "Leyendo… 3 s", "Por revisar", ...).
const estadoCola = () => page.$$eval("#cola li[data-id]", (lis) => lis.map((li) => ({
  id: li.dataset.id,
  titulo: li.querySelector("strong")?.textContent ?? "",
  estado: li.querySelector(".chip")?.textContent ?? "",
  detalle: [...li.querySelectorAll(".info .tenue")].map((x) => x.textContent).join(" "),
})));

// Renders a synthetic printed production sheet (the layout lectura-local.js expects) and saves it as PNG.
async function hojaEjemplo(destino, orden = "0076660", seccion = "TRAZADO") {
  const p = await context.newPage();
  await p.setViewportSize({ width: 1400, height: 900 });
  const [a, m, d] = hoy().split("-");
  await p.setContent(`<html><body style="font:24px Arial;padding:40px;background:#fff;color:#000">
    <div style="font-size:34px;font-weight:bold">ARTESA &nbsp; HOJA DE PRODUCCION DIARIA</div>
    <p>GRUPO: ${d}-${m}-${a} &nbsp;&nbsp; MES: ${m}/${a}</p>
    <p>CLIENTE: ANDRADE PATRICIO</p>
    <p>OBSERVACIONES: MARCA VEGA &nbsp;&nbsp;&nbsp; Seccion ${seccion}</p>
    <p>ORDEN No ${orden}</p>
    <!-- Sin bordes de tabla: con bordes el OCR deja los artículos ilegibles. -->
    <p style="margin-top:30px">ARTICULO &nbsp;&nbsp; PRODUCIR &nbsp;&nbsp; TIEMPO</p>
    <p>0944 626 BANDEJA HOJA 12 240,00</p>
    <p>GIRASOL AZUL ruta STDE</p></body></html>`);
  await p.screenshot({ path: destino });
  await p.close();
  log("hoja de ejemplo:", destino, `(orden ${orden}, sección ${seccion}, fecha ${d}-${m}-${a})`);
}

const comandos = {
  help: async () => log(Object.keys(comandos).join(" ")),
  // open [ruta] - navega a ARTESA_URL + ruta (por defecto "/").
  open: async (ruta = "/") => { await page.goto(URL_APP + ruta, { waitUntil: "domcontentloaded" }); await page.waitForLoadState("networkidle").catch(() => {}); log("url:", page.url()); },
  // login [clave] - rellena el formulario de acceso si aparece (APP_PASSWORD, por defecto "prueba").
  login: async (clave = CLAVE) => {
    const r = await page.evaluate(() => fetch("/api/sesion").then((x) => x.json()));
    if (r.dentro) return log("ya dentro (requiere_clave:", r.requiere_clave + ")");
    await page.waitForSelector("#acceso:not([hidden])", { timeout: 10000 });
    await page.fill("#clave", clave);
    await page.click("#acceso button");
    await page.waitForSelector("#acceso", { state: "hidden", timeout: 10000 }).catch(() => {});
    log((await page.isHidden("#acceso")) ? "dentro" : "FALLO: " + (await page.textContent("#acceso-error")));
  },
  // tab <nombre> - abre una pestaña y espera a que deje de decir "Cargando…".
  tab: async (nombre) => {
    if (!TABS.includes(nombre)) return log("pestañas:", TABS.join(" "));
    await page.click("#tab-" + nombre);
    await page.waitForFunction((n) => { const s = document.getElementById(n); return s && !s.hidden && !/Cargando…/.test(s.textContent); }, nombre, { timeout: 15000 });
    log("pestaña", nombre);
  },
  // orden <numero> - abre el detalle de una orden en la pestaña Órdenes.
  orden: async (numero) => {
    await comandos.tab("ordenes");
    await page.click(`.orden[data-numero="${numero}"]`);
    await page.waitForSelector("#volver", { timeout: 10000 });
    log(await page.innerText("#ordenes .panel"));
  },
  // hoja-ejemplo <png> [orden] [seccion] - genera una foto sintética de una hoja impresa.
  "hoja-ejemplo": async (destino = "/tmp/hoja-ejemplo.png", orden, seccion) => hojaEjemplo(path.resolve(destino), orden, seccion),
  // subir <foto...> - carga fotos con "Cargar varias" y espera a que la lectura termine (OCR local: ~10-40 s por foto).
  subir: async (...fotos) => {
    if (!fotos.length) return log("uso: subir <foto> [foto...]");
    await page.click("#tab-capturar");
    const antes = (await estadoCola()).length;
    await page.setInputFiles("#galeria", fotos.map((f) => path.resolve(f)));
    await page.waitForFunction((n) => {
      const lis = [...document.querySelectorAll("#cola li[data-id]")];
      return lis.length >= n && lis.slice(-1)[0] && !/En espera|Leyendo/.test(lis.at(-1).querySelector(".chip")?.textContent ?? "En espera");
    }, antes + fotos.length, { timeout: 180000, polling: 500 });
    for (const f of await estadoCola()) log(`foto ${f.id}: ${f.titulo} | ${f.estado} | ${f.detalle}`);
  },
  // cola - muestra el estado de cada foto.
  cola: async () => { for (const f of await estadoCola()) log(`foto ${f.id}: ${f.titulo} | ${f.estado} | ${f.detalle}`); },
  // revision - imprime los campos del formulario "Revisa y corrige" y las dudas.
  revision: async () => {
    if (await page.isHidden("#revision")) return log("no hay revisión abierta");
    const campos = await page.$$eval("#revision input[name]", (xs) => xs.map((x) => `${x.name}=${x.value}`));
    log(campos.join("\n"));
    const dudas = await page.$$eval("#revision .nota li", (xs) => xs.map((x) => x.textContent));
    if (dudas.length) log("dudas:\n- " + dudas.join("\n- "));
  },
  // campo <name> <valor...> - rellena un campo de la revisión (primer artículo si se repite).
  campo: async (nombre, ...valor) => { await page.fill(`#revision [name=${nombre}] >> nth=0`, valor.join(" ")); log(nombre, "=", valor.join(" ")); },
  // registro <fecha|hoy> <cantidad> <inicio> <fin> [personas] - rellena el último registro del primer artículo.
  registro: async (fecha, cantidad, inicio, fin, personas = "") => {
    const fila = page.locator("#revision .articulo").first().locator("tr.registro").last();
    await fila.locator("[data-c=fecha]").fill(fecha === "hoy" ? hoy() : fecha);
    await fila.locator("[data-c=cantidad]").fill(cantidad);
    await fila.locator("[data-c=hora_inicio]").fill(inicio);
    await fila.locator("[data-c=hora_fin]").fill(fin);
    if (personas) await fila.locator("[data-c=personas]").fill(personas);
    log("registro", fecha, cantidad, inicio, fin, personas);
  },
  // guardar - pulsa "Guardar hoja" y muestra el mensaje que deja la página.
  guardar: async () => {
    await page.click("#guardar");
    await page.waitForSelector("#mensaje .nota", { timeout: 15000 });
    log(await page.textContent("#mensaje"));
  },
  // ss [nombre] - captura de página completa en $ARTESA_SHOTS.
  ss: async (nombre = "captura") => {
    const archivo = path.join(SHOTS, `${String(++nShot).padStart(2, "0")}-${nombre}.png`);
    await page.screenshot({ path: archivo, fullPage: true });
    log("captura:", archivo);
  },
  // texto <selector> - innerText del elemento.
  texto: async (...sel) => log(await page.innerText(sel.join(" ") || "main")),
  click: async (...sel) => { await page.click(sel.join(" ")); log("click", sel.join(" ")); },
  fill: async (sel, ...valor) => { await page.fill(sel, valor.join(" ")); log("fill", sel); },
  // eval <js> - evalúa en la página y muestra el resultado (JSON).
  eval: async (...js) => log(JSON.stringify(await page.evaluate(js.join(" ")), null, 1)),
  // api <ruta> - GET a la API con la sesión del navegador.
  api: async (ruta) => log(JSON.stringify(await page.evaluate((r) => fetch(r).then((x) => x.json()), ruta), null, 1).slice(0, 4000)),
  // errores - errores de consola, de página y respuestas /api/ >= 400 desde el último "errores".
  errores: async () => { log(errores.length ? errores.join("\n") : "sin errores"); errores.length = 0; },
  quit: async () => { await browser.close(); process.exit(0); },
};

const rl = readline.createInterface({ input: process.stdin, terminal: false });
log("driver artesa-hojas:", URL_APP, "· capturas en", SHOTS);
log("listo>");
for await (const linea of rl) {
  const [cmd, ...args] = linea.trim().split(/\s+/);
  if (!cmd || cmd.startsWith("#")) continue;
  log("» " + linea.trim());
  const fn = comandos[cmd];
  if (!fn) log("comando desconocido; help");
  else {
    try { await fn(...args); } catch (e) { log("ERROR:", e.message.split("\n")[0]); }
  }
  log("listo>");
}
await browser.close();
