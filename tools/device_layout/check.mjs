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
async function checkAlerts(label, quad = false) {
  const trigger = ".tm-chart-primary-actions .tm-alerts-trigger";
  const dialog = ".tm-alerts-dialog";
  const click = selector => evaluate(`document.querySelector('${selector}').click()`);
  const escape = () => command("Input.dispatchKeyEvent", {type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
  const bell = active => until(() => evaluate(`(() => {
    const icon = document.querySelector('${trigger} > svg');
    const style = getComputedStyle(icon);
    return ${active} ? style.color === "rgb(250, 204, 21)" && style.fill === style.color :
      style.color !== "rgb(250, 204, 21)" && style.fill === "none";
  })()`), label + (active ? " yellow bell" : " idle bell"));
  const lastRow = ".tm-alert-list > div:last-child";
  const removeLast = () => click(lastRow + ' [aria-label="Delete alert"]');
  await bell(false);
  assert(await evaluate(`(() => {
    const buttons = document.querySelectorAll('${trigger}');
    const bell = buttons[0], divider = bell.nextElementSibling, camera = divider.nextElementSibling;
    return buttons.length === 1 && bell.querySelector("svg") && divider.offsetWidth === 1 &&
      camera.title.startsWith("Save a snapshot") && bell.offsetLeft < divider.offsetLeft &&
      divider.offsetLeft < camera.offsetLeft && !document.querySelector('${dialog}');
  })()`), label + " bell, divider, snapshot");
  const open = async () => {
    await evaluate(`document.querySelector('${trigger}').focus()`);
    await click(trigger);
    await waitSelector(dialog + ":modal");
    assert(await evaluate(`(() => {
      const d = document.querySelector('${dialog}'), rect = d.getBoundingClientRect();
      const telegram = d.querySelector('header [role="switch"]'), test = telegram.previousElementSibling;
      return test.textContent === "Test" && test.offsetTop === telegram.offsetTop &&
        test.getBoundingClientRect().right <= telegram.getBoundingClientRect().left &&
        d.ariaLabel === document.querySelector('${trigger}').title &&
        rect.left >= 0 && rect.top >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth &&
        d.textContent.includes("Add Alert");
    })()`), label + " popup");
  };
  const closed = () => until(() => evaluate(`!document.querySelector('${dialog}') &&
      document.activeElement.matches('${trigger}')`), label + " restore focus to bell");
  await open();
  const mac = label.startsWith("MACBOOK");
  if (!quad) {
    const height = () => evaluate(`document.querySelector('${dialog}').offsetHeight`);
    const compact = await height();
    await click(".tm-alert-add");
    assert(await height() > compact, label + " dialog grows with an added row");
    assert.equal(await evaluate("!!JSON.parse(sessionStorage.fixtureAlerts).at(-1).notifications.mac"), mac);
    for (let i = 1; i < 18; i++) await click(".tm-alert-add");
    const checkScroll = async () => {
      assert(await evaluate(`(() => {
        const d = document.querySelector('${dialog}'), list = d.querySelector('.tm-alert-list');
        const header = d.querySelector('header').getBoundingClientRect();
        list.scrollTop = list.scrollHeight;
        const last = list.lastElementChild.getBoundingClientRect();
        return d.offsetHeight <= Math.ceil(innerHeight * .92) && list.scrollTop > 0 &&
          header.top >= 0 && header.top === d.querySelector('header').getBoundingClientRect().top &&
          last.bottom <= list.getBoundingClientRect().bottom && d.getBoundingClientRect().bottom <= innerHeight;
      })()`), label + " long alert list scrolls inside the dialog");
    };
    await checkScroll();
    await resize(...(mac ? [1710,1107] : [1920,1080]));
    await checkScroll();
    assert(await evaluate('document.querySelector(".tm-alert-list").clientHeight > 540'), label + " taller list");
    await resize(1200,700);
    for (let i = 0; i < 18; i++) await removeLast();
    assert.equal(await height(), compact, label + " dialog shrinks after deletion");
    await bell(false);
  }
  const telegram = '.tm-alerts-dialog header [role="switch"]';
  const telegramState = on => waitSelector(telegram + ':enabled[aria-checked="' + on + '"]');
  const originalAlerts = await evaluate("sessionStorage.fixtureAlerts");
  await telegramState(true);
  await evaluate('sessionStorage.telegramError = "1"');
  await click(telegram);
  await waitSelector('.tm-alert-levels [role="alert"]');
  await telegramState(true);
  await evaluate("delete sessionStorage.telegramError");
  await click(telegram);
  await telegramState(false);
  await click(dialog + ' [aria-label="Close alerts"]');
  await closed();
  await open();
  await telegramState(false);
  assert.equal(await evaluate("sessionStorage.fixtureAlerts"), originalAlerts);
  const initialCount = await evaluate("JSON.parse(sessionStorage.fixtureAlerts).length");
  await evaluate('sessionStorage.noCandle = "1"');
  await click(".tm-alert-activate");
  await waitSelector('.tm-alert-levels [role="alert"]');
  await bell(false);
  await evaluate("delete sessionStorage.noCandle");
  await click(".tm-alert-activate");
  await waitSelector('.tm-alert-levels [role="status"]');
  await bell(true);
  const armed = await evaluate("JSON.parse(sessionStorage.fixtureAlerts).slice(-4)");
  assert.deepEqual(armed.map(a => a.name), ["Yesterday High","Yesterday Low","Last Week High","Last Week Low"]);
  assert(armed.every(a => a.notifications.telegram && a.notifications.mac === mac && a.direction === "touches"));
  assert(await evaluate(`(() => {
    const d = document.querySelector('${dialog}'), rect = d.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight && d.scrollWidth <= d.clientWidth &&
      [...d.querySelectorAll('.tm-alert-list button')].filter(b => b.textContent === 'touches').length === 4;
  })()`), label + " four levels fit");
  if (mac) {
    await until(() => evaluate('document.querySelector(".tm-mac-notifications")?.textContent.includes("Mac notifications on")'), label+" Mac access");
    await clickText("Notification Settings");
    assert.equal(await evaluate("sessionStorage.macSettings"), "opened");
    await clickText("Mac Sound…");
    assert.equal(await evaluate("sessionStorage.macSound"), "opened");
    assert.equal(await evaluate("JSON.parse(sessionStorage.fixtureAlerts).length"), initialCount + 4);
    assert(await evaluate('document.querySelector(".tm-alerts-dialog:modal") !== null'));
  } else assert.equal(await evaluate('!!document.querySelector(".tm-mac-notifications")'), false);
  assert(await evaluate('document.querySelector(".tm-alert-levels").textContent.includes("6 PM ET")'));
  await click(lastRow + " .tm-level-switch");
  await waitSelector(lastRow + ' .tm-level-switch[aria-checked="false"]');
  await bell(true);
  await click(lastRow + " .tm-level-switch");
  await waitSelector(lastRow + ' .tm-level-switch[aria-checked="true"]');
  await clickText("Turn all off");
  await bell(false);
  await clickText("Activate all four");
  await bell(true);
  await waitSelector(".tm-alert-activate:enabled");
  assert.equal(await evaluate("JSON.parse(sessionStorage.fixtureAlerts).length"), initialCount + 4);
  await click(lastRow + ' [title="Alert settings"]');
  await waitSelector(".tm-alert-menu .tm-alert-route");
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.tm-alert-route[aria-pressed=true]')]
    .map(b => b.firstElementChild.textContent)`), mac ? ["Telegram","Mac"] : ["In-app","Telegram"]);
  assert(await evaluate('document.querySelector(".tm-alert-menu").textContent.includes("ON · PAUSED")'));
  await escape();
  await until(() => evaluate('!document.querySelector(".tm-alert-menu")'), "close level settings");
  await click(telegram);
  await telegramState(true);
  assert.deepEqual(await evaluate("JSON.parse(sessionStorage.fixtureAlerts).slice(-4)"), armed);
  if (!quad) {
    // Test and real hits use system notifications only on MacBook.
    await evaluate('delete sessionStorage.webAudio');
    const beforeTest = await evaluate("sessionStorage.fixtureAlerts");
    await clickText("Test");
    const preview = await evaluate("JSON.parse(sessionStorage.testNotification)");
    assert.equal(preview.title, armed[0].instrument.replace("_","/") + " · Yesterday High · 2nd touch");
    assert.equal(preview.body, "From below · Level 1.15 · Price 1.15");
    const popupText = () => evaluate('document.querySelector(".tm-alerts-dialog").textContent');
    assert.equal((await popupText()).includes(preview.title), !mac);
    assert.equal((await popupText()).includes(preview.body), !mac);
    assert.equal(await evaluate("sessionStorage.fixtureAlerts"), beforeTest);
    if (!mac) await clickText("×");
    // Two hits before one poll, with no real sound or network calls.
    await evaluate(`(() => {
      const list = JSON.parse(sessionStorage.fixtureAlerts), row = list.at(-1);
      Object.assign(list.find(a => a.id === "other"), { name:"Custom hit", status:"triggered",
        direction:"touches", touch_approach:"From above", last_hit_price:1.2, notifications:{in_app:true} });
      row.level_touch_count = row.level_sequence = 2;
      sessionStorage.fixtureHits = JSON.stringify(["1st", "2nd"].map((ord,i) => ({
        alert_id:row.id, level_sequence:i+1, title:row.level_key+" · "+ord+" touch",
        body:(i ? "From below" : "From above") + " · Level 1.08 · Price 1.08",
        alert_price:1.08, notifications:row.notifications
      })));
      sessionStorage.fixtureAlerts = JSON.stringify(list);
    })()`);
    await until(async () => (await popupText()).includes("2 touches"), label + " repeat count");
    const content = await popupText();
    for (const text of ["Last Week Low · 1st touch","Last Week Low · 2nd touch",
      "From above · Level 1.08", "From below · Level 1.08", "Custom hit", "From above · GBP/USD"])
      assert.equal(content.includes(text), !mac, label + " toast " + text);
    assert.equal(await evaluate('sessionStorage.webAudio === "attempted"'), !mac);
    await bell(true);
    if (!mac) for (let i=0; i<3; i++) await clickText("×");
  }
  for (let i=0; i<4; i++) await removeLast();
  await bell(false);
  if (!quad) {
    await click(dialog + ' [aria-label="Close alerts"]');
    await closed();
    await open();
    // Alerts are confined to the disposable browser profile. Never send a notification.
    await click(".tm-alert-add");
    await bell(true);
    await click(lastRow + " button[aria-expanded]");
    await waitSelector('.tm-alert-menu input[value="rsi"]');
    await click('.tm-alert-menu input[value="rsi"]');
    await waitSelector('[title="Save changes to this alert"]');
    await click(lastRow + ' [title="Alert settings"]');
    await waitSelector(".tm-alert-menu");
    assert(await evaluate(`(() => {
      const menu = document.querySelector(".tm-alert-menu"), rect = menu.getBoundingClientRect();
      return menu.closest("dialog:modal") && menu.textContent.includes("Timeframes") &&
        rect.top >= 0 && rect.bottom <= innerHeight && menu.contains(document.elementFromPoint(rect.x+12,rect.y+12));
    })()`), label + " usable settings inside popup");
    await escape();
    await until(() => evaluate(`!document.querySelector('.tm-alert-menu') && !!document.querySelector('${dialog}:modal')`), label + " close just settings");
    await escape();
    await closed();
    await bell(true);
    // Simulate the companion firing while the popup is closed with an unsaved RSI draft.
    await evaluate(`(() => {
      const list = JSON.parse(sessionStorage.fixtureAlerts);
      Object.assign(list.at(-1), {status:"triggered", last_hit_price:1.21, notifications:{in_app:false,telegram:false}});
      sessionStorage.fixtureAlerts = JSON.stringify(list);
    })()`);
    await bell(false);
    await open();
    assert(await evaluate(`document.querySelector('${lastRow}').textContent.includes("triggered")`));
    await clickTitle("Save changes to this alert");
    await waitSelector(lastRow + ' [title="No unsaved changes"]');
    const saved = await evaluate("JSON.parse(sessionStorage.fixtureAlerts).at(-1)");
    assert.equal(saved.direction, "rsi");
    assert.equal(saved.status, "triggered");
    assert.equal(saved.last_hit_price, 1.21);
    await removeLast();
    await click(".tm-alert-add");
    await bell(true);
  }
  await click(".tm-alert-add");
  await bell(true);
  await removeLast();
  if (!quad) {
    await bell(true);
    await removeLast();
  }
  await escape();
  await closed();
  await bell(false);
  console.log(label + " Alerts popup passed");
}

async function verifyChartPreview(label) {
  await clickTitle("Save a snapshot of the chart + toolbar to a trade");
  await until(() => evaluate(`document.querySelector('img[alt="Chart snapshot preview"]')?.naturalWidth > 0`), label+" PNG", 12000);
  const details = await evaluate(`(() => {
    const img = document.querySelector('img[alt="Chart snapshot preview"]');
    const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save to Trade');
    return { png: img.src.startsWith('data:image/png;base64,'), width: img.naturalWidth,
      height: img.naturalHeight, disabled: button?.disabled };
  })()`);
  assert(details.png && details.width > 500 && details.height > 300 && details.disabled, label+" preview without trades");
  await evaluate("document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))");
  await until(() => evaluate(`!document.querySelector('img[alt="Chart snapshot preview"]')`), label+" close picker");
  console.log(label+" preview passed", details);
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
  const bars = await evaluate(`[...document.querySelectorAll('.tm-chart-toolbar')].map(bar => {
    const main = bar.querySelector('.tm-chart-controls');
    const centers = [...bar.querySelectorAll('button')].map(b => {
      const r = b.getBoundingClientRect();
      return r.top + r.height / 2;
    });
    return { overflow: Math.max(bar.scrollWidth - bar.clientWidth, main.scrollWidth - main.clientWidth),
             stagger: Math.max(...centers) - Math.min(...centers) };
  })`);
  assert(bars.length && bars.every(b => b.overflow <= 1 && b.stagger <= 1), label + " toolbar " + JSON.stringify(bars));
}
const chartTrigger = '.tm-overlay-trigger[aria-label="Chart"]';
const chartTimeframe = () => evaluate(`document.querySelector('${chartTrigger}:enabled .tm-overlay-active').innerText`);
async function chooseChartTimeframe(tf) {
  await evaluate(`document.querySelector('${chartTrigger}:enabled').click()`);
  await waitSelector(".tm-chart-intervals");
  await evaluate(`[...document.querySelectorAll('.tm-chart-intervals button')].find(b => b.textContent === '${tf}').click()`);
  await until(() => evaluate(`!document.querySelector('.tm-chart-intervals') &&
    document.activeElement.matches('${chartTrigger}') &&
    document.activeElement.querySelector('.tm-overlay-active').innerText === '${tf}'`), "select chart " + tf);
}

async function checkRsiPane(device) {
  const chart = ".tm-chart-column .tv-lightweight-charts";
  const panes = () => evaluate(`[...document.querySelector('${chart}').querySelectorAll('tr')]
    .filter(row => row.querySelectorAll('canvas').length >= 4).map(row => row.getBoundingClientRect().toJSON())`);
  const checkSplit = async () => {
    await until(async () => (await panes()).length === 2, "separate price and RSI rows");
    const [price, rsi] = await panes();
    assert(price.height > rsi.height && price.bottom <= rsi.top && rsi.height >= 55);
    assert.equal(price.width, rsi.width);
    // Check the drawn series itself, excluding the axis and legend.
    const shades = await until(() => evaluate(`(() => {
      const rows = [...document.querySelector('${chart}').querySelectorAll('tr')].filter(r=>r.querySelectorAll('canvas').length >= 4);
      const canvas = [...rows[1].querySelectorAll('canvas')].sort((a,b) => b.width-a.width)[0];
      const { data, width, height } = canvas.getContext('2d').getImageData(100, 0, canvas.width-100, canvas.height);
      let blue = 0, amber = 0;
      for (let i = 0; i < data.length; i+=4) {
        if (data[i+2]>140 && data[i+2]-data[i+1]>35 && data[i+1]-data[i]>28) blue++;
        if (data[i]>145 && data[i+1]>92 && data[i+2]<40) amber++;
      }
      if (canvas.dataset.blueWidth !== "1" || blue <= 100 || amber <= 60) return false;
      // Median brightness ignores the traces and grid. Sample RSI 65, 55 and 35 on the fixture's 20–80 scale.
      return [65, 55, 35].map(level => {
        const row = Math.floor(height * (0.08 + 0.88 * (80 - level) / 60));
        const samples = [];
        for (let x = 0; x < width; x += 5) {
          const p = 4 * (row * width + x);
          samples.push(Math.round((data[p] + data[p+1] + data[p+2]) / 3));
        }
        return samples.sort((a,b) => a-b)[Math.floor(samples.length/2)];
      });
    })()`), "1 px blue RSI and amber trend below price");
    const [upper, center, lower] = shades;
    // The plot averages 18 on a 0–255 scale. The tints add about 4 and 17 respectively.
    assert(Math.abs(upper - 22) <= 2 && Math.abs(lower - 22) <= 2 && Math.abs(center - 35) <= 2,
      device + " RSI outer/center/outer brightness " + shades);
    return { rsi, shades };
  };
  const { rsi: lower, shades } = await checkSplit();
  console.log(device + " RSI outer/center/outer brightness", shades);
  if (device === "MACBOOK") {
    await clickTitle("Horizontal Line");
    const x = lower.left + lower.width / 2, y = lower.top + lower.height / 2;
    for (const type of ["mouseMoved","mousePressed","mouseReleased"]) {
      await command("Input.dispatchMouseEvent", {type, button:"left", buttons:type==="mousePressed"?1:0, x, y});
    }
    assert(await evaluate(`!Object.keys(localStorage).some(k => k.startsWith("tm_chart_drawings_") && JSON.parse(localStorage[k]).length)`),
      "RSI click must not draw a line on price");
    await clickTitle("Cursor (select / deselect a drawing)");
  }
  await clickText("Indicators");
  await clickText("RSI 14");
  await until(async () => (await panes()).length === 1, "remove RSI pane");
  await until(() => evaluate(`JSON.parse(localStorage.tm_chart_view_settings).showRsi14 === false`), "save RSI preference");
  await clickText("Volume");
  await clickText("RSI 14");
  await clickText("Indicators");
  await checkSplit();
  // With volume off, the price pane is briefly empty during a mode switch.
  await clickText("candles");
  await checkSplit();
  const initial = await chartTimeframe();
  const other = initial === "1H" ? "1D" : "1H";
  for (const tf of [other, initial]) {
    await chooseChartTimeframe(tf);
    await until(() => evaluate(`JSON.parse(localStorage.tm_analytics_last_selection).chartTf === '${tf}' &&
      document.querySelector('${chart}').getBoundingClientRect().width > 0`), "save chart timeframe");
    await checkSplit();
  }
  await clickText("line");
  await clickText("Indicators"); await clickText("Volume"); await clickText("Indicators");
  await checkSplit();
  console.log(device + " separate RSI pane, settings and chart switches passed");
}

async function checkStrategies(device) {
  const row = ".tm-strategies-strip";
  const next = '[aria-label="Next strategies"]', prev = '[aria-label="Previous strategies"]';
  const click = selector => evaluate(`document.querySelector('${selector}').click()`);
  const cards = await evaluate(`[...document.querySelector('${row}').children].map(c => c.dataset.indicator)`);
  assert.equal(cards.length, 35);
  assert.equal(new Set(cards).size, cards.length);
  const expectedTFs = ["1W", "1D", "4H", "1H", "15M", "5M", "1M"];
  const readings = selector => evaluate(`[...document.querySelectorAll('${selector} [data-stack-tf]')].map(r => [r.dataset.stackTf, r.lastElementChild.textContent])`);
  for (const id of cards) {
    const data = await readings(row + ' [data-indicator="' + id + '"]');
    assert.deepEqual(data.map(r => r[0]), expectedTFs, id + " timeframe order");
    // Fixture has 240 candles, fewer than SMA 400 needs. VWAP is intraday only.
    for (const [tf, value] of data) {
      const unavailable = id === "sma400-stack" || (id === "vwap-stack" && ["1W","1D"].includes(tf));
      assert(value && value !== "…" && (value === "—") === unavailable, id + " " + tf + " " + value);
    }
  }

  const visible = () => evaluate(`(() => {
    const s = document.querySelector('${row}'), bounds = s.getBoundingClientRect();
    return [...s.children].filter(c => {
      const r = c.getBoundingClientRect();
      return r.left >= bounds.left-1 && r.right <= bounds.right+1 && r.top === s.firstElementChild.getBoundingClientRect().top;
    }).map(c => c.dataset.indicator);
  })()`);
  const seen = new Set();
  for (let i = 0; i < cards.length; i++) {
    const page = await visible();
    page.forEach(id => seen.add(id));
    if (page.includes(cards.at(-1))) break;
    await click(next);
    await until(async () => (await visible())[0] !== page[0], "scroll strategies forward");
  }
  assert.deepEqual([...seen], cards, "every strategy is reachable without wrapping");
  await until(() => evaluate(`document.querySelector('${next}').disabled`), "last strategy reached");
  const last = '[data-indicator="' + cards.at(-1) + '"]';
  await click(row + " " + last + " .tm-indicator-star");
  await waitSelector(".tm-favorites-strip " + last);
  const expected = await readings(row + " " + last);
  assert.deepEqual(await readings(".tm-favorites-strip " + last), expected);
  await click(".tm-favorites-strip " + last + " .tm-card-header > button:last-child");
  await waitSelector('[aria-label="Close expanded panel"]');
  assert.deepEqual(await readings(".tm-analytics > .fixed"), expected);
  assert(await evaluate(`document.querySelector('.tm-analytics > .fixed').textContent.includes("How to read")`));
  await click('.tm-analytics > .fixed .tm-indicator-star');
  await click('[aria-label="Close expanded panel"]');
  await click(prev);
  await until(async () => !(await visible()).includes(cards.at(-1)), "scroll strategies back");
  await evaluate(`document.querySelector('${row}').scrollLeft = 0`);
  await until(() => evaluate(`document.querySelector('${prev}').disabled`), "first strategy reached");
  console.log(device + " all 35 strategy stacks, paging, copy and expansion passed");
}

async function checkRsiBands(selector) {
  await until(() => evaluate(`(() => {
    const svg = document.querySelector('${selector} .recharts-surface');
    if (!svg) return false;
    const guides = [...svg.querySelectorAll('.recharts-reference-line-line')].map(line => line.y1.baseVal.value).sort((a,b) => a-b);
    const bands = [...svg.querySelectorAll('.recharts-reference-area-rect')].sort((a,b) => a.getBBox().y-b.getBBox().y);
    // RSI 9 has extra 80 and 20 guides. Skip the dashed midline on both scales.
    if (guides.length === 7) { guides.shift(); guides.pop(); }
    const edges = [guides[0], guides[1], guides[3], guides[4]];
    return guides.length === 5 && bands.length === 3 && bands.every((area, i) => {
      const box = area.getBBox();
      const fill = i === 1 ? 'rgba(210,222,240,0.082)' : 'rgba(210,222,240,0.02)';
      return area.getAttribute('fill') === fill && getComputedStyle(area).fillOpacity === '1' &&
        Math.abs(box.y - edges[i]) < 1 && Math.abs(box.y + box.height - edges[i+1]) < 1;
    });
  })()`), "soft RSI center between faint outer bands in " + selector);
}

async function checkIndicatorFavorites(device) {
  const strip = ".tm-favorites-strip";
  const dialog = ".tm-favorite-picker[open]";
  const original = '.tm-indicator-section:not([aria-label="Favorites"]) [data-indicator]';
  const ids = selector => evaluate(`[...document.querySelectorAll('${selector}')].map(e => e.dataset.indicator)`);
  const click = selector => evaluate(`document.querySelector('${selector}').click()`);
  const originals = await ids(original);
  assert.equal(new Set(originals).size, 57);
  async function checkSelection(expected) {
    assert.deepEqual(await ids(strip+" [data-indicator]"), expected);
    assert.deepEqual(await ids(original), originals);
    const state = await evaluate(`[...document.querySelectorAll("[data-indicator]")].map(el => {
      const star = el.querySelector(".tm-indicator-star");
      return { id:el.dataset.indicator, active:star.ariaPressed === 'true', color:getComputedStyle(star).color };
    })`);
    for (const card of state) {
      assert.equal(card.active, expected.includes(card.id), card.id + " star state");
      assert.equal(card.color, card.active ? "rgb(250, 204, 21)" : "rgb(117, 129, 148)", card.id + " star color");
    }
  }
  await checkSelection([]);
  await click('[data-indicator="ms-stack"] .tm-indicator-star');
  await checkSelection(["ms-stack"]);
  await clickTitle("Manage favorite indicators");
  await waitSelector(dialog);
  const options = await evaluate(`[...document.querySelectorAll('.tm-picker-list button')].map(b=>b.textContent)`);
  assert.deepEqual(options, await evaluate(`[...document.querySelectorAll('${original} .tm-card-header > span')].map(e=>e.textContent)`));
  assert(await evaluate(`document.activeElement === document.querySelector('${dialog} input')`), "favorites search has focus");
  await command("Input.insertText", { text:"macd" });
  await until(() => evaluate(`document.querySelectorAll('.tm-picker-list button').length === 2`), "filter favorite list");
  await clickText("MACD");
  await clickText("MACD STACK");
  await clickText("MACD STACK");
  await clickText("Done");
  await checkSelection(["ms-stack","macd"]);
  await click(strip+' [aria-label="Expand MACD"]');
  await waitSelector('[aria-label="Close expanded panel"]');
  await click('.tm-analytics > .fixed .tm-indicator-star');
  await click('[aria-label="Close expanded panel"]');
  await checkSelection(["ms-stack"]);
  await clickTitle("Manage favorite indicators");
  await waitSelector(dialog);
  await clickText("RSI (14)");
  await clickText("MACD STACK");
  await command("Input.dispatchKeyEvent", { type:"keyDown", key:"Escape", code:"Escape", windowsVirtualKeyCode:27 });
  await until(() => evaluate(`!document.querySelector('${dialog}')`), "dismiss favorites");
  await checkSelection(["ms-stack","rsi14","macd-stack"]);
  await checkRsiBands(original + '[data-indicator="rsi9"]');
  await checkRsiBands(original + '[data-indicator="rsi14"]');
  await checkRsiBands(strip + ' [data-indicator="rsi14"]');
  await click(strip + ' [aria-label="Expand RSI (14)"]');
  await checkRsiBands(".tm-analytics > .fixed");
  await click('[aria-label="Close expanded panel"]');

  // Exercise real pointer capture on a row with two different card widths.
  await evaluate(`document.querySelector('.tm-favorites-strip').scrollIntoView({block:"center"})`);
  const grip = id => strip+' [data-indicator="'+id+'"] .tm-favorite-grip';
  async function dragFavorite(from, to, cancel = false) {
    const center = id => evaluate(`(() => {
      const r = document.querySelector('${grip(id)}').getBoundingClientRect();
      return {x:r.x+r.width/2, y:r.y+r.height/2};
    })()`);
    const start = await center(from), end = await center(to);
    await command("Input.dispatchMouseEvent", {type:"mousePressed",button:"left",buttons:1,...start});
    await command("Input.dispatchMouseEvent", {type:"mouseMoved",button:"left",buttons:1,...end});
    await waitSelector(strip+' [data-indicator="'+to+'"][data-drop]');
    if (cancel) await command("Input.dispatchKeyEvent", { type:"keyDown", key:"Escape", code:"Escape" });
    await command("Input.dispatchMouseEvent", {type:"mouseReleased",button:"left",...end});
    assert(await evaluate(`!document.querySelector('.tm-favorites-strip [data-moving], .tm-favorites-strip [data-drop]')`));
  }
  await dragFavorite("ms-stack","macd-stack");
  await checkSelection(["rsi14","macd-stack","ms-stack"]);
  await dragFavorite("ms-stack","rsi14",true);
  await checkSelection(["rsi14","macd-stack","ms-stack"]);
  await evaluate(`document.querySelector('${grip("ms-stack")}').focus()`);
  await command("Input.dispatchKeyEvent", {type:"keyDown", key:"ArrowLeft", code:"ArrowLeft"});
  await checkSelection(["rsi14","ms-stack","macd-stack"]);
  await click(strip+' [data-indicator="macd-stack"] .tm-indicator-star');
  await clickText("Dashboard"); await waitSelector(".tm-dashboard-grid");
  await clickText("Analytics"); await waitSelector(".tm-chart-toolbar");
  await waitSelector(strip); // Lower panels reopen in their saved state.
  await checkSelection(["rsi14","ms-stack"]);
  await click(strip+' [data-indicator="ms-stack"] .tm-indicator-star');
  await checkSelection(["rsi14"]);
  await click(original+'[data-indicator="rsi14"] .tm-indicator-star');
  await checkSelection([]);
  console.log(device + " indicator favorites, picker, expansion, reordering and saved order passed");
}
// Recreate the WebView, rather than merely remounting Analytics. Wait for the
// actual candle plot and asynchronous calendar before comparing scroll offsets.
async function checkIndicatorGroups(device) {
  const groups = ["Favorites", "Strategies", "Price Structure", "Regime & Structure",
    "Context & Patterns", "Trend & Direction", "Momentum & Oscillators", "Volatility & Bands"];
  const state = () => evaluate(`[...document.querySelectorAll(".tm-indicator-section")].map(section => {
    const toggle = section.querySelector(".tm-indicator-disclosure");
    const bodies = toggle.getAttribute("aria-controls").split(" ").map(id => document.getElementById(id));
    const paired = ["Price Structure", "Regime & Structure"].includes(section.ariaLabel);
    if (bodies.length !== (paired ? 2 : 1) || !bodies.includes(section.lastElementChild)) {
      throw new Error(section.ariaLabel + " incorrect disclosure targets");
    }
    const closed = toggle.ariaExpanded === "false";
    if (bodies.some(body => closed !== body.hidden || (closed && (section.offsetHeight > 45 || body.childElementCount)))) {
      throw new Error(section.ariaLabel + " incorrect collapsed state");
    }
    return [section.ariaLabel, closed];
  })`);
  const check = async closed => assert.deepEqual(await state(), groups.map(g => [g, closed.includes(g)]));
  await check([]);
  const strip = ".tm-strategies-strip";
  await evaluate(`document.querySelector("${strip}").scrollLeft = 145`);
  await until(() => evaluate('JSON.parse(localStorage.getItem("tm_workspace_v1.scroll.strategies"))?.[0] === 145'), "save strategies scroll");
  await clickTitle("Collapse Strategies");
  await clickTitle("Collapse Volatility & Bands");
  await clickTitle("Collapse Regime & Structure");
  const closed = ["Strategies", "Volatility & Bands", "Price Structure", "Regime & Structure"];
  await check(closed);
  await clickTitle("Expand Price Structure");
  await check(["Strategies", "Volatility & Bands"]);
  await clickTitle("Collapse Price Structure");
  await check(closed);
  await clickTitle("Collapse panels below chart");
  await clickTitle("Expand panels below chart");
  await waitSelector(".tm-indicator-disclosure");
  await check(closed);
  await reloadWorkspace(".tm-indicator-disclosure");
  await check(closed);
  for (const group of groups.filter(g => !closed.includes(g))) await clickTitle("Collapse " + group);
  await check(groups);
  await evaluate('document.querySelector(\'[title="Expand Strategies"]\').focus()');
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await until(() => evaluate(`document.querySelector("${strip}")?.scrollLeft === 145`), "reopen strategies at saved position");
  await clickTitle("Expand Regime & Structure");
  const remaining = groups.filter(g => !["Strategies", "Price Structure", "Regime & Structure"].includes(g));
  await check(remaining);
  for (const group of remaining) await clickTitle("Expand " + group);
  await check([]);
  await evaluate(`document.querySelector("${strip}").scrollLeft = 0`);
  await until(() => evaluate('document.querySelector(\'[aria-label="Previous strategies"]\').disabled'), "strategy paging restored");
  console.log(device + " linked structure groups, independent groups, keyboard, reload and strip restoration passed");
}

async function reloadWorkspace(selector) {
  await command("Page.reload");
  await pause(450);
  await waitSelector(selector);
  await pause(2650);
}
async function checkWorkspace(device) {
  await clickTitle("Collapse sidebar");
  await pause(400);
  const read = () => evaluate(`(() => {
    const widget = document.querySelector(".tm-chart-column .tv-lightweight-charts");
    const [price,rsi] = [...widget.querySelectorAll("tr")].filter(tr => tr.querySelectorAll("canvas").length >= 4);
    const list = [...document.querySelectorAll(".tm-chart-side-content *")].find(e=>getComputedStyle(e).overflowY==="auto");
    return {
      price: price.getBoundingClientRect().toJSON(), rsi: rsi.clientHeight,
      chart: JSON.parse(localStorage.getItem("tm_workspace_v1.chart.viewport")),
      sidebar: !!document.querySelector('[title="Expand sidebar"]'),
      page: document.querySelector(".tm-analytics-content").scrollTop,
      strategies: document.querySelector(".tm-strategies-strip").scrollLeft,
      calendar: list.scrollTop,
    };
  })()`);
  await evaluate('document.querySelector(".tm-analytics-content").scrollTop = 0');
  await pause(250);
  const original = await read();
  const x = Math.round(original.price.left + original.price.width / 2);
  const y = Math.round(original.price.bottom);
  await command("Input.dispatchMouseEvent", { type:"mouseWheel", x, y:y-90, deltaX:0, deltaY:-190 });
  await pause(250);
  for (const [type, dy] of [["mouseMoved",0],["mousePressed",0],["mouseMoved",18],["mouseReleased",18]]) {
    await command("Input.dispatchMouseEvent", { type, button:"left", buttons:type==="mouseReleased"?0:1, x, y:y+dy });
  }
  const scroll = (n) => evaluate(`(() => {
    document.querySelector(".tm-analytics-content").scrollTop = ${n};
    document.querySelector(".tm-strategies-strip").scrollLeft = ${n};
    [...document.querySelectorAll(".tm-chart-side-content *")].find(e=>getComputedStyle(e).overflowY==="auto").scrollTop = ${n};
  })()`);
  await scroll(185);
  await pause(350);
  const saved = await read();
  assert(saved.chart?.span < 121 && saved.rsi < original.rsi - 10, "zoom and splitter " + JSON.stringify(saved));
  assert(saved.page && saved.strategies && saved.calendar && saved.sidebar, JSON.stringify(saved));
  // Reopen older saved layouts with either one or both retired pinned panels.
  const order = () => evaluate(`[...document.querySelectorAll('.tm-indicator-section:not([aria-label="Favorites"]) [data-indicator]')].map(e => e.dataset.indicator)`);
  const swapped = await order();
  [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
  const pinned = device === "MACBOOK" ? ["ai-synthesis"] : ["ai-synthesis","ai-chat"];
  await evaluate(`localStorage.tm_analytics_panel_order_v10 = JSON.stringify(${JSON.stringify([...pinned,...swapped])});
    localStorage["tm_workspace_v1.analytics.aisRowCollapsed"] = "false";
    localStorage["tm_workspace_v1.analytics.expanded"] = JSON.stringify("ai-synthesis");`);
  await reloadWorkspace(".tm-strategies-strip");
  assert.deepEqual(await order(), swapped, device + " retained indicator order");
  assert(await evaluate(`!document.querySelector('[title*="AI Synthesis"],[aria-label="Close expanded panel"]') &&
    !document.querySelector(".tm-analytics-content").previousElementSibling &&
    !document.querySelector(".tm-analytics").innerText.toUpperCase().includes("AI SYNTHESIS")`), device + " retired panel stays removed");
  const restored = await read();
  for (const field of ["sidebar", "page", "strategies", "calendar", "rsi"]) {
    assert.equal(restored[field], saved[field], device + " reopen " + field);
  }
  // Read back the actual rendered range after restoration.
  await evaluate("window.dispatchEvent(new Event('blur'))");
  const current = await read();
  for (const key of ["span","offset"]) {
    assert(Math.abs(current.chart[key] - saved.chart[key]) < 0.2, device + " restored zoom " + JSON.stringify({saved,current}));
  }
  await scroll(0);
  await evaluate('document.querySelector(\'[title="Expand sidebar"]\').click()');
  await pause(350);
  console.log(device + " cold reload restored Analytics, panels, scroll, zoom and RSI divider");
}

async function checkLowerPanels(device, width, height) {
  await clickText("Economic Calendar");
  await until(() => evaluate(`document.querySelector('.tm-chart-side-content').textContent.includes('Fixture event 30')`), "populated calendar");
  await clickTitle("Expand panels below chart");
  await waitSelector('button[title="Collapse panels below chart"]');
  const sizes = device === "MACBOOK" ? [[width,height],[1440,900],[1200,700]] : [[width,height]];
  for (const [w,h] of sizes) {
    await resize(w,h);
    const layout = await evaluate(`(() => {
      const widget = document.querySelector('.tm-chart-column .tv-lightweight-charts');
      const chart = widget.getBoundingClientRect();
      const [price, rsi] = [...widget.querySelectorAll('tr')].filter(r => r.querySelectorAll('canvas').length >= 4);
      const divider = document.querySelector('button[title="Collapse panels below chart"]');
      const first = divider.parentElement.nextElementSibling.firstElementChild;
      const pane = document.querySelector('.tm-chart-side-content');
      const list = [...pane.querySelectorAll('*')].find(e => getComputedStyle(e).overflowY === 'auto');
      const page = document.querySelector('.tm-analytics-content');
      const start = page.scrollTop;
      list.scrollTop = list.scrollHeight;
      const scrolled = list.scrollTop > 0 && page.scrollTop === start;
      list.scrollTop = 0;
      return { chartBottom: chart.bottom, price: price.clientHeight, rsi: rsi.clientHeight,
        divider: divider.getBoundingClientRect().top,
        first: first.getBoundingClientRect().top, favorites: first.ariaLabel === 'Favorites',
        strategies: first.nextElementSibling.ariaLabel === 'Strategies', scrolled };
    })()`);
    const label = device + " lower panels " + w + "x" + h;
    assert(layout.favorites && layout.strategies && layout.divider >= layout.chartBottom && layout.first > layout.divider &&
      layout.first <= layout.chartBottom + 60 && layout.first < h, label + " " + JSON.stringify(layout));
    assert(layout.scrolled, label + " calendar should scroll independently");
    if (device === "MACBOOK") {
      assert(layout.price >= h * 0.44 && layout.rsi >= 70, label + " pane heights " + JSON.stringify(layout));
      console.log(label + " price / RSI heights", layout.price, layout.rsi);
    }
    await toolbarFits(label);
    const clipped = await evaluate(`[...document.querySelectorAll('[data-indicator]')].filter(card => {
      const header = card.querySelector('.tm-card-header');
      const star = header.querySelector('.tm-indicator-star').getBoundingClientRect();
      const expand = header.lastElementChild.getBoundingClientRect();
      return !star.width || star.right > expand.left || Math.abs(star.top - expand.top) > 1 ||
        expand.right > card.getBoundingClientRect().right || header.scrollWidth > header.clientWidth + 1;
    }).map(card => card.dataset.indicator)`);
    assert.deepEqual(clipped, [], label + " clipped card actions");
  }
  await checkStrategies(device);
  await checkIndicatorFavorites(device);
  await resize(width,height);
  await checkIndicatorGroups(device);
  await checkWorkspace(device);
  await clickTitle("Collapse panels below chart");
  await waitSelector('button[title="Expand panels below chart"]');
  await resize(width,height);
  console.log(device + " lower panels and calendar scrolling passed");
}
async function setOverlayTimeframes(zones, trends) {
  for (const [label, selector, wanted] of [
    ["Supply / Demand", ".tm-zone-intervals button", zones],
    ["Trend Lines", ".tm-trend-interval", trends],
  ]) {
    const trigger = '.tm-overlay-trigger[aria-label="' + label + '"]';
    await evaluate(`document.querySelector('${trigger}:enabled').click()`);
    await waitSelector(selector);
    await evaluate(`document.querySelectorAll('${selector}').forEach(b => {
      if ((b.ariaPressed === 'true') !== ${JSON.stringify(wanted)}.includes(b.textContent)) b.click();
    })`);
    await evaluate(`document.querySelector('${trigger}:enabled').click()`);
    // Also verify the three followers when testing a locked Quad View.
    await until(() => evaluate(`!document.querySelector('.tm-overlay-panel') &&
      [...document.querySelectorAll('${trigger}')].every(b => {
        const summary = b.querySelector('.tm-overlay-active');
        if (!summary) return ${wanted.length === 0};
        return summary.innerText === '${wanted.join(" ")}' && summary.offsetWidth > 0 &&
          summary.getBoundingClientRect().right <= b.getBoundingClientRect().right;
      })`), label + " visible timeframes " + wanted.join(" "));
  }
}
const allZones = ["D","4H","1H","15M","5M"];
const allTrends = ["W","D","4H","1H","15M","5M","1M"];
async function checkOverlayMenus(label) {
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const menu = ".tm-overlay-panel";
  const zone = '.tm-overlay-trigger[aria-label="Supply / Demand"]:enabled';
  const trend = '.tm-overlay-trigger[aria-label="Trend Lines"]:enabled';
  const pressed = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).ariaPressed`);
  const options = selector => evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(b=>b.textContent)`);
  const bounded = async () => {
    const rect = await evaluate(`document.querySelector('.tm-overlay-panel').getBoundingClientRect().toJSON()`);
    assert(rect.left >= 0 && rect.top >= 0 && rect.right <= 1 + await evaluate("innerWidth") &&
      rect.bottom <= 1 + await evaluate("innerHeight"), label+" popup "+JSON.stringify(rect));
  };
  const original = await chartTimeframe();
  assert.equal(await evaluate(`document.querySelectorAll('${chartTrigger}').length`), 1);
  assert.deepEqual(await options(".tm-chart-intervals button"), []);
  await click(chartTrigger);
  await waitSelector(".tm-chart-intervals");
  await bounded();
  assert.deepEqual(await options(".tm-chart-intervals button"), ["1W","1D","4H","1H","15M","5M","1M"]);
  assert.deepEqual(await options('.tm-chart-intervals [aria-pressed="true"]'), [original]);
  assert.equal(await evaluate("document.activeElement.textContent"), original);
  await command("Input.dispatchKeyEvent", {type:"keyDown",key:"Escape",code:"Escape"});
  await until(() => evaluate(`document.activeElement.matches('${chartTrigger}') && !document.querySelector('.tm-overlay-panel')`),label+" chart Escape");
  await click(chartTrigger);
  await waitSelector(".tm-chart-intervals");
  await click(zone);
  await waitSelector(".tm-zone-intervals");
  assert.equal(await evaluate(`document.querySelectorAll('.tm-overlay-panel').length`), 1);
  await bounded();
  assert.deepEqual(await options(".tm-zone-intervals button"), ["D","4H","1H","15M","5M"]);
  for (const selector of [".tm-zone-intervals button", ".tm-tapped-zone"]) {
    const before = await pressed(selector);
    await click(selector);
    assert.notEqual(await pressed(selector), before);
    await click(selector);
    assert.equal(await pressed(selector), before);
  }
  const fade = Number(await evaluate(`document.querySelector('.tm-zone-fade output').value`));
  await click('[aria-label="Increase fade candles"]');
  assert.equal(Number(await evaluate(`document.querySelector('.tm-zone-fade output').value`)),fade+1);
  await click('[aria-label="Decrease fade candles"]');
  await click(trend);
  await waitSelector(".tm-trend-row");
  assert.equal(await evaluate(`document.querySelectorAll('.tm-overlay-panel').length`), 1);
  assert.deepEqual(await options(".tm-trend-interval"), ["W","D","4H","1H","15M","5M","1M"]);
  const weekly = await pressed(".tm-trend-interval");
  await click(".tm-trend-interval");
  assert.notEqual(await pressed(".tm-trend-interval"),weekly);
  await click(".tm-trend-interval");
  await click('[aria-label="Decrease W trend lines"]');
  assert.equal(await evaluate(`document.querySelector('[aria-label="Decrease W trend lines"]').disabled`), true);
  await click('[aria-label="Increase W trend lines"]');
  await click(".tm-trend-color");
  await waitSelector(".tm-trend-presets");
  await bounded();
  const color = await evaluate(`document.querySelector('.tm-trend-presets button:last-child').style.background`);
  await click(".tm-trend-presets button:last-child");
  assert.equal(await evaluate(`document.querySelector('.tm-trend-color').style.background`), color);
  await command("Input.dispatchKeyEvent", {type:"keyDown",key:"Escape",code:"Escape"});
  await until(() => evaluate(`document.activeElement.ariaLabel === 'Trend Lines' && !document.querySelector('.tm-overlay-panel')`),label+" Escape");
  await click(zone);
  await waitSelector(menu);
  await evaluate("document.body.click()");
  await until(() => evaluate(`!document.querySelector('.tm-overlay-panel')`), label+" outside click");
  assert.equal(await chartTimeframe(), original);
  console.log(label + " overlay menus passed");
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
    await checkRsiPane(device);
    await checkLowerPanels(device, width, height);
    if (device === "DESKTOP") {
      const layout = await evaluate(`({wrap:getComputedStyle(document.querySelector('.tm-chart-toolbar')).flexWrap,overflow:getComputedStyle(document.querySelector('.tm-chart-toolbar')).overflowX})`);
      assert.deepEqual(layout,{wrap:"nowrap",overflow:"auto"});
    }
    await toolbarFits(device+" single chart");
    await checkOverlayMenus(device);
    await setOverlayTimeframes([], []);
    await setOverlayTimeframes(["4H","15M"], ["W","1H","5M"]);
    await toolbarFits(device+" mixed timeframes");
    await setOverlayTimeframes(allZones, allTrends);
    await toolbarFits(device+" all timeframes");
    await resize(1440,900); await toolbarFits(device+" all timeframes 1440");
    await resize(1200,700); await toolbarFits(device+" small chart");
    await checkAlerts(device);
    await clickTitle("Collapse panel right of chart"); await pause(250);
    await toolbarFits(device+" small chart with price");
    await clickTitle("Expand panel right of chart"); await resize(width,height);
    await setOverlayTimeframes([], ["W"]);
    await verifyChartPreview(device+" single");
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
      await toolbarFits("MACBOOK quad");
      await until(() => evaluate(`[...document.querySelectorAll(".tm-quad-grid .tv-lightweight-charts")].filter(chart =>
        [...chart.querySelectorAll("tr")].filter(r=>r.querySelectorAll("canvas").length >= 4).length === 2).length === 4`),
        "separate RSI panes in quad view");
      assert.equal(await evaluate(`document.querySelectorAll('.tm-overlay-trigger:disabled').length`), 9);
      const quadTimes = () => evaluate(`[...document.querySelectorAll('${chartTrigger} .tm-overlay-active')].map(b => b.innerText)`);
      await chooseChartTimeframe("4H");
      await until(async () => (await quadTimes()).join() === "4H,4H,4H,4H", "locked chart timeframe");
      await chooseChartTimeframe("15M");
      await until(async () => (await quadTimes()).join() === "15M,15M,15M,15M", "restore locked timeframe");
      await evaluate(`document.querySelector('.tm-overlay-trigger[aria-label="Trend Lines"]:enabled').click()`);
      await waitSelector(".tm-trend-interval");
      await evaluate(`document.querySelector('.tm-trend-interval').click()`);
      await until(() => evaluate(`[...document.querySelectorAll('.tm-overlay-trigger[aria-label="Trend Lines"]')].every(b=>b.dataset.active==="false")`),"Quad trend sync");
      await evaluate(`document.querySelector('.tm-overlay-trigger[aria-label="Trend Lines"]:enabled').click()`);
      await noPageOverflow("MACBOOK quad");
      await setOverlayTimeframes(allZones, allTrends);
      await toolbarFits("MACBOOK quad all timeframes");
      await verifyChartPreview("MACBOOK quad");
      await resize(1200,700); await toolbarFits("MACBOOK compact quad"); await noPageOverflow("MACBOOK compact quad");
      await checkAlerts("MACBOOK compact quad", true); await resize(1710,1107);
      await clickTitle("Unlock — let each tile's toolbar control itself again");
      await chooseChartTimeframe("5M");
      assert.deepEqual(await quadTimes(), ["5M","15M","15M","15M"]);
      await evaluate(`document.querySelector('.tm-quad-grid .tm-overlay-trigger[aria-label="Supply / Demand"]').click()`);
      await waitSelector(".tm-zone-intervals");
      await evaluate("document.querySelector('.tm-zone-intervals button').click()");
      const summaries = () => evaluate(`[...document.querySelectorAll('.tm-quad-grid .tm-overlay-trigger')].map(button => button.title)`);
      const before = await summaries();
      assert.notEqual(before[1], before[4]);
      await reloadWorkspace(".tm-quad-grid");
      await waitSelector('[title="Lock — this toolbar controls all 4 charts"]');
      assert.deepEqual(await summaries(), before);
      await clickTitle("Exit Quad View"); await clickTitle("Expand panel right of chart"); await waitSelector(".tm-chart-side");
      await clickTitle("Enter fullscreen (F11)"); await resize(1710,1107); await noPageOverflow("MACBOOK fullscreen resize");
    }
    await clickText("Trade Log"); await waitSelector(".tm-trade-log"); await noPageOverflow(`${device} trade log`);
    await until(() => evaluate(`[...document.querySelectorAll('button')].some(b=>b.textContent.includes('New Trade'))`),"new trade control");
    await clickText("+ New Trade"); await waitSelector("#trade-form-inner");
    await noPageOverflow(`${device} trade form`);
    await reloadWorkspace(".tm-trade-log");
    assert.equal(await evaluate('!!document.querySelector("#trade-form-inner")'), false);
    await clickText("Settings"); await waitSelector(".tm-settings"); await noPageOverflow(`${device} settings`);
    await clickText("App");
    await reloadWorkspace(".tm-settings");
    assert(await evaluate('document.querySelector(".tm-settings").textContent.includes("Time Format")'));
    await evaluate("localStorage.clear()"); // Next profile gets a fresh workspace.
    console.log(`${device}: layout, navigation and trading controls passed`);
  }
  // A stale selection must not resurrect removed accounts or create sample trades.
  for (const state of ["inactive", "empty"]) {
    if (state === "inactive") db.exec("UPDATE accounts SET is_active=0");
    else db.exec("UPDATE app_settings SET selected_account_id=NULL; DELETE FROM accounts");
    await command("Page.navigate", { url:"about:blank" });
    await pause(200);
    await command("Page.navigate", { url:`http://127.0.0.1:${port}/tools/device_layout/fixture.html?device=MACBOOK` });
    await until(() => evaluate(`document.querySelector('.tm-dashboard-grid')?.innerText.includes('No active account')`), state+" dashboard", 25000);
    await pause(3000);
    await until(() => evaluate(`document.querySelector('.tm-dashboard-grid')?.innerText.includes('Fixture quote')`),state+" quotes");
    assert.equal(await evaluate(`document.querySelector('.tm-sidebar').innerText.includes('Live')`),false);
    assert.equal(db.prepare("SELECT count(*) n FROM accounts WHERE is_active=1").get().n,0);
    assert.equal(db.prepare("SELECT count(*) n FROM trades").get().n,0);
    await clickText("Trade Log");
    await until(() => evaluate(`document.body.innerText.includes('Add an account in Settings')`), state+" trade log");
    await clickText("Settings"); await waitSelector(".tm-settings");
    await until(() => evaluate(`document.querySelector('.tm-settings')?.innerText.includes('No active accounts.')`),state+" account list");
    assert.equal(await evaluate(`document.querySelector('.tm-settings').innerText.includes("Loading account")`),false);
    await clickText("New"); await until(() => evaluate(`document.body.innerText.includes('Create Account')`), state+" account setup");
    await evaluate("localStorage.clear()");
    console.log(`MACBOOK: ${state} accounts, empty Trade Log and new-account dialog passed`);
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
