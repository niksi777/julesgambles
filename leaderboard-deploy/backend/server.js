require('dotenv').config({ path: '/root/julesgambles/.env' });
const express = require('express');
const path = require('path');
const fs = require('fs');

const app = express();
app.use(express.json());
const PORT = process.env.PORT || 4000;

// SPA routes
app.get('/', (req, res) => res.sendFile(path.join(__dirname, '../frontend/app.html')));
app.get('/leaderboards', (req, res) => res.sendFile(path.join(__dirname, '../frontend/app.html')));
// the Rewards page is gone; old links land on the home page
app.get('/rewards', (req, res) => res.redirect(302, '/'));

// OBS overlay (1920x1080 browser source)
app.get('/overlay', (req, res) => res.sendFile(path.join(__dirname, '../frontend/overlay.html')));

// Static files
app.use(express.static(path.join(__dirname, '../frontend')));

// ─── 500 Casino leaderboard ───────────────────────────────────────────────
// Wager race among the players referred by the account. The numbers come from the 500 Casino influencer API
// (Basic auth: account id + api secret, both only in /root/julesgambles/.env). Wagers arrive in BUX: 1666 BUX = 1 USD.
// The race is ranked by XP (the API field xp), as 500 Casino counts it. playedValue is the wagered amount in BUX
// (the documentation calls it wagerValue); it is kept as wager in USD but not shown or used for the ranking.
const C500_URL = 'https://500.casino/api/v1/influencer/top-wager';
const BUX_PER_USD = 1666;
const PRIZES = [1100, 600, 350, 150, 100, 60, 50, 40, 30, 20]; // 16-30 Dec 2026: the 2,500 pool, split given by the owner
const PRIZE_POOL = PRIZES.reduce((s, p) => s + p, 0);
// the race period lives in a file so a new race needs no code change: { "start": "2026-12-06", "end": "2026-12-13" }.
// It runs from 00:00 on the start date to 00:00 on the end date, Danish time.
const PERIOD_PATH = '/root/julesgambles/casino500-period.json';
const DEFAULT_PERIOD = { start: '2026-12-06', end: '2026-12-13' };

function period() {
  try { if (fs.existsSync(PERIOD_PATH)) return JSON.parse(fs.readFileSync(PERIOD_PATH, 'utf-8')); } catch (e) { console.log('500: could not read the period file:', e.message); }
  return DEFAULT_PERIOD;
}
// midnight in Denmark on a YYYY-MM-DD date, as a UTC timestamp
function danishMidnight(day) {
  const utc = new Date(day + 'T00:00:00Z');
  const hourInDenmark = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Copenhagen', hour: '2-digit', hour12: false }).format(utc));
  return utc.getTime() - hourInDenmark * 3600 * 1000;
}
// the last day that is part of the race: the day before the end date
function lastDay(end) { return new Date(new Date(end + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10); }

let players = [];
let lastUpdated = null;

// names are public on the page, so only the first and last two characters show
function maskName(name) {
  const n = String(name || 'Hidden');
  return n.length <= 4 ? n : n.slice(0, 2) + '*'.repeat(n.length - 4) + n.slice(-2);
}

async function updateLeaderboard() {
  try {
    const id = process.env.CASINO500_ACCOUNT_ID, secret = process.env.CASINO500_API_SECRET;
    if (!id || !secret) { console.log('500: CASINO500_ACCOUNT_ID or CASINO500_API_SECRET is missing, no sync'); return; }
    const p = period();
    if (Date.now() < danishMidnight(p.start)) { players = []; return; }
    const url = `${C500_URL}?period=period&from=${p.start}&to=${lastDay(p.end)}`;
    const response = await fetch(url, { headers: { Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64') } });
    const text = await response.text();
    let json;
    try { json = JSON.parse(text); } catch { console.log('500: non-JSON response', response.status); return; }
    if (!json.success || !Array.isArray(json.data)) { console.log('500: unexpected response', response.status, text.slice(0, 200)); return; }
    players = json.data
      .map(u => ({ username: maskName(u.username), xp: Number(u.xp ?? 0), wager: Number(u.playedValue ?? u.wagerValue ?? 0) / BUX_PER_USD }))
      .filter(u => u.xp > 0)
      .sort((a, b) => b.xp - a.xp)
      .slice(0, PRIZES.length)
      .map((u, i) => ({ id: i + 1, username: u.username, xp: u.xp, wager: u.wager, position: i + 1, avatar: null, reward: PRIZES[i] }));
    lastUpdated = Date.now();
    console.log(`500 leaderboard updated: ${players.length} players`);
  } catch (err) {
    console.log('500 update error:', err.message);
  }
}

setInterval(updateLeaderboard, 150000);
updateLeaderboard();

app.get('/players', (req, res) => res.json(players));

app.get('/lb-meta', (req, res) => {
  const p = period();
  res.json({
    startDate: new Date(danishMidnight(p.start)).toISOString(),
    endDate: new Date(danishMidnight(p.end)).toISOString(),
    prizePool: PRIZE_POOL,
    prizes: PRIZES,
    lastUpdated,
  });
});

// ─────────────────────────────────────────────────────────────────────────────
app.listen(PORT, () => console.log(`julesgambles running on port ${PORT}`));
