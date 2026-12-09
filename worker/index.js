const VERSION = "2026-07-28";
const SERVER = { name: "bengaluru-jobs", version: "1.2.1" };
const RESUME_SEARCH = {
  name: "find_jobs_for_resume",
  description: "Default tool for résumé-based job search. When the user uploads or selects a résumé and asks for jobs, read it in ChatGPT, extract up to three relevant job titles and evidenced skills and experience, then call this tool. Searches ten India job boards. Prioritizes LinkedIn listings and hiring posts, Naukri, Wellfound, and Foundit. Filters by stated experience and skips duplicate listings. Send only the extracted job criteria. Use the selected résumé if several were uploaded.",
  inputSchema: {
    type: "object", additionalProperties: false, required: ["titles"],
    properties: {
      titles: { type: "array", minItems: 1, maxItems: 3, items: { type: "string", maxLength: 70 },
        description: "Likely job titles from the selected résumé. Keep skills separate." },
      skills: { type: "array", maxItems: 20, items: { type: "string", maxLength: 45 },
        description: "Relevant skills explicitly shown in the résumé. Omit personal details." },
      years_experience: { type: "number", minimum: 0, maximum: 65,
        description: "Relevant years supported by the résumé. Omit if unclear." },
      location: { type: "string", maxLength: 45, default: "Bengaluru" },
      limit: { type: "integer", minimum: 1, maximum: 20, default: 10 },
    },
  },
  annotations: { readOnlyHint: true, openWorldHint: true },
};
const LINKEDIN_SEARCH = {
  name: "search_live_linkedin_jobs",
  description: "Search public LinkedIn listings reported as posted in the last 24 hours. Default: Full Stack Developer in Bengaluru.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      keyword: { type: "string", maxLength: 120, default: "Full Stack Developer" },
      location: { type: "string", maxLength: 80, default: "Bengaluru" },
      limit: { type: "integer", minimum: 1, maximum: 20, default: 10 },
    },
  },
  annotations: { readOnlyHint: true, openWorldHint: true },
};

const NAUKRI_SEARCH = {
  ...LINKEDIN_SEARCH,
  name: "search_live_naukri_jobs",
  description: "Search publicly indexed Naukri job listings. Default: Full Stack Developer in Bengaluru within the last 4 days.",
  inputSchema: {
    ...LINKEDIN_SEARCH.inputSchema,
    properties: {
      ...LINKEDIN_SEARCH.inputSchema.properties,
      days: { type: "integer", minimum: 1, maximum: 7, default: 4 },
    },
  },
};
const BOARDS = new Map([
  [LINKEDIN_SEARCH.name, { site: "linkedin.com/jobs/view/", domain: "linkedin.com", days: 1 }],
  [NAUKRI_SEARCH.name, { site: "naukri.com", domain: "naukri.com", days: 4 }],
]);

const RESUME_BOARDS = [
  { name: "LinkedIn", domain: "linkedin.com", site: "in.linkedin.com", path: /^\/jobs\/view\/[^/]+\/?$/ },
  { name: "Naukri", domain: "naukri.com", path: /^\/job-listings-[^/]+-\d+\/?$/ },
  { name: "Indeed India", domain: "indeed.com", site: "in.indeed.com", path: /^\/viewjob\/?$/ },
  { name: "Foundit", domain: "foundit.in", path: /^\/job\/[^/]+-\d+\/?$/ },
  { name: "Wellfound", domain: "wellfound.com", path: /^\/jobs\/\d+(?:-[^/]+)?\/?$/ },
  { name: "Cutshort", domain: "cutshort.io", path: /^\/job\/[^/]+(?:\/[^/]+)*\/?$/ },
  { name: "Instahyre", domain: "instahyre.com", path: /^\/job-\d+(?:-[^/]+)?\/?$/ },
  { name: "Shine", domain: "shine.com", path: /^\/jobs\/[^/]+\/[^/]+\/\d+\/?$/ },
  { name: "Hirist", domain: "hirist.com", alias: "hirist.tech", path: /^\/j\/[^/]+-\d+(?:\.html)?\/?$/ },
  { name: "Internshala", domain: "internshala.com", path: /^\/(?:job|fresher-job)\/detail\/[^/]+\/?$/ },
];

const PORTAL_PRIORITY = new Map([
  ["LinkedIn", 0], ["Naukri", 1], ["Wellfound", 2], ["Foundit", 3],
]);
const LINKEDIN_POSTS = {
  name: "LinkedIn", domain: "linkedin.com", site: "linkedin.com", type: "hiring_post",
  path: /^\/(?:posts\/[^/]+(?:-activity-|_activity-)\d+(?:-[^/]*)?|feed\/update\/urn:li:activity:\d+)\/?$/,
};

function terms(text) {
  return (text.toLowerCase().replace(/\bfullstack\b/g, "full stack")
    .replace(/\bbangalore\b/g, "bengaluru").match(/[\p{L}\p{N}]+/gu) ?? []);
}

function includesTerms(value, required) {
  const found = new Set(terms(value));
  return required.every(word => found.has(word));
}

function clean(value) {
  return typeof value === "string" ? value
    .replace(/<\/?(?:strong|b|em|mark)>/gi, "")
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp);/g, entity =>
      ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&nbsp;": " " })[entity])
    .replace(/\s+/g, " ").trim() : "";
}

function listing(value, domain) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password ||
        !(url.hostname === domain || url.hostname.endsWith("." + domain))) return null;
    const path = domain === "linkedin.com"
      ? /^\/jobs\/view\/(?:[^/]+-)?(\d+)\/?$/
      : /^\/job-listings-[^/]+-(\d+)\/?$/;
    const id = url.pathname.match(path)?.[1];
    if (!id) return null;
    const href = domain === "linkedin.com"
      ? `https://www.linkedin.com/jobs/view/${id}/` : `https://www.naukri.com${url.pathname}`;
    return { id, href };
  } catch {
    return null;
  }
}

const JOB_WINDOW_SECONDS = 4 * 86400;
const CLOSED_JOB = /\b(?:no longer accepting applications|not accepting applications|(?:applications?|application period) (?:are |is |have )?closed|(?:job(?: posting)?|listing|position|vacancy|opening) (?:is |has been |was )?(?:closed|expired|removed|unavailable|not found|filled)|this (?:job|listing) no longer exists|unable to load the page|job id provided may not be valid)\b/i;

function postingSchema(row) {
  const queue = [row?.schemas, row?.schema, row?.structured_data];
  for (let remaining = 200; queue.length && remaining-- > 0;) {
    const value = queue.shift();
    if (Array.isArray(value)) { queue.push(...value.slice(0, 100)); continue; }
    if (!value || typeof value !== "object") continue;
    if ([value["@type"]].flat().some(type => /(?:^|\/)JobPosting$/.test(type))) return value;
    queue.push(...Object.values(value).filter(item => item && typeof item === "object"));
  }
  return null;
}

function sourceSnippets(row) {
  return [clean(row?.description), ...(Array.isArray(row?.extra_snippets) ? row.extra_snippets.map(clean) : [])];
}

function jobUnavailable(schema, snippets, now) {
  if (snippets.some(snippet => CLOSED_JOB.test(snippet))) return true;
  const expiry = clean(schema?.validThrough);
  const until = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(expiry) ? expiry + "T23:59:59+05:30" : expiry);
  return Number.isFinite(until) && until <= now * 1000;
}

function applicationEvidence(schema, snippets, post) {
  if (!post && (schema?.directApply === true || Number.isFinite(Date.parse(clean(schema?.validThrough))))) return true;
  const pattern = post
    ? /\b(?:apply|send (?:your |a )?(?:resume|résumé|cv)|share (?:your |a )?(?:resume|résumé|cv)|dm (?:me|us))\b/i
    : /\b(?:apply now|quick apply|easy apply|apply here|apply by\s+\d|apply on (?:company website|employer site)|apply for (?:this role|this job|this position))\b/i;
  return snippets.some(snippet => pattern.test(snippet));
}

function indexFetchTime(row, now) {
  if (Number.isInteger(row?.fetched_content_timestamp) && row.fetched_content_timestamp > 0 &&
      row.fetched_content_timestamp <= now) return row.fetched_content_timestamp;
  const lastFetched = clean(row?.page_fetched);
  const parsed = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(lastFetched) ? lastFetched + "T00:00:00Z" : lastFetched) / 1000;
  return Number.isFinite(parsed) && parsed > 0 && parsed <= now ? Math.floor(parsed) : null;
}

const AGE = "(\\d+\\s+(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?)\\s+ago|just now)";
const UNIT = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000 };

function postingAge(snippets, fetched, now) {
  const ages = new Map();
  const crawlTime = Number.isInteger(fetched) && fetched > 0 && fetched <= now ? fetched : null;
  for (const snippet of snippets) {
    const card = new RegExp(`\\b${AGE}\\b[\\s.…·|]*(?=(?:be among the first|over\\s+\\d+|\\d+\\+?\\s+applicants?\\b|apply\\s+now\\b))`, "gi");
    const label = new RegExp("\\b(?:posted|published)\\s*:?\\s*" + AGE + "\\b", "gi");
    const matches = [...snippet.matchAll(card)];
    if (/\bposted\s*:?\s*today\b/i.test(snippet)) {
      const observed = crawlTime ?? now;
      const sinceMidnightIST = (observed + 19800) % 86400;
      ages.set("today", { seconds: sinceMidnightIST, scale: 1 });
    }
    for (const match of [...matches, ...snippet.matchAll(label)]) {
      const age = match[1].toLowerCase();
      const [amount, unit] = age.split(" ");
      const scale = age === "just now" ? 60 : UNIT[unit.replace(/s$/, "")];
      ages.set(age, { seconds: age === "just now" ? 0 : Number(amount) * scale, scale });
    }
  }
  if (ages.size !== 1 || crawlTime === null) return { age: null, seconds: null };
  const [[age, { seconds, scale }]] = ages;
  const cacheSeconds = now - crawlTime + scale - 1;
  return { age, seconds: seconds + cacheSeconds };
}

function filterResults(results, keyword, location, limit, now, board, days) {
  const roles = terms(keyword);
  const cities = terms(location);
  const jobs = new Map();
  for (const row of results) {
    const link = listing(row?.url, board.domain);
    if (!link) continue;
    const snippets = sourceSnippets(row);
    const schema = postingSchema(row);
    if (jobUnavailable(schema, [clean(row.title), ...snippets], now) ||
        !applicationEvidence(schema, snippets, false)) continue;
    let title, company, city;
    if (board.domain === "linkedin.com") {
      const heading = clean(row.title).split(" | LinkedIn")[0];
      const at = heading.lastIndexOf(" at ");
      const employer = at < 0 ? "" : heading.slice(at + 4);
      title = at < 0 ? heading : heading.slice(0, at);
      [company, city] = employer.split(/\s+[—–-]\s+/, 2);
    } else {
      const heading = clean(row.title).replace(/(?:\s*[|–—-]\s*)?Naukri(?:\.com)?$/i, "");
      const [role, ...metadata] = heading.split(/\s+[–—-]\s+/);
      const at = role.lastIndexOf(" at ");
      title = at < 0 ? role : role.slice(0, at);
      company = at < 0 ? null : role.slice(at + 4);
      const cityIndex = metadata.findIndex(value => includesTerms(value, cities));
      city = metadata[cityIndex];
      if (!company && cityIndex >= 0 && cityIndex + 1 < metadata.length) {
        company = metadata[cityIndex + 1];
      }
    }
    if (!includesTerms(title, roles)) continue;
    const placeEvidence = board.domain === "naukri.com"
      ? snippets.join(" ") + " " + link.href : snippets.join(" ");
    if (!includesTerms(city || placeEvidence, cities)) continue;
    const { age, seconds } = listingDate(snippets, row, now, schema?.datePosted);
    if (seconds === null || seconds >= Math.min(days * 86400, JOB_WINDOW_SECONDS)) continue;
    const previous = jobs.get(link.id);
    if (previous && (previous.estimated_age_seconds !== null || seconds === null)) continue;
    jobs.set(link.id, {
      title, company: company || null, location: city || null,
      listing_url: link.href,
      posting_age: age, estimated_age_seconds: seconds,
      description_excerpt: snippets[0].slice(0, 450) || null,
    });
  }
  const values = [...jobs.values()];
  const recent = values.filter(job => job.estimated_age_seconds !== null && job.estimated_age_seconds < days * 86400)
    .sort((left, right) => left.estimated_age_seconds - right.estimated_age_seconds);
  const unknown = values.filter(job => job.estimated_age_seconds === null);
  return {
    source: "brave_public_index", job_board: board.domain, window_hours: days * 24, matching_count: recent.length,
    jobs: recent.slice(0, limit), date_unverified_count: unknown.length, date_unverified: unknown.slice(0, limit),
    note: "Ages come from indexed job listing text. Check the listing page for current age and availability.",
  };
}

async function search(env, args, board) {
  const keyword = clean(args.keyword ?? "Full Stack Developer");
  const location = clean(args.location ?? "Bengaluru");
  const limit = args.limit ?? 10;
  const days = board.domain === "naukri.com" ? args.days ?? board.days : board.days;
  if (!Number.isInteger(days) || days < 1 || days > 7) throw new Error("Enter 1 to 7 days.");
  const role = queryText(keyword);
  const city = queryCity(location);
  if (!terms(role).length || !terms(location).length || keyword.length > 120 || location.length > 80 ||
      !Number.isInteger(limit) || limit < 1 || limit > 20) {
    throw new Error("Enter a job title, a location, and a limit from 1 to 20.");
  }
  const rows = await fetchListings(env, `site:${board.site} ${role} ${city}`, days === 1 ? "pd" : "pw");
  return filterResults(rows, keyword, location, limit, Math.floor(Date.now() / 1000), board, days);
}

function queryText(value) {
  return value.replace(/[^\p{L}\p{N}+# ]/gu, " ");
}

function queryCity(value) {
  return /^(bengaluru|bangalore)$/i.test(value) ? "(Bengaluru OR Bangalore)" : queryText(value);
}

async function fetchListings(env, query, freshness) {
  const key = env.BRAVE_SEARCH_API_KEY?.trim();
  if (!key) {
    throw new Error("The owner needs to add BRAVE_SEARCH_API_KEY as a production Site secret and redeploy.");
  }
  if (!/^[A-Za-z0-9_.-]+$/.test(key)) {
    throw new Error("BRAVE_SEARCH_API_KEY must contain only the raw API key from the Brave dashboard. Remove quotes, labels, or line breaks.");
  }
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.search = new URLSearchParams({
    q: query, country: "IN", search_lang: "en",
    count: "20", result_filter: "web", spellcheck: "false",
    extra_snippets: "true", include_fetch_metadata: "true",
  });
  if (freshness) url.searchParams.set("freshness", freshness);
  let response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    response = await fetch(url.toString(), {
      headers: { "X-Subscription-Token": key, Accept: "application/json" },
      redirect: "manual", signal: controller.signal,
    });
  } catch (error) {
    console.warn("Brave Search outbound request failed", {
      type: error?.name, timedOut: controller.signal.aborted,
    });
    throw new Error(controller.signal.aborted
      ? "Brave Search did not respond within 12 seconds."
      : "The hosted MCP could not establish a connection to Brave Search.");
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error("Brave rejected the key. Check that the key belongs to an active Search API plan.");
  }
  if (response.status === 429) throw new Error("Brave Search hit a rate or plan limit.");
  if (!response.ok) throw new Error(`Brave Search returned HTTP ${response.status}.`);
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("Brave returned an invalid search response.");
  }
  const rows = data?.web?.results ?? [];
  if (!Array.isArray(rows)) throw new Error("Brave returned an invalid results list.");
  return rows;
}

function listInput(values, count, length) {
  if (!Array.isArray(values) || values.length > count ||
      values.some(value => typeof value !== "string" || value.length > length)) {
    throw new Error("Use short extracted job titles and skills.");
  }
  return [...new Set(values.map(clean).filter(value => terms(value).length))];
}

function roleTerms(value) {
  const source = value.toLowerCase()
    .replace(/\bhrbp\b/g, "human resources business partner")
    .replace(/\bh\.?\s*r\.?(?=\s|$|[-–—:/])/g, "human resources")
    .replace(/\bhuman resource\b/g, "human resources")
    .replace(/\bpeople operations\b/g, "human resources operations")
    .replace(/\b(?:human resources )?(?:talent acquisition|recruitment) (?:specialist|executive|associate|consultant)\b/g, "recruiter")
    .replace(/\b(?:human resources|talent acquisition) recruiter\b/g, "recruiter")
    .replace(/\bit recruiter\b/g, "technical recruiter")
    .replace(/\bhuman resources (?:operations|ops) (?:specialist|executive|associate|coordinator)\b/g, "human resources operations specialist");
  return terms(source).map(word => ["dev", "developer", "engineer"].includes(word) ? "developer" : word);
}

function matchesRole(title, role) {
  const available = new Set(roleTerms(title));
  return roleTerms(role).every(word => available.has(word));
}

function resumeListing(row, boards, role, location, now) {
  let url;
  try {
    url = new URL(row?.url);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const board = boards.find(item =>
    [item.domain, item.alias].filter(Boolean).some(domain =>
      url.hostname === domain || url.hostname.endsWith("." + domain)) &&
    item.path.test(url.pathname));
  if (!board) return null;
  // Restrict Indeed URLs to the India search site and an actual job key.
  const indeedKey = url.searchParams.get("jk");
  if (board.domain === "indeed.com" && (url.hostname !== "in.indeed.com" || !/^[a-z0-9]+$/i.test(indeedKey ?? ""))) {
    return null;
  }
  const schema = postingSchema(row);
  const snippets = sourceSnippets(row);
  const excerpt = snippets[0];
  const fullHeading = clean(row.title);
  const post = board.type === "hiring_post";
  if (jobUnavailable(schema, [fullHeading, ...snippets], now)) return null;
  const evidence = snippets.join(" ");
  const heading = fullHeading.split(/\s+\|\s+|\s+[–—]\s+|\s+-\s+(?!\d)/)[0];
  const at = heading.lastIndexOf(" at ");
  const title = post ? role : clean(schema?.title) || (at >= 0 ? heading.slice(0, at) : heading);
  const roleEvidence = post ? fullHeading + " " + evidence : title;
  if (!matchesRole(roleEvidence, role)) return null;
  if (post && !/\b(?:hiring (?:a|an|for|now)|we(?:'re| are) hiring|open positions?|job opening|apply now|looking to hire|join our team)\b|#hiring/i.test(roleEvidence)) return null;
  const addresses = [].concat(schema?.jobLocation ?? []).map(item => clean(item?.address?.addressLocality)).filter(Boolean);
  if (!includesTerms(addresses.length ? addresses.join(" ") :
      [clean(row.title), url.pathname, ...snippets].join(" "), terms(location))) return null;
  const confirmedCompany = clean(schema?.hiringOrganization?.name);
  const company = confirmedCompany || (!post && at >= 0 ? heading.slice(at + 4).split(/\s+in\s+|\s*•\s*/i)[0] : null);
  const siteResult = !post && ["linkedin.com", "naukri.com"].includes(board.domain)
    ? filterResults([row], role, location, 1, now, board, 7) : null;
  const boardJob = siteResult?.jobs[0] ?? siteResult?.date_unverified[0];
  const publication = post && Array.isArray(row.schemas)
    ? row.schemas.find(value => ["SocialMediaPosting", "DiscussionForumPosting"].includes(value?.["@type"])) : null;
  const timing = listingDate(snippets, row, now, publication?.datePublished ?? schema?.datePosted);
  const experience = requiredExperience(schema, board, url, fullHeading, snippets);
  const recruiter = evidence.match(/\b(?:recruiter|hiring contact|hr)\s*(?:email\s*)?[:–—-]\s*([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\b/i);
  const referencedJob = post
    ? evidence.match(/\b(?:https:\/\/)?(?:[a-z]+\.)?linkedin\.com\/jobs\/view\/(?:[^/\s]+-)?(\d+)(?:[/?#\s]|$)/i)?.[1] : null;
  const link = boardJob?.listing_url || (board.domain === "indeed.com"
    ? `https://in.indeed.com/viewjob?jk=${indeedKey}` : `${url.origin}${url.pathname}`);
  return {
    job_title: title, company: company || boardJob?.company || null,
    location: addresses.join(", ") || boardJob?.location || location,
    job_board: board.name, source_type: post ? "hiring_post" : "job_listing", apply_link: link,
    description: excerpt.slice(0, 700) || null,
    required_experience: experience.label, minimum_years: experience.minimum, maximum_years: experience.maximum,
    search_location: terms(location).join(" "), referenced_job_id: referencedJob ?? null,
    recruiter_email: recruiter?.[1] ?? null, posting_age: timing.age, age_seconds: timing.seconds,
    has_application_evidence: applicationEvidence(schema, snippets, post),
    evidence: [title, ...snippets].join(" "),
  };
}

function requiredExperience(schema, board, url, heading, snippets) {
  const record = schema?.experienceRequirements;
  if (record && Number.isFinite(record.monthsOfExperience) && record.monthsOfExperience >= 0) {
    const months = record.monthsOfExperience;
    return { label: months + " months minimum", minimum: months / 12, maximum: null };
  }
  const number = "(\\d{1,2}(?:\\.\\d+)?)";
  const range = number + "(?:\\s*(?:[-–—]|to)\\s*" + number + ")?\\s*(\\+)?";
  const years = "(?:years?|yrs?)";
  const expressions = [
    new RegExp("\\b(?:experience(?: required)?|exp)\\s*[:–—-]\\s*(?:(?:at least|minimum(?: of)?)\\s+)?" +
      range + "\\s*" + years + "\\b", "i"),
    new RegExp("\\b" + range + "\\s*" + years +
      "\\s+(?:of\\s+)?(?:(?:professional|relevant|work|hands-on|practical)\\s+)?" +
      "(?:experience|exp)\\b", "i"),
  ];
  for (const evidence of [clean(record), heading, ...snippets]) {
    if (!evidence) continue;
    const max = evidence.match(new RegExp("\\b(?:up to|maximum(?: of)?)\\s+" + number + "\\s*" + years +
      "\\s+(?:of\\s+)?(?:experience|exp)\\b", "i"));
    if (max) return { label: max[0], minimum: 0, maximum: Number(max[1]) };
    for (const expression of expressions) {
      const match = evidence.match(expression);
      if (!match) continue;
      const minimum = Number(match[1]);
      const maximum = match[2] && !match[3] ? Number(match[2]) : null;
      if (maximum !== null && maximum < minimum) continue;
      return { label: match[0], minimum, maximum };
    }
  }
  if (board.domain === "naukri.com") {
    const match = url.pathname.match(/-(\d+)(?:-to-(\d+))?-years?-\d+\/?$/);
    if (match && (!match[2] || Number(match[2]) >= Number(match[1]))) {
      return { label: match[2] ? match[1] + "–" + match[2] + " years" : match[1] + " years minimum",
        minimum: Number(match[1]), maximum: match[2] ? Number(match[2]) : null };
    }
  }
  if (/\bfreshers? only\b/i.test(heading + " " + snippets.join(" "))) {
    return { label: "Freshers only", minimum: 0, maximum: 0 };
  }
  return { label: null, minimum: null, maximum: null };
}

function listingDate(snippets, row, now, structuredDate) {
  const relative = postingAge(snippets, indexFetchTime(row, now), now);
  const date = clean(structuredDate);
  const evidence = snippets.join(" ");
  const datedSnippet = evidence.match(/\b(?:posted|published)\s*:?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}\s+[A-Z]{3,9}\s+\d{4}|[A-Z]{3,9}\s+\d{1,2},?\s+\d{4})\b/i)?.[1];
  const label = date || datedSnippet || "";
  const dateWithZone = /^\d{4}-\d{2}-\d{2}$/.test(label) ? label + "T00:00:00+05:30"
    : /(?:Z|[+-]\d{2}:?\d{2})$/i.test(label) ? label
    : datedSnippet ? datedSnippet + " 00:00:00 GMT+0530" : "";
  const seconds = now - Math.floor(Date.parse(dateWithZone) / 1000);
  if (Number.isFinite(seconds) && seconds >= 0) {
    // A stale indexed excerpt with a conflicting posting age is not a recent match.
    if (relative.seconds !== null && relative.seconds >= JOB_WINDOW_SECONDS && seconds < JOB_WINDOW_SECONDS) {
      return relative;
    }
    return { age: label, seconds };
  }
  return relative;
}

function companyKey(value) {
  return [...new Set(terms(value ?? "").filter(word =>
    !["ltd", "llp", "limited", "inc", "pvt", "private", "india", "corporation", "corp", "plc", "the"].includes(word)))]
    .sort().join(" ");
}

function titleKey(value) {
  const simplified = value.split(/\s+with\s+\d|\s+job in\s+/i)[0];
  return [...new Set(roleTerms(simplified)
    .filter(word => !["job", "hiring", "software"].includes(word)))]
    .sort().join(" ");
}

function publicPath(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port ? url.pathname : "";
  } catch {
    return "";
  }
}

function listingKey(value) {
  const url = new URL(value);
  const activity = url.pathname.match(/(?:activity-|urn:li:activity:)(\d+)/);
  if (url.hostname.endsWith("linkedin.com") && activity) return "linkedin-activity:" + activity[1];
  const directJob = url.pathname.match(/^\/jobs\/view\/(?:[^/]+-)?(\d+)\/?$/);
  if (url.hostname.endsWith("linkedin.com") && directJob) return "linkedin-job:" + directJob[1];
  const platform = url.hostname.replace(/^www\./, "");
  if (["foundit.in", "naukri.com", "wellfound.com", "shine.com", "instahyre.com"].includes(platform)) {
    const id = url.pathname.match(/(?:^\/jobs\/|^\/job-)(\d+)(?:[-/]|$)|(?:[-/])(\d+)\/?$/);
    if (id) return platform + ":" + (id[1] ?? id[2]);
  }
  return url.hostname.replace(/^www\./, "") + url.pathname.replace(/\/$/, "") + url.search;
}

function compareListings(left, right) {
  const priority = value => PORTAL_PRIORITY.get(value.job_board) ?? PORTAL_PRIORITY.size;
  const dateTier = job => job.age_seconds === null ? 2 : job.age_seconds < 86400 ? 0 : 1;
  return dateTier(left) - dateTier(right) ||
    priority(left) - priority(right) ||
    Number(left.source_type === "hiring_post") - Number(right.source_type === "hiring_post") ||
    right.fit_score - left.fit_score ||
    (left.age_seconds ?? Infinity) - (right.age_seconds ?? Infinity);
}

function rankJobs(rows, skills, years, limit, unavailable) {
  const jobs = [];
  const filtered = new Set();
  const undated = new Set();
  const stale = new Set();
  const noApply = new Set();
  for (const { evidence, ...job } of rows) {
    const key = job.referenced_job_id ? "linkedin-job:" + job.referenced_job_id : listingKey(job.apply_link);
    if (unavailable.has(key) || unavailable.has(listingKey(job.apply_link))) continue;
    if (job.age_seconds === null) { undated.add(key); continue; }
    if (job.age_seconds >= JOB_WINDOW_SECONDS) { stale.add(key); continue; }
    if (!job.has_application_evidence) { noApply.add(key); continue; }
    const hasExperience = job.minimum_years !== null || job.maximum_years !== null;
    if (years !== undefined && hasExperience &&
        ((job.minimum_years !== null && years < job.minimum_years) ||
         (job.maximum_years !== null && years > job.maximum_years))) {
      filtered.add(key);
      continue;
    }
    const experience = years === undefined ? "not_compared" : hasExperience ? "matches_years" : "unverified";
    const matching = skills.filter(skill => {
      const token = skill.replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&");
      return new RegExp("(?:^|[^\\w.+#])" + token + "(?=$|[^\\w+#]|\\.(?:\\s|$))", "i").test(evidence);
    });
    const company = companyKey(job.company);
    const signature = company ? [titleKey(job.job_title), company, job.search_location].join("|") : null;
    jobs.push({ ...job, key, signature, matching_skills: matching, experience_match: experience,
      fit_score: matching.length * 3 });
  }
  jobs.sort((left, right) => (left.experience_match === "unverified") -
    (right.experience_match === "unverified") || compareListings(left, right));
  const urls = new Set();
  const signatures = new Set();
  const all = [];
  for (const { key, signature, search_location, referenced_job_id, ...job } of jobs) {
    if (urls.has(key) || (signature && signatures.has(signature))) {
      urls.add(key);
      if (signature) signatures.add(signature);
      continue;
    }
    urls.add(key);
    if (signature) signatures.add(signature);
    all.push(job);
  }
  const recommended = all.filter(job => job.experience_match !== "unverified").sort(compareListings);
  const unknownExperience = all.filter(job => job.experience_match === "unverified").sort(compareListings);
  const recent = recommended.filter(job => job.age_seconds !== null);
  return {
    jobs: recent.slice(0, limit), matching_count: recent.length,
    within_24_hours: recent.filter(job => job.age_seconds < 86400).length,
    date_unverified: [], date_unverified_count: undated.size,
    stale_listing_count: stale.size, closed_listing_count: unavailable.size,
    application_unverified_count: noApply.size,
    recommended: recommended.slice(0, limit), recommended_count: recommended.length,
    experience_unverified: unknownExperience.slice(0, limit), experience_unverified_count: unknownExperience.length,
    experience_mismatch_count: filtered.size,
  };
}

async function verifyPublicListing(job, now) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const response = await fetch(job.apply_link, { redirect: "manual", signal: controller.signal, headers: { Accept: "text/html" } });
    if ([404, 410].includes(response.status)) return { closed: true };
    if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) return {};
    const reader = response.body?.getReader();
    if (!reader) return {};
    const decoder = new TextDecoder();
    let html = "", bytes = 0;
    try {
      while (bytes < 1500000) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        html += decoder.decode(value, { stream: true });
      }
    } finally { await reader.cancel().catch(() => {}); }
    const schemas = [];
    for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      try { schemas.push(JSON.parse(match[1])); } catch {}
    }
    const schema = postingSchema({ schemas });
    if (!schema || !matchesRole(clean(schema.title), job.job_title)) return {};
    const places = [].concat(schema.jobLocation ?? []).map(item => clean(item?.address?.addressLocality)).filter(Boolean);
    if (!places.length || !includesTerms(places.join(" "), terms(job.search_location))) return {};
    const employer = clean(schema.hiringOrganization?.name);
    if (job.company && employer && companyKey(job.company) !== companyKey(employer)) return {};
    const description = clean(String(schema.description ?? "").replace(/<[^>]*>/g, " "));
    if (jobUnavailable(schema, [description], now)) return { closed: true };
    const timing = listingDate([], {}, now, schema.datePosted);
    if (timing.seconds === null) return {};
    if (timing.seconds >= JOB_WINDOW_SECONDS) return { stale: true };
    if (!applicationEvidence(schema, [description], false)) return {};
    return { job: { ...job, company: employer || job.company, location: places.join(", "),
      posting_age: timing.age, age_seconds: Math.max(timing.seconds, job.age_seconds ?? 0),
      has_application_evidence: true, date_source: "live_jobposting",
      description: description.slice(0, 700) || job.description,
      evidence: job.evidence + " " + description } };
  } catch { return {}; }
  finally { clearTimeout(timer); }
}

async function searchResume(env, args) {
  const titles = listInput(args.titles, 3, 70);
  const skills = listInput(args.skills ?? [], 20, 45);
  const location = clean(args.location ?? "Bengaluru");
  const years = args.years_experience;
  const limit = args.limit ?? 10;
  if (!titles.length || !terms(location).length || location.length > 45 ||
      (years !== undefined && (!Number.isFinite(years) || years < 0 || years > 65)) ||
      !Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error("Check the extracted search criteria.");

  const jobs = [];
  const errors = [];
  const searched = new Set();
  const unavailable = new Set();
  const now = Math.floor(Date.now() / 1000);
  const ordered = [...RESUME_BOARDS].sort((left, right) =>
    (PORTAL_PRIORITY.get(left.name) ?? PORTAL_PRIORITY.size) -
    (PORTAL_PRIORITY.get(right.name) ?? PORTAL_PRIORITY.size));
  ordered.splice(1, 0, LINKEDIN_POSTS);
  const searches = titles.flatMap(title => ordered.map(board => ({ title, board })));

  async function collect(batch, freshness) {
    for (let start = 0; start < batch.length; start += 4) {
      await Promise.all(batch.slice(start, start + 4).map(async ({ title, board }) => {
        const city = /^bengaluru$/i.test(location) ? "Bangalore" : queryText(location);
        const query = "site:" + (board.site ?? board.domain) + " " + queryText(title) + " " + city +
          (board.type === "hiring_post" ? " hiring" : freshness ? " apply" : "");
        try {
          const rows = await fetchListings(env, query, freshness);
          searched.add(board.name);
          for (const row of rows) {
            if (board.path.test(publicPath(row?.url)) &&
                jobUnavailable(postingSchema(row), [clean(row?.title), ...sourceSnippets(row)], now)) {
              unavailable.add(listingKey(row.url));
            }
            const job = resumeListing(row, [board], title, location, now);
            if (job) jobs.push(job);
          }
        } catch (error) {
          errors.push({ title, platforms: [board.name], error: error.message });
        }
      }));
    }
  }

  await collect(searches, "pw");
  let ranked = rankJobs(jobs, skills, years, limit, unavailable);
  if (ranked.recommended_count < limit) {
    // Search-index recency is used for discovery only. It never qualifies a
    // listing without posting-date and application evidence.
    await collect(searches.filter(({ board }) => PORTAL_PRIORITY.has(board.name)), "pd");
    ranked = rankJobs(jobs, skills, years, limit, unavailable);
  }
  const candidates = [...new Map(jobs.filter(job => job.source_type === "job_listing" &&
    (job.age_seconds === null || job.age_seconds < JOB_WINDOW_SECONDS))
    .map(job => [job.apply_link, job])).values()]
    .sort((a, b) => Number(b.age_seconds !== null) - Number(a.age_seconds !== null))
    .slice(0, 16);
  for (let i = 0; i < candidates.length; i += 4) {
    await Promise.all(candidates.slice(i, i + 4).map(async job => {
      const checked = await verifyPublicListing(job, now);
      if (checked.closed) unavailable.add(listingKey(job.apply_link));
      if (checked.stale) {
        for (const row of jobs) if (row.apply_link === job.apply_link) row.age_seconds = JOB_WINDOW_SECONDS;
      }
      if (checked.job) {
        for (const row of jobs) if (row.apply_link === job.apply_link) Object.assign(row, checked.job);
      }
    }));
  }
  ranked = rankJobs(jobs, skills, years, limit, unavailable);
  if (!searched.size) throw new Error(errors[0]?.error ?? "The job board search failed.");
  const fallback = ranked.recommended_count === 0;
  return {
    ...ranked, searched_platforms: [...new Set(ordered.filter(board => searched.has(board.name)).map(board => board.name))],
    indexed_candidates_by_platform: Object.fromEntries([...searched].map(board =>
      [board, new Set(jobs.filter(job => job.job_board === board).map(job => job.apply_link)).size])),
    partial_errors: errors,
    ...(fallback && { portal_search_links: boardSearchLinks(titles[0], location) }),
    note: "Results require evidence of posting within four days and an application option in the public index. Closed, expired and undated listings are excluded. Check the portal for live availability.",
  };
}

function boardSearchLinks(role, location) {
  const linkedin = new URL("https://www.linkedin.com/jobs/search/");
  linkedin.search = new URLSearchParams({ keywords: role, location, f_TPR: "r345600" });
  const linkedinPosts = new URL("https://www.linkedin.com/search/results/content/");
  linkedinPosts.search = new URLSearchParams({ keywords: role + " hiring " + location });
  const roleSlug = terms(role).join("-");
  const locationSlug = terms(location).join("-");
  const marketSlug = locationSlug === "bengaluru" ? "bangalore" : locationSlug;
  return [
    { board: "LinkedIn Jobs", href: linkedin.href },
    { board: "LinkedIn hiring posts", href: linkedinPosts.href },
    { board: "Naukri", href: `https://www.naukri.com/${encodeURIComponent(roleSlug)}-jobs-in-${encodeURIComponent(locationSlug)}` },
    { board: "Wellfound", href: "https://wellfound.com/role/l/" + encodeURIComponent(roleSlug) + "/" + encodeURIComponent(marketSlug) },
    { board: "Foundit", href: "https://www.foundit.in/search/" + encodeURIComponent(roleSlug + "-jobs-in-" + marketSlug) },
  ];
}

function rpc(id, result) {
  return Response.json({ jsonrpc: "2.0", id, result });
}

function rpcError(id, code, message) {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } });
}

const RESUME_ASSETS = {};
const SEARCH_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bengaluru Jobs</title>
<style>
:root{color-scheme:light;--ink:#142b25;--muted:#4d6259;--paper:#f1f5ee;--white:#fff;--green:#21654f;--line:#ccd9cd}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font-family:system-ui,sans-serif;font-size:16px;line-height:1.55}
main{width:min(100% - 2rem,720px);margin:0 auto;padding:clamp(2rem,7vw,4.75rem) 0 3rem}
header{margin-bottom:1.75rem}h1,h2,h3,p{margin:0}h1{font-family:Georgia,serif;font-size:clamp(2.45rem,8vw,4.4rem);font-weight:500;line-height:1.03;letter-spacing:-.055em}header p{margin-top:.65rem;max-width:52ch;color:var(--muted)}
form,.job{background:var(--white);border:1px solid var(--line);border-radius:.8rem;padding:clamp(1rem,4vw,1.6rem)}form{display:grid;gap:1rem}label{display:block;font-weight:650;margin-bottom:.25rem}.hint,.meta{color:var(--muted);font-size:.95rem}
input,textarea,button{font:inherit}input[type=file]{background:#f8fbf7}input[type=file]::file-selector-button{font:inherit;font-weight:650;border:0;border-radius:.35rem;background:#e0eee3;color:var(--ink);padding:.32rem .6rem;margin-right:.6rem;cursor:pointer}input,textarea{display:block;width:100%;border:1px solid #80988b;border-radius:.45rem;padding:.6rem .7rem;color:var(--ink);background:#fff}textarea{min-height:5.75rem;resize:vertical}button{min-height:46px;border-radius:.48rem;padding:.55rem 1rem;cursor:pointer;font-weight:700}
.primary{background:var(--green);border:1px solid var(--green);color:white}.secondary{margin-top:.55rem;background:white;border:1px solid #80988b;color:var(--ink)}button:disabled{opacity:.65;cursor:wait}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:.8rem}details{border-top:1px solid var(--line);padding-top:.75rem}summary{cursor:pointer;font-weight:650}details p{margin:.4rem 0 .6rem}
:focus-visible{outline:3px solid #ac6d23;outline-offset:3px}a{color:var(--green);font-weight:650;overflow-wrap:anywhere}#status{margin:1rem 0}.job{margin:.65rem 0}.job p,.job a{margin-top:.4rem}.job h3{font-size:1.08rem}h2{font-size:1.25rem;margin:1.1rem 0 .5rem}
@media(max-width:470px){.grid{grid-template-columns:1fr}}
</style>
</head>
<body><main>
<header><h1>Bengaluru Jobs</h1><p>Search recent openings across 10 job boards. LinkedIn jobs and hiring posts come first, followed by Naukri, Wellfound, and Foundit.</p></header>
<form id="search-form">
  <div><label for="resume-file">Upload résumé</label><input id="resume-file" type="file" accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" aria-describedby="file-hint file-status">
  <p class="hint" id="file-hint">PDF, Word (.docx), or text. Up to 8 MB. If a job title can be read, the search starts automatically.</p>
  <p class="hint" id="file-status" role="status"></p></div>
  <div><label for="roles">Job titles</label><input id="roles" required maxlength="210" placeholder="Full Stack Developer, Backend Developer" aria-describedby="roles-hint"><p class="hint" id="roles-hint">Enter up to three titles, separated by commas.</p></div>
  <div><label for="skills">Skills <span class="hint">(optional)</span></label><input id="skills" maxlength="900" placeholder="React, Node.js, TypeScript"></div>
  <div class="grid">
    <div><label for="city">Location</label><input id="city" required maxlength="45" value="Bengaluru"></div>
    <div><label for="years">Relevant years <span class="hint">(optional)</span></label><input id="years" type="number" min="0" max="65" step="any" inputmode="decimal" placeholder="3" aria-describedby="years-hint"><p class="hint" id="years-hint">Leave blank to search all experience levels, or enter years to filter.</p></div>
  </div>
  <details>
    <summary>Use résumé text</summary>
    <p class="hint">Paste your résumé to fill the form and search. The résumé text stays in this browser tab.</p>
    <label for="resume">Résumé text</label><textarea id="resume" maxlength="16000"></textarea>
    <button type="button" class="secondary" id="extract">Use this résumé</button>
    <p class="hint" id="resume-status" role="status"></p>
  </details>
  <button type="submit" class="primary" id="submit">Search job boards</button>
</form>
<p id="status" role="status" aria-live="polite"></p>
<section id="results" aria-label="Job search results"></section>
</main>
<script>
const roles = document.getElementById("roles");
const skills = document.getElementById("skills");
const city = document.getElementById("city");
const years = document.getElementById("years");
const form = document.getElementById("search-form");
const status = document.getElementById("status");
const results = document.getElementById("results");
const submit = document.getElementById("submit");
const split = input => [...new Set(input.split(",").map(value => value.trim()).filter(Boolean))];
const CV_SECTION = /^(?:professional |career |work |employment |employment and |relevant |clinical |technical |core |key |hard |soft |functional )?(?:summary|profile|objective|experience|skills|competencies|expertise|work history|job history|education|qualifications|certifications?|achievements|projects|interests|languages|references|contact details|personal details|trainings?|tools and technologies)$/i;
const OCCUPATION_WORD = /\\b(?:director|manager|engineer|developer|executive|specialist|generalist|analyst|consultant|coordinator|officer|assistant|associate|administrator|supervisor|architect|designer|operator|technician|nurse|doctor|dentist|pharmacist|therapist|physiotherapist|teacher|educator|lecturer|professor|accountant|auditor|bookkeeper|recruiter|writer|journalist|editor|librarian|planner|buyer|controller|superintendent|counsell?or|paralegal|lawyer|attorney|researcher|scientist|mechanic|electrician|carpenter|driver|chef|cook|baker|barista|cashier|receptionist|intern|underwriter|actuary|paramedic|technologist|veterinarian|medic|tailor|interpreter|translator|copywriter|policymaker|foreman|merchandiser|designer)\\b/i;
const CV_DATE = /\\b(?:19|20)\\d{2}\\b|\\b(?:present|current)\\s*$/i;
const CONTACT = /@|https?:|www\\.|\\b(?:email|phone|mobile|address)\\s*:|(?:\\d[\\s().-]*){7,}/i;

function sectionLabel(input) {
  return input.trim().replace(/[:–—-]+\\s*$/, "").trim();
}

function candidateTitle(input, explicit = false) {
  const title = input.split(/\\s*(?:\\||•)\\s*|\\s+[–—]\\s+|\\s+[-–—]\\s+(?=\\d)/)[0]
    .replace(/^(?:(?:current\\s+)?(?:job\\s+)?(?:role|title|position)\\s*:\\s*)/i, "").trim();
  const words = title.match(/[\\p{L}]+/gu) ?? [];
  if (!title || words.length < 1 || words.length > 8 || title.length > 70 ||
      CONTACT.test(title) || CV_DATE.test(title) || CV_SECTION.test(sectionLabel(title)) ||
      /\\b(?:university|college|bachelor|master's|certification|resume|curriculum vitae)\\b/i.test(title) ||
      /[.!?;:]$/.test(title)) return "";
  if (!explicit && !OCCUPATION_WORD.test(title)) return "";
  return title;
}

function documentCriteria(input) {
  const lines = input.split(/\\r?\\n/).map(line => line.trim()).filter(Boolean);
  const titles = [];
  for (let number = 0; number < Math.min(lines.length, 9); number++) {
    const line = lines[number];
    if (CV_SECTION.test(sectionLabel(line)) && !/^contact details:?$/i.test(line)) break;
    const explicit = /^(?:current\\s+)?(?:job\\s+)?(?:role|title|position)\\s*:/i.test(line);
    const title = candidateTitle(line, explicit);
    if (title) {
      titles.push(title);
      if (/\\b(?:hr|human resources?)\\b/i.test(line)) {
        if (/\\btalent acquisition\\b/i.test(line)) titles.push("Talent Acquisition Specialist");
        if (/\\b(?:hr|human resources?)\\s+(?:operations|ops)\\b/i.test(line)) titles.push("HR Operations Specialist");
      }
    }
  }
  // Look at dated position headings only if there is no readable headline.
  if (!titles.length) {
    let inExperience = false;
    for (const line of lines) {
      const label = sectionLabel(line);
      if (CV_SECTION.test(label)) inExperience = /experience|work history|job history/i.test(label);
      if (!inExperience || !CV_DATE.test(line) || line.length > 170) continue;
      const rolePart = line.split(/\\s*\\|\\s*|\\s{2,}/)[0]
        .replace(/\\s+(?:[A-Za-z]{3,9}\\s+)?(?:19|20)\\d{2}\\b.*$/, "").trim();
      const title = candidateTitle(rolePart);
      if (title) titles.push(title);
      if (titles.length >= 3) break;
    }
  }

  const skillLines = [];
  let inSkills = false;
  for (const line of lines) {
    const label = sectionLabel(line);
    const opening = line.match(/^(?:(?:technical|core|key|hard|soft|functional|professional)\\s+)?(?:skills|competencies|expertise|tools and technologies)\\s*[:–—-]\\s*(.+)$/i);
    if (opening) {
      inSkills = true;
      skillLines.push(opening[1]);
    } else if (CV_SECTION.test(label)) {
      inSkills = /skills|competencies|expertise|tools and technologies/i.test(label);
    } else if (inSkills) {
      skillLines.push(line);
    }
    if (skillLines.length >= 14) break;
  }
  const skills = skillLines.join("\\n").split(/[•●▪◦;,\\n]|\\|/)
    .map(value => value.trim().replace(/^[-–—*]\\s*/, "").replace(/\\s*&\\s*$/, ""))
    .filter(value => value.length >= 2 && value.length <= 45 && /[\\p{L}]/u.test(value) &&
      !CONTACT.test(value) && !CV_DATE.test(value) && !CV_SECTION.test(sectionLabel(value)) &&
      value.split(/\\s+/).length <= 7 && !/[.!?;:]$/.test(value));
  return { titles, skills };
}

function uniqueLabels(values) {
  const seen = new Set();
  return values.filter(value => {
    const key = value.normalize("NFKC").toLowerCase().replace(/[^\\p{L}\\p{N}+#]/gu, "");
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function fillCriteria(input) {
  const knownRoles = [
    ["HR Business Partner", /\\b(?:hrbp|(?:hr|human resources?)\\s+business partner)\\b/i],
    ["HR Generalist", /\\b(?:hr|human resources?)\\s+generalist\\b/i],
    ["HR Manager", /\\b(?:hr|human resources?)\\s+manager\\b/i],
    ["HR Operations Specialist", /\\b(?:(?:hr|human resources?|people)\\s+(?:operations|ops)(?:\\s+(?:specialist|executive|associate|coordinator))?)\\b/i],
    ["HR Executive", /\\b(?:hr|human resources?)\\s+executive\\b/i],
    ["HR Coordinator", /\\b(?:hr|human resources?)\\s+coordinator\\b/i],
    ["HR Assistant", /\\b(?:hr|human resources?)\\s+assistant\\b/i],
    ["HR Associate", /\\b(?:hr|human resources?)\\s+associate\\b/i],
    ["Talent Acquisition Specialist", /\\b(?:talent acquisition|recruitment)\\s+(?:specialist|executive|associate|consultant|professional)\\b/i],
    ["Talent Acquisition Manager", /\\b(?:talent acquisition|recruitment)\\s+(?:manager|lead|head)\\b/i],
    ["Technical Recruiter", /\\b(?:technical|it)\\s+recruiter\\b/i],
    ["Recruiter", /\\b(?:recruiter|recruitment coordinator)\\b/i],
    ["Payroll Specialist", /\\bpayroll\\s+(?:specialist|executive|analyst|administrator|coordinator)\\b/i],
    ["HRIS Analyst", /\\b(?:hris|hrms)\\s+(?:analyst|specialist|administrator)\\b/i],
    ["Learning and Development Specialist", /\\b(?:learning\\s*(?:and|&)\\s*development|l&d)\\s+(?:specialist|executive|associate|coordinator|professional)\\b/i],
    ["Compensation and Benefits Specialist", /\\b(?:compensation\\s*(?:and|&)\\s*benefits|total rewards)\\s+(?:specialist|analyst|associate|professional)\\b/i],
    ["HR Intern", /\\b(?:hr|human resources?)\\s+(?:intern|internship)\\b/i],
    ["Full Stack Developer", /full[ -]?stack\\s+(?:software\\s+)?(?:developer|engineer)/i],
    ["Frontend Developer", /front[ -]?end\\s+(?:developer|engineer)/i],
    ["Backend Developer", /back[ -]?end\\s+(?:developer|engineer)/i],
    ["Software Engineer", /software\\s+(?:developer|engineer)/i],
    ["Data Engineer", /data engineer/i], ["Data Analyst", /data analyst/i],
    ["DevOps Engineer", /devops engineer/i], ["QA Engineer", /(?:QA|quality assurance|test) engineer/i],
    ["Machine Learning Engineer", /machine learning engineer/i], ["Product Manager", /product manager/i],
    ["Business Analyst", /business analyst/i], ["UX Designer", /(?:UX|product) designer/i]
  ];
  const vocabulary = [
    ["Talent Acquisition", /\\btalent acquisition\\b/i], ["Recruitment", /\\brecruitment\\b/i],
    ["Candidate Sourcing", /\\b(?:candidate|talent) sourcing\\b/i],
    ["Résumé Screening", /\\b(?:r[eé]sum[eé]|cv|candidate)\\s+screening\\b/i],
    ["Interview Coordination", /\\binterview (?:coordination|scheduling)\\b/i],
    ["Onboarding", /\\bonboarding\\b/i], ["Payroll", /\\bpayroll\\b/i],
    ["Employee Relations", /\\bemployee relations\\b/i], ["Employee Engagement", /\\bemployee engagement\\b/i],
    ["Performance Management", /\\bperformance management\\b/i],
    ["HR Operations", /\\b(?:hr|human resources?|people) operations\\b/i],
    ["HRIS", /\\bhris\\b/i], ["HRMS", /\\bhrms\\b/i],
    ["ATS", /\\b(?:ats|applicant tracking system)\\b/i],
    ["Workday", /\\bworkday\\b/i], ["SAP SuccessFactors", /\\b(?:sap )?successfactors\\b/i],
    ["Zoho Recruit", /\\bzoho recruit\\b/i], ["Darwinbox", /\\bdarwinbox\\b/i],
    ["Statutory Compliance", /\\bstatutory compliance\\b/i],
    ["Labor Law", /\\blabou?r laws?\\b/i],
    ["Compensation and Benefits", /\\bcompensation\\s*(?:and|&)\\s*benefits\\b/i],
    ["Learning and Development", /\\blearning\\s*(?:and|&)\\s*development\\b/i],
    ["HR Analytics", /\\b(?:hr|people) analytics\\b/i], ["Microsoft Excel", /\\b(?:microsoft |ms )?excel\\b/i],
    ["React", /\\breact(?:\\.js)?\\b/i], ["Node.js", /\\bnode(?:\\.js|js)\\b/i],
    ["TypeScript", /\\btypescript\\b/i], ["JavaScript", /\\bjavascript\\b/i],
    ["Java", /\\bjava\\b/i], ["Python", /\\bpython\\b/i], ["SQL", /\\bsql\\b/i],
    ["PostgreSQL", /\\bpostgres(?:ql)?\\b/i], ["MongoDB", /\\bmongodb\\b/i],
    ["AWS", /\\baws\\b/i], ["Azure", /\\bazure\\b/i], ["Docker", /\\bdocker\\b/i],
    ["Kubernetes", /\\bkubernetes\\b/i], ["Angular", /\\bangular\\b/i],
    ["Spring Boot", /\\bspring boot\\b/i], ["Django", /\\bdjango\\b/i],
    ["REST APIs", /\\brest(?:ful)?\\s+apis?\\b/i], ["Git", /\\bgit\\b/i],
    ["C++", /(?:^|\\W)c\\+\\+(?!\\+)/i], [".NET", /(?:^|\\s)\\.net\\b/i]
  ];
  const suggestedRoles = knownRoles
    .map(([label, pattern]) => ({ label, index: input.search(pattern) }))
    .filter(role => role.index >= 0)
    .sort((left, right) => left.index - right.index)
    .map(role => role.label);
  const suggestedSkills = vocabulary
    .map(([label, pattern]) => ({ label, index: input.search(pattern) }))
    .filter(skill => skill.index >= 0)
    .sort((left, right) => left.index - right.index)
    .map(skill => skill.label);
  const document = documentCriteria(input);
  const recruitmentAliases = ["Talent Acquisition Specialist", "Recruiter", "Technical Recruiter"];
  const firstRecruitmentRole = [...document.titles, ...suggestedRoles].find(role => recruitmentAliases.includes(role));
  const canonical = suggestedRoles.filter(title =>
    !recruitmentAliases.includes(title) || title === firstRecruitmentRole);
  const titles = uniqueLabels([...document.titles, ...canonical]);
  if (!titles.length && /\\b(?:human resources?|hr|people operations)\\b/i.test(input)) {
    const hrSkills = ["Onboarding", "Payroll", "Employee Relations", "HR Operations", "HRIS", "HRMS", "Statutory Compliance"];
    if (hrSkills.filter(skill => suggestedSkills.includes(skill)).length >= 2) titles.push("HR Generalist");
    else if (suggestedSkills.includes("Talent Acquisition") &&
             (suggestedSkills.includes("Recruitment") || suggestedSkills.includes("Candidate Sourcing"))) {
      titles.push("Talent Acquisition Specialist");
    }
  }
  roles.value = titles.slice(0, 3).join(", ");
  skills.value = uniqueLabels([...document.skills, ...suggestedSkills]).slice(0, 20).join(", ");
}

function applyResume(text, note) {
  fillCriteria(text);
  if (roles.value && city.value.trim()) {
    note.textContent = "Résumé read. Searching with the job titles and skills shown below.";
    form.requestSubmit();
    return;
  }
  const missing = [];
  if (!roles.value) missing.push("job title");
  if (!city.value.trim()) missing.push("location");
  note.textContent = "Résumé read. Fill in " + missing.join(", ") + " below, then tap Search job boards.";
}

document.getElementById("extract").addEventListener("click", () => {
  if (loadingFile || searching) return;
  const input = document.getElementById("resume").value.trim();
  const note = document.getElementById("resume-status");
  if (!input) { note.textContent = "Paste your résumé text first."; return; }
  applyResume(input, note);
});

const FILE_LIMIT = 8 * 1024 * 1024;
const TEXT_LIMIT = 16000;

async function readResume(file) {
  const extension = file.name.split(".").pop().toLowerCase();
  if (!["txt", "docx", "pdf"].includes(extension)) throw new Error("Choose a PDF, DOCX, or TXT file.");
  if (!file.size || file.size > FILE_LIMIT) throw new Error("Choose a file between 1 byte and 8 MB.");
  if (extension === "txt") return (await file.text()).slice(0, TEXT_LIMIT);

  const data = new Uint8Array(await file.arrayBuffer());
  if (extension === "docx") {
    const { unzipSync } = await import("/resume-assets/fflate.mjs");
    const documentXml = unzipSync(data, {
      filter: entry => entry.name === "word/document.xml" && entry.originalSize <= 2 * 1024 * 1024,
    })["word/document.xml"];
    if (!documentXml) throw new Error("This Word file could not be read. Save it as a standard DOCX or paste the résumé text.");
    const xml = new DOMParser().parseFromString(new TextDecoder().decode(documentXml), "application/xml");
    if (xml.querySelector("parsererror")) throw new Error("This Word file could not be read. Try saving a fresh copy.");
    const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    return [...xml.getElementsByTagNameNS(ns, "p")]
      .map(paragraph => [...paragraph.getElementsByTagNameNS(ns, "t")].map(node => node.textContent).join(""))
      .join("\\n").slice(0, TEXT_LIMIT);
  }

  const pdfjs = await import("/resume-assets/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = "/resume-assets/pdf.worker.mjs";
  const task = pdfjs.getDocument({ data, useWasm: false, isEvalSupported: false, disableFontFace: true });
  try {
    const pdf = await task.promise;
    let value = "";
    for (let number = 1; number <= Math.min(pdf.numPages, 12) && value.length < TEXT_LIMIT; number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      let previousY;
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const y = item.transform?.[5];
        if (previousY !== undefined && y !== undefined && Math.abs(previousY - y) > 3) value += "\\n";
        value += item.str + (item.hasEOL ? "\\n" : " ");
        previousY = item.hasEOL ? undefined : y;
        if (value.length >= TEXT_LIMIT) break;
      }
      value += "\\n";
    }
    if (!value.trim()) throw new Error("This PDF has no readable text. Try a text-based PDF, DOCX, or paste your résumé text.");
    return value.slice(0, TEXT_LIMIT);
  } catch (error) {
    if (error.name === "PasswordException") throw new Error("Choose an unlocked PDF or paste your résumé text.");
    throw error;
  } finally {
    await task.destroy();
  }
}

const resumeInput = document.getElementById("resume-file");
const fileStatus = document.getElementById("file-status");
let loadingFile = false;
let searching = false;
resumeInput.addEventListener("change", async () => {
  const file = resumeInput.files[0];
  if (!file || searching) return;
  let content;
  loadingFile = true;
  resumeInput.disabled = true;
  submit.disabled = true;
  fileStatus.textContent = "Reading " + file.name + "…";
  try {
    content = (await readResume(file)).trim();
    if (!content) throw new Error("This file has no readable text. Try another file or paste your résumé text.");
  } catch (error) {
    fileStatus.textContent = error.message || "Could not read this file. Try another copy or paste the text.";
    resumeInput.value = "";
  } finally {
    loadingFile = false;
    resumeInput.disabled = false;
    submit.disabled = false;
  }
  if (content) applyResume(content, fileStatus);
});
function element(tag, content, className) {
  const node = document.createElement(tag);
  node.textContent = content;
  if (className) node.className = className;
  return node;
}
function showJobs(title, jobs, container = results) {
  if (!jobs?.length) return;
  container.append(element("h2", title));
  for (const job of jobs) {
    const card = element("article", "", "job");
    card.append(element("h3", job.job_title));
    const source = job.source_type === "hiring_post" ? "LinkedIn hiring post" : job.job_board;
    const meta = [job.company, job.location, source, job.posting_age || "Posting date unverified"].filter(Boolean).join(" · ");
    if (meta) card.append(element("p", meta, "meta"));
    if (job.required_experience) card.append(element("p", job.required_experience, "meta"));
    if (job.matching_skills?.length) card.append(element("p", "Matching skills: " + job.matching_skills.join(", ")));
    if (job.description) card.append(element("p", job.description));
    if (job.recruiter_email) card.append(element("p", "Recruiter: " + job.recruiter_email));
    if (typeof job.apply_link === "string" && job.apply_link.startsWith("https://")) {
      const link = element("a", job.source_type === "hiring_post" ? "Open hiring post" : "Open listing");
      link.href = job.apply_link;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      card.append(link);
    }
    container.append(card);
  }
}
form.addEventListener("submit", async event => {
  event.preventDefault();
  if (loadingFile || searching) return;
  const titles = split(roles.value);
  const tags = split(skills.value);
  if (!titles.length || titles.length > 3 || titles.some(title => title.length > 70)) {
    status.textContent = "Enter one to three job titles, each 70 characters or fewer.";
    return;
  }
  if (tags.length > 20 || tags.some(tag => tag.length > 45)) {
    status.textContent = "Enter up to 20 skills, each 45 characters or fewer.";
    return;
  }
  const criteria = { titles, skills: tags, location: city.value.trim() };
  if (years.value !== "") criteria.years_experience = Number(years.value);
  searching = true;
  submit.disabled = true;
  resumeInput.disabled = true;
  results.replaceChildren();
  status.textContent = "Searching the job boards…";
  try {
    const response = await fetch("/search", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(criteria) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "The search failed. Try again.");
    const count = data.recommended_count;
    status.textContent = count ? count + (count === 1 ? " recent match." : " recent matches.")
      : "No listings from the last four days met the search and application checks.";
    if (data.date_unverified_count) status.textContent += " Hidden " + data.date_unverified_count + " without a confirmed posting date.";
    if (data.experience_mismatch_count) status.textContent += " Skipped " + data.experience_mismatch_count + " with a different experience requirement.";
    if (data.partial_errors?.length) status.textContent += " Some board searches could not be completed.";
    showJobs("Recent matches by portal priority", data.recommended);
    if (data.experience_unverified?.length) {
      const hidden = element("details", "");
      hidden.append(element("summary", "Experience unverified (" + data.experience_unverified_count + ")"));
      results.append(hidden);
      showJobs("Check the experience requirement on the original listing", data.experience_unverified, hidden);
    }
    if (data.portal_search_links?.length) {
      results.append(element("h2", "Search on a job board"));
      for (const item of data.portal_search_links) {
        const row = element("p", "");
        const link = element("a", "Open " + item.board + " search");
        link.href = item.href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        row.append(link);
        results.append(row);
      }
    }
  } catch (error) {
    status.textContent = error.message;
  } finally {
    searching = false;
    resumeInput.disabled = false;
    submit.disabled = false;
  }
});
</script></body></html>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname: path } = url;
    const asset = Object.hasOwn(RESUME_ASSETS, path) ? RESUME_ASSETS[path] : null;
    if (asset && request.method === "GET") {
      return new Response(asset.content, { headers: {
        "Content-Type": asset.type + "; charset=utf-8", "Cache-Control": "private, no-cache",
        "X-Content-Type-Options": "nosniff",
      } });
    }
    if (path === "/" && request.method === "GET") {
      return new Response(SEARCH_PAGE, {
        headers: {
          "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
          "Content-Security-Policy": "default-src 'none'; script-src 'self' 'unsafe-inline'; worker-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'",
        },
      });
    }
    if (path === "/search") {
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      const json = (value, status = 200) =>
        Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
      if (request.headers.get("Origin") !== url.origin ||
          request.headers.get("Content-Type")?.split(";")[0] !== "application/json") {
        return json({ error: "Open the Bengaluru Jobs page to run a search." }, 403);
      }
      try {
        const body = await request.text();
        if (body.length > 4096) return json({ error: "Use short job titles and skill names." }, 413);
        const args = JSON.parse(body);
        return json(await searchResume(env, args));
      } catch (error) {
        return json({ error: error instanceof SyntaxError ? "Enter valid search criteria." : error.message }, 400);
      }
    }
    if (path !== "/mcp") return new Response("Not found", { status: 404 });
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });

    let message;
    try {
      message = await request.json();
    } catch {
      return rpcError(null, -32700, "Invalid JSON.");
    }
    const id = message?.id ?? null;
    if (message?.jsonrpc !== "2.0" || typeof message.method !== "string") {
      return rpcError(id, -32600, "Invalid JSON-RPC request.");
    }
    if (message.id === undefined) return new Response(null, { status: 202 });

    switch (message.method) {
      case "server/discover":
        return rpc(id, { supportedVersions: [VERSION], capabilities: { tools: {} }, serverInfo: SERVER,
          instructions: "For job requests with a résumé, extract the candidate's job criteria and call find_jobs_for_resume across all boards by default." });
      case "initialize":
        return rpc(id, {
          protocolVersion: ["2025-03-26", "2025-06-18", "2025-11-25"].includes(message.params?.protocolVersion)
            ? message.params.protocolVersion : VERSION,
          capabilities: { tools: {} }, serverInfo: SERVER,
        });
      case "ping":
        return rpc(id, {});
      case "tools/list":
        return rpc(id, { tools: [RESUME_SEARCH, LINKEDIN_SEARCH, NAUKRI_SEARCH] });
      case "tools/call": {
        const name = message.params?.name;
        const board = BOARDS.get(name);
        if (!board && name !== RESUME_SEARCH.name) return rpcError(id, -32602, "Unknown tool.");
        const args = message.params.arguments ?? {};
        try {
          const data = board ? await search(env, args, board) : await searchResume(env, args);
          return rpc(id, { structuredContent: data, content: [{ type: "text", text: JSON.stringify(data) }] });
        } catch (error) {
          return rpc(id, { isError: true, content: [{ type: "text", text: error.message }] });
        }
      }
      default:
        return rpcError(id, -32601, "Method not found.");
    }
  },
};
