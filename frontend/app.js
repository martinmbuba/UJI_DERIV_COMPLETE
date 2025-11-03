
// frontend app.js - polls backend for live-status and controls auto-trade toggles
const MARKETS = ['R_50','R_75','R_100'];
const API_BASE = 'https://uji-deriv-complete.onrender.com'; // use production backend URL

const mainMarkets = document.getElementById('markets');
const logContent = document.getElementById('log-content');
const balanceEl = document.getElementById('balance');
const connectBtn = document.getElementById('connectBtn');
const accountInfo = document.getElementById('account-info');
const accountNameEl = document.getElementById('account-name');

function createMarketCard(symbol) {
  const el = document.createElement('div');
  el.className = 'market';
  el.id = `market-${symbol}`;
  el.innerHTML = `
    <h3>${symbol}</h3>
    <div>Price: <span id="price-${symbol}">--</span></div>
    <div>Prediction: <span id="pred-${symbol}" class="pred">--</span></div>
    <div style="margin-top:8px;">
      <label><input type="checkbox" id="auto-${symbol}"> Auto Trade</label>
    </div>
    <div class="log" id="log-${symbol}"></div>
  `;
  mainMarkets.appendChild(el);

  document.getElementById(`auto-${symbol}`).addEventListener('change', (e) => {
    const enable = e.target.checked;
    fetch(`${API_BASE}/api/auto-trade`, {
      method: 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ symbol, enable })
    }).then(r=>r.json()).then(j=>{
      if (j && j.ok) {
        appendLog(symbol, `Auto-trade ${enable ? 'enabled' : 'disabled'}`);
      } else {
        appendLog(symbol, `Auto toggle failed`);
      }
    }).catch(err => appendLog(symbol, `Auto toggle error: ${err}`));
  });
}

function appendLog(symbol, msg) {
  const el = document.getElementById(`log-${symbol}`);
  if (!el) return;
  const p = document.createElement('div');
  p.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
  el.prepend(p);
  // also global log
  const global = document.createElement('div');
  global.textContent = `[${symbol}] ${msg}`;
  logContent.prepend(global);
}

MARKETS.forEach(createMarketCard);

connectBtn.addEventListener('click', ()=> {
  connectBtn.disabled = true;
  connectBtn.innerText = 'Connecting...';
  fetch('/api/connect', { method: 'POST' }).then(r=>r.json()).then(j=>{
    connectBtn.disabled = false;
    connectBtn.innerText = 'Connect to Deriv';
    if (j && j.ok) appendLog('SYSTEM', 'Connect initiated');
  }).catch(err=>{
    appendLog('SYSTEM', 'Connect error: ' + err);
    connectBtn.disabled = false;
    connectBtn.innerText = 'Connect to Deriv';
  });
});

// Poll live status
async function poll() {
  try {
    const res = await fetch('/api/live-status');
    const j = await res.json();
    if (j && j.ok) {
      if (j.balance !== undefined && j.balance !== null) balanceEl.innerText = parseFloat(j.balance).toFixed(2);
      if (j.accountName) {
        accountInfo.classList.remove('hidden');
        accountNameEl.innerText = j.accountName;
      }
      const data = j.data || {};
      MARKETS.forEach(sym => {
        const info = data[sym] || {};
        document.getElementById(`price-${sym}`).innerText = info.lastPrice ?? '--';
        document.getElementById(`pred-${sym}`).innerText = info.prediction ?? '--';
        const chk = document.getElementById(`auto-${sym}`);
        if (chk) { chk.checked = !!info.autoTradeEnabled; }
      });
    }
  } catch (e) {
    appendLog('SYSTEM', 'Poll error: ' + e);
  } finally {
    setTimeout(poll, 1500);
  }
}

poll();
