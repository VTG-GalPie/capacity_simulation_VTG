# Capacity Dynamics Simulator

Lightweight single-page browser app for showing how team shape changes workload stability on a realistic work calendar.

## Run locally

Because the app uses ES modules, serve the folder over a tiny local web server:

```bash
python3 -m http.server 4173
```

Then open `http://localhost:4173` in your browser.

## What is included

- Fixed-horizon precomputed simulation over working days only
- Simple inputs: working days, team size, workload FTE, and variability
- Calendar-style timeline with visible day boundaries and weekends
- Collapsible hierarchy: sector, team, then worker
- Summary badges at sector and team level for utilization, idle time, completed work, and overflow
- Side-by-side comparison mode with a pooled-by-sector shortcut
- JSON export of scenario results

## Files

- `index.html`: app entry point
- `styles.css`: visual system and layout
- `src/data.js`: defaults and scenario helpers
- `src/simulation.js`: fixed-horizon stochastic workload engine
- `src/app.js`: UI state, hierarchy rendering, and scenario interactions
