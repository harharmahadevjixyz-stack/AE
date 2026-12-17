'use strict';

const path = require('path');
const fs = require('fs');
const express = require('express');
require('dotenv').config();
const { runJob } = require('./worker');

const STATE_FILE = path.join(__dirname, 'state.json');
const MAX_TABS = 30;
const DEFAULT_DWELL_S = 30;

const app = express();
app.use(express.json({ limit: '16kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Persisted panel state: one active job at a time keeps the tab budget honest.
function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return { job: null };
  }
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

const state = loadState();
let job = null; // { id, target, views, clicks, scrolls, dwell, tabs, startedAt, running }
let listeners = new Set();

function broadcast(event) {
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of listeners) res.write(payload);
}

function snapshot() {
  return {
    running: Boolean(job && job.running),
    job: job
      ? {
          id: job.id,
          target: job.target,
          views: job.views,
          clicks: job.clicks,
          scrolls: job.scrolls,
          cap: job.cap,
          dwell: job.dwell,
          tabs: job.tabs,
          startedAt: job.startedAt,
        }
      : state.job,
  };
}

app.get('/api/status', (_req, res) => res.json(snapshot()));

app.get('/api/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
  listeners.add(res);
  req.on('close', () => listeners.delete(res));
});

app.post('/api/start', (req, res) => {
  if (job && job.running) {
    return res.status(409).json({ error: 'a job is already running — stop it first' });
  }
  const { target, cap = 10000, dwell = DEFAULT_DWELL_S, tabs = MAX_TABS } = req.body || {};
  if (typeof target !== 'string' || !/^https?:\/\//i.test(target)) {
    return res.status(400).json({ error: 'target must be an http(s) URL' });
  }
  const boundedCap = Math.min(Math.max(Number(cap) || 0, 1), 1_000_000);
  const boundedDwell = Math.min(Math.max(Number(dwell) || 0, 5), 300);
  const boundedTabs = Math.min(Math.max(Number(tabs) || 0, 1), MAX_TABS);

  job = {
    id: Date.now().toString(36),
    target,
    cap: boundedCap,
    dwell: boundedDwell,
    tabs: boundedTabs,
    views: 0,
    clicks: 0,
    scrolls: 0,
    startedAt: new Date().toISOString(),
    running: true,
  };
  state.job = { ...job };
  saveState(state);
  broadcast(snapshot());

  runJob(
    { target: job.target, cap: job.cap, dwell: job.dwell, tabs: job.tabs, proxies: parseProxies() },
    {
      onView: () => { job.views += 1; state.job = { ...job }; saveState(state); broadcast(snapshot()); },
      onClick: () => { job.clicks += 1; broadcast(snapshot()); },
      onScroll: () => { job.scrolls += 1; broadcast(snapshot()); },
      onDone: () => {
        job.running = false;
        state.job = { ...job };
        saveState(state);
        broadcast(snapshot());
      },
    }
  ).catch((err) => {
    job.running = false;
    broadcast({ ...snapshot(), error: String(err && err.message ? err.message : err) });
  });

  res.json(snapshot());
});

app.post('/api/stop', (_req, res) => {
  if (!job || !job.running) return res.status(409).json({ error: 'nothing running' });
  job.running = false;
  state.job = { ...job };
  saveState(state);
  broadcast(snapshot());
  res.json(snapshot());
});

function parseProxies() {
  return (process.env.PROXIES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`sollie traffic panel on :${PORT}`);
});
