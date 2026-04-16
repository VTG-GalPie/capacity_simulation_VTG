export const DEFAULT_TEAMS = [
  { name: "Aviation", size: 4, specialty: "Aviation", sector: "Travel", workloadFte: 3.4 },
  { name: "Rail", size: 3, specialty: "Rail", sector: "Travel", workloadFte: 2.7 },
  { name: "Leisure", size: 3, specialty: "Leisure", sector: "Travel", workloadFte: 2.1 },
  { name: "Travel Tech", size: 1, specialty: "Travel Tech", sector: "Travel", workloadFte: 1.8 },
  { name: "Road", size: 2, specialty: "Road", sector: "Trade", workloadFte: 2.3 },
  { name: "Shipping", size: 5, specialty: "Shipping", sector: "Trade", workloadFte: 4.2 },
  { name: "Postal", size: 1, specialty: "Postal", sector: "Trade", workloadFte: 1.6 },
  { name: "Logistics", size: 3, specialty: "Logistics", sector: "Trade", workloadFte: 3.0 },
  { name: "Cities", size: 5, specialty: "Cities", sector: "Cities", workloadFte: 4.0 },
  { name: "Real Estate", size: 5, specialty: "Real Estate", sector: "Cities", workloadFte: 4.3 },
  { name: "Construction", size: 4, specialty: "Construction", sector: "Cities", workloadFte: 3.5 },
];

export const DEFAULT_PARAMS = {
  workingDays: 60,
  variability: "High",
  crossSkillPenalty: 1.3,
  pickupWaitHours: 48,
  pickupWaitSpreadHours: 40,
  onboardingMinutes: 30,
  cooldownMinutes: 30,
  vacationDaysPer100: 5,
  demandBurstiness: 1.45,
  workdayStart: 9,
  workdayEnd: 18,
};

export const VARIABILITY_OPTIONS = ["Low", "Medium", "High"];

export const COLORS = {
  productive: "#8dcfb4",
  crossSkill: "#efb36f",
  buffer: "#c8d0cd",
  leave: "#d7dcda",
  demandOpen: "#8eb9d3",
  demandClaimed: "#97d5c0",
  demandExpired: "#d96d5c",
  overflow: "#d96d5c",
  night: "#f3f7f5",
  workday: "#ffffff",
  weekend: "#eaf2ee",
  grid: "rgba(14, 124, 102, 0.12)",
  text: "#163530",
  muted: "#6b7f79",
  accent: "#0e7c66",
};

const NAME_LIBRARY = {
  us: {
    first: ["Olivia", "Marcus", "Avery", "Jordan", "Maya", "Ethan", "Chloe", "Noah", "Leah", "Miles", "Sophie", "Julian"],
    last: ["Carter", "Brooks", "Hayes", "Parker", "Bennett", "Foster", "Reed", "Mitchell", "Morgan", "Powell", "Cooper", "Ward"],
  },
  europe: {
    first: ["Sofia", "Luca", "Anya", "Marta", "Jonas", "Elise", "Tomas", "Nora", "Milan", "Clara", "Iris", "Mateo"],
    last: ["Rossi", "Novak", "Muller", "Keller", "Popescu", "Lindberg", "Dimitrov", "Kovacs", "Silva", "Moreau", "Jansen", "Nowak"],
  },
  india: {
    first: ["Aarav", "Ananya", "Rohan", "Priya", "Vikram", "Isha", "Neha", "Arjun", "Kiran", "Meera", "Rahul", "Diya"],
    last: ["Sharma", "Patel", "Gupta", "Menon", "Reddy", "Iyer", "Kapoor", "Singh", "Nair", "Bose", "Desai", "Malhotra"],
  },
  middleEast: {
    first: ["Omar", "Layla", "Yousef", "Mariam", "Tariq", "Nadine", "Karim", "Noor", "Samir", "Rania", "Zayd", "Dalia"],
    last: ["Haddad", "Farah", "Nasser", "Khalil", "Abbasi", "Hamdan", "Rahman", "Safi", "Mansour", "Saleh", "Barakat", "Darwish"],
  },
  other: {
    first: ["Camila", "Wei", "Kwame", "Mei", "Thiago", "Amara", "Diego", "Sora", "Amina", "Luis", "Zuri", "Kenji"],
    last: ["Garcia", "Chen", "Okafor", "Tanaka", "Santos", "Mensah", "Kim", "Bekele", "Morales", "Ndlovu", "Nguyen", "Castillo"],
  },
};

const REGION_WEIGHTS = [
  { key: "us", weight: 0.2 },
  { key: "europe", weight: 0.2 },
  { key: "india", weight: 0.2 },
  { key: "middleEast", weight: 0.2 },
  { key: "other", weight: 0.2 },
];

function shuffle(items, rng = Math.random) {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(rng() * (index + 1));
    [copy[index], copy[swapIndex]] = [copy[swapIndex], copy[index]];
  }
  return copy;
}

function buildRegionAssignments(total, rng = Math.random) {
  const counts = REGION_WEIGHTS.map((region) => ({
    ...region,
    count: Math.floor(total * region.weight),
    remainder: total * region.weight - Math.floor(total * region.weight),
  }));
  let remaining = total - counts.reduce((sum, region) => sum + region.count, 0);

  shuffle(counts, rng)
    .sort((left, right) => right.remainder - left.remainder)
    .forEach((region) => {
      if (remaining <= 0) return;
      region.count += 1;
      remaining -= 1;
    });

  return shuffle(
    counts.flatMap((region) => Array.from({ length: region.count }, () => region.key)),
    rng,
  );
}

export function buildDefaultWorkerName(topic, index) {
  return `VTG ${index + 1} (${topic})`;
}

function sampleUniqueName(regionKey, usedNames, rng = Math.random) {
  const library = NAME_LIBRARY[regionKey] ?? NAME_LIBRARY.other;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const first = library.first[Math.floor(rng() * library.first.length)];
    const last = library.last[Math.floor(rng() * library.last.length)];
    const fullName = `${first} ${last}`;
    if (!usedNames.has(fullName)) {
      usedNames.add(fullName);
      return fullName;
    }
  }

  const fallback = `${library.first[0]} ${library.last[0]} ${usedNames.size + 1}`;
  usedNames.add(fallback);
  return fallback;
}

export function generateRandomNamesForTeams(teams, rng = Math.random) {
  const totalPeople = teams.reduce((sum, team) => sum + (Number(team.size) || 0), 0);
  const regionAssignments = buildRegionAssignments(totalPeople, rng);
  const usedNames = new Set();
  let regionIndex = 0;

  return teams.map((team) => ({
    ...team,
    memberNames: Array.from({ length: Number(team.size) || 0 }, () => {
      const region = regionAssignments[regionIndex] ?? "other";
      regionIndex += 1;
      return sampleUniqueName(region, usedNames, rng);
    }),
  }));
}

export function createScenarioConfig(name = "Current Structure") {
  return {
    id: crypto.randomUUID(),
    name,
    teams: structuredClone(DEFAULT_TEAMS),
    params: structuredClone(DEFAULT_PARAMS),
  };
}

export function cloneScenarioConfig(config, name = `${config.name} Copy`) {
  return {
    id: crypto.randomUUID(),
    name,
    teams: structuredClone(config.teams),
    params: structuredClone(config.params),
  };
}

export function createComparisonScenario(base) {
  const pooled = cloneScenarioConfig(base, "Pooled Structure");
  pooled.teams = poolTeamsBySector(base.teams);
  pooled.demandSourceId = base.id;
  return pooled;
}

export function poolTeamsBySector(teams) {
  const sectors = new Map();
  teams.forEach((team) => {
    const current = sectors.get(team.sector) ?? {
      name: `${team.sector} Pool`,
      size: 0,
      specialty: team.sector,
      sector: team.sector,
      workloadFte: 0,
      poolMembers: [],
    };
    current.size += Number(team.size) || 0;
    current.workloadFte += Number(team.workloadFte) || 0;
    current.poolMembers.push({
      name: team.name,
      specialty: team.specialty,
      size: Number(team.size) || 0,
      workloadFte: Number(team.workloadFte) || 0,
      memberNames: structuredClone(team.memberNames ?? []),
    });
    sectors.set(team.sector, current);
  });
  return [...sectors.values()];
}
