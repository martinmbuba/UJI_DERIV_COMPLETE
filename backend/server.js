// server.js - Backend for Deriv Auto Trader (Immediate auto-buy on prediction change)
// WARNING: This project uses real trading endpoints. Use a demo token for testing.
// Place your real token in backend/.env before running.

require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const WebSocket = require('ws');
const path = require('path');

const app = express();
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, '../frontend')));

const DERIV_TOKEN = process.env.DERIV_TOKEN || null;
const APP_ID = process.env.APP_ID || 1089;
const PORT = process.env.PORT || 3000;

const MARKETS = ['R_50','R_75','R_100'];
const STAKE_USD = Number(process.env.STAKE_USD || 10);
const DURATION = Number(process.env.DURATION || 10);
const DURATION_UNIT = 's';

const wsUrl = `wss://ws.derivws.com/websockets/v3?app_id=${APP_ID}`;
let derivWs = null;
let authorized = false;
let cachedBalance = null;
let cachedAccountName = null;

const windowSize = 60;
const recentTicks = { R_50: [], R_75: [], R_100: [] };
const autoTrade = { R_50: false, R_75: false, R_100: false };

// cooldowns and lastPrediction for immediate buy logic
let lastPrediction = { R_50: null, R_75: null, R_100: null };
const symbolCooldown = {};
const AUTO_COOLDOWN_MS = (DURATION || 10) * 1000;

function connectAndAuthorize(){
  if (derivWs && derivWs.readyState === WebSocket.OPEN) return;
  derivWs = new WebSocket(wsUrl);

  derivWs.on('open', () => {
    console.log('[Deriv] WS open. Authorizing...');
    if (DERIV_TOKEN) derivWs.send(JSON.stringify({ authorize: DERIV_TOKEN }));
    else console.warn('[Deriv] No DERIV_TOKEN in .env - trading disabled until set.');
    // subscribe to ticks for markets
    MARKETS.forEach(sym => derivWs.send(JSON.stringify({ ticks: sym, subscribe: 1 })));
  });

  derivWs.on('message', (m) => {
    try {
      const msg = JSON.parse(m.toString());
      handleDerivMessage(msg);
    } catch (e) {
      console.error('[Deriv] parse error', e);
    }
  });

  derivWs.on('error', (err) => {
    console.error('[Deriv] ws error', err && err.message ? err.message : err);
  });

  derivWs.on('close', () => {
    console.warn('[Deriv] ws closed. Reconnecting in 3s...');
    authorized = false;
    cachedBalance = null;
    cachedAccountName = null;
    setTimeout(connectAndAuthorize, 3000);
  });
}

function handleDerivMessage(msg){
  if (!msg) return;
  if (msg.msg_type === 'authorize') {
    if (msg.authorize && msg.authorize.client_id) {
      authorized = true;
      console.log('[Deriv] Authorized. client_id=', msg.authorize.client_id);
      // optional: request balance and account info
      derivWs.send(JSON.stringify({ balance: 1 }));
      // request get_account_status to retrieve basic account info if available
      derivWs.send(JSON.stringify({ get_account_status: 1 }));
    } else {
      console.warn('[Deriv] Authorization responded but no client_id', msg);
    }
    return;
  }

  if (msg.get_account_status) {
    // example: msg.get_account_status.loginid or account name fields
    try {
      cachedAccountName = msg.get_account_status.loginid || msg.get_account_status.client_name || null;
    } catch(e){}
    return;
  }

  if (msg.balance) {
    try {
      const b = msg.balance && msg.balance.balance ? parseFloat(msg.balance.balance) : null;
      if (b !== null) cachedBalance = b;
    } catch(e){}
    return;
  }

  if (msg.tick && msg.tick.symbol) {
    const symbol = msg.tick.symbol;
    const price = parseFloat(msg.tick.quote);
    if (!recentTicks[symbol]) recentTicks[symbol] = [];
    recentTicks[symbol].push(price);
    if (recentTicks[symbol].length > windowSize) recentTicks[symbol].shift();
    const prediction = computeSimplePrediction(recentTicks[symbol]);
    // Immediately try to auto-buy when prediction changes
    if (prediction && prediction !== 'neutral') {
      maybeAutoBuyImmediately(symbol, prediction);
    }
    return;
  }

  if (msg.buy) {
    console.log('[Deriv] buy response', msg.buy);
    return;
  }

  if (msg.error) {
    console.warn('[Deriv] error', msg);
    return;
  }
}

function computeSimplePrediction(arr){
  if (!arr || arr.length < 4) return 'neutral';
  const last = arr[arr.length-1];
  const avg = arr.slice(0, arr.length-1).reduce((s,v)=>s+v,0)/(arr.length-1);
  if (last > avg * 1.0006) return 'up';
  if (last < avg * 0.9994) return 'down';
  return 'neutral';
}

function placeBuy(symbol, contract_type='CALL', stake=STAKE_USD, duration=DURATION, duration_unit=DURATION_UNIT){
  return new Promise((resolve, reject) => {
    if (!authorized) return reject(new Error('Not authorized'));
    if (!derivWs || derivWs.readyState !== WebSocket.OPEN) return reject(new Error('Deriv WS not open'));
    const req = {
      buy: 1,
      price: stake,
      parameters: {
        contract_type: contract_type,
        symbol: symbol,
        amount: stake,
        basis: "stake",
        duration_unit: duration_unit,
        duration: duration,
        currency: "USD"
      },
      req_id: Date.now()
    };

    function onMsg(raw){
      let m;
      try { m = JSON.parse(raw); } catch(e){ return; }
      if (m.msg_type === 'buy' || m.buy) {
        derivWs.removeListener('message', onMsg);
        if (m.error) return reject(new Error(m.error.message || JSON.stringify(m.error)));
        return resolve(m);
      }
      if (m.echo_req && m.echo_req.buy) {
        derivWs.removeListener('message', onMsg);
        return resolve(m);
      }
    }

    derivWs.on('message', onMsg);
    derivWs.send(JSON.stringify(req), (err) => {
      if (err) {
        derivWs.removeListener('message', onMsg);
        return reject(err);
      }
    });

    // fallback timeout
    setTimeout(()=>{ derivWs.removeListener('message', onMsg); reject(new Error('Buy timeout')); }, 15000);
  });
}

// Immediate auto-buy on prediction change (with per-symbol cooldown)
function maybeAutoBuyImmediately(symbol, prediction) {
  if (!prediction || prediction === 'neutral') return;
  if (!autoTrade[symbol]) return;

  // if prediction didn't change, skip
  if (lastPrediction[symbol] === prediction) return;
  lastPrediction[symbol] = prediction;

  const now = Date.now();
  if (symbolCooldown[symbol] && now < symbolCooldown[symbol]) {
    // still cooling down
    return;
  }
  symbolCooldown[symbol] = now + AUTO_COOLDOWN_MS;

  const contract_type = prediction === 'up' ? 'CALL' : 'PUT';
  console.log(`[AutoBuy] placing ${contract_type} for ${symbol} based on prediction ${prediction}`);
  placeBuy(symbol, contract_type, STAKE_USD, DURATION, DURATION_UNIT)
    .then(res => {
      console.log('[AutoBuy] buy response', { symbol, contract_type, res });
      // Optionally update cachedBalance if response contains payout info
      // For deeper tracking, store responses to DB or file
    })
    .catch(err => {
      console.error('[AutoBuy] error', err && err.message ? err.message : err);
      // Optionally clear cooldown to retry sooner
      // symbolCooldown[symbol] = Date.now();
    });
}

// REST endpoints
app.get('/api/live-status', (req,res)=>{
  const out = {};
  MARKETS.forEach(s=>{
    const arr = recentTicks[s] || [];
    out[s] = { lastPrice: arr.length?arr[arr.length-1]:null, ticks: arr.slice(-windowSize), prediction: computeSimplePrediction(arr), autoTradeEnabled: !!autoTrade[s] };
  });
  res.json({ ok:true, authorized, balance: cachedBalance, accountName: cachedAccountName, data: out });
});

app.post('/api/buy', async (req,res)=>{
  const { symbol, direction, stake } = req.body;
  if (!symbol || MARKETS.indexOf(symbol)===-1) return res.status(400).json({ error: 'Invalid symbol' });
  const contract_type = (direction==='up' || direction==='CALL') ? 'CALL':'PUT';
  const amount = stake || STAKE_USD;
  try{
    const r = await placeBuy(symbol, contract_type, amount, DURATION, DURATION_UNIT);
    res.json({ ok:true, result: r });
  }catch(err){
    res.status(500).json({ ok:false, error: err.message || String(err) });
  }
});

app.post('/api/auto-trade', (req,res)=>{
  const { symbol, enable } = req.body;
  if (!symbol || MARKETS.indexOf(symbol)===-1) return res.status(400).json({ error: 'Invalid symbol' });
  autoTrade[symbol] = !!enable;
  if (!autoTrade[symbol]) {
    // clear cooldown & lastPrediction when disabling
    delete symbolCooldown[symbol];
    lastPrediction[symbol] = null;
  }
  res.json({ ok:true, symbol, autoTrade: autoTrade[symbol] });
});

app.get('/api/balance', (req,res)=>{
  res.json({ ok:true, balance: cachedBalance, authorized });
});

app.post('/api/connect', (req,res)=>{
  try {
    connectAndAuthorize();
    res.json({ ok:true, message: 'connect initiated' });
  } catch (e) {
    res.status(500).json({ ok:false, error: String(e) });
  }
});

app.get('/', (req,res)=>{
  res.sendFile(path.join(__dirname, '../frontend/index.html'));
});

app.listen(PORT, ()=>{
  console.log('Server listening on', PORT);
  connectAndAuthorize();
});