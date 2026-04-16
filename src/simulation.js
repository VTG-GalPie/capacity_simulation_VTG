import { buildDefaultWorkerName } from "./data.js";

const SLOT_MINUTES = 30;
const SLOTS_PER_DAY = (24 * 60) / SLOT_MINUTES;
const WARMUP_WORKING_DAYS = 1;

const VARIABILITY_PROFILES = {
  Low: { noise: 0.32, burstChance: 0.08, lullChance: 0.08, longTaskBias: 0.95 },
  Medium: { noise: 0.62, burstChance: 0.17, lullChance: 0.15, longTaskBias: 1.12 },
  High: { noise: 1.05, burstChance: 0.31, lullChance: 0.24, longTaskBias: 1.35 },
};

function mulberry32(seed) {
  return function rng() {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function sampleTriangular(rng, min, mode, max) {
  const safeMode = clamp(mode, min, max);
  const u = rng();
  const pivot = (safeMode - min) / (max - min || 1);
  if (u <= pivot) {
    return min + Math.sqrt(u * (max - min) * (safeMode - min));
  }
  return max - Math.sqrt((1 - u) * (max - min) * (max - safeMode));
}

function sampleNormalish(rng) {
  let sum = 0;
  for (let index = 0; index < 6; index += 1) {
    sum += rng();
  }
  return (sum - 3) / 3;
}

function hoursToSlots(hours) {
  return Math.max(1, Math.round((hours * 60) / SLOT_MINUTES));
}

function minutesToSlots(minutes) {
  return Math.max(0, Math.round(minutes / SLOT_MINUTES));
}

function getWeekday(absoluteDay) {
  return ((absoluteDay % 7) + 7) % 7;
}

function createDay(absoluteDay, isVisible, workingDayNumber, workStartSlot, workEndSlot) {
  const weekday = getWeekday(absoluteDay);
  const isWeekend = weekday === 5 || weekday === 6;
  return {
    absoluteDay,
    isVisible,
    isWeekend,
    workingDayNumber: !isWeekend && isVisible ? workingDayNumber : null,
    workStartSlot,
    workEndSlot,
    label: isWeekend ? (weekday === 5 ? "Sat" : "Sun") : isVisible ? `Day ${workingDayNumber}` : "Warm-up",
    weekdayLabel: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][weekday],
  };
}

function buildCalendar(params) {
  const workStartSlot = params.workdayStart * 2;
  const workEndSlot = params.workdayEnd * 2;
  const prefixDays = [];
  let hiddenWorkingDays = 0;
  let prefixAbsoluteDay = -1;

  while (hiddenWorkingDays < WARMUP_WORKING_DAYS) {
    const day = createDay(prefixAbsoluteDay, false, null, workStartSlot, workEndSlot);
    prefixDays.unshift(day);
    if (!day.isWeekend) {
      hiddenWorkingDays += 1;
    }
    prefixAbsoluteDay -= 1;
  }

  const visibleDays = [];
  let workingDayCount = 0;
  let absoluteDay = 0;
  while (workingDayCount < params.workingDays) {
    const day = createDay(absoluteDay, true, workingDayCount + 1, workStartSlot, workEndSlot);
    visibleDays.push(day);
    if (!day.isWeekend) {
      workingDayCount += 1;
    }
    absoluteDay += 1;
  }

  const days = [...prefixDays, ...visibleDays].map((day, index) => ({
    ...day,
    index,
    startSlot: index * SLOTS_PER_DAY,
  }));

  return {
    days,
    visibleDays: days.filter((day) => day.isVisible),
    totalSlots: days.length * SLOTS_PER_DAY,
    visibleStartSlot: prefixDays.length * SLOTS_PER_DAY,
    visibleSlots: visibleDays.length * SLOTS_PER_DAY,
    workSlotsPerDay: workEndSlot - workStartSlot,
    visibleWorkingDayIndexes: days.filter((day) => day.isVisible && !day.isWeekend).map((day) => day.index),
  };
}

function pickUniqueDays(rng, source, count) {
  const items = [...source];
  const result = [];
  while (items.length && result.length < count) {
    const index = Math.floor(rng() * items.length);
    result.push(items[index]);
    items.splice(index, 1);
  }
  return result.sort((left, right) => left - right);
}

function getVisibleOverlap(startSlot, endSlot, calendarInfo) {
  const visibleStart = calendarInfo.visibleStartSlot;
  const visibleEnd = calendarInfo.visibleStartSlot + calendarInfo.visibleSlots;
  return Math.max(0, Math.min(endSlot, visibleEnd) - Math.max(startSlot, visibleStart));
}

function expandPoolMembers(team) {
  const members = team.poolMembers ?? [];
  const targetSize = Math.max(0, Math.round(Number(team.size) || 0));
  const sourceTotal = members.reduce((sum, member) => sum + (Number(member.size) || 0), 0);

  if (!members.length) return [];
  if (!targetSize) {
    return members.map((member) => ({ ...member, assignedSize: 0 }));
  }
  if (!sourceTotal) {
    const evenSize = Math.floor(targetSize / members.length);
    let remainder = targetSize - evenSize * members.length;
    return members.map((member) => {
      const assignedSize = evenSize + (remainder > 0 ? 1 : 0);
      remainder = Math.max(0, remainder - 1);
      return { ...member, assignedSize };
    });
  }

  const scaledMembers = members.map((member) => {
    const exactSize = (targetSize * (Number(member.size) || 0)) / sourceTotal;
    const assignedSize = Math.floor(exactSize);
    return {
      ...member,
      assignedSize,
      remainder: exactSize - assignedSize,
    };
  });

  let remaining = targetSize - scaledMembers.reduce((sum, member) => sum + member.assignedSize, 0);
  scaledMembers
    .sort((left, right) => right.remainder - left.remainder)
    .forEach((member) => {
      if (remaining <= 0) return;
      member.assignedSize += 1;
      remaining -= 1;
    });

  return scaledMembers;
}

function createWorkerStates(teams, calendarInfo, params, rng) {
  const workingDayIndexes = calendarInfo.visibleWorkingDayIndexes;
  const timeOffCount = Math.min(
    workingDayIndexes.length,
    Math.round((params.workingDays * params.vacationDaysPer100) / 100),
  );
  const workSlotsPerDay = calendarInfo.workSlotsPerDay;
  const workerStates = [];

  teams.forEach((team) => {
    const workerBlueprints = team.poolMembers?.length
      ? expandPoolMembers(team).flatMap((member) =>
          Array.from({ length: member.assignedSize }, (_, index) => ({
            id: `${team.name}:${member.name}-${index + 1}`,
            name: member.memberNames?.[index] ?? buildDefaultWorkerName(member.specialty, index),
            specialty: member.specialty,
            originTeamName: member.name,
          })),
        )
      : Array.from({ length: Number(team.size) || 0 }, (_, index) => ({
          id: `${team.name}-${index + 1}`,
          name: team.memberNames?.[index] ?? buildDefaultWorkerName(team.specialty, index),
          specialty: team.specialty,
          originTeamName: team.name,
        }));

    workerBlueprints.forEach((workerBlueprint) => {
      const leaveDays = new Set(pickUniqueDays(rng, workingDayIndexes, timeOffCount));
      const blocks = [];
      leaveDays.forEach((dayIndex) => {
        const day = calendarInfo.days[dayIndex];
        blocks.push({
          startSlot: day.startSlot + day.workStartSlot,
          endSlot: day.startSlot + day.workEndSlot,
          type: "leave",
        });
      });

      workerStates.push({
        worker: {
          id: workerBlueprint.id,
          name: workerBlueprint.name,
          teamName: team.name,
          specialty: workerBlueprint.specialty,
          sector: team.sector,
          originTeamName: workerBlueprint.originTeamName,
        },
        leaveDays,
        blocks,
        nextAvailableSlot: 0,
        availableSlots: params.workingDays * workSlotsPerDay - leaveDays.size * workSlotsPerDay,
        metrics: {
          productive: 0,
          crossSkill: 0,
          buffer: 0,
          leave: leaveDays.size * workSlotsPerDay,
        },
      });
    });
  });

  return workerStates;
}

function isWorkerWorkSlot(slot, workerState, calendarInfo) {
  if (slot < 0 || slot >= calendarInfo.totalSlots) return false;
  const dayIndex = Math.floor(slot / SLOTS_PER_DAY);
  const day = calendarInfo.days[dayIndex];
  if (!day || day.isWeekend || workerState.leaveDays.has(dayIndex)) return false;
  const slotInDay = slot % SLOTS_PER_DAY;
  return slotInDay >= day.workStartSlot && slotInDay < day.workEndSlot;
}

function nextWorkingSlot(slot, workerState, calendarInfo) {
  let cursor = slot;
  while (cursor < calendarInfo.totalSlots && !isWorkerWorkSlot(cursor, workerState, calendarInfo)) {
    cursor += 1;
  }
  return cursor;
}

function addWorkerBlock(workerState, startSlot, endSlot, type, task, calendarInfo) {
  if (startSlot >= endSlot) return;
  workerState.blocks.push({
    startSlot,
    endSlot,
    type,
    taskId: task?.id,
    specialty: task?.specialty,
    sourceTeamName: task?.sourceTeamName,
    overflow: task?.expired || task?.horizonOverflow || false,
  });

  const visibleSlots = getVisibleOverlap(startSlot, endSlot, calendarInfo);
  if (!visibleSlots) return;

  if (type === "productive") workerState.metrics.productive += visibleSlots;
  if (type === "crossSkill") workerState.metrics.crossSkill += visibleSlots;
  if (type === "buffer") workerState.metrics.buffer += visibleSlots;
}

function placeDuration(workerState, startSlot, durationSlots, type, task, calendarInfo) {
  let remaining = durationSlots;
  let cursor = nextWorkingSlot(startSlot, workerState, calendarInfo);
  const blocks = [];

  while (remaining > 0 && cursor < calendarInfo.totalSlots) {
    const runStart = cursor;
    let runEnd = cursor;

    while (remaining > 0 && runEnd < calendarInfo.totalSlots && isWorkerWorkSlot(runEnd, workerState, calendarInfo)) {
      runEnd += 1;
      remaining -= 1;
    }

    addWorkerBlock(workerState, runStart, runEnd, type, task, calendarInfo);
    blocks.push({ startSlot: runStart, endSlot: runEnd, type });
    cursor = nextWorkingSlot(runEnd, workerState, calendarInfo);
  }

  return {
    blocks,
    nextSlot: cursor,
    unplacedSlots: remaining,
    lastEndSlot: blocks.at(-1)?.endSlot ?? startSlot,
  };
}

function sampleTaskWorkSlots(profile, rng, workSlotsPerDay) {
  const quickMax = Math.max(8, Math.round(workSlotsPerDay * 0.45));
  const standardMin = Math.max(10, Math.round(workSlotsPerDay * 0.65));
  const standardMode = Math.max(standardMin, Math.round(workSlotsPerDay * 0.95));
  const standardMax = Math.max(standardMode + 2, Math.round(workSlotsPerDay * 1.25));
  const longOptions = [
    Math.round(workSlotsPerDay * 1.5),
    Math.round(workSlotsPerDay * 2.2),
    Math.round(workSlotsPerDay * 3.1),
    Math.round(workSlotsPerDay * 4.1),
  ];
  const longCount = clamp(Math.round(2 + profile.longTaskBias * 1.4), 2, longOptions.length);
  const roll = rng();

  if (roll < 0.38) {
    return Math.max(1, Math.round(sampleTriangular(rng, 2, 5, quickMax)));
  }

  if (roll < 0.77) {
    return Math.max(1, Math.round(sampleTriangular(rng, standardMin, standardMode, standardMax)));
  }

  return longOptions[Math.floor(rng() * longCount)];
}

function estimateAverageTaskWorkSlots(profile, workSlotsPerDay) {
  const quickMax = Math.max(8, Math.round(workSlotsPerDay * 0.45));
  const standardMin = Math.max(10, Math.round(workSlotsPerDay * 0.65));
  const standardMode = Math.max(standardMin, Math.round(workSlotsPerDay * 0.95));
  const standardMax = Math.max(standardMode + 2, Math.round(workSlotsPerDay * 1.25));
  const longOptions = [
    Math.round(workSlotsPerDay * 1.5),
    Math.round(workSlotsPerDay * 2.2),
    Math.round(workSlotsPerDay * 3.1),
    Math.round(workSlotsPerDay * 4.1),
  ];
  const longCount = clamp(Math.round(2 + profile.longTaskBias * 1.4), 2, longOptions.length);
  const quickAverage = (2 + 5 + quickMax) / 3;
  const standardAverage = (standardMin + standardMode + standardMax) / 3;
  const longAverage =
    longOptions.slice(0, longCount).reduce((sum, value) => sum + value, 0) / longOptions.slice(0, longCount).length;
  return 0.38 * quickAverage + 0.39 * standardAverage + 0.23 * longAverage;
}

function sampleArrivalSlot(day, rng) {
  const workSpan = day.workEndSlot - day.workStartSlot;
  const morning = sampleTriangular(rng, 0, 2, Math.max(1, workSpan - 1));
  const midday = sampleTriangular(rng, 0, 5, Math.max(1, workSpan - 1));
  const afternoon = sampleTriangular(rng, 0, 10, Math.max(1, workSpan - 1));
  const offset = rng() < 0.54 ? morning : rng() < 0.82 ? midday : afternoon;
  return day.startSlot + day.workStartSlot + Math.floor(offset);
}

function chunkWorkingDaysIntoWeeks(workingDays) {
  const weeks = [];
  for (let index = 0; index < workingDays.length; index += 5) {
    weeks.push(workingDays.slice(index, index + 5));
  }
  return weeks;
}

function buildWeeklyDemandWeights(weeks, profile, burstiness, workloadFte, rng) {
  const weights = [];
  let momentum = 1;
  let burstTail = 0;
  const sparseTopicFactor = clamp(1.55 - workloadFte / 2.4, 0.45, 1.85);
  const zeroWeekChance = clamp(profile.lullChance * burstiness * 1.45 * sparseTopicFactor, 0.03, 0.58);

  weeks.forEach(() => {
    const noise = sampleNormalish(rng) * profile.noise * burstiness;
    momentum = clamp(0.46 * momentum + 0.54 * (1 + noise), 0.04, 5.4);

    if (burstTail === 0 && rng() < profile.burstChance * burstiness * 0.9) {
      burstTail = 1 + Math.floor(rng() * 2);
    }

    let burst = 1;
    if (burstTail > 0) {
      burst = 1.6 + rng() * (2.4 * burstiness);
      burstTail -= 1;
    }

    const zeroWeek = rng() < zeroWeekChance;
    const lull = zeroWeek ? 0 : rng() < profile.lullChance * 0.7 ? 0.2 + rng() * 0.28 : 1;
    weights.push(Math.max(0, momentum * burst * lull));
  });

  if (!weights.some((value) => value > 0)) {
    weights[Math.floor(rng() * weights.length)] = 1;
  }

  const total = weights.reduce((sum, value) => sum + value, 0) || 1;
  return weights.map((value) => value / total);
}

function buildInWeekDemandWeights(days, profile, burstiness, workloadFte, rng) {
  const sparseTopicFactor = clamp(1.45 - workloadFte / 2.6, 0.5, 1.7);
  const zeroDayChance = clamp(profile.lullChance * 0.95 * burstiness * sparseTopicFactor, 0.04, 0.52);
  const weights = days.map(() => {
    if (rng() < zeroDayChance) return 0;
    const noise = 1 + sampleNormalish(rng) * profile.noise * 0.6 * burstiness;
    return Math.max(0, noise);
  });

  if (!weights.some((value) => value > 0) && weights.length) {
    weights[Math.floor(rng() * weights.length)] = 1;
  }

  const total = weights.reduce((sum, value) => sum + value, 0) || 1;
  return weights.map((value) => value / total);
}

function buildTaskAffinityMap(teams) {
  const bySourceTeam = new Map();
  const bySpecialty = new Map();
  const bySector = new Map();

  teams.forEach((team) => {
    if (team.poolMembers?.length) {
      team.poolMembers.forEach((member) => {
        const mapping = { name: team.name, sector: team.sector };
        bySourceTeam.set(member.name, mapping);
        bySpecialty.set(member.specialty, mapping);
      });
      bySector.set(team.sector, { name: team.name, sector: team.sector });
      return;
    }

    const mapping = { name: team.name, sector: team.sector };
    bySourceTeam.set(team.name, mapping);
    bySpecialty.set(team.specialty, mapping);
    bySector.set(team.sector, mapping);
  });

  return { bySourceTeam, bySpecialty, bySector };
}

function resolveReportingTeam(task, affinityMap) {
  return (
    affinityMap.bySourceTeam.get(task.sourceTeamName) ??
    affinityMap.bySpecialty.get(task.specialty) ??
    affinityMap.bySector.get(task.sector) ?? { name: task.sourceTeamName, sector: task.sector }
  );
}

function resetTaskState(taskTemplate, affinityMap) {
  const reportingTeam = resolveReportingTeam(taskTemplate, affinityMap);
  return {
    ...structuredClone(taskTemplate),
    reportingTeamName: reportingTeam.name,
    reportingSector: reportingTeam.sector,
    pickedUpSlot: null,
    assignedWorkerId: null,
    assignedWorkerName: null,
    assignedTeamName: null,
    effectiveWorkSlots: null,
    completed: false,
    expired: false,
    horizonOverflow: false,
    completedSlot: null,
    expiredSlot: null,
    demandEndSlot: null,
    workBlocks: [],
    bufferBlocks: [],
    waitedSlots: null,
    isCrossSkill: false,
  };
}

function calculateDemandCapacityFactor(params, workSlotsPerDay, profile) {
  const averageTaskSlots = estimateAverageTaskWorkSlots(profile, workSlotsPerDay);
  const handlingSlots = minutesToSlots(params.onboardingMinutes) + minutesToSlots(params.cooldownMinutes);
  const leaveFactor = clamp(1 - params.vacationDaysPer100 / 100, 0.65, 1);
  const handlingFactor = averageTaskSlots / (averageTaskSlots + handlingSlots);
  return clamp(leaveFactor * handlingFactor, 0.58, 0.96);
}

function createTasks(teams, calendarInfo, params, rng) {
  const tasks = [];
  const workingDays = calendarInfo.days.filter((day) => !day.isWeekend);
  const workSlotsPerDay = calendarInfo.workSlotsPerDay;
  const profile = VARIABILITY_PROFILES[params.variability] ?? VARIABILITY_PROFILES.Medium;
  const demandCapacityFactor = calculateDemandCapacityFactor(params, workSlotsPerDay, profile);
  let taskCounter = 1;

  teams.forEach((team) => {
    const weeks = chunkWorkingDaysIntoWeeks(workingDays);
    const weeklyWeights = buildWeeklyDemandWeights(weeks, profile, params.demandBurstiness, team.workloadFte, rng);
    const targetSlots = team.workloadFte * workingDays.length * workSlotsPerDay * demandCapacityFactor;

    weeks.forEach((week, weekIndex) => {
      if (!week.length) return;

      const inWeekWeights = buildInWeekDemandWeights(week, profile, params.demandBurstiness, team.workloadFte, rng);
      const weekTarget = targetSlots * weeklyWeights[weekIndex];

      week.forEach((day, dayIndex) => {
        const dayTarget = weekTarget * inWeekWeights[dayIndex];
        if (!dayTarget) return;

        const softTarget = dayTarget * (0.6 + rng() * 1.05);
        let generated = 0;

        while (generated < softTarget) {
          const baseWorkSlots = sampleTaskWorkSlots(profile, rng, workSlotsPerDay);
          const waitHours = sampleTriangular(
            rng,
            Math.max(4, params.pickupWaitHours - params.pickupWaitSpreadHours),
            params.pickupWaitHours,
            params.pickupWaitHours + params.pickupWaitSpreadHours,
          );
          const arrivalSlot = sampleArrivalSlot(day, rng);
          const waitSlots = hoursToSlots(waitHours);

          tasks.push({
            id: `T${String(taskCounter).padStart(4, "0")}`,
            specialty: team.specialty,
            sector: team.sector,
            sourceTeamName: team.name,
            reportingTeamName: team.name,
            reportingSector: team.sector,
            arrivalSlot,
            arrivalDayIndex: day.index,
            arrivalWorkingDay: day.workingDayNumber,
            baseWorkSlots,
            waitSlots,
            deadlineSlot: arrivalSlot + waitSlots,
            pickedUpSlot: null,
            assignedWorkerId: null,
            assignedWorkerName: null,
            assignedTeamName: null,
            effectiveWorkSlots: null,
            completed: false,
            expired: false,
            horizonOverflow: false,
            completedSlot: null,
            expiredSlot: null,
            demandEndSlot: null,
            workBlocks: [],
            bufferBlocks: [],
            waitedSlots: null,
            isCrossSkill: false,
          });

          generated += baseWorkSlots;
          taskCounter += 1;
        }
      });
    });
  });

  return tasks.sort((left, right) => left.arrivalSlot - right.arrivalSlot || left.baseWorkSlots - right.baseWorkSlots);
}

function chooseWorkerForTask(task, workerStates, calendarInfo) {
  const candidates = workerStates
    .filter((workerState) => workerState.worker.teamName === task.reportingTeamName)
    .map((workerState) => ({
      workerState,
      startSlot: nextWorkingSlot(Math.max(task.arrivalSlot, workerState.nextAvailableSlot), workerState, calendarInfo),
    }))
    .filter((candidate) => Number.isFinite(candidate.startSlot));

  if (!candidates.length) return null;

  candidates.sort((left, right) => left.startSlot - right.startSlot);
  const exact = candidates.filter((candidate) => candidate.workerState.worker.specialty === task.specialty);
  const bestExact = exact[0] ?? null;
  const bestAny = candidates[0] ?? null;

  if (!bestExact) return bestAny;
  if (!bestAny) return bestExact;

  const exactLate = bestExact.startSlot > task.deadlineSlot;
  const anyOnTime = bestAny.startSlot <= task.deadlineSlot;
  if (exactLate && anyOnTime) return bestAny;
  if (bestAny.startSlot + hoursToSlots(6) < bestExact.startSlot) return bestAny;
  return bestExact;
}

function assignTasks(tasks, workerStates, calendarInfo, params) {
  const onboardingSlots = minutesToSlots(params.onboardingMinutes);
  const cooldownSlots = minutesToSlots(params.cooldownMinutes);

  tasks.forEach((task) => {
    const candidate = chooseWorkerForTask(task, workerStates, calendarInfo);
    const horizonLimit = calendarInfo.totalSlots - 1;

    if (!candidate || candidate.startSlot > task.deadlineSlot || candidate.startSlot > horizonLimit) {
      task.expired = true;
      task.expiredSlot = Math.min(task.deadlineSlot, horizonLimit);
      task.demandEndSlot = task.expiredSlot;
      return;
    }

    const workerState = candidate.workerState;
    task.pickedUpSlot = candidate.startSlot;
    task.waitedSlots = candidate.startSlot - task.arrivalSlot;
    task.assignedWorkerId = workerState.worker.id;
    task.assignedWorkerName = workerState.worker.name;
    task.assignedTeamName = workerState.worker.teamName;
    task.isCrossSkill = workerState.worker.specialty !== task.specialty;
    task.effectiveWorkSlots = Math.max(
      1,
      Math.ceil(task.baseWorkSlots * (task.isCrossSkill ? params.crossSkillPenalty : 1)),
    );

    let cursor = candidate.startSlot;
    const onboarding = placeDuration(workerState, cursor, onboardingSlots, "buffer", task, calendarInfo);
    cursor = onboarding.nextSlot;
    const work = placeDuration(
      workerState,
      cursor,
      task.effectiveWorkSlots,
      task.isCrossSkill ? "crossSkill" : "productive",
      task,
      calendarInfo,
    );
    cursor = work.nextSlot;
    const cooldown = placeDuration(workerState, cursor, cooldownSlots, "buffer", task, calendarInfo);

    task.bufferBlocks = [...onboarding.blocks, ...cooldown.blocks];
    task.workBlocks = work.blocks;
    task.completed = work.unplacedSlots === 0 && cooldown.unplacedSlots === 0;
    task.horizonOverflow = !task.completed;
    task.completedSlot = task.completed ? cooldown.lastEndSlot : null;
    task.demandEndSlot = task.pickedUpSlot;
    if (task.horizonOverflow) {
      workerState.blocks.forEach((block) => {
        if (block.taskId === task.id) {
          block.overflow = true;
        }
      });
    }
    workerState.nextAvailableSlot = cooldown.lastEndSlot;
  });
}

function clipBlockToVisible(block, calendarInfo) {
  const visibleStart = calendarInfo.visibleStartSlot;
  const visibleEnd = calendarInfo.visibleStartSlot + calendarInfo.visibleSlots;
  const startSlot = Math.max(block.startSlot, visibleStart);
  const endSlot = Math.min(block.endSlot, visibleEnd);
  if (startSlot >= endSlot) return null;
  return {
    ...block,
    startSlot: startSlot - visibleStart,
    endSlot: endSlot - visibleStart,
  };
}

function projectTaskToVisible(task, calendarInfo) {
  const visibleStart = calendarInfo.visibleStartSlot;
  const visibleEnd = calendarInfo.visibleStartSlot + calendarInfo.visibleSlots;
  const relevantBlocks = [...task.workBlocks, ...task.bufferBlocks].some(
    (block) => block.endSlot > visibleStart && block.startSlot < visibleEnd,
  );
  const demandEndFull = task.demandEndSlot ?? task.expiredSlot ?? task.deadlineSlot;
  const visibleDemandStart = Math.max(task.arrivalSlot, visibleStart);
  const visibleDemandEnd = Math.min(demandEndFull, visibleEnd);
  const keep =
    relevantBlocks ||
    visibleDemandEnd > visibleDemandStart ||
    (task.completedSlot !== null && task.completedSlot > visibleStart) ||
    (task.expiredSlot !== null && task.expiredSlot > visibleStart);

  if (!keep) return null;

  return {
    ...task,
    arrivalSlot: clamp(task.arrivalSlot - visibleStart, 0, calendarInfo.visibleSlots),
    deadlineSlot: clamp(task.deadlineSlot - visibleStart, 0, calendarInfo.visibleSlots),
    pickedUpSlot: task.pickedUpSlot === null ? null : clamp(task.pickedUpSlot - visibleStart, 0, calendarInfo.visibleSlots),
    completedSlot:
      task.completedSlot === null ? null : clamp(task.completedSlot - visibleStart, 0, calendarInfo.visibleSlots),
    expiredSlot: task.expiredSlot === null ? null : clamp(task.expiredSlot - visibleStart, 0, calendarInfo.visibleSlots),
    demandEndSlot: demandEndFull === null ? null : clamp(demandEndFull - visibleStart, 0, calendarInfo.visibleSlots),
    workBlocks: task.workBlocks.map((block) => clipBlockToVisible(block, calendarInfo)).filter(Boolean),
    bufferBlocks: task.bufferBlocks.map((block) => clipBlockToVisible(block, calendarInfo)).filter(Boolean),
    visibleInDemand: visibleDemandEnd > visibleDemandStart,
  };
}

function projectWorkerStateToVisible(workerState, calendarInfo) {
  return {
    ...workerState,
    blocks: workerState.blocks.map((block) => clipBlockToVisible(block, calendarInfo)).filter(Boolean),
  };
}

function buildHierarchy(config, workerStates, tasks) {
  const sectors = new Map();
  config.teams.forEach((team) => {
    const sector = sectors.get(team.sector) ?? {
      name: team.sector,
      teams: [],
    };
    sector.teams.push({
      name: team.name,
      specialty: team.specialty,
      workloadFte: team.workloadFte,
      size: team.size,
      assignments: workerStates.filter((workerState) => workerState.worker.teamName === team.name),
      tasks: tasks.filter((task) => task.reportingTeamName === team.name),
    });
    sectors.set(team.sector, sector);
  });
  return [...sectors.values()];
}

function buildDemandGroups(tasks, teams) {
  return teams
    .map((team) => {
      const teamTasks = tasks.filter((task) => task.reportingTeamName === team.name && task.visibleInDemand);
      const laneEnds = [];
      const laneTasks = teamTasks.map((task) => {
        const endSlot = task.demandEndSlot ?? task.expiredSlot ?? task.deadlineSlot;
        let lane = laneEnds.findIndex((value) => value <= task.arrivalSlot);
        if (lane === -1) {
          lane = laneEnds.length;
          laneEnds.push(endSlot);
        } else {
          laneEnds[lane] = endSlot;
        }
        return { ...task, lane, endSlot };
      });

      return {
        name: team.name,
        sector: team.sector,
        laneCount: Math.max(1, laneEnds.length || (teamTasks.length ? 1 : 0)),
        tasks: laneTasks,
      };
    })
    .filter((group) => group.tasks.length);
}

function getTaskVisibleWorkSlots(task) {
  return task.workBlocks.reduce((sum, block) => sum + (block.endSlot - block.startSlot), 0);
}

function getTaskBillableSlots(task) {
  if (!task.effectiveWorkSlots) return 0;
  const visibleWorkSlots = getTaskVisibleWorkSlots(task);
  return visibleWorkSlots * (task.baseWorkSlots / task.effectiveWorkSlots);
}

function buildFinalMetrics(tasks, workerStates) {
  const capacity = workerStates.reduce(
    (totals, workerState) => {
      totals.available += workerState.availableSlots;
      totals.productive += workerState.metrics.productive;
      totals.crossSkill += workerState.metrics.crossSkill;
      totals.buffer += workerState.metrics.buffer;
      return totals;
    },
    { available: 0, productive: 0, crossSkill: 0, buffer: 0 },
  );

  const billable = tasks.reduce((sum, task) => sum + getTaskBillableSlots(task), 0);
  const completed = tasks.filter((task) => task.completed).length;
  const expired = tasks.filter((task) => task.expired || task.horizonOverflow).length;

  return {
    utilization: capacity.available ? (capacity.productive + capacity.crossSkill) / capacity.available : 0,
    billability: capacity.available ? billable / capacity.available : 0,
    idleRate: capacity.available
      ? (capacity.available - capacity.productive - capacity.crossSkill - capacity.buffer) / capacity.available
      : 0,
    completed,
    overflow: expired,
    expired,
    totalDemand: tasks.length,
    crossSkillShare:
      capacity.productive + capacity.crossSkill
        ? capacity.crossSkill / (capacity.productive + capacity.crossSkill)
        : 0,
  };
}

export function runSimulation(config, seed = 7, options = {}) {
  const rng = mulberry32(seed);
  const calendarInfo = buildCalendar(config.params);
  const workerStates = createWorkerStates(config.teams, calendarInfo, config.params, rng);
  const affinityMap = buildTaskAffinityMap(config.teams);
  const taskTemplates = options.sharedDemand?.tasks
    ? structuredClone(options.sharedDemand.tasks)
    : createTasks(config.teams, calendarInfo, config.params, rng);
  const tasks = taskTemplates.map((taskTemplate) => resetTaskState(taskTemplate, affinityMap));

  assignTasks(tasks, workerStates, calendarInfo, config.params);

  const visibleWorkerStates = workerStates.map((workerState) => projectWorkerStateToVisible(workerState, calendarInfo));
  const visibleTasks = tasks.map((task) => projectTaskToVisible(task, calendarInfo)).filter(Boolean);
  const demandGroups = buildDemandGroups(visibleTasks, config.teams);

  return {
    config,
    days: calendarInfo.visibleDays.map((day, index) => ({
      ...day,
      index,
      startSlot: index * SLOTS_PER_DAY,
    })),
    totalSlots: calendarInfo.visibleSlots,
    workSlotsPerDay: calendarInfo.workSlotsPerDay,
    workerStates: visibleWorkerStates,
    tasks: visibleTasks,
    demandGroups,
    hierarchy: buildHierarchy(config, visibleWorkerStates, visibleTasks),
    finalMetrics: buildFinalMetrics(visibleTasks, visibleWorkerStates),
    demandSnapshot: {
      tasks: structuredClone(taskTemplates),
    },
  };
}

function aggregateCapacity(workerStates) {
  const totals = workerStates.reduce(
    (accumulator, workerState) => {
      accumulator.available += workerState.availableSlots;
      accumulator.productive += workerState.metrics.productive;
      accumulator.crossSkill += workerState.metrics.crossSkill;
      accumulator.buffer += workerState.metrics.buffer;
      return accumulator;
    },
    { available: 0, productive: 0, crossSkill: 0, buffer: 0 },
  );

  return {
    workerCount: workerStates.length,
    available: totals.available,
    used: totals.productive + totals.crossSkill,
    buffer: totals.buffer,
    utilization: totals.available ? (totals.productive + totals.crossSkill) / totals.available : 0,
    idleRate: totals.available ? (totals.available - totals.productive - totals.crossSkill - totals.buffer) / totals.available : 0,
    crossSkillShare: totals.productive + totals.crossSkill ? totals.crossSkill / (totals.productive + totals.crossSkill) : 0,
  };
}

function aggregateFlow(tasks, availableSlots = 0) {
  const billableSlots = tasks.reduce((sum, task) => sum + getTaskBillableSlots(task), 0);
  const expired = tasks.filter((task) => task.expired || task.horizonOverflow).length;
  return {
    billability: availableSlots ? billableSlots / availableSlots : 0,
    completed: tasks.filter((task) => task.completed).length,
    overflow: expired,
    expired,
  };
}

export function getSectorMetrics(simulation, sectorName) {
  const capacity = aggregateCapacity(
    simulation.workerStates.filter((workerState) => workerState.worker.sector === sectorName),
  );
  const flow = aggregateFlow(simulation.tasks.filter((task) => task.sector === sectorName), capacity.available);
  return { ...capacity, ...flow };
}

export function getTeamMetrics(simulation, teamName) {
  const capacity = aggregateCapacity(
    simulation.workerStates.filter((workerState) => workerState.worker.teamName === teamName),
  );
  const flow = aggregateFlow(simulation.tasks.filter((task) => task.reportingTeamName === teamName), capacity.available);
  return { ...capacity, ...flow };
}

export function getWorkerMetrics(simulation, workerState) {
  const productive = workerState.metrics.productive;
  const crossSkill = workerState.metrics.crossSkill;
  const buffer = workerState.metrics.buffer;
  const available = workerState.availableSlots;
  const billableSlots = simulation.tasks
    .filter((task) => task.assignedWorkerId === workerState.worker.id)
    .reduce((sum, task) => sum + getTaskBillableSlots(task), 0);
  return {
    utilization: available ? (productive + crossSkill) / available : 0,
    billability: available ? billableSlots / available : 0,
    idleRate: available ? (available - productive - crossSkill - buffer) / available : 0,
    crossSkillShare: productive + crossSkill ? crossSkill / (productive + crossSkill) : 0,
  };
}

export function exportScenario(simulation) {
  return {
    config: simulation.config,
    finalMetrics: simulation.finalMetrics,
    tasks: simulation.tasks,
  };
}
