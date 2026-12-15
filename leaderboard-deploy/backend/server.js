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
const PRIZES = [1100, 600, 350, 150, 100, 60, 50, 40, 30, 20]; // 15-29 Dec 2026: the 2,500 pool, split given by the owner
const PRIZE_POOL = PRIZES.reduce((s, p) => s + p, 0);
// the race period lives in a file so a new race needs no code change: { "start": "2026-12-06", "end": "2026-12-13" }.
// It runs from 00:00 on the start date to 00:00 on the end date, Danish time. Either side may carry a Danish clock time
// instead: { "start": "2026-12-15T17:30", "end": "2026-12-29T17:30" }.
// The API only takes whole days, so a race that starts or ends inside a day needs two extra files:
// - the baseline: what every player already had on the start day when the race began; it is subtracted from the totals.
//   { "from": "2026-12-15", "takenAt": "...", "users": { "<userId>": { "xp": 0, "playedValue": 0 } } }
// - the last result: the board as it stood at the latest sync. After the end nothing is fetched any more and this
//   file is the final result, so play later on the end day does not count.
const PERIOD_PATH = '/root/julesgambles/casino500-period.json';
const BASELINE_PATH = '/root/julesgambles/casino500-baseline.json';
const LAST_PATH = '/root/julesgambles/casino500-last.json';
const DEFAULT_PERIOD = { start: '2026-12-06', end: '2026-12-13' };

function period() {
  try { if (fs.existsSync(PERIOD_PATH)) return JSON.parse(fs.readFileSync(PERIOD_PATH, 'utf-8')); } catch (e) { console.log('500: could not read the period file:', e.message); }
  return DEFAULT_PERIOD;
}
// a Danish date (YYYY-MM-DD, meaning 00:00) or date and time (YYYY-MM-DDTHH:MM) as a UTC timestamp
function danishTime(when) {
  const asUtc = new Date((when.length === 10 ? when + 'T00:00' : when) + ':00Z').getTime();
  const danishClock = new Date(new Date(asUtc).toLocaleString('sv-SE', { timeZone: 'Europe/Copenhagen' }).replace(' ', 'T') + 'Z').getTime();
  return asUtc - (danishClock - asUtc);
}
// the last day that is part of the race: the end day itself when the race ends inside it, otherwise the day before the end date
function lastDay(end) {
  if (end.length > 10) return end.slice(0, 10);
  return new Date(new Date(end + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10);
}
function readJson(file) {
  try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf-8')); } catch (e) { console.log('500: could not read', file, e.message); }
  return null;
}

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
    if (Date.now() < danishTime(p.start)) { players = []; return; }
    const last = readJson(LAST_PATH);
    const mine = last && last.start === p.start && last.end === p.end && Array.isArray(last.players);
    if (Date.now() >= danishTime(p.end) && (mine || p.end.length > 10)) {
      // the race is over: the board stays as it stood at the last sync before the end
      if (mine) { players = last.players; lastUpdated = last.lastUpdated; }
      return;
    }
    const from = p.start.slice(0, 10);
    const baseline = readJson(BASELINE_PATH);
    const before = baseline && baseline.from === from && baseline.users ? baseline.users : {};
    const url = `${C500_URL}?period=period&from=${from}&to=${lastDay(p.end)}`;
    const response = await fetch(url, { headers: { Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64') } });
    const text = await response.text();
    let json;
    try { json = JSON.parse(text); } catch { console.log('500: non-JSON response', response.status); return; }
    if (!json.success || !Array.isArray(json.data)) { console.log('500: unexpected response', response.status, text.slice(0, 200)); return; }
    players = json.data
      .map(u => {
        const b = before[u.userId] || {};
        return {
          username: maskName(u.username),
          xp: Math.max(0, Number(u.xp ?? 0) - Number(b.xp ?? 0)),
          wager: Math.max(0, Number(u.playedValue ?? u.wagerValue ?? 0) - Number(b.playedValue ?? 0)) / BUX_PER_USD,
        };
      })
      .filter(u => u.xp > 0)
      .sort((a, b) => b.xp - a.xp)
      .slice(0, PRIZES.length)
      .map((u, i) => ({ id: i + 1, username: u.username, xp: u.xp, wager: u.wager, position: i + 1, avatar: null, reward: PRIZES[i] }));
    lastUpdated = Date.now();
    try { fs.writeFileSync(LAST_PATH, JSON.stringify({ start: p.start, end: p.end, lastUpdated, players })); } catch (e) { console.log('500: could not save the last result:', e.message); }
    console.log(`500 leaderboard updated: ${players.length} players`);
  } catch (err) {
    console.log('500 update error:', err.message);
  }
}

setInterval(updateLeaderboard, 150000);
updateLeaderboard();
// one extra sync a few seconds before the end, so the final result is as close to the end time as it can be
{
  const untilEnd = danishTime(period().end) - Date.now() - 8000;
  if (untilEnd > 0 && untilEnd < 2 ** 31) setTimeout(updateLeaderboard, untilEnd);
}

app.get('/players', (req, res) => res.json(players));

app.get('/lb-meta', (req, res) => {
  const p = period();
  res.json({
    startDate: new Date(danishTime(p.start)).toISOString(),
    endDate: new Date(danishTime(p.end)).toISOString(),
    prizePool: PRIZE_POOL,
    prizes: PRIZES,
    lastUpdated,
  });
});

// ─────────────────────────────────────────────────────────────────────────────
app.listen(PORT, () => console.log(`julesgambles running on port ${PORT}`));
