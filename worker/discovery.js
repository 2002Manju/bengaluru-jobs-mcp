const AREA_ALIASES = new Map([
  ["hsr layout", "HSR Layout"], ["hsr", "HSR Layout"],
  ["bengaluru", "Bengaluru"], ["bangalore", "Bengaluru"],
  ["hubballi", "Hubballi"], ["hubli", "Hubballi"],
]);

const AREA_BOUNDS = {
  "HSR Layout": "12.895,77.624,12.931,77.666",
  Bengaluru: "12.80,77.45,13.16,77.79",
  Hubballi: "15.29,75.04,15.45,75.22",
};
const CITY_NAMES = {
  "HSR Layout": /\b(?:hsr\s+layout|hsr\s+sector|hsr\s+lay\s*out)\b/i,
  Bengaluru: /\b(?:bengaluru|bangalore)\b/i,
  Hubballi: /\b(?:hubballi|hubli)\b/i,
};
const TECH = /\b(?:software|information technology|computer science|technology|technologies|tech|fintech|analytics|digital|cloud|robotics|(?:generative |applied )?ai|saas|automation|cybersecurity|developer tools|internet|e-commerce|machine learning)\b/i;
const ATS = new Map([
  ["job-boards.greenhouse.io", "greenhouse"], ["boards.greenhouse.io", "greenhouse"],
  ["jobs.lever.co", "lever"], ["jobs.ashbyhq.com", "ashby"],
]);
const CACHE_MS = 5 * 60 * 1000;
const directoryCache = new Map();

export function selectedCareerAreas(input) {
  if (input == null || input === "" || /^both$/i.test(input)) return ["Bengaluru", "Hubballi"];
  if (typeof input !== "string") throw new Error("Choose HSR Layout, Bengaluru, Hubballi, or both cities.");
  const areas = input.split(/\s*,\s*/).map(area => AREA_ALIASES.get(area.trim().toLowerCase()));
  if (areas.some(area => !area)) throw new Error("Choose HSR Layout, Bengaluru, Hubballi, or both cities.");
  return [...new Set(areas)];
}

export function inArea(location, areas) {
  return typeof location === "string" && areas.some(area => CITY_NAMES[area]?.test(location));
}

export function publicWebsite(value) {
  if (typeof value !== "string" || value.length > 1000) return null;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port ||
        !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]{1,62}$/i.test(url.hostname) ||
        /(?:^|\.)(?:local|localhost|internal|test|example|invalid|onion|arpa)$/i.test(url.hostname)) return null;
    url.protocol = "https:";
    url.hash = "";
    url.search = "";
    return url;
  } catch { return null; }
}

function officeAddress(tags) {
  return [tags["addr:suburb"], tags["addr:neighbourhood"], tags["addr:quarter"], tags["addr:place"], tags["addr:city"], tags["addr:street"]]
    .filter(Boolean).join(", ");
}

function osmCompanies(payload, area) {
  if (!Array.isArray(payload?.elements)) throw new Error("The public office directory did not return a company list.");
  return payload.elements.flatMap(entry => {
    const tags = entry.tags ?? {};
    const address = officeAddress(tags);
    const activities = [tags.name, tags.description, tags.industry, tags.company, tags["office:it"],
      tags["brand:wikidata"]].filter(Boolean).join(" ");
    if (!tags.name || (area === "HSR Layout" && !inArea(address, [area])) ||
        (tags["addr:city"] && area !== "HSR Layout" && !inArea(tags["addr:city"], [area])) ||
        (tags.office !== "it" && !TECH.test(activities))) return [];
    return [{ name: tags.name, location: address || area, website: tags.website || tags["contact:website"] || null,
      source: "OpenStreetMap" }];
  });
}

function ycCompanies(payload, areas) {
  if (!Array.isArray(payload)) throw new Error("The startup directory did not return a company list.");
  return payload.flatMap(company => {
    if (company.status !== "Active" || !company.name || !inArea(company.all_locations, areas) ||
        !TECH.test([company.industry, company.subindustry, company.one_liner, ...(company.tags ?? [])].join(" "))) return [];
    return [{ name: company.name, location: company.all_locations, website: company.website, source: "YC Company Directory" }];
  });
}

export function deduplicateCompanies(rows) {
  const map = new Map();
  for (const row of rows) {
    const name = typeof row.name === "string" ? row.name.trim().slice(0, 120) : "";
    if (!name) continue;
    const website = publicWebsite(row.website);
    const board = careerBoard(website?.href);
    const hostname = board?.url ?? website?.hostname.replace(/^www\./i, "");
    const nameKey = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    const key = hostname || nameKey;
    if (!key) continue;
    const previous = map.get(key) ?? [...map.values()].find(company =>
      (!website || !company.website) && company.name.toLowerCase().replace(/[^a-z0-9]/g, "") === nameKey);
    if (previous) {
      previous.sources = [...new Set([...previous.sources, row.source])];
      if (!previous.website && website) previous.website = website.href;
      continue;
    }
    map.set(key, { name, website: website?.href ?? null, location: String(row.location ?? "").slice(0, 180), sources: [row.source] });
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, "en"));
}


export const STARTUP_MAP = "https://www.bangalorestartupmap.com/";

export function companiesFromStartupMap(markup, areas) {
  // Read the site’s public page data as JSON. Never execute downloaded scripts.
  const chunks = [...markup.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)];
  if (!chunks.length) throw new Error("The startup map did not expose public company records.");
  const data = chunks.map(chunk => JSON.parse(chunk[1])).join("\n");
  const stack = [];
  for (const line of data.split("\n")) {
    const record = line.match(/^[0-9a-f]+:(.+)$/i);
    if (!record) continue;
    try { stack.push(JSON.parse(record[1])); } catch { /* Non-JSON React Flight records. */ }
  }
  const rows = [];
  let foundDirectory = false;
  while (stack.length) {
    const value = stack.pop();
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value.startups)) {
      foundDirectory = true;
      for (const company of value.startups) {
        if (!company?.name || !company.area ||
            /^(?:vc|investor|angel|coworking|accelerator|incubator)\b/i.test(company.kind ?? "")) continue;
        const activities = [company.sector, company.tagline, ...(Array.isArray(company.tags) ? company.tags : [])].join(" ");
        if (!TECH.test(activities)) continue;
        const location = [company.hsr_location, company.area, "Bengaluru"].filter(Boolean).join(", ");
        if (!inArea(location, areas)) continue;
        rows.push({ name: company.name, location, website: company.website, source: "Bangalore Startup Map" });
      }
    }
    stack.push(...Object.values(value));
  }
  if (!foundDirectory) throw new Error("The startup map's company records have changed format.");
  return rows;
}

async function readDirectory(key, loader, ttl = CACHE_MS) {
  const hit = directoryCache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = loader();
  directoryCache.set(key, { value, until: Date.now() + ttl });
  try { return await value; }
  catch (error) {
    if (directoryCache.get(key)?.value === value) directoryCache.delete(key);
    throw error;
  }
}

export async function discoverCompanies(areas, requestJSON, requestText) {
  const queries = areas.map(area => ["OpenStreetMap · " + area, () => {
    const q = '[out:json][timeout:10];node["office"="it"](' + AREA_BOUNDS[area] + ');out tags;';
    return readDirectory("osm:" + area, async () => {
      const url = "https://overpass-api.de/api/interpreter?data=" + encodeURIComponent(q);
      return osmCompanies(await requestJSON(url, 9000000), area);
    });
  }]);
  const cityAreas = areas.filter(area => area !== "HSR Layout");
  if (cityAreas.length) queries.push(["YC Company Directory", async () => {
    const all = await readDirectory("yc:all", () =>
      requestJSON("https://yc-oss.github.io/api/companies/all.json", 16000000));
    return ycCompanies(all, cityAreas);
  }]);
  if (requestText && areas.some(area => area === "HSR Layout" || area === "Bengaluru")) {
    queries.unshift(["Bangalore Startup Map", async () => {
      const markup = await readDirectory("startup-map:public", () => requestText(STARTUP_MAP, 3500000), 7 * 24 * 60 * 60 * 1000);
      return companiesFromStartupMap(markup, areas);
    }, STARTUP_MAP]);
  }
  const traces = await Promise.allSettled(queries.map(([, fetchCompanies]) => fetchCompanies()));
  return {
    companies: deduplicateCompanies(traces.flatMap(result => result.status === "fulfilled" ? result.value : [])),
    discovery_sources: queries.map(([name, , url], index) => ({
      name, url, status: traces[index].status === "fulfilled" ? "read" : "unavailable",
    })),
  };
}

export function careerBoard(value) {
  const url = publicWebsite(value);
  if (!url) return null;
  const segments = url.pathname.split("/").filter(Boolean);
  const slug = segments[0];
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(slug ?? "")) return null;
  const provider = ATS.get(url.hostname);
  if (provider && !["embed", "jobs", "search", "apply", "careers"].includes(slug.toLowerCase())) {
    const host = provider === "greenhouse" ? "job-boards.greenhouse.io" : url.hostname;
    return { provider, slug, url: "https://" + host + "/" + slug };
  }
  if (/^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$/i.test(url.hostname)) {
    const site = /^[a-z]{2}-[a-z]{2}$/i.test(slug) ? segments[1] : slug;
    if (/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(site ?? "")) {
      return { provider: "workday", slug: site, host: url.hostname, url: url.origin + "/" + site };
    }
  }
  return null;
}

function pageLinks(markdown, base, onCareersPage = false) {
  const found = new Map();
  for (const match of markdown.matchAll(/!?\[([^\]\n]+)\]\((<?https?:\/\/[^\s)>]+>?)\)/gi)) {
    if (match[0].startsWith("!")) continue;
    const url = publicWebsite(match[2].replace(/^<|>$/g, ""));
    if (url) found.set(url.href, { url, label: match[1] });
  }
  const host = base.hostname.replace(/^www\./i, "");
  const owned = [...found.values()].filter(({ url, label }) => {
    const destination = url.hostname.replace(/^www\./i, "");
    return (destination === host || destination.endsWith("." + host)) &&
      /\b(?:careers?|jobs?|open (?:roles|positions)|work with us|join (?:our|the) team)\b/i.test(label + " " + url.pathname.replace(/[-_/]/g, " "));
  });
  const hiringLinks = [...found.values()].filter(({ url, label }) =>
    onCareersPage || /\b(?:careers?|jobs?|open (?:roles|positions)|work with us|join (?:our|the) team)\b/i.test(label) ||
    url.pathname.split("/").filter(Boolean).length === 1);
  const boards = hiringLinks.map(({ url }) => careerBoard(url.href)).filter(Boolean);
  return { owned, providers: [...new Map(boards.map(board => [board.url, board])).values()] };
}

export async function resolveCompanyCareers(company, readPublicPage) {
  const website = publicWebsite(company.website);
  if (!website) return { company, status: "website_missing", career_page: null, board: null };
  const direct = careerBoard(website.href);
  if (direct) return { company, status: "board_found", career_page: direct.url, board: direct };

  const home = pageLinks(await readPublicPage(website.href), website);
  // Follow the employer's own careers link before treating a board as its careers board.
  const official = home.owned.find(link => link.url.href !== website.href)?.url.href ?? null;
  if (official) {
    const linked = pageLinks(await readPublicPage(official), website, true);
    if (linked.providers.length === 1) return { company, status: "board_found", career_page: official, board: linked.providers[0] };
    if (linked.providers.length > 1) return { company, status: "board_ambiguous", career_page: official, board: null };
  }
  if (home.providers.length === 1) return { company, status: "board_found",
    career_page: official ?? home.providers[0].url, board: home.providers[0] };
  if (home.providers.length > 1) return { company, status: "board_ambiguous", career_page: official, board: null };
  return { company, status: official ? "board_unsupported" : "careers_not_found", career_page: official, board: null };
}
