// Isolated browser regression checks for the actual React application.
// Requires Node 24+ and Chromium/Edge (TRADEMIRROR_TEST_BROWSER can override).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { build } from "vite";

const root = fileURLToPath(new URL("../../", import.meta.url));
const browserPath = [process.env.TRADEMIRROR_TEST_BROWSER,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/usr/bin/chromium", "/usr/bin/google-chrome"].find(p => p && existsSync(p));
assert(browserPath, "Set TRADEMIRROR_TEST_BROWSER to an installed Chromium executable");

const db = new DatabaseSync(":memory:");
db.exec(readFileSync(join(root, "src-tauri/migrations/0001_initial.sql"), "utf8"));
db.exec(`INSERT INTO accounts (id,name,broker_or_firm,starting_balance,current_balance,daily_target,account_type,is_active)
  VALUES ('acc-1','Fixture account','Fixture',25000,25000,125,'prop',1),
  ('acc-2','Fixture second account','Fixture',10000,10000,50,'prop',1);
  INSERT INTO app_settings VALUES (1,'acc-1','auto','dashboard');
  INSERT INTO quotes (text,author) VALUES ('Fixture quote','Fixture');`);

const profileDir = mkdtempSync(join(tmpdir(), "tm-device-test-"));
const dist = join(profileDir,"dist");
const server = createServer(async (req,res) => {
  const pathname = new URL(req.url,"http://127.0.0.1").pathname;
  if(pathname === "/__device_fixture_sql") {
      res.setHeader("Content-Type", "application/json");
      try {
        assert.equal(req.method, "POST");
        const parts = [];
        for await (const part of req) parts.push(part);
        const { command, query, values = [] } = JSON.parse(Buffer.concat(parts));
        assert(!/\b(?:ATTACH|DETACH|VACUUM|load_extension)\b/i.test(query),"Fixture SQL must stay in memory");
        const statement = db.prepare(query);
        let result;
        if (command === "plugin:sql|select") result = statement.all(...values);
        else if (command === "plugin:sql|execute") {
          const run = statement.run(...values);
          result = [Number(run.changes), Number(run.lastInsertRowid)];
        } else throw new Error("Unsupported fixture SQL operation");
        res.end(JSON.stringify(result));
      } catch (error) { res.statusCode = 400; res.end(JSON.stringify({ error: String(error) })); }
  } else {
    const file = resolve(dist, "."+pathname);
    if(!file.startsWith(resolve(dist)+sep)) { res.statusCode=404; res.end(); return; }
    const mime = {html:"text/html",js:"text/javascript",css:"text/css",png:"image/png",svg:"image/svg+xml",woff2:"font/woff2"}[file.split(".").at(-1)];
    try { if(mime)res.setHeader("Content-Type",mime); res.end(readFileSync(file)); }
    catch {res.statusCode=404;res.end();}
  }
});
const pause = ms => new Promise(r => setTimeout(r, ms));
async function until(probe, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await pause(150);
  }
  throw new Error(`Timed out: ${label}`);
}

let child, ws;
const pending = new Map();
let next = 0;
const errors = [];
function command(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 30000);
    pending.set(id, { resolve: value => {clearTimeout(timer); resolve(value);}, reject: err => {clearTimeout(timer); reject(err);} });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const r = await command("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
const waitSelector = selector => until(() => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`), selector);
async function clickText(label) {
  const ok = await evaluate(`(() => { const el = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)} || b.title === ${JSON.stringify(label)}); if (!el) return false; el.click(); return true; })()`);
  assert(ok, `Missing button: ${label}`);
}
async function clickTitle(label) {
  const ok = await evaluate(`(() => { const el = [...document.querySelectorAll('button')].find(b => b.title === ${JSON.stringify(label)}); if (!el) return false; el.click(); return true; })()`);
  assert(ok, `Missing titled control: ${label}`);
}
async function resize(width, height) {
  await command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await pause(400);
}
async function noPageOverflow(label) {
  const sizes = await evaluate(`({w:innerWidth,h:innerHeight,sw:document.documentElement.scrollWidth,sh:document.documentElement.scrollHeight, shell:document.querySelector('.tm-app-shell').getBoundingClientRect().toJSON()})`);
  assert(sizes.sw <= sizes.w + 1 && sizes.sh <= sizes.h + 1, `${label}: page overflow ${JSON.stringify(sizes)}`);
  assert(Math.abs(sizes.shell.width-sizes.w) <= 1 && Math.abs(sizes.shell.height-sizes.h) <= 1, `${label}: shell size`);
}
async function toolbarFits(label) {
  const widths = await evaluate(`[...document.querySelectorAll('.tm-chart-toolbar')].map(e=>[e.clientWidth,e.scrollWidth])`);
  assert(widths.length > 0 && widths.every(([w,s]) => s <= w+2), `${label}: toolbar clipping ${JSON.stringify(widths)}`);
}
async function dashboardFits(label) {
  const clipped = await evaluate(`[...document.querySelectorAll('.tm-dashboard-grid > div')].flatMap(e=>{const p=e.querySelector('.panel');if(!p)return [];const r=e.getBoundingClientRect(),s=p.getBoundingClientRect();return s.bottom>r.bottom+2||s.right>r.right+2?[p.className]:[]})`);
  assert.deepEqual(clipped,[],`${label}: overlapping dashboard panels`);
}
async function actionVisible() {
  const bounds = await evaluate(`(() => {const b=document.querySelector('.tm-trade-footer button'), p=document.querySelector('.tm-trade-panel'); if(!b||!p)return null; const r=b.getBoundingClientRect(), s=p.getBoundingClientRect(); return {ok:r.width>0&&r.height>0&&r.top>=s.top&&r.bottom<=Math.min(s.bottom,innerHeight)+1&&r.left>=0&&r.right<=innerWidth+1,button:r.toJSON(),panel:s.toJSON()}})()`);
  assert(bounds?.ok, `Planning action inaccessible: ${JSON.stringify(bounds)}`);
}
try {
  await build({root,logLevel:"warn",build:{outDir:dist,emptyOutDir:false,target:"esnext",rollupOptions:{input:join(root,"tools/device_layout/fixture.html")}}});
  await new Promise(r => server.listen(0,"127.0.0.1",r));
  const port = server.address().port;
  console.log("Isolated fixture server listening");
  const browserDir = join(profileDir,"browser");
  child = spawn(browserPath, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-background-networking",
    "--disable-extensions", "--remote-debugging-port=0", `--user-data-dir=${browserDir}`, "about:blank"], { windowsHide: true, stdio: "ignore" });
  const portFile = join(browserDir, "DevToolsActivePort");
  const debugPort = await until(() => existsSync(portFile) && readFileSync(portFile, "utf8").split(/\r?\n/)[0], "Chromium start");
  console.log("Isolated browser ready");
  const pages = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  ws = new WebSocket(pages.find(p => p.type === "page").webSocketDebuggerUrl);
  await new Promise((r,j) => { ws.addEventListener("open", r, { once:true }); ws.addEventListener("error", j, { once:true }); });
  ws.addEventListener("message", event => {
    const m = JSON.parse(event.data);
    if (m.id) { const p = pending.get(m.id); pending.delete(m.id); if (p) m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
    else if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  });
  await command("Runtime.enable");
  await command("Network.enable");
  await command("Network.setBlockedURLs", { urls: ["https://*"] });
  for (const [device,width,height] of [["DESKTOP",1920,1080],["MACBOOK",1710,1107]]) {
    console.log(`Testing ${device}`);
    await resize(width,height);
    await command("Page.navigate", { url:`http://127.0.0.1:${port}/tools/device_layout/fixture.html?device=${device}` });
    try {
      await until(() => evaluate(`document.documentElement.dataset.device === '${device}' && !!document.querySelector('.tm-dashboard-grid')`), `${device} dashboard`, 40000);
    } catch (error) {
      console.error(await evaluate(`document.body.innerText.slice(0,1000)`), errors);
      throw error;
    }
    await pause(3000); // splash animation completes; fixture has no native window
    await noPageOverflow(`${device} dashboard`);
    if(device === "DESKTOP") {
      const baseline = await evaluate(`({sidebar:document.querySelector('.tm-sidebar').getBoundingClientRect().width, gap:getComputedStyle(document.querySelector('.tm-dashboard-grid')).gap, rows:getComputedStyle(document.querySelector('.tm-dashboard-grid')).gridTemplateRows})`);
      assert.equal(baseline.sidebar,220); assert.equal(baseline.gap,"12px"); assert(baseline.rows.startsWith("80px 80px 80px 138px 51px 51px 51px"));
    } else {
      for (const [w,h] of [[1710,1107],[1440,900],[1200,700],[1710,1107]]) {
        await resize(w,h); await dashboardFits(`MACBOOK Dashboard ${w}x${h}`); await noPageOverflow(`MACBOOK Dashboard ${w}x${h}`);
      }
    }
    await clickText("Analytics"); await waitSelector(".tm-chart-toolbar"); await pause(1000);
    await noPageOverflow(`${device} analytics`);
    if (device === "DESKTOP") {
      const layout = await evaluate(`({wrap:getComputedStyle(document.querySelector('.tm-chart-toolbar')).flexWrap,overflow:getComputedStyle(document.querySelector('.tm-chart-toolbar')).overflowX})`);
      assert.deepEqual(layout,{wrap:"nowrap",overflow:"auto"});
    } else await toolbarFits("MACBOOK single chart");
    await clickText("Trade"); await waitSelector(".tm-trade-panel");
    assert(await evaluate(`!![...document.querySelectorAll('.tm-trade-panel button')].find(b=>b.textContent.includes('Place Trade (Planning Mode)'))`));
    if(device === "DESKTOP") assert.equal(await evaluate(`!!document.querySelector('.tm-trade-footer')`),false);
    else {
      await actionVisible();
      await clickText("Copy TradeOFF"); // toggle only; no orders or plans submitted
      await evaluate(`document.querySelector('.tm-trade-scroll').scrollTop=9999`);
      await actionVisible();
      for (const [w,h] of [[1440,900],[1200,700],[1710,1107]]) {
        await resize(w,h); await noPageOverflow(`MACBOOK ${w}x${h}`); await toolbarFits(`MACBOOK ${w}x${h}`); await actionVisible();
      }
      await clickText("Indicators"); await resize(1200,700);
      const menus = await evaluate(`[...document.body.children].filter(e=>e.style.position==='fixed'&&e.style.zIndex==='1000').map(e=>e.getBoundingClientRect().toJSON())`);
      assert(menus.length>0 && menus.every(r=>r.left>=0&&r.top>=0&&r.right<=1201&&r.bottom<=701),`MACBOOK indicator menus: ${JSON.stringify(menus)}`);
      await clickText("Indicators"); await resize(1710,1107);
      await clickTitle("Quad View — 4 independent charts"); await waitSelector(".tm-quad-grid"); await pause(500);
      await toolbarFits("MACBOOK quad"); await noPageOverflow("MACBOOK quad");
      await resize(1200,700); await toolbarFits("MACBOOK compact quad"); await noPageOverflow("MACBOOK compact quad"); await resize(1710,1107);
      await clickTitle("Exit Quad View"); await clickTitle("Expand panel right of chart"); await waitSelector(".tm-chart-side");
      await clickTitle("Enter fullscreen (F11)"); await resize(1710,1107); await noPageOverflow("MACBOOK fullscreen resize");
    }
    await clickText("Trade Log"); await waitSelector(".tm-trade-log"); await noPageOverflow(`${device} trade log`);
    await until(() => evaluate(`[...document.querySelectorAll('button')].some(b=>b.textContent.includes('New Trade'))`),"new trade control");
    await clickText("+ New Trade"); await waitSelector("#trade-form-inner");
    await noPageOverflow(`${device} trade form`);
    await clickText("Cancel");
    await clickText("Settings"); await waitSelector(".tm-settings"); await noPageOverflow(`${device} settings`);
    console.log(`${device}: layout, navigation and trading controls passed`);
  }
  assert.equal(errors.length,0,errors.join("\n"));
  console.log("Device layout checks passed; no native app/runtime data opened.");
} finally {
  if(ws?.readyState===WebSocket.OPEN) { try { await Promise.race([command("Browser.close"),pause(1000)]); } catch {} ws.close(); }
  if(child && child.exitCode===null) child.kill();
  await new Promise(r=>server.close(r)); db.close();
  // This test owns only its unique temporary browser profile.
  const safe = resolve(profileDir), base = resolve(tmpdir())+sep;
  if (safe.startsWith(base) && safe.slice(base.length).startsWith("tm-device-test-")) {
    await pause(800);
    try { rmSync(safe,{recursive:true,force:true,maxRetries:5,retryDelay:200}); } catch { console.warn("Temporary browser profile remains:",safe); }
  }
}
