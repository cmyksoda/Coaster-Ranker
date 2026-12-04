import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Undo2,
  RotateCcw,
  ListOrdered,
  Copy,
  Check,
  ArrowLeft,
  Trophy,
  Upload,
  Edit3,
  Moon,
  Sun,
  FileUp,
} from 'lucide-react';
import Papa from 'papaparse';
import { useDropzone } from 'react-dropzone';
import { saveImages, loadImages, clearImages } from './imageStore';

const STORAGE_KEY = 'coaster-ranking-v1';
const COASTER_LIST_KEY = 'coaster-list-v1';
const THEME_KEY = 'cr-theme';
const SECONDS_PER_PICK = 4;
const FETCH_CHUNK_SIZE = 3;
const COPY_FLASH_MS = 1800;

// localStorage only ever sees the metadata; image references go to IndexedDB.
function withoutImages(coasters) {
  return coasters.map(({ image, ...rest }) => rest);
}

function shuffleIndices(n) {
  const arr = Array.from({ length: n }, (_, i) => i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function prefersReducedMotion() {
  return Boolean(
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
}

function initRuntime_full(coasters) {
  const queue = coasters.map((c) => [c]);
  const state = {
    mode: 'full',
    queue,
    currentMerge: null,
    comparisonCount: 0,
    done: false,
    finalRanking: null,
  };

  if (state.queue.length >= 2) {
    const left = state.queue.shift();
    const right = state.queue.shift();
    state.currentMerge = { left, right, leftIdx: 0, rightIdx: 0, result: [] };
  } else if (state.queue.length === 1) {
    state.done = true;
    state.finalRanking = state.queue[0];
  } else {
    state.done = true;
    state.finalRanking = [];
  }

  return state;
}

function applyChoice_full(state, choice) {
  if (!state.currentMerge || (choice !== 'l' && choice !== 'r')) return state;

  const queue = [...state.queue];
  const merge = {
    left: state.currentMerge.left,
    right: state.currentMerge.right,
    leftIdx: state.currentMerge.leftIdx,
    rightIdx: state.currentMerge.rightIdx,
    result: [...state.currentMerge.result],
  };

  if (choice === 'l') {
    merge.result.push(merge.left[merge.leftIdx]);
    merge.leftIdx++;
  } else {
    merge.result.push(merge.right[merge.rightIdx]);
    merge.rightIdx++;
  }

  const comparisonCount = state.comparisonCount + 1;
  let currentMerge = merge;
  let done = false;
  let finalRanking = null;

  while (currentMerge) {
    if (currentMerge.leftIdx >= currentMerge.left.length) {
      queue.push([...currentMerge.result, ...currentMerge.right.slice(currentMerge.rightIdx)]);
      currentMerge = null;
    } else if (currentMerge.rightIdx >= currentMerge.right.length) {
      queue.push([...currentMerge.result, ...currentMerge.left.slice(currentMerge.leftIdx)]);
      currentMerge = null;
    } else {
      break;
    }

    if (queue.length >= 2) {
      const left = queue.shift();
      const right = queue.shift();
      currentMerge = { left, right, leftIdx: 0, rightIdx: 0, result: [] };
    } else if (queue.length === 1) {
      done = true;
      finalRanking = queue[0];
      break;
    }
  }

  return { mode: 'full', queue, currentMerge, comparisonCount, done, finalRanking };
}

function getCurrentComparison_full(state) {
  if (!state.currentMerge) return null;
  return {
    left: state.currentMerge.left[state.currentMerge.leftIdx],
    right: state.currentMerge.right[state.currentMerge.rightIdx],
  };
}

function _topKState(k, topK, pending, ev, comparisonCount, done, finalRanking) {
  return { mode: 'topK', k, topK, pending, ev, comparisonCount, done, finalRanking };
}

function _startNextEval(state) {
  if (state.pending.length === 0) {
    return { ...state, ev: null, done: true, finalRanking: state.topK };
  }
  const newItem = state.pending[0];
  const newPending = state.pending.slice(1);
  if (state.topK.length === 0) {
    return _startNextEval({ ...state, topK: [newItem], pending: newPending });
  }
  const ev =
    state.topK.length >= state.k
      ? { newItem, phase: 'vsBottom' }
      : { newItem, phase: 'binarySearch', lo: 0, hi: state.topK.length };
  return { ...state, pending: newPending, ev };
}

function initRuntime_topK(coasters, k) {
  if (coasters.length === 0) return _topKState(k, [], [], null, 0, true, []);
  if (coasters.length === 1) return _topKState(k, coasters, [], null, 0, true, coasters);
  return _startNextEval(_topKState(k, [coasters[0]], coasters.slice(1), null, 0, false, null));
}

function applyChoice_topK(state, choice) {
  if (!state.ev || state.done || (choice !== 'l' && choice !== 'r')) return state;
  const newCount = state.comparisonCount + 1;
  const ev = state.ev;

  if (ev.phase === 'vsBottom') {
    if (choice === 'r') {
      return _startNextEval({ ...state, comparisonCount: newCount });
    }
    const newTopK = state.topK.slice(0, -1);
    return {
      ...state,
      topK: newTopK,
      ev: { newItem: ev.newItem, phase: 'binarySearch', lo: 0, hi: newTopK.length },
      comparisonCount: newCount,
    };
  }

  if (ev.phase === 'binarySearch') {
    const { lo, hi, newItem } = ev;
    const mid = Math.floor((lo + hi) / 2);
    const newLo = choice === 'l' ? lo : mid + 1;
    const newHi = choice === 'l' ? mid : hi;
    if (newLo >= newHi) {
      const newTopK = [...state.topK.slice(0, newLo), newItem, ...state.topK.slice(newLo)];
      return _startNextEval({ ...state, topK: newTopK, comparisonCount: newCount });
    }
    return {
      ...state,
      ev: { newItem, phase: 'binarySearch', lo: newLo, hi: newHi },
      comparisonCount: newCount,
    };
  }

  return state;
}

function getCurrentComparison_topK(state) {
  if (!state.ev) return null;
  const ev = state.ev;
  if (ev.phase === 'vsBottom') {
    return { left: ev.newItem, right: state.topK[state.topK.length - 1] };
  }
  if (ev.phase === 'binarySearch') {
    const mid = Math.floor((ev.lo + ev.hi) / 2);
    return { left: ev.newItem, right: state.topK[mid] };
  }
  return null;
}

function initRuntime(coasters, mode, k) {
  if (mode === 'topK') return initRuntime_topK(coasters, k);
  return initRuntime_full(coasters);
}

function applyChoice(state, choice) {
  if (!state) return state;
  if (state.mode === 'topK') return applyChoice_topK(state, choice);
  return applyChoice_full(state, choice);
}

function getCurrentComparison(state) {
  if (!state) return null;
  if (state.mode === 'topK') return getCurrentComparison_topK(state);
  return getCurrentComparison_full(state);
}

function reconstructState(initialShuffle, choices, mode, k, coasters) {
  const ordered = initialShuffle.map((i) => coasters[i]).filter(Boolean);
  let state = initRuntime(ordered, mode, k);
  for (const c of choices) state = applyChoice(state, c);
  return state;
}

function isValidSaveData(d, coastLen) {
  if (!d || !Array.isArray(d.initialShuffle) || !Array.isArray(d.choices)) return false;
  if (!d.mode || typeof d.k !== 'number') return false;
  if (d.initialShuffle.length !== coastLen) return false;
  const mockCoasters = Array.from({ length: coastLen }, (_, i) => ({ id: i }));
  const sim = reconstructState(d.initialShuffle, d.choices, d.mode, d.k, mockCoasters);
  return sim !== null && !sim.error;
}

function estimateComparisons(n, mode, k) {
  if (n <= 1) return 0;
  if (mode === 'topK') {
    const kk = Math.min(k, n);
    const log2k = Math.ceil(Math.log2(Math.max(2, kk)));
    const bootstrap = Math.ceil(kk * log2k);
    const wins = n > kk ? Math.ceil(kk * Math.log(n / kk)) : 0;
    const steady = n - kk + wins * log2k;
    return Math.round(bootstrap + steady);
  }
  return Math.ceil(n * Math.log2(n));
}

function estimateMinutes(comparisons) {
  return Math.max(1, Math.ceil((comparisons * SECONDS_PER_PICK) / 60));
}

function getManufacturerInfo(type) {
  if (!type) return { label: 'Coaster', bg: '#2b2824', fg: '#e3dcd2' };
  if (type.includes('B&M')) return { label: 'B&M', bg: '#1c4d9c', fg: '#eef5ff' };
  if (type.includes('RMC')) return { label: 'RMC', bg: '#b82520', fg: '#fff1f0' };
  if (type.includes('Intamin')) return { label: 'Intamin', bg: '#a46c04', fg: '#fff9e6' };
  if (type.includes('Vekoma')) return { label: 'Vekoma', bg: '#c44b14', fg: '#fff3eb' };
  if (type.includes('Arrow')) return { label: 'Arrow', bg: '#455162', fg: '#f1f4f8' };
  if (type.includes('GCI') || type.includes('Great Coasters')) {
    return { label: 'GCI', bg: '#7d441e', fg: '#fff2e3' };
  }
  if (type.includes('Schwarzkopf')) return { label: 'Schwarzkopf', bg: '#8f2434', fg: '#ffeff1' };
  if (type.includes('Wooden') || type.includes('Wood')) {
    return { label: 'Wooden', bg: '#7d441e', fg: '#fff2e3' };
  }
  if (type.includes('Mack')) return { label: 'Mack', bg: '#157148', fg: '#e9fff4' };
  if (type.includes('Premier')) return { label: 'Premier', bg: '#6c2e82', fg: '#faf0ff' };
  if (type.includes('S&S')) return { label: 'S&S', bg: '#9b6408', fg: '#fff8e3' };
  if (type.includes('Gerstlauer')) return { label: 'Gerstlauer', bg: '#1d5d85', fg: '#ecf7ff' };
  if (type.includes('Giovanola')) return { label: 'Giovanola', bg: '#475563', fg: '#eaf0f5' };
  if (type.includes('Morgan')) return { label: 'Morgan', bg: '#5e5e28', fg: '#fafae0' };
  if (type.includes('Zamperla')) return { label: 'Zamperla', bg: '#1d6262', fg: '#e0fafa' };
  if (type.includes('Zierer')) return { label: 'Zierer', bg: '#45612a', fg: '#eafae0' };
  if (type.includes('Reverchon')) return { label: 'Reverchon', bg: '#7a5a3a', fg: '#fceadc' };
  if (type.includes('Maurer')) return { label: 'Maurer', bg: '#8a7a3a', fg: '#fdf6dc' };
  if (type.includes('Wiegand')) return { label: 'Wiegand', bg: '#6a6a8a', fg: '#eaeafa' };
  // Classic wooden-coaster builders — without these they fell through to the
  // generic tile, which is what The Racer, GhostRider and The Boss were showing.
  if (type.includes('Philadelphia Toboggan')) return { label: 'PTC', bg: '#613c22', fg: '#fce8d0' };
  if (type.includes('Custom Coasters')) return { label: 'CCI', bg: '#754b22', fg: '#fce8d0' };
  if (type.includes('Dinn')) return { label: 'Dinn', bg: '#6a5030', fg: '#fce8d0' };
  if (type.includes('Gravitykraft') || type.includes('Gravity')) {
    return { label: 'Gravity Group', bg: '#68522d', fg: '#fdf2dc' };
  }
  if (type.includes('Opus')) return { label: 'Opus', bg: '#5a4a30', fg: '#f5ead6' };
  if (type.includes('Setpoint')) return { label: 'Setpoint', bg: '#3a5a6a', fg: '#e0f0fa' };
  if (type.includes('Chance')) return { label: 'Chance', bg: '#3d4c68', fg: '#e6eefa' };
  if (type.includes('Indoor')) return { label: 'Indoor', bg: '#3a3550', fg: '#e0dcfa' };
  if (type.includes('Family')) return { label: 'Family', bg: '#5a7a8a', fg: '#e0f0fa' };
  return { label: 'Coaster', bg: '#2b2824', fg: '#e3dcd2' };
}

function parseCoasterInput(content) {
  const trimmed = content.trim();
  if (!trimmed) {
    return { error: 'Paste a list of at least two coasters, or upload a file.' };
  }

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const json = JSON.parse(trimmed);
      const arr = Array.isArray(json) ? json : json.coasters;
      if (!Array.isArray(arr)) {
        return { error: 'JSON input must be an array of coaster objects.' };
      }
      const parsed = arr.map((c, i) => ({
        id: c.id || i + 1,
        name: String(c.name || c.coaster || 'Unknown').trim(),
        park: String(c.park || '').trim(),
        type: String(c.type || '').trim(),
        rcdb: c.rcdb || undefined,
      }));
      if (parsed.length < 2) {
        return { error: 'Found fewer than 2 coasters. Add at least two rides to rank.' };
      }
      return { coasters: parsed };
    } catch {
      return { error: 'Could not read that JSON. Check for missing commas or quotes.' };
    }
  }

  const csv = Papa.parse(trimmed, { header: true, skipEmptyLines: true });
  const fields = (csv.meta && csv.meta.fields) || [];
  const hasNameHeader = fields.some((f) => ['name', 'coaster'].includes(f.trim().toLowerCase()));
  if (csv.data && csv.data.length >= 2 && hasNameHeader) {
    const parsed = csv.data
      .map((c, i) => ({
        id: i + 1,
        name: String(c.name || c.Name || c.coaster || c.Coaster || '').trim(),
        park: String(c.park || c.Park || '').trim(),
        type: String(c.type || c.Type || c.manufacturer || c.Manufacturer || '').trim(),
      }))
      .filter((c) => c.name);
    if (parsed.length >= 2) return { coasters: parsed };
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const parsed = lines.map((l, i) => {
    let name = l;
    let park = '';
    let type = '';
    const cleaned = l.replace(/^[-*]\s+/, '');

    // Match "Rank. Name (Type) — Park" or "Name (Type) - Park".
    // The separating dash must have whitespace on both sides: plenty of
    // rides have a hyphen in the name itself ("Centi-Speed"), and a bare
    // [-] split those into a nonsense name and park. En-dash counts too.
    const match = cleaned.match(/^(?:\d+\.\s*)?(.+?)(?:\s*\((.*?)\))?(?:\s+[-–—]\s+(.*))?$/);
    if (match && (match[2] || match[3])) {
      name = match[1].trim();
      type = match[2] ? match[2].trim() : '';
      park = match[3] ? match[3].trim() : '';
    } else if (cleaned.includes('@')) {
      const parts = cleaned.split('@');
      name = parts[0].trim();
      park = parts[1].trim();
    } else if (cleaned.includes(',')) {
      const parts = cleaned.split(',');
      name = parts[0].trim();
      park = parts[1].trim();
    } else {
      name = cleaned.replace(/^\d+\.\s*/, '').trim();
    }
    return { id: i + 1, name, park, type };
  });

  if (parsed.length < 2) {
    return { error: 'Found fewer than 2 coasters. Put one coaster per line to rank them.' };
  }
  return { coasters: parsed };
}

function formatRanking(ranking, mode) {
  const header = mode === 'topK' ? `TOP ${ranking.length}` : `FULL RANKING (1–${ranking.length})`;
  const body = ranking
    .map((c, i) => {
      const typeStr = c.type ? ` (${c.type})` : '';
      const parkStr = c.park ? ` — ${c.park}` : '';
      return `${i + 1}. ${c.name}${typeStr}${parkStr}`;
    })
    .join('\n');
  return `${header}\n${body}`;
}

function formatCSV(ranking) {
  const lines = ['Rank,Coaster,Type,Park'];
  ranking.forEach((c, i) => {
    const q = (s) =>
      typeof s === 'string' && (s.includes(',') || s.includes('"'))
        ? `"${s.replace(/"/g, '""')}"`
        : s || '';
    lines.push(`${i + 1},${q(c.name)},${q(c.type)},${q(c.park)}`);
  });
  return lines.join('\n');
}

function copyToClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  }
  fallbackCopy(text);
  return Promise.resolve();
}

function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } catch {}
  document.body.removeChild(ta);
}

function CoasterNameLink({ coaster }) {
  if (coaster.rcdb) {
    return (
      <a
        className="cr-rcdb-link"
        href={coaster.rcdb}
        target="_blank"
        rel="noopener noreferrer"
      >
        {coaster.name}
      </a>
    );
  }
  return coaster.name;
}

const noopUpdate = () => {};

function CoasterImage({ coaster, onUpdate, eager = false }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [coaster.id, coaster.image]);

  useEffect(() => {
    if (!coaster.image && !coaster.fetched) {
      // mark as fetched so we don't spam
      onUpdate(coaster.id, { fetched: true });
      fetch('/api/fetch_coaster', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(coaster),
      })
        .then((r) => r.json())
        .then((data) => {
          if (data.image || data.type || data.rcdb) {
            onUpdate(coaster.id, {
              image: data.image || null,
              type: data.type || coaster.type,
              rcdb: data.rcdb || coaster.rcdb || null,
            });
          }
        })
        .catch(() => {});
    }
  }, [coaster, onUpdate]);

  if (!coaster.image || failed) {
    const m = getManufacturerInfo(coaster.type);
    return (
      <div className="cr-photo-frame">
        <div className="cr-chip" style={{ background: m.bg, color: m.fg }}>
          <span className="cr-chip-label">{m.label}</span>
          <span className="cr-chip-sub">{coaster.type || 'Ride details'}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="cr-photo-frame">
      <img
        src={coaster.image}
        alt={coaster.name}
        className="cr-photo"
        loading={eager ? 'eager' : 'lazy'}
        decoding={eager ? 'sync' : 'async'}
        fetchPriority={eager ? 'high' : undefined}
        onError={() => setFailed(true)}
      />
    </div>
  );
}

export default function App() {
  const [coasters, setCoasters] = useState(null);
  const [saveData, setSaveData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState('setup');
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [copiedMode, setCopiedMode] = useState('');
  const [keyPulse, setKeyPulse] = useState(0);
  const [fetchingState, setFetchingState] = useState({ active: false, current: 0, total: 0 });
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem(THEME_KEY) || 'light';
    } catch {
      return 'light';
    }
  });

  const copiedTimerRef = useRef(null);
  const rcdbBackfillStartedRef = useRef(false);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {}
  }, [theme]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const runtimeState = useMemo(() => {
    if (!saveData || !coasters) return null;
    return reconstructState(
      saveData.initialShuffle,
      saveData.choices,
      saveData.mode,
      saveData.k,
      coasters,
    );
  }, [saveData, coasters]);

  const currentComparison = useMemo(() => getCurrentComparison(runtimeState), [runtimeState]);

  useEffect(() => {
    (async () => {
      try {
        const storedCoasters = localStorage.getItem(COASTER_LIST_KEY);
        if (storedCoasters) {
          const parsedC = JSON.parse(storedCoasters);
          if (Array.isArray(parsedC) && parsedC.length >= 2) {
            const images = await loadImages();
            setCoasters(
              parsedC.map((c) => {
                const img = images.get(String(c.id));
                return img ? { ...c, image: img } : c;
              }),
            );
            setView('compare');

            const result = localStorage.getItem(STORAGE_KEY);
            if (result) {
              const parsed = JSON.parse(result);
              if (isValidSaveData(parsed, parsedC.length)) {
                setSaveData(parsed);
              }
            }
          }
        }
      } catch {}
      setLoading(false);
    })();
  }, []);

  // Single place that persists the list, so no render path can throw on a
  // failed write. Skips the very first pass while the list is still loading.
  useEffect(() => {
    if (loading || !coasters) return;
    try {
      localStorage.setItem(COASTER_LIST_KEY, JSON.stringify(withoutImages(coasters)));
    } catch {}
    saveImages(coasters);
  }, [coasters, loading]);

  // Backfill RCDB links once for saved lists imported before the API returned them.
  useEffect(() => {
    if (loading || !coasters || rcdbBackfillStartedRef.current) return;
    const missing = coasters.filter((c) => c.fetched && c.rcdb === undefined);
    if (missing.length === 0) return;

    rcdbBackfillStartedRef.current = true;
    let cancelled = false;

    (async () => {
      for (let i = 0; i < missing.length && !cancelled; i += FETCH_CHUNK_SIZE) {
        const chunk = missing.slice(i, i + FETCH_CHUNK_SIZE);
        const updates = await Promise.all(
          chunk.map((c) =>
            fetch('/api/fetch_coaster', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: c.id, name: c.name, park: c.park, type: c.type }),
            })
              .then((r) => r.json())
              .then((data) => ({ id: c.id, rcdb: data.rcdb || null }))
              .catch(() => ({ id: c.id, rcdb: null })),
          ),
        );
        if (cancelled) return;
        const byId = new Map(updates.map((u) => [u.id, u.rcdb]));
        setCoasters((prev) =>
          prev ? prev.map((c) => (byId.has(c.id) ? { ...c, rcdb: byId.get(c.id) } : c)) : prev,
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [coasters, loading]);

  useEffect(() => {
    if (runtimeState && runtimeState.done && view === 'compare') {
      setView('final');
    }
  }, [runtimeState, view]);

  const updateCoaster = useCallback((id, updates) => {
    setCoasters((prev) =>
      prev ? prev.map((c) => (c.id === id ? { ...c, ...updates } : c)) : prev,
    );
  }, []);

  function persist(data) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {}
  }

  function startWithMode(mode, k) {
    const initialShuffle = shuffleIndices(coasters.length);
    const data = { mode, k: mode === 'topK' ? k : 0, initialShuffle, choices: [] };
    setSaveData(data);
    persist(data);
    setView('compare');
  }

  const handleChoice = useCallback((choice) => {
    setSaveData((prev) => {
      if (!prev) return prev;
      const next = { ...prev, choices: [...prev.choices, choice] };
      persist(next);
      return next;
    });
    setKeyPulse((k) => k + 1);
  }, []);

  const handleUndo = useCallback(() => {
    setSaveData((prev) => {
      if (!prev || prev.choices.length === 0) return prev;
      const next = { ...prev, choices: prev.choices.slice(0, -1) };
      persist(next);
      return next;
    });
    setView((prevView) => (prevView === 'final' ? 'compare' : prevView));
  }, []);

  function handleReset() {
    setSaveData(null);
    setShowResetConfirm(false);
    setView('mode');
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
  }

  function handleResetAll() {
    setCoasters(null);
    setSaveData(null);
    setShowResetConfirm(false);
    setView('setup');
    rcdbBackfillStartedRef.current = false;
    try {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(COASTER_LIST_KEY);
    } catch {}
    clearImages();
  }

  function flashCopied(mode) {
    setCopiedMode(mode);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => setCopiedMode(''), COPY_FLASH_MS);
  }

  function handleCopy() {
    if (!runtimeState || !runtimeState.finalRanking) return;
    copyToClipboard(formatRanking(runtimeState.finalRanking, saveData.mode)).then(() => {
      flashCopied('text');
    });
  }

  function handleCopyCSV() {
    if (!runtimeState || !runtimeState.finalRanking) return;
    copyToClipboard(formatCSV(runtimeState.finalRanking)).then(() => {
      flashCopied('csv');
    });
  }

  async function handleImportReady(parsed) {
    rcdbBackfillStartedRef.current = true;
    setFetchingState({ active: true, current: 0, total: parsed.length });
    setSaveData(null);
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
    setView('fetching');

    const enriched = [...parsed];
    for (let i = 0; i < parsed.length; i += FETCH_CHUNK_SIZE) {
      const chunk = parsed.slice(i, i + FETCH_CHUNK_SIZE);
      const results = await Promise.all(
        chunk.map((coaster) =>
          fetch('/api/fetch_coaster', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(coaster),
          })
            .then((r) => r.json())
            .then((data) => {
              setFetchingState((prev) => ({ ...prev, current: prev.current + 1 }));
              return {
                ...coaster,
                image: data.image || null,
                type: data.type || coaster.type,
                rcdb: data.rcdb || coaster.rcdb || null,
                fetched: true,
              };
            })
            .catch(() => {
              setFetchingState((prev) => ({ ...prev, current: prev.current + 1 }));
              return { ...coaster, rcdb: coaster.rcdb || null, fetched: true };
            }),
        ),
      );
      for (let j = 0; j < results.length; j++) {
        enriched[i + j] = results[j];
      }
      setCoasters([...enriched]);
    }

    setFetchingState({ active: false, current: 0, total: 0 });
    setView('mode');
  }

  useEffect(() => {
    if (!showResetConfirm) return;
    function onEsc(e) {
      if (e.key === 'Escape') setShowResetConfirm(false);
    }
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [showResetConfirm]);

  if (loading) {
    return (
      <div className="cr-center-state">
        <div className="cr-state-card">
          <h1 className="cr-section-title">Loading…</h1>
        </div>
      </div>
    );
  }

  if (view === 'fetching') {
    const pct = fetchingState.total > 0
      ? Math.round((fetchingState.current / fetchingState.total) * 100)
      : 0;
    return (
      <div className="cr-center-state">
        <div className="cr-state-card">
          <h1 className="cr-section-title">Loading coasters…</h1>
          <p className="cr-section-lead">Fetching ride photos and details.</p>
          <div
            className="cr-progress-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
          >
            <div className="cr-progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <div className="cr-state-nums">
            {fetchingState.current} / {fetchingState.total} coasters
          </div>
        </div>
      </div>
    );
  }

  const hasList = Boolean(coasters && coasters.length >= 2);
  const modeLabel =
    saveData && saveData.mode === 'topK'
      ? `Top ${saveData.k}`
      : saveData
        ? 'Full ranking'
        : '';
  const isDark = theme === 'dark';
  const showProgress =
    Boolean(runtimeState && saveData && hasList) && (view === 'compare' || view === 'standings');
  const total =
    hasList && saveData ? estimateComparisons(coasters.length, saveData.mode, saveData.k) : 0;
  const count = runtimeState ? runtimeState.comparisonCount : 0;
  const pct = runtimeState && runtimeState.done
    ? 100
    : Math.min(100, total > 0 ? (count / total) * 100 : 100);

  return (
    <div className="cr-shell">
      <div className="cr-header-wrap">
        <header className="cr-header">
          <div className="cr-brand-block">
            <h1 className="cr-brand">Coaster Ranker</h1>
            {hasList && view !== 'setup' && (
              <div className="cr-session-meta">
                {modeLabel && view !== 'mode' && view !== 'rank-more' && (
                  <span className="cr-session-mode">{modeLabel}</span>
                )}
                <span className="cr-session-count">
                  {coasters.length} coaster{coasters.length === 1 ? '' : 's'}
                </span>
              </div>
            )}
          </div>
          <div className="cr-header-actions">
            {hasList && view !== 'setup' && (
              <button
                type="button"
                className="cr-btn cr-btn-ghost"
                onClick={() => setView('setup')}
              >
                <FileUp className="cr-ico" aria-hidden="true" />
                <span>Change list</span>
              </button>
            )}
            <button
              type="button"
              className="cr-btn cr-btn-ghost"
              onClick={() => setTheme(isDark ? 'light' : 'dark')}
              aria-label={`Switch to ${isDark ? 'light' : 'dark'} theme`}
            >
              {isDark ? (
                <Sun className="cr-ico" aria-hidden="true" />
              ) : (
                <Moon className="cr-ico" aria-hidden="true" />
              )}
              <span>{isDark ? 'Light' : 'Dark'}</span>
            </button>
          </div>
        </header>
      </div>

      <div className="cr-container">
        <main className="cr-main">
          {showProgress && (
            <div className="cr-progress" aria-label="Ranking progress">
              <div className="cr-progress-head">
                <span className="cr-progress-label">Comparisons</span>
                <span className="cr-progress-nums">
                  {count} of about {total}
                </span>
              </div>
              <div
                className="cr-progress-track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(pct)}
              >
                <div className="cr-progress-fill" style={{ width: `${pct.toFixed(1)}%` }} />
              </div>
            </div>
          )}

          {(view === 'setup' || !hasList) && (
            <SetupView
              hasExisting={hasList}
              onCancel={() => {
                if (saveData && runtimeState) {
                  setView(runtimeState.done ? 'final' : 'compare');
                } else {
                  setView('mode');
                }
              }}
              onReady={handleImportReady}
            />
          )}

          {hasList &&
            (view === 'mode' || view === 'rank-more' || (!saveData && view !== 'setup')) && (
            <ModeSelector
              n={coasters.length}
              isRankMore={view === 'rank-more'}
              minK={view === 'rank-more' && saveData && saveData.mode === 'topK' ? saveData.k : 0}
              backLabel={view === 'rank-more' || saveData ? 'Back to ranking' : 'Change list'}
              onBack={() => {
                if (view === 'rank-more') setView('final');
                else if (saveData && runtimeState) setView(runtimeState.done ? 'final' : 'compare');
                else setView('setup');
              }}
              onStart={(newMode, newK) => {
                if (view === 'rank-more' && saveData) {
                  const updated = { ...saveData, mode: newMode, k: newMode === 'topK' ? newK : 0 };
                  setSaveData(updated);
                  persist(updated);
                  setView('compare');
                } else {
                  startWithMode(newMode, newK);
                }
              }}
            />
          )}

          {hasList &&
            saveData &&
            runtimeState &&
            view === 'compare' &&
            currentComparison &&
            currentComparison.left &&
            currentComparison.right && (
              <CompareView
                left={currentComparison.left}
                right={currentComparison.right}
                canUndo={saveData.choices.length > 0}
                keyPulse={keyPulse}
                modalOpen={showResetConfirm}
                onChoose={handleChoice}
                onUndo={handleUndo}
                onStandings={() => setView('standings')}
                onChangeMode={() => setView('mode')}
                onReset={() => setShowResetConfirm(true)}
                onUpdateCoaster={updateCoaster}
              />
            )}

          {hasList && saveData && runtimeState && view === 'standings' && (
            <StandingsView
              state={runtimeState}
              coasters={coasters}
              onBack={() => setView('compare')}
            />
          )}

          {hasList && saveData && runtimeState && view === 'final' && runtimeState.done && (
            <FinalView
              ranking={runtimeState.finalRanking}
              mode={saveData.mode}
              totalN={coasters.length}
              count={runtimeState.comparisonCount}
              copiedMode={copiedMode}
              onCopy={handleCopy}
              onCopyCSV={handleCopyCSV}
              onReset={() => setShowResetConfirm(true)}
              onUndo={handleUndo}
              onRankMore={() => setView('rank-more')}
            />
          )}
        </main>
      </div>

      {showResetConfirm && (
        <div
          className="cr-modal-bg"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-dialog-title"
          onClick={() => setShowResetConfirm(false)}
        >
          <div className="cr-modal" onClick={(e) => e.stopPropagation()}>
            <div className="cr-dialog-form">
              <h2 id="reset-dialog-title" className="cr-dialog-title">
                Reset ranking progress?
              </h2>
              <p className="cr-dialog-desc">
                This clears {count} recorded {count === 1 ? 'comparison' : 'comparisons'}. You can
                keep your imported coaster list or start over with a new list.
              </p>
              <div className="cr-dialog-actions">
                <button
                  type="button"
                  className="cr-btn"
                  onClick={() => setShowResetConfirm(false)}
                >
                  Cancel
                </button>
                <button type="button" className="cr-btn" onClick={handleReset}>
                  Reset ranking
                </button>
                <button
                  type="button"
                  className="cr-btn cr-btn-danger"
                  onClick={handleResetAll}
                >
                  New list
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SetupView({ hasExisting, onCancel, onReady }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');

  const handleParse = useCallback(
    (content) => {
      const result = parseCoasterInput(content);
      if (result.error) {
        setError(result.error);
        return;
      }
      setError('');
      onReady(result.coasters);
    },
    [onReady],
  );

  const onDrop = useCallback(
    (acceptedFiles) => {
      const file = acceptedFiles[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => handleParse(String(reader.result || ''));
      reader.readAsText(file);
    },
    [handleParse],
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({ onDrop });

  return (
    <section className="cr-panel cr-setup" aria-labelledby="setup-heading">
      {hasExisting && (
        <div className="cr-panel-top">
          <button type="button" className="cr-btn cr-btn-ghost" onClick={onCancel}>
            <ArrowLeft className="cr-ico" aria-hidden="true" />
            <span>Back to ranking</span>
          </button>
        </div>
      )}

      <div className="cr-panel-head">
        <h2 id="setup-heading" className="cr-section-title">
          Import your coaster list
        </h2>
        <p className="cr-section-lead">
          Drop a CSV, JSON, Markdown, or plain-text file, or paste one ride per line. Adding the
          park name helps separate rides that share a name.
        </p>
      </div>

      <div className="cr-setup-grid">
        <div className="cr-drop-col">
          <div
            {...getRootProps({
              className: `cr-dropzone${isDragActive ? ' is-dragging' : ''}`,
              role: 'button',
              'aria-label': 'Upload coaster list file',
            })}
          >
            <input {...getInputProps()} />
            <Upload className="cr-ico-lg" aria-hidden="true" />
            <span className="cr-drop-title">Drop a list file here, or click to browse</span>
            <span className="cr-drop-sub">Accepts .csv, .json, .md, and .txt</span>
          </div>
        </div>

        <div className="cr-paste-col">
          <label className="cr-field-label" htmlFor="pasteInput">
            Paste coaster list
          </label>
          <textarea
            id="pasteInput"
            className="cr-textarea"
            rows={8}
            aria-invalid={error ? 'true' : 'false'}
            aria-describedby="pasteHelp"
            placeholder={
              'Fury 325 @ Carowinds\n' +
              'Iron Gwazi (RMC I-Box) - Busch Gardens Tampa\n' +
              'Jurassic World VelociCoaster, Universal Islands of Adventure'
            }
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (error) setError('');
            }}
          />
          <p id="pasteHelp" className={`cr-helper${error ? ' is-error' : ''}`}>
            {error || 'Supports Name @ Park, Name - Park, CSV headers, or JSON arrays.'}
          </p>
          <div>
            <button
              type="button"
              className="cr-btn cr-btn-primary"
              onClick={() => handleParse(text)}
            >
              Import list
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

function ModeSelector({ n, isRankMore, minK, backLabel, onBack, onStart }) {
  const opts = [
    {
      label: 'Full ranking',
      desc: `Complete order from #1 down to #${n}.`,
      mode: 'full',
      k: 0,
    },
  ];
  for (const k of [50, 25, 10]) {
    if (k < n && k > minK) {
      opts.push({
        label: `Top ${k}`,
        desc: `Find and order your top ${k} rides out of ${n}.`,
        mode: 'topK',
        k,
      });
    }
  }

  return (
    <section className="cr-panel cr-modes" aria-labelledby="mode-heading">
      <div className="cr-panel-top">
        <button type="button" className="cr-btn cr-btn-ghost" onClick={onBack}>
          <ArrowLeft className="cr-ico" aria-hidden="true" />
          <span>{backLabel}</span>
        </button>
      </div>

      <div className="cr-panel-head">
        <h2 id="mode-heading" className="cr-section-title">
          {isRankMore ? 'Expand your ranking' : 'Choose ranking depth'}
        </h2>
        <p className="cr-section-lead">
          Time estimates assume about four seconds per pick. Your progress saves automatically in
          this browser.
        </p>
      </div>

      <div className="cr-mode-grid">
        {opts.map((o) => {
          const cmps = estimateComparisons(n, o.mode, o.k);
          const mins = estimateMinutes(cmps);
          return (
            <button
              key={o.label}
              type="button"
              className="cr-mode-card"
              onClick={() => onStart(o.mode, o.k)}
            >
              <span className="cr-mode-name">{o.label}</span>
              <span className="cr-mode-desc">{o.desc}</span>
              <span className="cr-mode-est">
                About {cmps} picks, roughly {mins} min
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function CompareView({
  left,
  right,
  canUndo,
  keyPulse,
  modalOpen,
  onChoose,
  onUndo,
  onStandings,
  onChangeMode,
  onReset,
  onUpdateCoaster,
}) {
  const [fixTarget, setFixTarget] = useState(null);
  const [enterAnim, setEnterAnim] = useState('');

  const pairRef = useRef(null);
  const leftCardRef = useRef(null);
  const rightCardRef = useRef(null);
  const vsRef = useRef(null);
  const isAnimatingRef = useRef(false);
  const timersRef = useRef([]);
  const suppressClickUntilRef = useRef(0);

  const scheduleAnim = useCallback((fn, ms) => {
    const id = setTimeout(() => {
      timersRef.current = timersRef.current.filter((t) => t !== id);
      fn();
    }, ms);
    timersRef.current.push(id);
  }, []);

  const clearTimers = useCallback(() => {
    timersRef.current.forEach((id) => clearTimeout(id));
    timersRef.current = [];
    isAnimatingRef.current = false;
  }, []);

  useEffect(() => {
    return () => clearTimers();
  }, [clearTimers]);

  const animateChoice = useCallback(
    (choice, opts = {}) => {
      if (isAnimatingRef.current) return;
      const pairEl = pairRef.current;
      const side = choice === 'l' ? 'left' : 'right';
      const dir = choice === 'l' ? -1 : 1;
      const pickedCard = choice === 'l' ? leftCardRef.current : rightCardRef.current;
      const otherCard = choice === 'l' ? rightCardRef.current : leftCardRef.current;
      const vsEl = vsRef.current;

      if (!pairEl || !pickedCard) {
        setEnterAnim('');
        onChoose(choice);
        return;
      }

      isAnimatingRef.current = true;
      const reduced = prefersReducedMotion();

      pairEl.classList.remove('is-enter', 'is-fade-in');
      pairEl.dataset.swipeSide = side;
      pairEl.dataset.swipeReady = side;
      pairEl.style.setProperty('--swipe-strength', '1');

      if (otherCard) {
        otherCard.classList.remove('is-dragging', 'is-spring-back', 'is-key-tilt');
        otherCard.style.transform = '';
      }

      if (reduced) {
        pickedCard.classList.remove('is-dragging', 'is-spring-back');
        pickedCard.style.transform = '';
        pairEl.classList.add('is-fade-out');
        scheduleAnim(() => {
          isAnimatingRef.current = false;
          setEnterAnim('fade');
          onChoose(choice);
        }, 160);
        return;
      }

      const flyX = dir * Math.max(window.innerWidth * 0.72, pickedCard.offsetWidth * 1.35, 380);
      const flyRot = dir * 16;

      const launchFly = () => {
        pickedCard.classList.remove('is-key-tilt', 'is-dragging', 'is-spring-back');
        pickedCard.classList.add('is-flying-out');
        pickedCard.style.transform = `translate3d(${flyX}px, 28px, 0) rotate(${flyRot}deg)`;
        pickedCard.style.opacity = '0';

        // Unpicked coaster and VS badge stay anchored, then gently fade out right after.
        scheduleAnim(() => {
          if (otherCard) otherCard.classList.add('is-dismissing');
          if (vsEl) vsEl.classList.add('is-dismissing');
        }, 115);

        scheduleAnim(() => {
          isAnimatingRef.current = false;
          setEnterAnim('enter');
          onChoose(choice);
        }, 315);
      };

      if (opts.fromDrag) {
        requestAnimationFrame(launchFly);
      } else {
        pickedCard.classList.add('is-key-tilt');
        pickedCard.style.transform = `translate3d(${dir * 26}px, 2px, 0) rotate(${dir * 3.5}deg)`;
        scheduleAnim(launchFly, 90);
      }
    },
    [onChoose, scheduleAnim],
  );

  useEffect(() => {
    function onKey(e) {
      if (fixTarget || modalOpen) return;
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'ArrowLeft' || e.key === '1') {
        e.preventDefault();
        animateChoice('l');
      } else if (e.key === 'ArrowRight' || e.key === '2') {
        e.preventDefault();
        animateChoice('r');
      } else if (e.key === 'u' || e.key === 'U') {
        e.preventDefault();
        clearTimers();
        setEnterAnim('');
        onUndo();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [animateChoice, clearTimers, fixTarget, modalOpen, onUndo]);

  useEffect(() => {
    const pairEl = pairRef.current;
    if (!pairEl) return;

    let activePointerId = null;
    let activeCard = null;
    let startX = 0;
    let startY = 0;
    let lastDx = 0;
    let dragMode = 'idle';
    let threshold = 76;

    const springCardHome = (card) => {
      if (!card) return;
      card.classList.remove('is-dragging');
      card.classList.add('is-spring-back');
      card.style.transform = '';
      setTimeout(() => card.classList.remove('is-spring-back'), 340);
    };

    const clearDragVisuals = () => {
      delete pairEl.dataset.swipeSide;
      delete pairEl.dataset.swipeReady;
      pairEl.style.removeProperty('--swipe-strength');
    };

    const cleanupListeners = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
    };

    const onPointerMove = (e) => {
      if (e.pointerId !== activePointerId || dragMode === 'cancelled') return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      if (dragMode === 'pending') {
        if (Math.hypot(dx, dy) < 10) return;
        if (Math.abs(dy) > Math.abs(dx) * 0.85) {
          dragMode = 'cancelled';
          activePointerId = null;
          cleanupListeners();
          return;
        }
        if (Math.abs(dx) < Math.abs(dy) * 1.15) return;
        dragMode = 'horizontal';
        pairEl.classList.remove('is-enter', 'is-fade-in');
        try {
          pairEl.setPointerCapture(activePointerId);
        } catch {}
      }

      lastDx = dx;
      const absDx = Math.abs(dx);
      const strength = Math.min(1, absDx / threshold);
      const side = dx < 0 ? 'left' : 'right';
      const targetCard = side === 'left' ? leftCardRef.current : rightCardRef.current;

      if (activeCard && activeCard !== targetCard) {
        springCardHome(activeCard);
      }
      activeCard = targetCard;

      pairEl.dataset.swipeSide = side;
      pairEl.style.setProperty('--swipe-strength', strength.toFixed(3));
      if (absDx >= threshold) {
        pairEl.dataset.swipeReady = side;
      } else {
        delete pairEl.dataset.swipeReady;
      }

      if (targetCard && !prefersReducedMotion()) {
        targetCard.classList.remove('is-spring-back');
        targetCard.classList.add('is-dragging');
        const moveX = dx * 0.85;
        const moveY = Math.min(22, absDx * 0.06);
        const rot = Math.max(-13, Math.min(13, dx * 0.055));
        targetCard.style.transform =
          `translate3d(${moveX.toFixed(1)}px, ${moveY.toFixed(1)}px, 0) rotate(${rot.toFixed(2)}deg)`;
      }
    };

    const onPointerEnd = (e) => {
      if (e.pointerId !== activePointerId) return;
      const endedMode = dragMode;
      const finalDx = lastDx;
      const endedId = activePointerId;
      const draggedCard = activeCard;
      activePointerId = null;
      activeCard = null;
      dragMode = 'idle';
      cleanupListeners();
      try {
        pairEl.releasePointerCapture(endedId);
      } catch {}

      if (endedMode !== 'horizontal') return;
      suppressClickUntilRef.current = Date.now() + 350;

      if (e.type !== 'pointercancel' && Math.abs(finalDx) >= threshold) {
        animateChoice(finalDx < 0 ? 'l' : 'r', { fromDrag: true });
      } else {
        clearDragVisuals();
        springCardHome(draggedCard);
      }
    };

    const onPointerDown = (e) => {
      if (isAnimatingRef.current || activePointerId !== null) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target.closest('.cr-fix-btn')) return;

      activePointerId = e.pointerId;
      activeCard = null;
      startX = e.clientX;
      startY = e.clientY;
      lastDx = 0;
      dragMode = 'pending';
      threshold = Math.min(104, Math.max(68, pairEl.offsetWidth * 0.2));

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerEnd);
      window.addEventListener('pointercancel', onPointerEnd);
    };

    pairEl.addEventListener('pointerdown', onPointerDown);
    return () => {
      pairEl.removeEventListener('pointerdown', onPointerDown);
      cleanupListeners();
    };
  }, [animateChoice, keyPulse, left.id, right.id]);

  const handleDirectPick = (choice, e) => {
    if (Date.now() < suppressClickUntilRef.current || isAnimatingRef.current) {
      e.preventDefault();
      return;
    }
    setEnterAnim('');
    onChoose(choice);
  };

  const enterCls = enterAnim === 'enter' ? ' is-enter' : enterAnim === 'fade' ? ' is-fade-in' : '';

  return (
    <div className="cr-compare-stage">
      <div className="cr-prompt-row">
        <p className="cr-prompt">Which coaster do you prefer?</p>
        <p className="cr-shortcut-note cr-shortcut-desktop">
          Use ← / → or 1 / 2 to pick, U to undo.
        </p>
        <p className="cr-shortcut-note cr-shortcut-mobile">Swipe left or right, or tap a ride.</p>
      </div>

      <div
        key={`${left.id}-${right.id}-${keyPulse}`}
        ref={pairRef}
        id="comparePair"
        className={`cr-pair${enterCls}`}
      >
        <CoasterCard
          cardRef={leftCardRef}
          coaster={left}
          side="left"
          onClick={(e) => handleDirectPick('l', e)}
          onFix={() => setFixTarget(left)}
          onUpdate={onUpdateCoaster}
        />

        <div ref={vsRef} className="cr-vs" aria-hidden="true">
          <span>vs</span>
        </div>

        <CoasterCard
          cardRef={rightCardRef}
          coaster={right}
          side="right"
          onClick={(e) => handleDirectPick('r', e)}
          onFix={() => setFixTarget(right)}
          onUpdate={onUpdateCoaster}
        />
      </div>

      <div className="cr-action-bar">
        <button
          type="button"
          className="cr-btn"
          disabled={!canUndo}
          onClick={() => {
            clearTimers();
            setEnterAnim('');
            onUndo();
          }}
        >
          <Undo2 className="cr-ico" aria-hidden="true" />
          <span>Undo</span>
        </button>
        <button type="button" className="cr-btn" onClick={onStandings}>
          <ListOrdered className="cr-ico" aria-hidden="true" />
          <span>Standings</span>
        </button>
        <button type="button" className="cr-btn" onClick={onChangeMode}>
          <span>Change mode</span>
        </button>
        <button type="button" className="cr-btn cr-btn-danger" onClick={onReset}>
          <RotateCcw className="cr-ico" aria-hidden="true" />
          <span>Reset</span>
        </button>
      </div>

      {fixTarget && (
        <FixDialog
          coaster={fixTarget}
          onClose={() => setFixTarget(null)}
          onSave={(updates) => {
            onUpdateCoaster(fixTarget.id, updates);
            setFixTarget(null);
          }}
        />
      )}
    </div>
  );
}

function CoasterCard({ cardRef, coaster, side, onClick, onFix, onUpdate }) {
  const m = getManufacturerInfo(coaster.type);
  const keyLabel = side === 'left' ? '← or 1' : '→ or 2';
  const ctaLabel = side === 'left' ? 'Pick left ride' : 'Pick right ride';

  return (
    <article ref={cardRef} className="cr-ride-card" data-side={side}>
      <span className="cr-swipe-stamp" aria-hidden="true">
        PICKED!
      </span>
      <button type="button" className="cr-pick-btn" onClick={onClick}>
        <CoasterImage coaster={coaster} onUpdate={onUpdate} eager />
        <div className="cr-card-copy">
          <h2 className="cr-card-name">{coaster.name}</h2>
          {coaster.type && (
            <span className="cr-card-type" style={{ '--mfr-bg': m.bg, '--mfr-fg': m.fg }}>
              {coaster.type}
            </span>
          )}
          <span className={`cr-card-park${coaster.park ? '' : ' cr-muted'}`}>
            {coaster.park || 'Park not listed'}
          </span>
          <span className="cr-pick-cta">{ctaLabel}</span>
        </div>
      </button>
      <div className="cr-card-foot">
        <span className="cr-key-hint" aria-hidden="true">
          {keyLabel}
        </span>
        <button
          type="button"
          className="cr-fix-btn"
          onClick={onFix}
          aria-label={`Edit details for ${coaster.name}`}
        >
          <Edit3 className="cr-ico" aria-hidden="true" />
          <span>Fix info</span>
        </button>
      </div>
    </article>
  );
}

function FixDialog({ coaster, onClose, onSave }) {
  const [type, setType] = useState(coaster.type || '');
  const [image, setImage] = useState('');

  useEffect(() => {
    function onEsc(e) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [onClose]);

  const handleSubmit = (e) => {
    e.preventDefault();
    onSave({ type: type.trim(), image: image.trim() || coaster.image });
  };

  return (
    <div
      className="cr-modal-bg"
      role="dialog"
      aria-modal="true"
      aria-labelledby="fix-dialog-title"
      onClick={onClose}
    >
      <div className="cr-modal" onClick={(e) => e.stopPropagation()}>
        <form className="cr-dialog-form" onSubmit={handleSubmit}>
          <h2 id="fix-dialog-title" className="cr-dialog-title">
            Fix coaster info
          </h2>
          <p className="cr-dialog-desc">
            Update the ride type or photo URL for {coaster.name}.
          </p>

          <div className="cr-field">
            <label className="cr-field-label" htmlFor="fixType">
              Type or manufacturer
            </label>
            <input
              id="fixType"
              className="cr-input"
              type="text"
              value={type}
              onChange={(e) => setType(e.target.value)}
              placeholder="B&M Hyper"
            />
          </div>

          <div className="cr-field">
            <label className="cr-field-label" htmlFor="fixImage">
              Replacement photo URL (optional)
            </label>
            <input
              id="fixImage"
              className="cr-input"
              type="url"
              value={image}
              onChange={(e) => setImage(e.target.value)}
              placeholder="https://example.com/photo.webp"
            />
          </div>

          <div className="cr-dialog-actions">
            <button type="button" className="cr-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="cr-btn cr-btn-primary">
              Save changes
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function StandingsView({ state, coasters, onBack }) {
  let title;
  let note;
  let items;
  let otherGroups = [];

  if (state.mode === 'topK') {
    const remaining = (state.pending ? state.pending.length : 0) + (state.ev ? 1 : 0);
    title = 'Current leaderboard';
    note =
      `These ${state.topK.length} coasters have survived so far, in current order.` +
      (remaining > 0 ? ` ${remaining} more to evaluate.` : '') +
      ' The bottom of the list can still be displaced.';
    items = state.topK;
  } else {
    const runs = [...state.queue];
    if (state.currentMerge) {
      runs.push([
        ...state.currentMerge.result,
        ...state.currentMerge.left.slice(state.currentMerge.leftIdx),
        ...state.currentMerge.right.slice(state.currentMerge.rightIdx),
      ]);
    }
    runs.sort((a, b) => b.length - a.length);
    const longest = runs[0] || [];
    title = 'Partial standings';
    note =
      `Mid-sort, your ranking sits in ${runs.length} sorted ${runs.length === 1 ? 'group' : 'groups'}. ` +
      `The longest group holds ${longest.length} of ${coasters.length} coasters.`;
    items = longest;
    otherGroups = runs.slice(1).map((r) => r.length);
  }

  return (
    <section className="cr-panel cr-standings" aria-labelledby="standings-heading">
      <div className="cr-panel-top">
        <button type="button" className="cr-btn cr-btn-ghost" onClick={onBack}>
          <ArrowLeft className="cr-ico" aria-hidden="true" />
          <span>Back to comparisons</span>
        </button>
      </div>

      <div className="cr-panel-head">
        <h2 id="standings-heading" className="cr-section-title">
          {title}
        </h2>
        <p className="cr-section-lead">{note}</p>
      </div>

      <ol className="cr-rank-list">
        {items.map((c, i) => {
          const m = getManufacturerInfo(c.type);
          return (
            <li key={c.id} className="cr-rank-row">
              <span className="cr-rank-num">#{i + 1}</span>
              <span className="cr-rank-name">
                <CoasterNameLink coaster={c} />
              </span>
              <div className="cr-rank-meta">
                {c.type ? (
                  <span className="cr-rank-type" style={{ '--mfr-bg': m.bg, '--mfr-fg': m.fg }}>
                    {c.type}
                  </span>
                ) : (
                  <span className="cr-rank-type" />
                )}
                <span className="cr-rank-park">{c.park}</span>
              </div>
            </li>
          );
        })}
      </ol>

      {otherGroups.length > 0 && (
        <div className="cr-other-groups">
          <h3 className="cr-subhead">Other sorted groups ({otherGroups.length})</h3>
          <div className="cr-group-chips">
            {otherGroups.map((len, i) => (
              <span key={i} className="cr-group-chip">
                {len} {len === 1 ? 'ride' : 'rides'}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function FinalView({
  ranking,
  mode,
  totalN,
  count,
  copiedMode,
  onCopy,
  onCopyCSV,
  onReset,
  onUndo,
  onRankMore,
}) {
  const [tab, setTab] = useState('full');

  if (!ranking || ranking.length === 0) {
    return (
      <section className="cr-panel cr-final" aria-labelledby="final-heading">
        <div className="cr-final-head">
          <div className="cr-final-title-wrap">
            <Trophy className="cr-ico-lg" aria-hidden="true" />
            <h2 id="final-heading" className="cr-section-title">
              Nothing to rank
            </h2>
          </div>
          <p className="cr-section-lead">Your coaster list is empty. Import a list to begin.</p>
        </div>
        <button type="button" className="cr-btn cr-btn-danger" onClick={onReset}>
          <RotateCcw className="cr-ico" aria-hidden="true" />
          <span>Start over</span>
        </button>
      </section>
    );
  }

  const isTopK = mode === 'topK';
  const filteredOut = isTopK ? Math.max(0, (totalN || 0) - ranking.length) : 0;
  const heading = isTopK ? `Top ${ranking.length}` : 'Final ranking';

  const tabs = [];
  if (ranking.length > 10) {
    tabs.push({ id: 'full', label: `Full list (${ranking.length})` });
    if (ranking.length > 50) tabs.push({ id: '50', label: 'Top 50' });
    if (ranking.length > 25) tabs.push({ id: '25', label: 'Top 25' });
    tabs.push({ id: '10', label: 'Top 10' });
  }

  let displayRank = ranking;
  if (tab === '50') displayRank = ranking.slice(0, 50);
  else if (tab === '25') displayRank = ranking.slice(0, 25);
  else if (tab === '10') displayRank = ranking.slice(0, 10);

  const podiumIndices = [0, 1, 2].filter((i) => displayRank[i]);

  return (
    <section className="cr-panel cr-final" aria-labelledby="final-heading">
      <div className="cr-final-head">
        <div className="cr-final-title-wrap">
          <Trophy className="cr-ico-lg" aria-hidden="true" />
          <h2 id="final-heading" className="cr-section-title">
            {heading}
          </h2>
        </div>
        <p className="cr-section-lead">
          {count} comparisons across {ranking.length} ranked coasters.
          {filteredOut > 0
            ? ` ${filteredOut} other coasters did not make the top ${ranking.length}.`
            : ''}
        </p>
      </div>

      {tabs.length > 0 && (
        <div className="cr-tabs" role="tablist" aria-label="Filter ranking length">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className="cr-tab"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}

      <div className="cr-podium-grid">
        {podiumIndices.map((i) => {
          const c = displayRank[i];
          const place = i === 0 ? 'gold' : i === 1 ? 'silver' : 'bronze';
          const m = getManufacturerInfo(c.type);
          return (
            <article key={c.id} className={`cr-podium-card is-${place}`} data-place={i + 1}>
              <CoasterImage coaster={c} onUpdate={noopUpdate} eager />
              <div className="cr-podium-body">
                <span className="cr-podium-rank">#{i + 1}</span>
                <h3 className="cr-podium-name">
                  <CoasterNameLink coaster={c} />
                </h3>
                {c.type && (
                  <span
                    className="cr-podium-type"
                    style={{ '--mfr-bg': m.bg, '--mfr-fg': m.fg }}
                  >
                    {c.type}
                  </span>
                )}
                {c.park && <span className="cr-podium-park">{c.park}</span>}
              </div>
            </article>
          );
        })}
      </div>

      {displayRank.length > 3 && (
        <ol className="cr-rank-list" start={4}>
          {displayRank.slice(3).map((c, i) => {
            const m = getManufacturerInfo(c.type);
            return (
              <li key={c.id} className="cr-rank-row">
                <span className="cr-rank-num">#{i + 4}</span>
                <span className="cr-rank-name">
                  <CoasterNameLink coaster={c} />
                </span>
                <div className="cr-rank-meta">
                  {c.type ? (
                    <span
                      className="cr-rank-type"
                      style={{ '--mfr-bg': m.bg, '--mfr-fg': m.fg }}
                    >
                      {c.type}
                    </span>
                  ) : (
                    <span className="cr-rank-type" />
                  )}
                  <span className="cr-rank-park">{c.park}</span>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      <div className="cr-final-actions">
        <div className="cr-btn-group">
          <button
            type="button"
            className="cr-btn cr-btn-primary"
            data-action="copy-text"
            onClick={onCopy}
          >
            {copiedMode === 'text' ? (
              <Check className="cr-ico" aria-hidden="true" />
            ) : (
              <Copy className="cr-ico" aria-hidden="true" />
            )}
            <span>{copiedMode === 'text' ? 'Copied text' : 'Copy text'}</span>
          </button>
          <button type="button" className="cr-btn" onClick={onCopyCSV}>
            {copiedMode === 'csv' ? (
              <Check className="cr-ico" aria-hidden="true" />
            ) : (
              <Copy className="cr-ico" aria-hidden="true" />
            )}
            <span>{copiedMode === 'csv' ? 'Copied CSV' : 'Copy CSV'}</span>
          </button>
          <button type="button" className="cr-btn" onClick={onUndo}>
            <Undo2 className="cr-ico" aria-hidden="true" />
            <span>Undo last</span>
          </button>
        </div>

        <div className="cr-btn-group">
          {isTopK && ranking.length < totalN && (
            <button
              type="button"
              className="cr-btn cr-btn-primary"
              data-action="rank-more"
              onClick={onRankMore}
            >
              <ListOrdered className="cr-ico" aria-hidden="true" />
              <span>Rank more</span>
            </button>
          )}
          <button
            type="button"
            className="cr-btn cr-btn-danger"
            data-action="open-reset"
            onClick={onReset}
          >
            <RotateCcw className="cr-ico" aria-hidden="true" />
            <span>Start over</span>
          </button>
        </div>
      </div>
    </section>
  );
}
