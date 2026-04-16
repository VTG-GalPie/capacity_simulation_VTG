import {
  buildDefaultWorkerName,
  COLORS,
  DEFAULT_PARAMS,
  DEFAULT_TEAMS,
  VARIABILITY_OPTIONS,
  createComparisonScenario,
  createScenarioConfig,
  generateRandomNamesForTeams,
  poolTeamsBySector,
} from "./data.js";
import { exportScenario, getSectorMetrics, getTeamMetrics, getWorkerMetrics, runSimulation } from "./simulation.js";

const SLOT_WIDTH_BASE = 2.45;
const LABEL_WIDTH = 220;
const WORKER_ROW_HEIGHT = 24;
const WORKER_ROW_GAP = 8;
const DEMAND_LANE_HEIGHT = 12;
const DEMAND_GROUP_GAP = 16;
const HEADER_HEIGHT = 54;
const SLOTS_PER_DAY = 48;
const state = {
  scenarios: [createScenarioConfig()],
  results: [],
  isStarted: false,
  expanded: {},
  tooltip: null,
  seedBase: 29,
  ganttZoom: 1,
};

function percent(value) {
  return `${Math.round(value * 100)}%`;
}

function decimal(value) {
  return Number.isFinite(value) ? value.toFixed(1) : "0.0";
}

function formatHours(slots) {
  const hours = slots / 2;
  return `${hours.toFixed(hours % 1 === 0 ? 0 : 1)}h`;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function getSlotWidth() {
  return SLOT_WIDTH_BASE * state.ganttZoom;
}

function isDerivedScenario(scenario) {
  return Boolean(scenario.demandSourceId);
}

function scaleScenarioWorkload(scenario, factor) {
  scenario.teams.forEach((team) => {
    team.workloadFte = clamp(Number((team.workloadFte * factor).toFixed(1)), 0.2, 50);
  });
}

function resetScenario(index) {
  const scenario = state.scenarios[index];
  if (!scenario) return;

  if (scenario.demandSourceId) {
    const sourceScenario = state.scenarios.find((candidate) => candidate.id === scenario.demandSourceId) ?? state.scenarios[0];
    scenario.teams = poolTeamsBySector(sourceScenario?.teams ?? DEFAULT_TEAMS);
    scenario.params = structuredClone(sourceScenario?.params ?? DEFAULT_PARAMS);
    return;
  }

  scenario.teams = structuredClone(DEFAULT_TEAMS);
  scenario.params = structuredClone(DEFAULT_PARAMS);
}

function syncDerivedScenarios() {
  const scenarioById = new Map(state.scenarios.map((scenario) => [scenario.id, scenario]));
  state.scenarios.forEach((scenario) => {
    if (!scenario.demandSourceId) return;
    const sourceScenario = scenarioById.get(scenario.demandSourceId);
    if (!sourceScenario) return;
    scenario.teams = poolTeamsBySector(sourceScenario.teams);
    scenario.params = structuredClone(sourceScenario.params);
  });
}

function serializeScenarioParameters(scenario) {
  const lines = [
    `Scenario: ${scenario.name}`,
    `Saved: ${new Date().toISOString()}`,
    "",
    "[basic_parameters]",
    `workingDays=${scenario.params.workingDays}`,
    `variability=${scenario.params.variability}`,
    "",
    "[advanced_parameters]",
  ];

  Object.entries(scenario.params)
    .filter(([key]) => !["workingDays", "variability"].includes(key))
    .forEach(([key, value]) => {
      lines.push(`${key}=${value}`);
    });

  lines.push("");
  lines.push("[teams]");
  scenario.teams.forEach((team, index) => {
    lines.push(`${index + 1}. name=${team.name}; sector=${team.sector}; size=${team.size}; workloadFte=${team.workloadFte}`);
    lines.push(`   memberNames=${(team.memberNames ?? Array.from({ length: Number(team.size) || 0 }, (_, memberIndex) => buildDefaultWorkerName(team.specialty, memberIndex))).join(", ")}`);
    if (team.poolMembers?.length) {
      team.poolMembers.forEach((member) => {
        lines.push(
          `   poolMember=${member.name}; specialty=${member.specialty}; size=${member.size}; workloadFte=${member.workloadFte}`,
        );
        lines.push(
          `   poolMemberNames=${(member.memberNames ?? Array.from({ length: Number(member.size) || 0 }, (_, memberIndex) => buildDefaultWorkerName(member.specialty, memberIndex))).join(", ")}`,
        );
      });
    }
  });

  return lines.join("\n");
}

function downloadTextFile(filename, content) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function saveScenarioParameters(scenario) {
  const slug = scenario.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "scenario";
  downloadTextFile(`${slug}-parameters.txt`, serializeScenarioParameters(scenario));
}

function bootstrap() {
  render();
}

function render() {
  const app = document.querySelector("#app");
  app.innerHTML = "";
  app.appendChild(createShell());
  state.tooltip = document.querySelector("#tooltip");
}

function createShell() {
  const shell = document.createElement("div");
  shell.className = "shell";
  shell.appendChild(renderHero(state.isStarted));
  shell.appendChild(state.isStarted ? renderWorkspace() : renderSetup());
  const tooltip = document.createElement("div");
  tooltip.className = "tooltip";
  tooltip.id = "tooltip";
  shell.appendChild(tooltip);
  return shell;
}

function renderHero(isCompact) {
  const hero = document.createElement("section");
  hero.className = `hero ${isCompact ? "hero-compact" : ""}`;
  hero.innerHTML = `
    <div class="panel hero-copy">
      <div class="eyebrow">Capacity Simulation</div>
      <h1>${isCompact ? "See The Simulation. Then Test Pooling." : "Small teams jam. Shared capacity flows."}</h1>
      <p>
        ${isCompact
          ? "Start with the baseline simulation, then add a pooled comparison to see whether shared sector capacity reduces expired work and smooths the load."
          : "This simulation makes workload volatility legible as a work calendar: raw demand arrives in bursts, waits, expires if nobody picks it up, and then flows through people with onboarding, execution, turnaround, leave, nights, and weekends."}
      </p>
    </div>
    <div class="panel hero-stats">
      <div class="mini-stat-grid">
        <div class="mini-stat">
          <label>Demand View</label>
          <strong>Unfitted Work</strong>
          <span class="note">Shows packages by topic before people absorb them.</span>
        </div>
        <div class="mini-stat">
          <label>Staffed View</label>
          <strong>Real Calendar</strong>
          <span class="note">Buffers, leave, nights, and weekends are all visible.</span>
        </div>
        <div class="mini-stat">
          <label>Advanced Controls</label>
          <strong>Hidden By Default</strong>
          <span class="note">Deep parameters live in an expandable options drawer.</span>
        </div>
      </div>
    </div>
  `;
  return hero;
}

function renderSetup() {
  const wrap = document.createElement("section");
  wrap.className = "workspace-grid";
  wrap.appendChild(renderScenarioEditor(state.scenarios[0], 0, true));

  const side = document.createElement("div");
  side.className = "panel side-panel";
  side.innerHTML = `
    <div class="panel-head">
      <div>
        <h2>How To Read It</h2>
        <p>The first chart is demand by topic. The second is who actually absorbed that work.</p>
      </div>
    </div>
    <div class="mini-stat-grid">
      <div class="mini-stat"><label>Blue</label><strong>Open Demand</strong></div>
      <div class="mini-stat"><label>Green</label><strong>Matched Work</strong></div>
      <div class="mini-stat"><label>Amber</label><strong>Cross-Skill Work</strong></div>
      <div class="mini-stat"><label>Grey</label><strong>Buffer / Leave</strong></div>
    </div>
    <p class="note">
      Expired packages turn red in the demand view. If they are picked up in time, they are preserved even if they finish later.
    </p>
    <div class="actions">
      <button class="btn-primary" data-action="start">Run Simulation</button>
    </div>
  `;
  side.querySelector("[data-action='start']").addEventListener("click", startSimulation);
  wrap.appendChild(side);
  return wrap;
}

function renderWorkspace() {
  const container = document.createElement("div");
  container.className = "layout-grid";
  container.appendChild(renderResultDeck());
  container.appendChild(renderComparison());
  container.appendChild(renderControlsDrawer());
  return container;
}

function renderResultDeck() {
  const wrap = document.createElement("section");
  wrap.className = `scenario-grid ${state.results.length > 1 ? "dual" : ""}`;
  state.results.forEach((result, index) => wrap.appendChild(renderScenarioCard(result, index)));
  return wrap;
}

function renderScenarioCard(result, scenarioIndex) {
  const panel = document.createElement("div");
  panel.className = "panel result-panel";
  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <h2>${state.scenarios[scenarioIndex].name}</h2>
        <p>Read the simulation from top to bottom: headline KPIs first, then sector and team detail, then raw demand below if you want the full picture.</p>
      </div>
      <div class="scenario-badges">
        <span class="badge">${result.config.teams.length} teams</span>
        <span class="badge">${result.workerStates.length} workers</span>
        <span class="badge">${result.config.params.workingDays} working days</span>
      </div>
    </div>
  `;

  const metrics = document.createElement("div");
  metrics.className = "metrics-grid";
  metrics.innerHTML = `
    ${metricCard("Utilization", percent(result.finalMetrics.utilization))}
    ${metricCard("Billability", percent(result.finalMetrics.billability))}
    ${metricCard("Idle", percent(result.finalMetrics.idleRate))}
    ${metricCard("Completed", result.finalMetrics.completed)}
    ${metricCard("Expired", result.finalMetrics.expired)}
  `;
  panel.appendChild(metrics);
  panel.appendChild(renderHierarchy(result));
  panel.appendChild(renderDemandDetails(result));
  return panel;
}

function renderHierarchy(result) {
  const wrapper = document.createElement("div");
  wrapper.className = "hierarchy-card";
  wrapper.innerHTML = `
    <div class="chart-head">
      <div>
        <h3>Sector KPIs & Gantt</h3>
        <p>Open a sector for its staffed timeline, then drill into teams and people only where the load looks uneven.</p>
      </div>
      <label class="gantt-zoom">
        <span>Zoom</span>
        <input type="range" min="0.6" max="2.2" step="0.1" value="${state.ganttZoom}" data-action="gantt-zoom" />
      </label>
    </div>
  `;
  wrapper.querySelector("[data-action='gantt-zoom']").addEventListener("input", (event) => {
    state.ganttZoom = clamp(Number(event.target.value) || 1, 0.6, 2.2);
    render();
  });
  const hierarchy = document.createElement("div");
  hierarchy.className = "hierarchy";
  result.hierarchy.forEach((sector) => hierarchy.appendChild(renderSectorNode(result, sector)));
  wrapper.appendChild(hierarchy);
  return wrapper;
}

function renderDemandDetails(result) {
  const wrapper = document.createElement("details");
  wrapper.className = "chart-card demand-details";
  wrapper.innerHTML = `
    <summary>
      <span>
        <strong>Demand By Topic</strong>
        <small>Open to inspect raw incoming work and expiries.</small>
      </span>
    </summary>
  `;

  const content = document.createElement("div");
  content.className = "details-body";
  content.innerHTML = `
    <div class="chart-head">
      <div>
        <h3>Demand By Topic</h3>
        <p>Open packages before staffing. The red blocks are demand that died waiting.</p>
      </div>
    </div>
  `;
  const demandScroll = document.createElement("div");
  demandScroll.className = "calendar-scroll";
  demandScroll.appendChild(buildDemandSvg(result));
  content.appendChild(demandScroll);
  wrapper.appendChild(content);
  return wrapper;
}

function renderSectorNode(result, sector) {
  const key = `${result.config.id}:sector:${sector.name}`;
  const expanded = Boolean(state.expanded[key]);
  const metrics = getSectorMetrics(result, sector.name);
  const node = document.createElement("div");
  node.className = `tree-node ${expanded ? "open" : ""}`;
  node.innerHTML = `
    <button class="tree-row level-sector" data-toggle="${key}">
      <span class="tree-title"><span class="caret">${expanded ? "▾" : "▸"}</span>${sector.name}</span>
      <span class="summary-badges">
        <span class="summary-badge">${metrics.workerCount} people</span>
        <span class="summary-badge">${percent(metrics.utilization)} util</span>
        <span class="summary-badge">${percent(metrics.billability)} billable</span>
        <span class="summary-badge">${metrics.completed} done</span>
        <span class="summary-badge ${metrics.expired ? "summary-badge-warn" : ""}">${metrics.expired} expired</span>
      </span>
    </button>
  `;
  node.querySelector("[data-toggle]").addEventListener("click", () => toggleNode(key));

  const body = document.createElement("div");
  body.className = "tree-body";
  const scopedScroll = document.createElement("div");
  scopedScroll.className = "calendar-scroll nested-scroll";
  scopedScroll.appendChild(
    buildWorkerSvg(
      result,
      result.workerStates.filter((workerState) => workerState.worker.sector === sector.name),
      `sector-${sector.name}`,
    ),
  );
  body.appendChild(scopedScroll);
  sector.teams.forEach((team) => body.appendChild(renderTeamNode(result, team)));
  node.appendChild(body);
  return node;
}

function renderTeamNode(result, team) {
  const key = `${result.config.id}:team:${team.name}`;
  const expanded = Boolean(state.expanded[key]);
  const metrics = getTeamMetrics(result, team.name);
  const node = document.createElement("div");
  node.className = `tree-node nested ${expanded ? "open" : ""}`;
  node.innerHTML = `
    <button class="tree-row level-team" data-toggle="${key}">
      <span class="tree-title"><span class="caret">${expanded ? "▾" : "▸"}</span>${team.name}</span>
      <span class="summary-badges">
        <span class="summary-badge">${team.size} people</span>
        <span class="summary-badge">${decimal(team.workloadFte)} FTE</span>
        <span class="summary-badge">${percent(metrics.utilization)} util</span>
        <span class="summary-badge">${percent(metrics.billability)} billable</span>
        <span class="summary-badge ${metrics.expired ? "summary-badge-warn" : ""}">${metrics.expired} expired</span>
      </span>
    </button>
  `;
  node.querySelector("[data-toggle]").addEventListener("click", () => toggleNode(key));

  const body = document.createElement("div");
  body.className = "tree-body";
  const scopedScroll = document.createElement("div");
  scopedScroll.className = "calendar-scroll nested-scroll";
  scopedScroll.appendChild(buildWorkerSvg(result, team.assignments, `team-${team.name}`));
  body.appendChild(scopedScroll);
  team.assignments.forEach((workerState) => body.appendChild(renderWorkerNode(result, workerState)));
  node.appendChild(body);
  return node;
}

function renderWorkerNode(result, workerState) {
  const key = `${result.config.id}:worker:${workerState.worker.id}`;
  const expanded = Boolean(state.expanded[key]);
  const metrics = getWorkerMetrics(result, workerState);
  const node = document.createElement("div");
  node.className = `tree-node nested worker ${expanded ? "open" : ""}`;
  node.innerHTML = `
    <button class="tree-row level-worker" data-toggle="${key}">
      <span class="tree-title"><span class="caret">${expanded ? "▾" : "▸"}</span>${workerState.worker.name}</span>
      <span class="summary-badges">
        <span class="summary-badge">${percent(metrics.utilization)} util</span>
        <span class="summary-badge">${percent(metrics.billability)} billable</span>
        <span class="summary-badge">${percent(metrics.idleRate)} idle</span>
      </span>
    </button>
  `;
  node.querySelector("[data-toggle]").addEventListener("click", () => toggleNode(key));

  const body = document.createElement("div");
  body.className = "tree-body";
  const scopedScroll = document.createElement("div");
  scopedScroll.className = "calendar-scroll nested-scroll";
  scopedScroll.appendChild(buildWorkerSvg(result, [workerState], workerState.worker.id));
  body.appendChild(scopedScroll);
  node.appendChild(body);
  return node;
}

function renderComparison() {
  const panel = document.createElement("section");
  panel.className = "panel view-panel";
  if (state.results.length < 2) {
    panel.innerHTML = `
      <div class="panel-head">
        <div>
          <h2>Scenario Comparison</h2>
          <p>Add a pooled comparison to test whether shared sector capacity absorbs the same demand more effectively.</p>
        </div>
      </div>
      <div class="empty-state">Only one scenario is active right now.</div>
    `;
    return panel;
  }

  const [left, right] = state.results;
  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <h2>Scenario Comparison</h2>
        <p>The pooled case should show fewer expired packages and less visible congestion in the demand view.</p>
      </div>
    </div>
    <div class="compare-grid">
      ${compareCard("Utilization", percent(left.finalMetrics.utilization), percent(right.finalMetrics.utilization), false)}
      ${compareCard("Billability", percent(left.finalMetrics.billability), percent(right.finalMetrics.billability), false)}
      ${compareCard("Idle", percent(left.finalMetrics.idleRate), percent(right.finalMetrics.idleRate), true)}
      ${compareCard("Completed", left.finalMetrics.completed, right.finalMetrics.completed, false)}
      ${compareCard("Expired", left.finalMetrics.expired, right.finalMetrics.expired, true)}
    </div>
  `;
  return panel;
}

function renderControlsDrawer() {
  const hasComparison = state.scenarios.some((scenario, index) => index > 0 && isDerivedScenario(scenario));
  const panel = document.createElement("section");
  panel.className = "panel control-panel";
  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <h2>Scenario Controls</h2>
        <p>Results come first now. Inputs and deeper knobs live here.</p>
      </div>
      <div class="actions">
        <button class="btn-primary" data-action="rerun">Rerun Random Draw</button>
        <button class="btn-secondary" data-action="compare">${hasComparison ? "Refresh Pooled Comparison" : "Add Pooled Comparison"}</button>
        <button class="btn-ghost" data-action="export">Export JSON</button>
      </div>
    </div>
  `;

  panel.querySelector("[data-action='rerun']").addEventListener("click", () => rerunSimulations({ refreshSeed: true }));
  panel.querySelector("[data-action='compare']").addEventListener("click", addComparisonScenario);
  panel.querySelector("[data-action='export']").addEventListener("click", exportResults);

  const details = document.createElement("details");
  details.className = "control-drawer";
  details.innerHTML = `<summary>Edit Inputs & Advanced Options</summary>`;
  const content = document.createElement("div");
  content.className = "drawer-content editor-columns";
  state.scenarios.forEach((scenario, index) => content.appendChild(renderScenarioEditor(scenario, index, false)));
  details.appendChild(content);
  panel.appendChild(details);
  return panel;
}

function renderScenarioEditor(scenario, index, isLaunch) {
  const derived = isDerivedScenario(scenario);
  const panel = document.createElement("div");
  panel.className = "editor-card";
  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <h3>${scenario.name}</h3>
        <p>${
          derived
            ? "This pooled comparison inherits workload, timing, and team setup from the baseline scenario."
            : isLaunch
              ? "Baseline setup before running."
              : "Edit and rerun this scenario."
        }</p>
      </div>
      <div class="scenario-actions">
        ${!isLaunch && !derived ? `<button class="btn-secondary" data-pool="${index}">Pool By Sector</button>` : ""}
      </div>
    </div>
    ${
      derived
        ? `
          <div class="editor-section inherited-panel">
            <div class="section-head">
              <div>
                <h4>Inherited From Baseline</h4>
                <p>Edit the baseline scenario, then rerun. This pooled case updates automatically from those inputs.</p>
              </div>
            </div>
            <div class="mini-stat-grid">
              <div class="mini-stat"><label>Working Days</label><strong>${scenario.params.workingDays}</strong></div>
              <div class="mini-stat"><label>Variability</label><strong>${scenario.params.variability}</strong></div>
              <div class="mini-stat"><label>Pooled Teams</label><strong>${scenario.teams.length}</strong></div>
              <div class="mini-stat"><label>People</label><strong>${scenario.teams.reduce((sum, team) => sum + (Number(team.size) || 0), 0)}</strong></div>
            </div>
          </div>
        `
        : `
          <div class="editor-section">
            <div class="section-head">
              <div>
                <h4>Basic Parameters</h4>
                <p>Core horizon, team sizes, and workload assumptions.</p>
              </div>
              <div class="actions">
                <button class="btn-secondary" data-scale-workload-down="${index}">Workload -10%</button>
                <button class="btn-secondary" data-scale-workload-up="${index}">Workload +10%</button>
                ${index === 0 ? `<button class="btn-secondary" data-random-names="${index}">Generate Random Names</button>` : ""}
                <button class="btn-ghost" data-reset="${index}">Reset All</button>
              </div>
            </div>
            <div class="param-grid compact">
              <div class="field">
                <label>Working Days</label>
                <input data-param="workingDays" type="number" min="10" step="10" value="${scenario.params.workingDays}" />
              </div>
        <div class="field">
          <label>Variability</label>
          <select data-param="variability">
            ${VARIABILITY_OPTIONS.map(
              (option) => `<option value="${option}" ${scenario.params.variability === option ? "selected" : ""}>${option}</option>`,
            ).join("")}
          </select>
        </div>
      </div>
      <table class="team-table">
        <thead>
          <tr>
            <th>Team</th>
            <th>Sector</th>
            <th>Size</th>
            <th>Avg Workload (FTE)</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${scenario.teams
            .map(
              (team, teamIndex) => `
                <tr>
                  <td><input data-team-name="${teamIndex}" value="${team.name}" /></td>
                  <td><input data-team-sector="${teamIndex}" value="${team.sector}" /></td>
                  <td><input data-team-size="${teamIndex}" type="number" min="1" step="1" value="${team.size}" /></td>
                  <td><input data-team-workload="${teamIndex}" type="number" min="0.2" step="0.1" value="${team.workloadFte}" /></td>
                  <td><button class="btn-danger btn-small" data-remove-team="${teamIndex}">Remove</button></td>
                </tr>
              `,
            )
            .join("")}
        </tbody>
      </table>
    </div>
          <details class="advanced-panel">
            <summary>Advanced Options</summary>
            <div class="section-head advanced-head">
              <div>
                <h4>Advanced Parameters</h4>
                <p>Fine-tune pickup timing, buffers, time off, and working hours.</p>
              </div>
              <div class="actions">
                <button class="btn-ghost" type="button" data-save-params="${index}">Save Parameters</button>
              </div>
            </div>
            <div class="param-grid advanced-grid">
              <div class="field">
                <label>Cross-Skill Penalty</label>
                <input data-param="crossSkillPenalty" type="number" min="1" step="0.05" value="${scenario.params.crossSkillPenalty}" />
              </div>
              <div class="field">
                <label>Pickup Wait Mode (hours)</label>
                <input data-param="pickupWaitHours" type="number" min="4" step="1" value="${scenario.params.pickupWaitHours}" />
              </div>
              <div class="field">
                <label>Pickup Wait Spread (hours)</label>
                <input data-param="pickupWaitSpreadHours" type="number" min="0" step="1" value="${scenario.params.pickupWaitSpreadHours}" />
              </div>
              <div class="field">
                <label>Demand Burstiness</label>
                <input data-param="demandBurstiness" type="number" min="0.5" step="0.05" value="${scenario.params.demandBurstiness}" />
              </div>
              <div class="field">
                <label>Onboarding Buffer (min)</label>
                <input data-param="onboardingMinutes" type="number" min="0" step="30" value="${scenario.params.onboardingMinutes}" />
              </div>
              <div class="field">
                <label>Turnaround Buffer (min)</label>
                <input data-param="cooldownMinutes" type="number" min="0" step="30" value="${scenario.params.cooldownMinutes}" />
              </div>
              <div class="field">
                <label>Days Off / 100 Days</label>
                <input data-param="vacationDaysPer100" type="number" min="0" step="1" value="${scenario.params.vacationDaysPer100}" />
              </div>
              <div class="field">
                <label>Workday Start</label>
                <input data-param="workdayStart" type="number" min="6" max="12" step="1" value="${scenario.params.workdayStart}" />
              </div>
              <div class="field">
                <label>Workday End</label>
                <input data-param="workdayEnd" type="number" min="15" max="22" step="1" value="${scenario.params.workdayEnd}" />
              </div>
            </div>
          </details>
        `
    }
    <div class="actions">
      ${!derived ? `<button class="btn-ghost" data-add-team="${index}">Add Team</button>` : ""}
      <button class="btn-primary" data-apply="${index}">${isLaunch ? "Run Simulation" : derived ? "Refresh From Baseline" : "Apply Changes"}</button>
      ${index > 0 ? `<button class="btn-danger" data-delete-scenario="${index}">Remove Scenario</button>` : ""}
    </div>
  `;

  wireEditor(panel, index, isLaunch);
  return panel;
}

function wireEditor(panel, scenarioIndex, isLaunch) {
  const scenario = state.scenarios[scenarioIndex];

  panel.querySelectorAll("[data-team-name]").forEach((input) => {
    input.addEventListener("input", (event) => {
      const team = scenario.teams[Number(event.target.dataset.teamName)];
      team.name = event.target.value;
      team.specialty = event.target.value;
    });
  });

  panel.querySelectorAll("[data-team-sector]").forEach((input) => {
    input.addEventListener("input", (event) => {
      scenario.teams[Number(event.target.dataset.teamSector)].sector = event.target.value;
    });
  });

  panel.querySelectorAll("[data-team-size]").forEach((input) => {
    input.addEventListener("input", (event) => {
      scenario.teams[Number(event.target.dataset.teamSize)].size = clamp(Number(event.target.value) || 1, 1, 200);
    });
  });

  panel.querySelectorAll("[data-team-workload]").forEach((input) => {
    input.addEventListener("input", (event) => {
      scenario.teams[Number(event.target.dataset.teamWorkload)].workloadFte = clamp(
        Number(event.target.value) || 0.2,
        0.2,
        50,
      );
    });
  });

  panel.querySelectorAll("[data-param]").forEach((input) => {
    input.addEventListener("input", (event) => {
      const key = event.target.dataset.param;
      scenario.params[key] = key === "variability" ? event.target.value : Number(event.target.value);
    });
  });

  panel.querySelectorAll("[data-remove-team]").forEach((button) => {
    button.addEventListener("click", () => {
      scenario.teams.splice(Number(button.dataset.removeTeam), 1);
      render();
    });
  });

  panel.querySelector("[data-add-team]")?.addEventListener("click", () => {
    scenario.teams.push({
      name: `New Team ${scenario.teams.length + 1}`,
      size: 2,
      specialty: `New Team ${scenario.teams.length + 1}`,
      sector: "Shared",
      workloadFte: 1.8,
    });
    render();
  });

  panel.querySelector("[data-scale-workload-down]")?.addEventListener("click", () => {
    scaleScenarioWorkload(scenario, 0.9);
    if (scenarioIndex === 0) {
      syncDerivedScenarios();
    }
    render();
  });

  panel.querySelector("[data-scale-workload-up]")?.addEventListener("click", () => {
    scaleScenarioWorkload(scenario, 1.1);
    if (scenarioIndex === 0) {
      syncDerivedScenarios();
    }
    render();
  });

  panel.querySelector("[data-reset]")?.addEventListener("click", () => {
    resetScenario(scenarioIndex);
    if (scenarioIndex === 0) {
      syncDerivedScenarios();
    }
    render();
  });

  panel.querySelector("[data-random-names]")?.addEventListener("click", () => {
    scenario.teams = generateRandomNamesForTeams(scenario.teams);
    syncDerivedScenarios();
    render();
  });

  panel.querySelector("[data-save-params]")?.addEventListener("click", () => {
    saveScenarioParameters(scenario);
  });

  panel.querySelector("[data-pool]")?.addEventListener("click", () => {
    scenario.teams = poolTeamsBySector(scenario.teams);
    if (scenarioIndex > 0 && state.scenarios[0]) {
      scenario.demandSourceId = state.scenarios[0].id;
    }
    render();
  });

  panel.querySelector("[data-delete-scenario]")?.addEventListener("click", () => {
    state.scenarios.splice(scenarioIndex, 1);
    rerunSimulations();
  });

  panel.querySelector("[data-apply]")?.addEventListener("click", () => {
    if (isLaunch) {
      startSimulation();
      return;
    }
    rerunSimulations();
  });
}

function buildDemandSvg(result) {
  const groupHeight = (group) => group.laneCount * DEMAND_LANE_HEIGHT + DEMAND_GROUP_GAP;
  const slotWidth = getSlotWidth();
  const width = LABEL_WIDTH + result.totalSlots * slotWidth + 20;
  const height =
    HEADER_HEIGHT +
    result.demandGroups.reduce((sum, group) => sum + groupHeight(group), 0) +
    20;
  const svg = createSvg(width, height);
  drawCalendarFrame(svg, result, height);

  let y = HEADER_HEIGHT;
  result.demandGroups.forEach((group) => {
    const labelY = y + Math.max(12, (group.laneCount * DEMAND_LANE_HEIGHT) / 2);
    svg.appendChild(makeText(12, labelY, group.name, COLORS.text, "12", "600"));
    svg.appendChild(makeText(12, labelY + 14, group.sector, COLORS.muted, "11", "500"));

    group.tasks.forEach((task) => {
      const x = LABEL_WIDTH + task.arrivalSlot * slotWidth;
      const blockY = y + task.lane * DEMAND_LANE_HEIGHT;
      const widthValue = Math.max(5, (task.endSlot - task.arrivalSlot) * slotWidth);
      const fill =
        task.expired ? COLORS.demandExpired : task.pickedUpSlot !== null ? COLORS.demandClaimed : COLORS.demandOpen;
      const rect = makeRect(x, blockY + 1, widthValue, DEMAND_LANE_HEIGHT - 3, fill, 6);
      rect.addEventListener("mousemove", (event) => showTaskTooltip(event, task, "demand"));
      rect.addEventListener("mouseleave", hideTooltip);
      svg.appendChild(rect);
    });

    y += groupHeight(group);
  });

  return svg;
}

function buildWorkerSvg(result, workerStates, key) {
  const slotWidth = getSlotWidth();
  const width = LABEL_WIDTH + result.totalSlots * slotWidth + 20;
  const height = HEADER_HEIGHT + workerStates.length * (WORKER_ROW_HEIGHT + WORKER_ROW_GAP) + 10;
  const svg = createSvg(width, height);
  drawCalendarFrame(svg, result, height);

  workerStates.forEach((workerState, index) => {
    const y = HEADER_HEIGHT + index * (WORKER_ROW_HEIGHT + WORKER_ROW_GAP);
    svg.appendChild(makeText(12, y + 15, workerState.worker.name, COLORS.text, "12", "600"));
    svg.appendChild(makeText(12, y + 28, workerState.worker.teamName, COLORS.muted, "11", "500"));
    svg.appendChild(makeLine(LABEL_WIDTH, y + WORKER_ROW_HEIGHT + 3, width, y + WORKER_ROW_HEIGHT + 3, "rgba(14,124,102,0.06)", 1));

    workerState.blocks.forEach((block) => {
      const x = LABEL_WIDTH + block.startSlot * slotWidth;
      const blockWidth = Math.max(4, (block.endSlot - block.startSlot) * slotWidth);
      const fill =
        block.type === "productive"
          ? COLORS.productive
          : block.type === "crossSkill"
            ? COLORS.crossSkill
            : block.type === "leave"
              ? COLORS.leave
              : COLORS.buffer;
      const rect = makeRect(x, y + 1, blockWidth, WORKER_ROW_HEIGHT - 5, fill, 7);
      if (block.overflow) {
        rect.setAttribute("stroke", COLORS.overflow);
        rect.setAttribute("stroke-width", "1.5");
      }
      rect.addEventListener("mousemove", (event) => showBlockTooltip(event, block));
      rect.addEventListener("mouseleave", hideTooltip);
      svg.appendChild(rect);
    });
  });

  svg.dataset.chartKey = key;
  return svg;
}

function drawCalendarFrame(svg, result, fullHeight) {
  const slotWidth = getSlotWidth();
  result.days.forEach((day) => {
    const x = LABEL_WIDTH + day.startSlot * slotWidth;
    const fullDayWidth = SLOTS_PER_DAY * slotWidth;
    const fullDay = makeRect(x, 0, fullDayWidth, fullHeight, day.isWeekend ? COLORS.weekend : COLORS.night);
    svg.appendChild(fullDay);
    if (!day.isWeekend) {
      const workX = x + day.workStartSlot * slotWidth;
      const workWidth = (day.workEndSlot - day.workStartSlot) * slotWidth;
      const workRect = makeRect(workX, 0, workWidth, fullHeight, COLORS.workday);
      workRect.setAttribute("opacity", "0.96");
      svg.appendChild(workRect);
    }
    svg.appendChild(makeLine(x, 0, x, fullHeight, COLORS.grid, 1));
    svg.appendChild(makeText(x + 8, 18, day.weekdayLabel, COLORS.muted, "10", "700"));
    svg.appendChild(makeText(x + 8, 33, day.label, COLORS.muted, "10", "500"));
    if (!day.isWeekend) {
      for (let slot = day.workStartSlot; slot <= day.workEndSlot; slot += 6) {
        const hourX = x + slot * slotWidth;
        const hour = slot / 2;
        svg.appendChild(makeText(hourX + 2, 48, `${hour}`, COLORS.muted, "9", "500"));
      }
    }
  });
  svg.appendChild(
    makeLine(
      LABEL_WIDTH + result.totalSlots * slotWidth,
      0,
      LABEL_WIDTH + result.totalSlots * slotWidth,
      fullHeight,
      COLORS.grid,
      1,
    ),
  );
}

function compareCard(label, left, right, preferLower) {
  const leftValue = Number.parseFloat(left);
  const rightValue = Number.parseFloat(right);
  const improved = preferLower ? rightValue <= leftValue : rightValue >= leftValue;
  return `
    <div class="compare-card">
      <label>${label}</label>
      <strong>${left} <span class="arrow">→</span> ${right}</strong>
      <div class="${improved ? "delta-up" : "delta-down"}">${improved ? "Improved in pooled case" : "Still under strain"}</div>
    </div>
  `;
}

function metricCard(label, value) {
  return `
    <div class="metric-card">
      <label>${label}</label>
      <strong>${value}</strong>
    </div>
  `;
}

function toggleNode(key) {
  state.expanded[key] = !state.expanded[key];
  render();
}

function showTaskTooltip(event, task, mode) {
  if (!state.tooltip) return;
  state.tooltip.classList.add("visible");
  state.tooltip.style.left = `${event.clientX + 14}px`;
  state.tooltip.style.top = `${event.clientY + 14}px`;
  state.tooltip.innerHTML = `
    <strong>${task.id} • ${task.sourceTeamName}</strong>
    <div>${mode === "demand" ? "Demand package" : "Task"}</div>
    <div>Requested effort: ${formatHours(task.baseWorkSlots)}</div>
    <div>Wait limit: ${formatHours(task.waitSlots)}</div>
    <div>Status: ${task.expired ? "Expired before pickup" : task.completed ? "Completed" : task.horizonOverflow ? "Picked up, not finished in horizon" : "Picked up"}</div>
    ${task.waitedSlots !== null ? `<small>Picked up after ${formatHours(task.waitedSlots)}.</small>` : ""}
  `;
}

function showBlockTooltip(event, block) {
  if (!state.tooltip) return;
  state.tooltip.classList.add("visible");
  state.tooltip.style.left = `${event.clientX + 14}px`;
  state.tooltip.style.top = `${event.clientY + 14}px`;
  const label =
    block.type === "productive"
      ? "Matched specialty work"
      : block.type === "crossSkill"
        ? "Cross-skill work"
        : block.type === "leave"
          ? "Day off"
          : "Onboarding / turnaround";
  state.tooltip.innerHTML = `
    <strong>${block.taskId ?? "Calendar block"}</strong>
    <div>${label}</div>
    <div>${block.startSlot !== undefined && block.endSlot !== undefined ? formatHours(block.endSlot - block.startSlot) : ""}</div>
    ${block.sourceTeamName ? `<small>Demand source: ${block.sourceTeamName}</small>` : ""}
  `;
}

function hideTooltip() {
  state.tooltip?.classList.remove("visible");
}

function startSimulation() {
  state.isStarted = true;
  rerunSimulations({ refreshSeed: true });
}

function rerunSimulations(options = {}) {
  if (options.refreshSeed) {
    state.seedBase += 101;
  }
  syncDerivedScenarios();
  const resultsByScenarioId = new Map();
  state.results = state.scenarios.map((scenario, index) => {
    const sharedDemand = scenario.demandSourceId ? resultsByScenarioId.get(scenario.demandSourceId)?.demandSnapshot : null;
    const result = runSimulation(scenario, state.seedBase + index * 17, { sharedDemand });
    resultsByScenarioId.set(scenario.id, result);
    return result;
  });
  state.expanded = Object.fromEntries(
    state.results.flatMap((result) => result.hierarchy.map((sector) => [[`${result.config.id}:sector:${sector.name}`, true]])),
  );
  render();
}

function addComparisonScenario() {
  const comparisonIndex = state.scenarios.findIndex((scenario, index) => index > 0 && isDerivedScenario(scenario));
  const comparisonScenario = createComparisonScenario(state.scenarios[0]);

  if (comparisonIndex >= 0) {
    comparisonScenario.id = state.scenarios[comparisonIndex].id;
    state.scenarios[comparisonIndex] = comparisonScenario;
  } else {
    state.scenarios.push(comparisonScenario);
  }
  rerunSimulations();
}

function exportResults() {
  const payload = state.results.map((result) => exportScenario(result));
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "capacity-simulation-results.json";
  link.click();
  URL.revokeObjectURL(url);
}

function createSvg(width, height) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  return svg;
}

function makeRect(x, y, width, height, fill, radius = 0) {
  const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  rect.setAttribute("x", String(x));
  rect.setAttribute("y", String(y));
  rect.setAttribute("width", String(width));
  rect.setAttribute("height", String(height));
  rect.setAttribute("fill", fill);
  if (radius) rect.setAttribute("rx", String(radius));
  return rect;
}

function makeText(x, y, value, fill, fontSize = "12", weight = "500") {
  const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
  text.setAttribute("x", String(x));
  text.setAttribute("y", String(y));
  text.setAttribute("fill", fill);
  text.setAttribute("font-size", fontSize);
  text.setAttribute("font-weight", weight);
  text.textContent = value;
  return text;
}

function makeLine(x1, y1, x2, y2, stroke, width) {
  const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
  line.setAttribute("x1", String(x1));
  line.setAttribute("y1", String(y1));
  line.setAttribute("x2", String(x2));
  line.setAttribute("y2", String(y2));
  line.setAttribute("stroke", stroke);
  line.setAttribute("stroke-width", String(width));
  return line;
}

bootstrap();
