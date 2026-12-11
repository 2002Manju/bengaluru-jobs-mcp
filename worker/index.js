import { estimateResumeExperience } from "./experience.js";
import { careerBoard, discoverCompanies, inArea as inCareerCities, resolveCompanyCareers,
  selectedCareerAreas as selectedCareerCities } from "./discovery.js";

const VERSION = "2026-07-28";
const SERVER = { name: "bengaluru-jobs", version: "1.2.1" };
const RESUME_SEARCH = {
  name: "find_jobs_for_resume",
  description: "Default tool for résumé-based job search. When the user uploads or selects a résumé and asks for jobs, read it in ChatGPT, extract up to three relevant job titles and evidenced skills and experience, then call this tool. Discovers employers in HSR Layout, Bengaluru, or Hubballi and checks their public career feeds. Matches skills independently of the job title. Prioritizes verified jobs from the last 24 hours and can expand to 72 or 96 hours. Filters by stated experience and skips duplicate listings. Send only the extracted job criteria. Use the selected résumé if several were uploaded.",
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      titles: { type: "array", minItems: 1, maxItems: 3, items: { type: "string", maxLength: 70 },
        description: "Likely job titles from the selected résumé. Keep skills separate." },
      skills: { type: "array", maxItems: 20, items: { type: "string", maxLength: 45 },
        description: "Relevant skills explicitly shown in the résumé. Omit personal details." },
      years_experience: { type: "number", minimum: 0, maximum: 65,
        description: "Relevant years supported by the résumé. Omit if unclear." },
      location: { type: "string", maxLength: 45, default: "both" },
      source: { type: "string", enum: ["careers", "boards"], default: "careers" },
      cursor: { type: "integer", minimum: 0, description: "Continue from next_cursor until it is null to search every available company source." },
      experience: { type: "object", description: "Dated experience totals. Count overlapping months once and provide roles only when supported by dated entries.",
        required: ["total_months", "full_time_months", "internship_months"],
        properties: {
          total_months: { type: "integer", minimum: 0, maximum: 780 },
          full_time_months: { type: "integer", minimum: 0, maximum: 780 },
          internship_months: { type: "integer", minimum: 0, maximum: 780 },
          roles: { type: "array", maxItems: 10, items: { type: "object",
            required: ["title", "months", "full_time_months"],
            properties: { title: { type: "string", maxLength: 70 }, months: { type: "integer" }, full_time_months: { type: "integer" } } } },
        },
      },
      limit: { type: "integer", minimum: 1, maximum: 20, default: 10 },
    },
  },
  annotations: { readOnlyHint: true, openWorldHint: true },
};
const CHECK_LINK = {
  name: "check_job_link",
  description: "Check a supported public job-detail link for a verified original posting date and working application in Bengaluru or Hubballi. Use both cities by default.",
  inputSchema: { type: "object", additionalProperties: false, required: ["url"],
    properties: { url: { type: "string", maxLength: 1500 }, location: { type: "string", maxLength: 45 },
      skills: { type: "array", maxItems: 20, items: { type: "string", maxLength: 45 } } } },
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
  { name: "Indeed India", domain: "indeed.com", site: "in.indeed.com", path: /^\/(?:viewjob|rc\/clk)\/?$/ },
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
  name: "LinkedIn", domain: "linkedin.com", site: "linkedin.com/posts", type: "hiring_post",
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

function applicationAction(html) {
  // A live job-specific page must show an application action. An expiry
  // field, a search snippet, and a link to a login page are insufficient.
  const action = /<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  for (const [, tag, attributes, content] of html.matchAll(action)) {
    if (/(?:^|\s)(?:disabled(?:\s|=|$)|aria-disabled\s*=\s*["']true["'])/i.test(attributes)) continue;
    const label = visibleText(content);
    if (/^(?:apply(?: now| for (?:this job|this role|this position))?|quick apply|easy apply)$/i.test(label)) {
      const href = attributes.match(/\bhref\s*=\s*["']([^"']*)["']/i)?.[1];
      if (!href && tag.toLowerCase() === "button") return { portal: true };
      if (href && !/^(?:#|javascript:|mailto:)|(?:^|\/)(?:login|signin|authwall)(?:[/?#]|$)/i.test(href)) {
        return { href: clean(href) };
      }
    }
  }
  return null;
}

const APPLICATION_PROVIDERS = new Set([
  "boards.greenhouse.io", "job-boards.greenhouse.io", "jobs.lever.co", "jobs.ashbyhq.com",
  "apply.workable.com", "jobs.smartrecruiters.com", "careers.smartrecruiters.com",
]);

async function verifyApplication(action, listing, board, options, reserve, now) {
  if (action?.portal) return listing;
  if (!action?.href) return null;
  const target = new URL(action.href, listing);
  if (target.protocol !== "https:" || target.username || target.password || target.port) return null;
  if (boardLink(target.href, board) && listingKey(target.href) === listingKey(listing)) return listing;
  // Fetch only direct role-specific endpoints on the portal or a known ATS.
  const localApply = target.origin === new URL(listing).origin &&
    /\/(?:apply|job-apply|jobApply)(?:[/-][^/]+|\?.+)/i.test(target.pathname + target.search);
  const atsApply = (APPLICATION_PROVIDERS.has(target.hostname) || /\.myworkdayjobs\.com$/i.test(target.hostname)) &&
    target.pathname.split("/").filter(Boolean).length >= 2;
  if ((!localApply && !atsApply) || !reserve()) return null;
  const response = await fetch(target.href, options);
  if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) {
    await response.body?.cancel();
    return null;
  }
  const content = await readHTML(response, 240000);
  if (!content || /\b(?:page not found|job not found|opening not found)\b/i.test(visibleText(content)) ||
      jobUnavailable(publicJobSchema(content), [visibleText(content)], now)) return null;
  return target.href;
}

function queryText(value) {
  return value.replace(/[^\p{L}\p{N}+# ]/gu, " ");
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
    .replace(/[\s\-–—_]+/g, " ")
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

function boardLink(value, board) {
  let url;
  try { url = new URL(value); }
  catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      ![board.domain, board.alias].filter(Boolean).some(domain =>
        url.hostname === domain || url.hostname.endsWith("." + domain)) ||
      !board.path.test(url.pathname)) return null;
  if (board.domain === "indeed.com") {
    const key = url.searchParams.get("jk");
    return url.hostname === "in.indeed.com" && /^[a-z0-9]+$/i.test(key ?? "")
      ? `https://in.indeed.com/viewjob?jk=${key}` : null;
  }
  return url.origin + url.pathname;
}

function placesFromSchema(schema) {
  return [].concat(schema?.jobLocation ?? []).map(item => {
    const address = item?.address;
    const locality = clean(address?.addressLocality);
    if (!inCareerCities(locality, ["HSR Layout"]) && inCareerCities(clean(address?.streetAddress), ["HSR Layout"])) {
      return ["HSR Layout", locality].filter(Boolean).join(", ");
    }
    return locality || clean(address?.addressRegion) || clean(address);
  }).filter(Boolean);
}

function unsupportedIndexRoute(value) {
  let pathname;
  try { pathname = new URL(value).pathname; }
  catch { return "unsupported_listing_url"; }
  if (/^\/(?:search|role|roles|companies|internships)(?:\/|$)|^\/[^/]+-(?:jobs?|internships)(?:-(?:in|for|near)(?:-|\/|$)|\/?$)/i.test(pathname)) {
    return "search_or_category_url";
  }
  return "unsupported_listing_url";
}

function resumeListing(row, board, titles, location, now) {
  let link = boardLink(row?.url, board);
  if (!link) return { discovery: unsupportedIndexRoute(row?.url) };
  const indexedSchema = postingSchema(row);
  const schema = indexedSchema?.url && (!boardLink(indexedSchema.url, board) ||
      listingKey(boardLink(indexedSchema.url, board)) !== listingKey(link)) ? null : indexedSchema;
  const snippets = sourceSnippets(row);
  const heading = clean(row.title);
  const post = board.type === "hiring_post";
  const title = clean(schema?.title) || heading.split(/\s+[|–—]\s+|\s+-\s+(?!\d)|\s+at\s+/i)[0];
  const evidence = [heading, ...snippets].join(" ");
  const indexedRoleMatches = titles.some(role => matchesRole(post ? evidence : title, role) ||
    (!post && matchesRole(new URL(link).pathname, role)));
  const places = placesFromSchema(schema);
  // Indexed locations can be missing or stale. Use them to order checks;
  // the live listing must independently confirm the selected location.
  const indexedLocationMatches = includesTerms(places.length ? places.join(" ") :
    evidence + " " + new URL(link).pathname, terms(location));
  const indexedDate = postingDate(schema?.originalDatePosted ?? schema?.datePosted, now);
  if (post) {
    const direct = evidence.match(/\bhttps:\/\/(?:[a-z]+\.)?linkedin\.com\/jobs\/view\/(?:[^/\s<>]+-)?(\d+)/i)?.[1];
    if (!direct) return { discovery: "post_without_job_link" };
    link = `https://www.linkedin.com/jobs/view/${direct}/`;
    board = RESUME_BOARDS[0];
  }
  // Search-result titles may be truncated or replaced by the portal's page title.
  // The live JobPosting title still has to match one of the requested roles.
  return { board, link, roles: titles, indexedRoleMatches, indexedLocationMatches,
    discovery: indexedRoleMatches ? "matching_indexed_title" : "live_title_required",
    indexedDate: post ? null : indexedDate,
    indexedClosed: !post && jobUnavailable(schema, [heading, ...snippets], now),
    indexedApply: !post && /\b(?:apply now|easy apply|quick apply)\b/i.test(evidence), post };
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
      "\\s+(?:of\\s+)?(?:(?:professional|relevant|work|hands-on|practical|full[ -]time)\\s+)?" +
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

function postingDate(value, now) {
  const date = clean(value);
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(date);
  if (!dateOnly && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(date)) return null;
  const calendar = Date.parse(date.slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(calendar) || new Date(calendar).toISOString().slice(0, 10) !== date.slice(0, 10)) return null;
  const timestamp = Date.parse(dateOnly ? date + "T00:00:00+05:30" : date);
  const seconds = now - Math.floor(timestamp / 1000);
  return Number.isFinite(seconds) && seconds >= 0 ? { date, seconds } : null;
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

function listingKey(value) {
  const url = new URL(value);
  const activity = url.pathname.match(/(?:activity-|urn:li:activity:)(\d+)/);
  if ((url.hostname === "linkedin.com" || url.hostname.endsWith(".linkedin.com")) && activity) return "linkedin-activity:" + activity[1];
  const directJob = url.pathname.match(/^\/jobs\/view\/(?:[^/]+-)?(\d+)\/?$/);
  if ((url.hostname === "linkedin.com" || url.hostname.endsWith(".linkedin.com")) && directJob) return "linkedin-job:" + directJob[1];
  const platform = url.hostname.replace(/^www\./, "").replace(/^hirist\.tech$/, "hirist.com");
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

function rankJobs(verified, skills, years, limit, maximumAge) {
  const filtered = new Set();
  const jobs = [];
  for (const { evidence, market, ...job } of verified) {
    if (job.age_seconds >= maximumAge) continue;
    const key = listingKey(job.listing_url);
    const hasExperience = job.minimum_years !== null || job.maximum_years !== null;
    if (years !== undefined && hasExperience &&
        ((job.minimum_years !== null && years < job.minimum_years) ||
         (job.maximum_years !== null && years > job.maximum_years))) {
      filtered.add(key);
      continue;
    }
    const matching = skills.filter(skill => {
      const token = skill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp("(?:^|[^\\w.+#])" + token + "(?=$|[^\\w+#]|\\.(?:\\s|$))", "i").test(evidence);
    });
    const company = companyKey(job.company);
    jobs.push({ ...job, key, signature: company ? [titleKey(job.job_title), company, market].join("|") : null,
      matching_skills: matching, experience_match: years === undefined ? "not_compared" : hasExperience ? "matches_years" : "unverified",
      fit_score: matching.length * 3 });
  }
  jobs.sort(compareListings);
  const urls = new Set();
  const signatures = new Set();
  const all = [];
  for (const { key, signature, ...job } of jobs) {
    if (urls.has(key) || (signature && signatures.has(signature))) continue;
    urls.add(key);
    if (signature) signatures.add(signature);
    all.push(job);
  }
  const recommended = all.filter(job => job.experience_match !== "unverified");
  const unknownExperience = all.filter(job => job.experience_match === "unverified");
  return {
    jobs: recommended.slice(0, limit), matching_count: recommended.length,
    within_24_hours: recommended.filter(job => job.age_seconds < 86400).length,
    recommended: recommended.slice(0, limit), recommended_count: recommended.length,
    experience_unverified: unknownExperience.slice(0, limit), experience_unverified_count: unknownExperience.length,
    experience_mismatch_count: filtered.size,
  };
}

function visibleText(html) {
  return clean(html.replace(/<!--[^]*?-->|<(script|style|template)\b[^>]*>[^]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " "));
}

function publicJobSchema(html) {
  const schemas = [];
  for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { schemas.push(JSON.parse(match[1])); } catch {}
  }
  return postingSchema({ schemas });
}

function recruiterEmail(description) {
  return description.match(/\b(?:recruiter|hiring contact|hr)\s*(?:email\s*)?[:–—-]\s*([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\b/i)?.[1] ??
    description.match(/\b(?:to apply,? (?:please )?email|(?:email|send) (?:your |a )?(?:resume|résumé|cv) to)\s*([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\b/i)?.[1] ?? null;
}

async function readHTML(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let html = "", bytes = 0;
  try {
    while (bytes < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, limit - bytes);
      bytes += chunk.byteLength;
      html += decoder.decode(chunk, { stream: true });
    }
    html += decoder.decode();
  } finally { await reader.cancel().catch(() => {}); }
  return html;
}

async function verifyPublicListing(candidate, location, now, reserve) {
  const { board, roles, indexedDate } = candidate;
  let link = candidate.link;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const options = { redirect: "manual", signal: controller.signal, headers: { Accept: "text/html" } };
    let response = await fetch(link, options);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const target = response.headers.get("location");
      if (!target) return { status: "link_unverified" };
      const next = boardLink(new URL(target, link).href, board);
      if (!next || next === link || listingKey(next) !== listingKey(link) || !reserve()) return { status: "link_unverified" };
      await response.body?.cancel();
      link = next;
      response = await fetch(link, options);
    }
    if ([404, 410].includes(response.status)) return { status: "closed" };
    if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) return { status: "link_unverified" };
    const html = await readHTML(response, 1500000);
    if (!html) return { status: "link_unverified" };
    const page = visibleText(html);
    const schema = publicJobSchema(html);
    const description = typeof schema?.description === "string" ? visibleText(schema.description) : "";
    if (jobUnavailable(schema, [page, description], now)) return { status: "closed" };
    const title = clean(schema?.title);
    const places = placesFromSchema(schema);
    const company = clean(schema?.hiringOrganization?.name);
    if (!title || !roles.some(role => matchesRole(title, role)) || !company ||
        !places.some(place => includesTerms(place, terms(location)))) return { status: "date_unverified" };
    const schemaLink = schema.url ?? schema.mainEntityOfPage?.["@id"];
    if (typeof schemaLink === "string") {
      const canonical = boardLink(new URL(schemaLink, link).href, board);
      if (!canonical || listingKey(canonical) !== listingKey(link)) return { status: "date_unverified" };
    }
    const timing = postingDate(schema.originalDatePosted ?? schema.datePosted, now);
    if (!timing || (!schema.originalDatePosted && /\breposted\s+(?:on|today|\d+\s+(?:minute|hour|day|week)s?\s+ago)\b/i.test(page))) {
      return { status: "date_unverified" };
    }
    // Preserve an older original date already observed for this requisition.
    const original = indexedDate && indexedDate.seconds > timing.seconds ? indexedDate : timing;
    if (original.seconds >= JOB_WINDOW_SECONDS) return { status: "stale" };
    const applyLink = await verifyApplication(applicationAction(html), link, board, options, reserve, now);
    if (!applyLink) return { status: "application_unverified" };
    const experience = requiredExperience(schema, board, new URL(link), title, [description]);
    return { status: "verified", job: {
      job_title: title, company, location: [...new Set(places)].join(", "),
      job_board: board.name, source_type: "job_listing", apply_link: applyLink, listing_url: link,
      posting_date: original.date, posting_age: original.date, age_seconds: original.seconds,
      date_source: "live_jobposting", has_application_evidence: true,
      description: description.slice(0, 700) || null, recruiter_email: recruiterEmail(description),
      required_experience: experience.label, minimum_years: experience.minimum, maximum_years: experience.maximum,
      evidence: title + " " + description, market: terms(location).join(" "),
    } };
  } catch { return { status: "link_unverified" }; }
  finally { clearTimeout(timer); }
}

const SEARCH_BOARDS = [...RESUME_BOARDS].sort((left, right) =>
  (PORTAL_PRIORITY.get(left.name) ?? PORTAL_PRIORITY.size) -
  (PORTAL_PRIORITY.get(right.name) ?? PORTAL_PRIORITY.size));
SEARCH_BOARDS.splice(1, 0, LINKEDIN_POSTS);

async function searchResume(env, args, boards = SEARCH_BOARDS, maximumAge = JOB_WINDOW_SECONDS) {
  const titles = listInput(args.titles, 3, 120);
  const skills = listInput(args.skills ?? [], 20, 45);
  const location = clean(args.location ?? "Bengaluru");
  const years = args.years_experience;
  const limit = args.limit ?? 10;
  const singleBoard = boards !== SEARCH_BOARDS;
  if (!titles.length || (!singleBoard && titles.some(title => title.length > 70)) ||
      !terms(location).length || location.length > (singleBoard ? 80 : 45) ||
      (years !== undefined && (!Number.isFinite(years) || years < 0 || years > 65)) ||
      !Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error("Check the extracted search criteria.");

  const candidates = new Map();
  const checked = new Map();
  const searched = new Set();
  const errors = [];
  const now = Math.floor(Date.now() / 1000);
  const indexedRows = new Map();
  const cityQuery = /^bengaluru$/i.test(location) ? "Bangalore" : queryText(location);
  let supplementalRequests = 4;
  function reserve() {
    if (!supplementalRequests) return false;
    supplementalRequests--;
    return true;
  }
  const verified = () => [...checked.values()].flatMap(result => result.job ? [result.job] : []);
  const count = state => [...checked.values()].filter(result => result.status === state).length;

  async function collect(freshness, queries) {
    for (let start = 0; start < queries.length; start += 3) {
      await Promise.all(queries.slice(start, start + 3).map(async ({ board, title }) => {
        const site = board.site ?? board.domain;
        const query = `site:${site} ${queryText(title).trim()} ${cityQuery}${board.type ? " hiring" : " apply"}`;
        try {
          const rows = await fetchListings(env, query, freshness);
          searched.add(board.name);
          if (!indexedRows.has(board.name)) indexedRows.set(board.name, new Map());
          const observations = indexedRows.get(board.name);
          for (const row of rows) {
            const candidate = resumeListing(row, board, titles, location, now);
            if (typeof row?.url === "string") {
              const previous = observations.get(row.url);
              if (!previous || candidate.indexedRoleMatches || (candidate.link && !previous.link)) {
                observations.set(row.url, { reason: candidate.discovery, link: Boolean(candidate.link) });
              }
            }
            if (!candidate.link) continue;
            const key = listingKey(candidate.link);
            const existing = candidates.get(key);
            if (existing) {
              existing.roles = [...new Set([...existing.roles, ...candidate.roles])];
              if (candidate.indexedDate && candidate.indexedDate.seconds > (existing.indexedDate?.seconds ?? -1)) {
                existing.indexedDate = candidate.indexedDate;
                const previous = checked.get(key)?.job;
                if (previous && candidate.indexedDate.seconds > previous.age_seconds) {
                  if (candidate.indexedDate.seconds >= JOB_WINDOW_SECONDS) checked.set(key, { status: "stale" });
                  else Object.assign(previous, { age_seconds: candidate.indexedDate.seconds,
                    posting_age: candidate.indexedDate.date, posting_date: candidate.indexedDate.date });
                }
              }
              existing.indexedClosed ||= candidate.indexedClosed;
              existing.indexedApply ||= candidate.indexedApply;
              existing.indexedRoleMatches ||= candidate.indexedRoleMatches;
              existing.indexedLocationMatches ||= candidate.indexedLocationMatches;
              if (existing.indexedClosed) checked.set(key, { status: "closed" });
            } else {
              candidates.set(key, candidate);
              if (candidate.indexedClosed) checked.set(key, { status: "closed" });
            }
          }
        } catch (error) {
          errors.push({ platforms: [board.name], freshness, error: error.message });
        }
      }));
    }
  }

  async function verify(budget) {
    const groups = new Map();
    for (const [key, candidate] of candidates) {
      if (checked.has(key)) continue;
      if (candidate.indexedDate?.seconds >= JOB_WINDOW_SECONDS) {
        checked.set(key, { status: "stale" });
        continue;
      }
      const name = candidate.board.name;
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push([key, candidate]);
    }
    for (const group of groups.values()) {
      group.sort(([, a], [, b]) => Number(b.indexedRoleMatches) - Number(a.indexedRoleMatches) ||
        Number(Boolean(b.indexedDate)) - Number(Boolean(a.indexedDate)) ||
        Number(b.indexedLocationMatches) - Number(a.indexedLocationMatches) ||
        Number(b.indexedApply) - Number(a.indexedApply));
    }
    const pool = SEARCH_BOARDS.map(board => board.name).filter((name, i, all) => all.indexOf(name) === i)
      .flatMap(name => groups.has(name) ? [groups.get(name)] : []);
    const queue = [];
    while (queue.length < budget && pool.some(group => group.length)) {
      for (const group of pool) if (group.length && queue.length < budget) queue.push(group.shift());
    }
    for (let start = 0; start < queue.length; start += 6) {
      await Promise.all(queue.slice(start, start + 6).map(async ([key, candidate]) => {
        checked.set(key, await verifyPublicListing(candidate, location, now, reserve));
      }));
    }
    return queue.length;
  }

  const primary = boards.map(board => ({ board, title: titles[0] }));
  await collect(maximumAge > 86400 && singleBoard ? "pw" : "pd", primary);
  const firstPassChecks = await verify(singleBoard ? 18 : 10);
  if (!singleBoard && (rankJobs(verified(), skills, years, limit, 86400).recommended_count < limit ||
                       new Set(boards.map(board => board.name)).size > searched.size)) {
    await collect("pw", primary);
    const secondary = titles.slice(1);
    // Allocate additional queries to distinct portals so candidate fetches
    // and application checks still fit within the Worker subrequest budget.
    const extra = secondary.length ? boards.filter(board => !board.type).slice(0, 8)
      .map((board, index) => ({ board, title: secondary[index % secondary.length] })) : [];
    if (extra.length) await collect("pw", extra);
    await verify(24 - firstPassChecks - extra.length);
  }
  if (!searched.size) throw new Error(errors[0]?.error ?? "The job board search failed.");

  const within24 = rankJobs(verified(), skills, years, limit, Math.min(maximumAge, 86400));
  const within72 = rankJobs(verified(), skills, years, limit, Math.min(maximumAge, 3 * 86400));
  const window = within24.recommended_count >= limit || maximumAge <= 86400 ? Math.min(maximumAge, 86400)
    : within72.recommended_count >= limit ? Math.min(maximumAge, 3 * 86400) : maximumAge;
  const ranked = window <= 86400 ? within24 : window <= 3 * 86400 ? within72
    : rankJobs(verified(), skills, years, limit, window);
  const names = [...new Set(boards.map(board => board.name))];
  return {
    ...ranked, window_hours: window / 3600,
    attempted_platforms: names, searched_platforms: names.filter(name => searched.has(name)),
    search_index_rows_by_platform: Object.fromEntries(names.map(name => [name, indexedRows.get(name)?.size ?? 0])),
    discovery_by_platform: Object.fromEntries(names.map(name => {
      const counts = {};
      for (const { reason } of indexedRows.get(name)?.values() ?? []) counts[reason] = (counts[reason] ?? 0) + 1;
      return [name, counts];
    })),
    indexed_candidates_by_platform: Object.fromEntries(names.map(name =>
      [name, [...candidates.values()].filter(candidate => candidate.board.name === name).length])),
    date_unverified: [], date_unverified_count: count("date_unverified"),
    stale_listing_count: count("stale"), closed_listing_count: count("closed"),
    application_unverified_count: count("application_unverified"), link_unverified_count: count("link_unverified"),
    unchecked_candidate_count: candidates.size - checked.size, partial_errors: errors,
    ...(ranked.recommended_count === 0 && !singleBoard && { portal_search_links: boardSearchLinks(titles[0], location) }),
    note: "Jobs require a live posting date and an application action on the job-specific page. The search widens from 24 to 72 or 96 hours if needed.",
  };
}

async function search(env, args, board) {
  const days = board.domain === "naukri.com" ? args.days ?? 4 : 1;
  if (!Number.isInteger(days) || days < 1 || days > 7) throw new Error("Enter 1 to 7 days.");
  const result = await searchResume(env, {
    titles: [args.keyword ?? "Full Stack Developer"], location: args.location, limit: args.limit,
  }, [RESUME_BOARDS.find(item => item.domain === board.domain)], Math.min(days * 86400, JOB_WINDOW_SECONDS));
  return {
    ...result, source: "live_public_job_pages", job_board: board.domain,
    jobs: result.jobs.map(job => ({ ...job, title: job.job_title,
      estimated_age_seconds: job.age_seconds, description_excerpt: job.description?.slice(0, 450) ?? null })),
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

const GH_HOSTS = new Set(["job-boards.greenhouse.io", "boards.greenhouse.io"]);
const SAFE_BOARD_HOSTS = new Set(RESUME_BOARDS.flatMap(({ domain, alias, site }) =>
  [domain, "www." + domain, alias, alias && "www." + alias, site]).filter(host => host && !host.includes("/")));
function careerLink(value) {
  if (typeof value !== "string" || value.length > 1500) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const host = url.hostname;
  const workday = careerBoard(url.href);
  if (workday?.provider === "workday" && new RegExp("^/(?:[a-z]{2}-[a-z]{2}/)?" + workday.slug + "/job/", "i").test(url.pathname)) {
    const id = url.pathname.match(/_([a-z0-9-]+)(?:\/apply)?\/?$/i)?.[1];
    if (id) return { provider: "workday", key: "workday:" + host + ":" + id, url: url.origin + url.pathname };
  }
  const greenhouse = GH_HOSTS.has(host) && url.pathname.match(/^\/([a-z0-9_-]+)\/jobs\/(\d+)\/?$/i);
  if (greenhouse) {
    const [, slug, id] = greenhouse;
    return { provider: "greenhouse", slug, id, key: "greenhouse:" + slug + ":" + id,
      url: "https://job-boards.greenhouse.io/" + slug + "/jobs/" + id };
  }
  const provider = host === "jobs.lever.co" ? "lever" : host === "jobs.ashbyhq.com" ? "ashby" : null;
  const posting = provider && url.pathname.match(/^\/([a-z0-9_-]+)\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(\/(?:apply|application))?\/?$/i);
  if (posting) {
    const [, slug, id, action] = posting;
    return { provider, slug, id, key: provider + ":" + slug + ":" + id, action: Boolean(action),
      url: url.origin + "/" + slug + "/" + id + (action && action === (provider === "lever" ? "/apply" : "/application") ? action : "") };
  }
  if (!SAFE_BOARD_HOSTS.has(host)) return null;
  for (const board of RESUME_BOARDS) {
    const direct = boardLink(url.href, board);
    if (direct) return { provider: "portal", board, key: listingKey(direct), url: direct };
  }
  return null;
}

function firstPartyFeedURL(provider, slug) {
  if (provider === "greenhouse") return "https://boards-api.greenhouse.io/v1/boards/" + slug + "/jobs?content=true";
  if (provider === "lever") return "https://api.lever.co/v0/postings/" + slug + "?mode=json";
  return "https://api.ashbyhq.com/posting-api/job-board/" + slug;
}

async function careerResponse(url, accept, budget, body) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (budget.remaining <= 0) throw new Error("The verification budget was reached.");
    budget.remaining--;
    try {
      const request = body ? { method: "POST", headers: { Accept: accept, "Content-Type": "application/json" }, body: JSON.stringify(body) }
        : { headers: { Accept: accept } };
      const response = await fetch(url, { ...request, redirect: "manual", signal: AbortSignal.timeout(7000) });
      if (attempt || ![429, 502, 503, 504].includes(response.status) || response.headers.has("Retry-After")) return response;
      await response.body?.cancel();
    } catch (error) {
      if (attempt) throw error;
    }
  }
}

async function careerJSON(url, bytes, budget, body) {
  const response = await careerResponse(url, "application/json", budget, body);
  if (!response.ok || !response.headers.get("content-type")?.includes("json")) {
    await response.body?.cancel();
    throw new Error("The career feed could not be read.");
  }
  return JSON.parse(await readHTML(response, bytes));
}

async function employerCandidates([provider, slug, employer, domain], now, budget, cities) {
  if (provider === "workday") {
    const origin = "https://" + domain;
    const endpoint = origin + "/wday/cxs/" + domain.split(".")[0] + "/" + slug + "/jobs";
    const terms = cities.flatMap(city => city === "Bengaluru" ? ["Bengaluru", "Bangalore"]
      : city === "HSR Layout" ? ["HSR Layout", "HSR Bengaluru"] : ["Hubballi", "Hubli"]);
    const pages = await Promise.allSettled(terms.map(searchText => careerJSON(endpoint, 1000000, budget,
      { appliedFacets: {}, limit: 20, offset: 0, searchText })));
    if (pages.every(page => page.status === "rejected")) throw new Error("The career feed could not be read.");
    const candidates = new Map();
    for (const page of pages) {
      if (page.status !== "fulfilled") continue;
      for (const posting of page.value.jobPostings ?? []) {
        if (typeof posting.externalPath !== "string" || !posting.externalPath.startsWith("/job/")) continue;
        const link = careerLink(origin + "/" + slug + posting.externalPath);
        if (link) candidates.set(link.key, { link, employer, location: clean(posting.locationsText) });
      }
    }
    return [...candidates.values()];
  }
  const data = await careerJSON(firstPartyFeedURL(provider, slug), 12000000, budget);
  const rows = provider === "lever" ? data : data.jobs;
  if (!Array.isArray(rows)) throw new Error("The career feed returned no readable listings.");
  return rows.map(row => feedCandidate(row, provider, slug, employer, now)).filter(Boolean);
}

function jobSkills(skills, description) {
  const work = description.toLowerCase().replace(/\b(?:nodejs|node\.js)\b/g, "node.js")
    .replace(/\breact(?:\.js|js)\b/g, "react")
    .replace(/\bhrms?\b/g, "hrms")
    .replace(/\bapplicant tracking systems?\b/g, "ats");
  return skills.filter(skill => {
    const label = skill.toLowerCase().replace(/^react(?:\.js|js)$/, "react").replace(/^nodejs$/, "node.js");
    const token = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp("(?:^|[^\\w+#])" + token + "(?=$|[^\\w+#])", "i").test(work);
  });
}

function coreJobDescription(description) {
  const heading = /\b(?:what you(?:'ll| will) do|what you bring|key responsibilities|minimum qualifications|basic qualifications|required qualifications|qualifications and skills|responsibilities\s*:|requirements\s*:)/i;
  const start = description.search(heading);
  const work = start >= 0 ? description.slice(start) : description;
  return work.split(/\b(?:nice to have|preferred qualifications|bonus points|desirable skills|what we offer|benefits and perks|equal opportunity employer)\b/i)[0];
}

const SOFTWARE_SKILL = /\b(?:react|typescript|javascript|node(?:\.js|js)|python|java|c\+\+|angular|django|fastapi|next\.js|spring boot|postgresql|mysql|mongodb|docker|kubernetes|css|html|software development|rest(?:ful)? api|testing|vite|git)\b/i;
const HR_SKILL = /\b(?:recruitment|recruiting|talent acquisition|candidate sourcing|screening|interview coordination|employee relations|hris|hrms|ats|onboarding|payroll|workday|hr operations|human resources|compensation|benefits|statutory compliance)\b/i;

function matchesCareerProfile(title, description, criteria) {
  const work = coreJobDescription(description);
  const matching = jobSkills(criteria.skills, work);
  if (!criteria.skills.length) return { accepted: !criteria.titles.length || criteria.titles.some(role => matchesRole(title, role)), matching, score: 0 };
  // Use the most recent dated role to identify the skill family. A job can
  // qualify under a different title, but a passing mention of a secondary
  // skill (for example onboarding in legal work) is insufficient.
  const recent = criteria.experience?.roles[0]?.title ?? "";
  const hr = /\b(?:hr|human resources?|recruit\w*|talent acquisition|people operations)\b/i.test(recent);
  const software = /\b(?:engineer|developer|full[ -]?stack|front[ -]?end|back[ -]?end)\b/i.test(recent);
  const specialised = matching.filter(skill => hr ? HR_SKILL.test(skill) : software ? SOFTWARE_SKILL.test(skill)
    : !/^(?:excel|microsoft\s+(?:excel|office)|communication|git|sql|agile|teamwork|problem solving|leadership|onboarding|stakeholder management)$/i.test(skill));
  const hrWork = !hr || /\b(?:recruit(?:ing|ment)|talent acquisition|human resources?|employee relations|hr operations|hris|people operations)\b/i.test(work);
  const softwareWork = !software || /\b(?:develop(?:ing|ment)|engineer(?:ing)?|build(?:ing)?|implement(?:ing|ation)?|maintain(?:ing)?|code|coding)\b/i.test(work);
  return { accepted: specialised.length >= 2 || (specialised.length === 1 && hrWork && softwareWork &&
      (matching.length >= 2 || /\b(?:react|typescript|node(?:\.js|js)|java|python|recruitment|talent acquisition|hris)\b/i.test(specialised[0]))),
    matching, score: specialised.length * 3 + matching.length };
}

function feedCandidate(row, provider, slug, employer, now) {
  if (provider === "ashby" && row.isListed === false) return null;
  let link = careerLink(provider === "greenhouse"
    ? "https://job-boards.greenhouse.io/" + slug + "/jobs/" + row.id
    : provider === "lever" ? row.hostedUrl : row.jobUrl);
  if (!link || link.provider !== provider || link.slug !== slug) return null;
  const location = provider === "greenhouse" ? row.location?.name : provider === "lever"
    ? (row.categories?.allLocations?.join(", ") || row.categories?.location)
    : [row.location, ...(row.secondaryLocations ?? []).map(place => place.location)].filter(Boolean).join(", ");
  const description = visibleText(clean(provider === "greenhouse" ? row.content : row.descriptionPlain));
  return {
    link, employer, title: clean(provider === "lever" ? row.text : row.title), description, location: clean(location),
    date: provider === "greenhouse" ? postingDate(row.first_published, now) : null,
    apply: careerLink(row.applyUrl),
  };
}

function matchingApplicationForm(html) {
  for (const [, attributes, fields] of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    if (/\b(?:application|apply|greenhouse)\b/i.test(attributes) &&
        /\b(?:email|first[_-]?name|resume|résumé|type=["']file)/i.test(fields) &&
        /\btype\s*=\s*["']submit["']/i.test(fields) &&
        !/<button\b[^>]*(?:\sdisabled(?:\s|=|>)|aria-disabled=["']true["'])[^>]*>\s*(?:submit|apply)/i.test(fields)) {
      return true;
    }
  }
  return false;
}

async function openCareerPage(link, budget) {
  const visited = new Set();
  for (let redirects = 0; redirects <= 3; redirects++) {
    visited.add(link.url);
    const response = await careerResponse(link.url, "text/html", budget);
    if (![301, 302, 303, 307, 308].includes(response.status)) return readCareerPage(response, link);
    const destination = response.headers.get("location");
    await response.body?.cancel();
    const next = destination && careerLink(new URL(destination, link.url).href);
    if (!next || next.key !== link.key || visited.has(next.url)) break;
    link = next;
  }
  return { status: "link_unverified" };
}

async function readCareerPage(response, link) {
  if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) {
    await response.body?.cancel();
    return { status: [404, 410].includes(response.status) ? "closed" : "link_unverified" };
  }
  const html = await readHTML(response, 1500000);
  if (!html) return { status: "link_unverified" };
  const schema = publicJobSchema(html);
  const text = visibleText(html);
  if (jobUnavailable(schema, [text], Math.floor(Date.now() / 1000)) ||
      /\b(?:job not found|opening not found|this job is no longer available)\b/i.test(text)) return { status: "closed" };
  const canonical = schema?.url ?? schema?.mainEntityOfPage?.["@id"];
  if (canonical && careerLink(new URL(canonical, link.url).href)?.key !== link.key) return { status: "link_unverified" };
  return { link, html, schema, text };
}

async function verifyCareerCandidate(candidate, criteria, now, budget) {
  try {
    const page = await openCareerPage(candidate.link, budget);
    if (page.status) return page;
    const { schema, link, text, html } = page;
    const company = clean(schema?.hiringOrganization?.name) || candidate.employer;
    const title = clean(schema?.title) || candidate.title;
    const locations = placesFromSchema(schema);
    const location = locations.join(", ") || candidate.location;
    // Greenhouse's first_published is tied to this requisition in the live
    // employer feed. Other providers still need an original date on the live page.
    const liveDate = postingDate(schema?.originalDatePosted ?? (link.provider === "ashby" ? null : schema?.datePosted), now);
    if (!schema?.originalDatePosted && !candidate.date && /\breposted\s+(?:on|today|\d+\s+\w+s?\s+ago)\b/i.test(text)) {
      return { status: "date_unverified" };
    }
    const original = candidate.date && (!liveDate || candidate.date.seconds > liveDate.seconds) ? candidate.date : liveDate;
    if (!original) return { status: "date_unverified" };
    if (original.seconds >= JOB_WINDOW_SECONDS) return { status: "stale" };
    if (!company || !title || !inCareerCities(location ?? "", criteria.cities)) return { status: "location_or_identity_unverified" };
    const description = typeof schema?.description === "string" ? visibleText(schema.description) : candidate.description || "";
    if (jobUnavailable(schema, [description], now)) return { status: "closed" };
    const fit = matchesCareerProfile(title, description, criteria);
    if (!fit.accepted) return { status: "skill_mismatch" };
    let apply = matchingApplicationForm(html) ? link.url : null;
    const action = applicationAction(html);
    const target = action?.href ? careerLink(new URL(action.href, link.url).href) : candidate.apply;
    if (!apply && target?.key === link.key && target.url !== link.url && budget.remaining > 0) {
      const additional = await openCareerPage(target, budget);
      if (!additional.status && matchingApplicationForm(additional.html)) apply = additional.link.url;
    }
    if (!apply) return { status: "application_unverified" };
    const experience = requiredExperience(schema, link.board ?? { domain: link.provider },
      new URL(link.url), title, [description]);
    const employment = coreJobDescription(description);
    const fullTimeOnly = /\b(?:\d+(?:\.\d+)?(?:\s*[-–]\s*\d+)?\s*\+?\s*years?\s+(?:of\s+)?full[ -]time|internships? (?:do not|won.t) count)\b/i.test(employment);
    const matchedRoles = criteria.experience?.roles.filter(role => matchesRole(title, role.title) || matchesRole(role.title, title)) ?? [];
    const roleMonths = matchedRoles.length === 1
      ? (fullTimeOnly ? matchedRoles[0].full_time_months : matchedRoles[0].months) : undefined;
    const years = fullTimeOnly ? (roleMonths ?? criteria.experience?.full_time_months) / 12
      : criteria.years ?? (roleMonths ?? criteria.experience?.total_months) / 12;
    const tooLittle = experience.minimum !== null && years < experience.minimum;
    const tooMuch = experience.maximum !== null && years > experience.maximum;
    if (Number.isFinite(years) && (tooLittle || tooMuch)) return { status: "experience_mismatch" };
    return { status: "verified", key: link.key, job: {
      job_title: title, company, location, job_board: link.board?.name ?? company,
      listing_url: link.url, apply_link: apply, posting_date: original.date, posting_age: original.date,
      age_seconds: original.seconds, date_source: original === candidate.date ? "employer_first_published" : "live_jobposting",
      has_application_evidence: true, required_experience: experience.label,
      minimum_years: experience.minimum, maximum_years: experience.maximum, matching_skills: fit.matching,
      skill_match_percentage: criteria.skills.length ? Math.round(100 * fit.matching.length / criteria.skills.length) : null,
      description: description.slice(0, 700) || null, recruiter_email: recruiterEmail(description), fit_score: fit.score,
      experience_match: experience.minimum === null || !Number.isFinite(years) ? "unverified" : "matches_years",
    } };
  } catch {
    return { status: "link_unverified" };
  }
}

function careerCriteria(args) {
  const months = value => Number.isInteger(value) && value >= 0 && value <= 65 * 12;
  const raw = args.experience;
  const experience = raw && months(raw.total_months) && months(raw.full_time_months) && months(raw.internship_months)
    ? { ...raw, roles: Array.isArray(raw.roles) ? raw.roles.slice(0, 10).filter(role =>
      typeof role?.title === "string" && role.title.length <= 70 && months(role.months) && months(role.full_time_months)) : [] } : null;
  return { titles: listInput(args.titles ?? [], 3, 70), skills: listInput(args.skills ?? [], 20, 45),
    years: Number.isFinite(args.years_experience) && args.years_experience >= 0 && args.years_experience <= 65
      ? args.years_experience : undefined,
    experience, cities: selectedCareerCities(args.location) };
}

async function readCompanyPage(url, budget) {
  // The reader retrieves the directory's public website while the worker's
  // outbound requests stay limited to named public service hosts.
  const response = await careerResponse("https://r.jina.ai/" + url, "text/plain", budget);
  if (!response.ok || !response.headers.get("content-type")?.includes("text/plain")) {
    await response.body?.cancel();
    throw new Error("The company page could not be read.");
  }
  return readHTML(response, 1000000);
}

async function careerSearch(args) {
  const criteria = careerCriteria(args);
  const now = Math.floor(Date.now() / 1000);
  const budget = { remaining: 45 };
  const discovery = await discoverCompanies(criteria.cities, (url, bytes) => careerJSON(url, bytes, budget),
    async (url, bytes) => {
      const response = await careerResponse(url, "text/html", budget);
      if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) {
        await response.body?.cancel();
        throw new Error("The directory page could not be read.");
      }
      return readHTML(response, bytes);
    });
  const cursor = args.cursor ?? 0;
  if (!Number.isInteger(cursor) || cursor < 0 || cursor > discovery.companies.length) throw new Error("Invalid employer search cursor.");
  const end = Math.min(discovery.companies.length, cursor + 4);
  const companies = discovery.companies.slice(cursor, end);
  const searchJobs = criteria.skills.length > 0 || criteria.titles.length > 0;

  const results = await Promise.all(companies.map(async company => {
    let career;
    try {
      career = await resolveCompanyCareers(company, url => readCompanyPage(url, budget));
      if (!career.board) return { ...career, candidates: [], openings: null };
      const { provider, slug, host } = career.board;
      const candidates = await employerCandidates([provider, slug, company.name, host], now, budget, criteria.cities);
      const matching = searchJobs ? candidates.flatMap(candidate => {
        // Feed locations can be missing or less precise than the live posting.
        if (candidate.date?.seconds >= JOB_WINDOW_SECONDS) return [];
        const fit = matchesCareerProfile(candidate.title ?? "", candidate.description ?? "", criteria);
        return fit.accepted || !candidate.description ? [{ ...candidate, score: fit.score }] : [];
      }).sort((a, b) => Number(inCareerCities(b.location, criteria.cities)) - Number(inCareerCities(a.location, criteria.cities)) ||
        b.score - a.score || Number(Boolean(b.date)) - Number(Boolean(a.date))) : [];
      const openings = candidates.filter(candidate => inCareerCities(candidate.location, criteria.cities)).length;
      return { ...career, status: "checked", openings, candidates: matching };
    } catch {
      return { company, career_page: career?.career_page ?? null, status: "unavailable", openings: null, candidates: [] };
    }
  }));
  // Take one listing from each employer first, then use the remaining
  // request budget for more listings, redirects and application checks.
  const queues = results.map(result => result.candidates).filter(queue => queue.length);
  const eligible = queues.reduce((sum, queue) => sum + queue.length, 0);
  const ordered = [];
  while (queues.some(queue => queue.length)) {
    for (const queue of queues) if (queue.length) ordered.push(queue.shift());
  }
  const checked = [];
  while (checked.length < ordered.length && budget.remaining > 0) {
    const batch = ordered.slice(checked.length, checked.length + Math.min(5, budget.remaining));
    checked.push(...await Promise.all(batch.map(candidate => verifyCareerCandidate(candidate, criteria, now, budget))));
  }
  const unique = new Map(checked.filter(result => result.job).map(result => [result.key, result.job]));
  const ranked = [...unique.values()].sort((a, b) => Number(a.age_seconds >= 86400) - Number(b.age_seconds >= 86400) ||
    b.fit_score - a.fit_score || a.age_seconds - b.age_seconds);
  const limit = Number.isInteger(args.limit) && args.limit >= 1 && args.limit <= 20 ? args.limit : 10;
  const window = [24, 72, 96].find(hours => ranked.filter(job => job.age_seconds < hours * 3600).length >= limit) ?? 96;
  const relevant = ranked.filter(job => job.age_seconds < window * 3600);
  const count = status => checked.filter(result => result.status === status).length;
  return { jobs: relevant.slice(0, limit), recommended: relevant.slice(0, limit),
    recommended_count: relevant.length, matching_count: relevant.length, window_hours: window,
    searched_employers: results.filter(result => result.status === "checked").map(result => result.company.name),
    partial_errors: results.filter(result => result.status === "unavailable").map(result => ({ company: result.company.name })),
    companies: results.map(result => ({ ...result.company, career_page: result.career_page,
      status: result.status, openings: result.openings })),
    discovery_sources: discovery.discovery_sources,
    next_cursor: end < discovery.companies.length ? end : null, employer_sources: discovery.companies.length,
    city_counts: Object.fromEntries(criteria.cities.map(city => [city, relevant.filter(job => inCareerCities(job.location, [city])).length])),
    eligible_candidates: eligible, checked_candidates: checked.length, unchecked_candidate_count: eligible - checked.length,
    date_unverified_count: count("date_unverified"), application_unverified_count: count("application_unverified"),
    link_unverified_count: count("link_unverified"), experience_mismatch_count: count("experience_mismatch") };
}

async function checkCareerLink(args) {
  const link = careerLink(args.url);
  if (!link) return { status: "unsupported_link" };
  const now = Math.floor(Date.now() / 1000);
  const criteria = careerCriteria({ location: args.location });
  const budget = { remaining: 7 };
  let candidate = { link };
  if (link.provider === "greenhouse") {
    try {
      const id = link.id;
      const row = await careerJSON("https://boards-api.greenhouse.io/v1/boards/" + link.slug + "/jobs/" + id, 450000, budget);
      if (String(row.id) === id) {
        candidate = feedCandidate(row, "greenhouse", link.slug,
          null, now) ?? { link };
        candidate.link = link;
      }
    } catch { /* The official listing can still supply its own evidence. */ }
  }
  const result = await verifyCareerCandidate(candidate, criteria, now, budget);
  if (result.job && Array.isArray(args.skills)) {
    result.job.matching_skills = jobSkills(listInput(args.skills, 20, 45), result.job.description ?? "");
  }
  return result;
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
input,textarea,select,button{font:inherit}input[type=file]{background:#f8fbf7}input[type=file]::file-selector-button{font:inherit;font-weight:650;border:0;border-radius:.35rem;background:#e0eee3;color:var(--ink);padding:.32rem .6rem;margin-right:.6rem;cursor:pointer}input,textarea,select{display:block;width:100%;border:1px solid #80988b;border-radius:.45rem;padding:.6rem .7rem;color:var(--ink);background:#fff}textarea{min-height:5.75rem;resize:vertical}button{min-height:46px;border-radius:.48rem;padding:.55rem 1rem;cursor:pointer;font-weight:700}
.primary{background:var(--green);border:1px solid var(--green);color:white}.secondary{margin-top:.55rem;background:white;border:1px solid #80988b;color:var(--ink)}button:disabled{opacity:.65;cursor:wait}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:.8rem}details{border-top:1px solid var(--line);padding-top:.75rem}summary{cursor:pointer;font-weight:650}details p{margin:.4rem 0 .6rem}
:focus-visible{outline:3px solid #ac6d23;outline-offset:3px}a{color:var(--green);font-weight:650;overflow-wrap:anywhere}#status{margin:1rem 0}.job{margin:.65rem 0}.job p,.job a{margin-top:.4rem}.job h3{font-size:1.08rem}h2{font-size:1.25rem;margin:1.1rem 0 .5rem}
@media(max-width:470px){.grid{grid-template-columns:1fr}}
</style>
</head>
<body><main>
<header><h1>Bengaluru Jobs</h1><p>Search Bengaluru and Hubballi company careers by skill. Results prioritize verified openings posted in the last 24 hours.</p></header>
<form id="search-form">
  <div><label for="resume-file">Upload résumé</label><input id="resume-file" type="file" accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" aria-describedby="file-hint file-status">
  <p class="hint" id="file-hint">PDF, Word (.docx), or text. Up to 8 MB. When skills or a job title can be read, the search starts automatically.</p>
  <p class="hint" id="file-status" role="status"></p></div>
  <div><label for="roles">Job titles</label><input id="roles" maxlength="210" placeholder="Full Stack Developer, Backend Developer" aria-describedby="roles-hint"><p class="hint" id="roles-hint">Optional when skills are provided. Enter up to three titles.</p></div>
  <div><label for="skills">Skills <span class="hint">(optional)</span></label><input id="skills" maxlength="900" placeholder="React, Node.js, TypeScript"></div>
  <div class="grid">
    <div><label for="city">Location</label><select id="city"><option value="both">Bengaluru and Hubballi</option><option>Bengaluru</option><option>HSR Layout</option><option>Hubballi</option></select></div>
    <div><label for="years">Override experience in years <span class="hint">(optional)</span></label><input id="years" type="number" min="0" max="65" step="any" inputmode="decimal" placeholder="3" aria-describedby="years-hint"><p class="hint" id="years-hint">Leave blank to use the résumé estimate when dated roles are available.</p></div>
  </div>
  <p class="hint" id="experience-summary" role="status"></p>
  <details>
    <summary>Use résumé text</summary>
    <p class="hint">Paste your résumé to fill the form and search. The résumé text stays in this browser tab.</p>
    <label for="resume">Résumé text</label><textarea id="resume" maxlength="16000"></textarea>
    <button type="button" class="secondary" id="extract">Use this résumé</button>
    <p class="hint" id="resume-status" role="status"></p>
  </details>
  <button type="submit" class="primary" id="submit">Discover companies and jobs</button>
</form>
<form id="job-link-form">
  <div><label for="job-link">Check a job link</label><input id="job-link" type="url" maxlength="1500" required placeholder="https://…" aria-describedby="job-link-hint">
  <p class="hint" id="job-link-hint">Paste a public job-detail link from a supported portal or career feed.</p></div>
  <button id="check-link" type="submit" class="secondary">Verify job link</button>
  <p id="job-link-status" role="status"></p>
  <section id="job-link-result"></section>
</form>
<p id="status" role="status" aria-live="polite"></p>
<section id="companies" aria-label="Company discovery results"></section>
<section id="results" aria-label="Job search results"></section>
</main>
<script>
${estimateResumeExperience.toString()}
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
    const title = candidateTitle(line.replace(/^\\s*[•●▪◦*]\\s*/, ""), explicit);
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
      if (!inExperience || line.length > 170) continue;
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
    .map(value => value.trim().replace(/^[-–—*]\\s*/, "").replace(/^[^:]{2,35}:\\s*/, "").replace(/\\s*&\\s*$/, ""))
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
  const document = documentCriteria(input);
  const primary = document.titles[0];
  const internship = /\\b(?:intern|internship)\\b/i;
  const establishedRole = primary && !internship.test(primary);
  const roleText = establishedRole ? input.split(/\\r?\\n/).filter(line =>
    !internship.test(line) || !candidateTitle(line)).join("\\n") : input;
  const suggestedRoles = knownRoles
    .map(([label, pattern]) => ({ label, index: roleText.search(pattern) }))
    .filter(role => role.index >= 0)
    .sort((left, right) => left.index - right.index)
    .map(role => role.label);
  const suggestedSkills = vocabulary
    .map(([label, pattern]) => ({ label, index: input.search(pattern) }))
    .filter(skill => skill.index >= 0)
    .sort((left, right) => left.index - right.index)
    .map(skill => skill.label);
  const recruitmentAliases = ["Talent Acquisition Specialist", "Recruiter", "Technical Recruiter"];
  const firstRecruitmentRole = [...document.titles, ...suggestedRoles].find(role => recruitmentAliases.includes(role));
  const canonical = suggestedRoles.filter(title =>
    (!establishedRole || !internship.test(title)) &&
    (!recruitmentAliases.includes(title) || (title === firstRecruitmentRole &&
      !(title === "Recruiter" && /\\brecruiter\\b/i.test(primary ?? "")))));
  const titles = uniqueLabels([...document.titles.filter(title => !establishedRole || !internship.test(title)), ...canonical]);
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

let resumeExperience;
function applyResume(text, note) {
  fillCriteria(text);
  resumeExperience = estimateResumeExperience(text);
  years.value = "";
  const experienceLabel = resumeExperience.total_months
    ? resumeExperience.total_months + " months total · " + resumeExperience.full_time_months +
      " months full-time · " + resumeExperience.internship_months + " months internship." : "No dated work history could be estimated.";
  document.getElementById("experience-summary").textContent = experienceLabel +
    (resumeExperience.needs_review ? " Some dates need review. You can enter an override above." : "");
  if ((roles.value || skills.value) && city.value.trim() && form.checkValidity()) {
    note.textContent = "Résumé read. Searching with the skills and experience shown below.";
    form.requestSubmit();
    return;
  }
  const missing = [];
  if (!roles.value && !skills.value) missing.push("skills or a job title");
  if (!city.value.trim()) missing.push("location");
  if (!missing.length) {
    note.textContent = "Résumé read. Check the highlighted search fields.";
    form.reportValidity();
    return;
  }
  note.textContent = "Résumé read. Fill in " + missing.join(", ") + " below, then tap Search company careers.";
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
    const meta = [job.company, job.location, source, job.posting_date].filter(Boolean).join(" · ");
    if (meta) card.append(element("p", meta, "meta"));
    if (job.required_experience) card.append(element("p", job.required_experience, "meta"));
    if (Number.isInteger(job.skill_match_percentage)) {
      card.append(element("p", job.skill_match_percentage + "% of your selected skills mentioned"));
    }
    if (job.matching_skills?.length) card.append(element("p", "Matching skills: " + job.matching_skills.join(", ")));
    if (job.description) card.append(element("p", job.description));
    if (job.recruiter_email) card.append(element("p", "Recruiter: " + job.recruiter_email));
    if (typeof job.apply_link === "string" && job.apply_link.startsWith("https://")) {
      const link = element("a", "Apply on " + job.job_board);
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
  if (titles.length > 3 || titles.some(title => title.length > 70)) {
    status.textContent = "Enter up to three job titles, each 70 characters or fewer.";
    return;
  }
  if (tags.length > 20 || tags.some(tag => tag.length > 45)) {
    status.textContent = "Enter up to 20 skills, each 45 characters or fewer.";
    return;
  }
  const criteria = { source: "careers", titles, skills: tags, location: city.value.trim() };
  if (resumeExperience?.total_months) criteria.experience = resumeExperience;
  if (years.value !== "") criteria.years_experience = Number(years.value);
  searching = true;
  submit.disabled = true;
  resumeInput.disabled = true;
  results.replaceChildren();
  const companyResults = document.getElementById("companies");
  companyResults.replaceChildren();
  status.textContent = "Discovering companies in the selected area…";
  try {
    const jobs = new Map();
    const data = { searched_employers: [], partial_errors: [], companies: [], discovery_sources: [], city_counts: {}, window_hours: 24,
      date_unverified_count: 0, application_unverified_count: 0, link_unverified_count: 0,
      experience_mismatch_count: 0, unchecked_candidate_count: 0 };
    let cursor = 0;
    do {
      const response = await fetch("/search", { method: "POST", headers: {"Content-Type":"application/json"},
        body: JSON.stringify({ ...criteria, cursor, limit: 20 }) });
      const batch = await response.json();
      if (!response.ok) throw new Error(batch.error ?? "The search failed. Try again.");
      for (const job of batch.jobs ?? []) jobs.set(job.listing_url, job);
      data.searched_employers.push(...batch.searched_employers);
      data.partial_errors.push(...batch.partial_errors);
      data.companies.push(...batch.companies);
      data.discovery_sources = batch.discovery_sources;
      for (const key of ["date_unverified_count", "application_unverified_count", "link_unverified_count",
                         "experience_mismatch_count", "unchecked_candidate_count"]) data[key] += batch[key] ?? 0;
      data.window_hours = Math.max(data.window_hours, batch.window_hours);
      cursor = batch.next_cursor;
      data.employer_sources = batch.employer_sources;
      if (cursor != null) status.textContent = "Checking employer sources… " + cursor + " of " + batch.employer_sources + " searched.";
    } while (cursor != null);
    data.recommended = [...jobs.values()].sort((a, b) => Number(a.age_seconds >= 86400) - Number(b.age_seconds >= 86400) ||
      b.fit_score - a.fit_score || a.age_seconds - b.age_seconds);
    data.recommended_count = data.recommended.length;
    if (city.value === "HSR Layout") data.city_counts["HSR Layout"] = data.recommended.filter(job => /\\bhsr\\s+(?:layout|sector)\\b/i.test(job.location)).length;
    if (city.value === "both" || city.value === "Bengaluru") data.city_counts.Bengaluru = data.recommended.filter(job => /\\b(?:bengaluru|bangalore)\\b/i.test(job.location)).length;
    if (city.value === "both" || city.value === "Hubballi") data.city_counts.Hubballi = data.recommended.filter(job => /\\b(?:hubballi|hubli)\\b/i.test(job.location)).length;
    const count = data.recommended_count;
    status.textContent = !tags.length && !titles.length ? "Company discovery complete." : count ? count + (count === 1 ? " recent match." : " recent matches.")
      : "No listings passed the posting-date and application checks within " + data.window_hours + " hours.";
    if (data.date_unverified_count) status.textContent += " Hidden " + data.date_unverified_count + " without a confirmed posting date.";
    if (data.link_unverified_count || data.application_unverified_count) status.textContent += " Some listings could not be verified on their job boards.";
    if (data.experience_mismatch_count) status.textContent += " Skipped " + data.experience_mismatch_count + " with a different experience requirement.";
    if (data.city_counts) status.textContent += " " + Object.entries(data.city_counts).map(([city, count]) => city + " " + count).join(" · ") + ".";
    status.textContent += " " + data.employer_sources + " companies discovered · " + data.searched_employers.length + " career feeds checked.";
    const unavailable = data.discovery_sources.filter(source => source.status !== "read");
    if (unavailable.length) status.textContent += " Unavailable directories: " + unavailable.map(source => source.name).join(", ") + ".";
    if (data.companies.length) {
      companyResults.append(element("h2", "Companies found"));
      const list = element("ul", "");
      const labels = {
        checked: "Career feed checked", website_missing: "Website missing",
        careers_not_found: "Careers page missing", board_unsupported: "Careers page found · feed unsupported",
        board_ambiguous: "More than one hiring board", unavailable: "Career source unavailable",
      };
      for (const company of data.companies) {
        const item = element("li", company.name + " · " + company.location + " · " + (labels[company.status] ?? company.status));
        if (company.openings !== null) item.append(document.createTextNode(" · " + company.openings + " listed openings in the selected area"));
        for (const [label, url] of [["Website", company.website], ["Careers", company.career_page]]) {
          if (!url) continue;
          const link = element("a", label);
          link.href = url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          item.append(document.createTextNode(" · "), link);
        }
        list.append(item);
      }
      companyResults.append(list);
      const credited = data.discovery_sources.filter(source => source.url && source.status === "read");
      for (const source of credited) {
        const credit = element("p", "Company directory: ", "hint");
        const link = element("a", source.name);
        link.href = source.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        credit.append(link);
        companyResults.append(credit);
      }
    }
    if (data.partial_errors?.length) status.textContent += " Some career feeds could not be read.";
    if (data.unchecked_candidate_count) status.textContent += " Some candidates were outside the verification limit.";
    showJobs("Verified recent matches", data.recommended);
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
document.getElementById("job-link-form").addEventListener("submit", async event => {
  event.preventDefault();
  const button = document.getElementById("check-link");
  const status = document.getElementById("job-link-status");
  const result = document.getElementById("job-link-result");
  button.disabled = true;
  result.replaceChildren();
  status.textContent = "Checking the original posting and application…";
  try {
    const response = await fetch("/check-link", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: document.getElementById("job-link").value.trim(), location: city.value, skills: split(skills.value) }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "Could not check the link.");
    const messages = {
      verified: "Posting date and application verified.",
      unsupported_link: "Paste a direct job-detail link from a supported career feed or job board.",
      closed: "The job is closed or the listing is no longer available.",
      stale: "The original posting date falls outside the last 96 hours.",
      date_unverified: "The original posting date could not be confirmed.",
      link_unverified: "The link could not be verified as the same live job.",
      application_unverified: "The employer’s working application could not be confirmed.",
      location_or_identity_unverified: "The live page did not confirm the job identity or a selected work location.",
    };
    status.textContent = messages[data.status] ?? "This listing could not be verified.";
    if (data.job) showJobs("Verified job", [data.job], result);
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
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
    if (path === "/search" || path === "/check-link") {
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
        if (path === "/check-link") return json(await checkCareerLink(args));
        return json(args.source === "careers" ? await careerSearch(args) : await searchResume(env, args));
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
          instructions: "For job requests with a résumé, extract the candidate's job criteria and call find_jobs_for_resume for company career feeds by default. Continue with next_cursor until it is null, then combine verified results by listing URL. Use check_job_link for a pasted public listing." });
      case "initialize":
        return rpc(id, {
          protocolVersion: ["2025-03-26", "2025-06-18", "2025-11-25", VERSION].includes(message.params?.protocolVersion)
            ? message.params.protocolVersion : VERSION,
          capabilities: { tools: {} }, serverInfo: SERVER,
        });
      case "ping":
        return rpc(id, {});
      case "tools/list":
        return rpc(id, { tools: [RESUME_SEARCH, LINKEDIN_SEARCH, NAUKRI_SEARCH, CHECK_LINK] });
      case "tools/call": {
        const name = message.params?.name;
        const board = BOARDS.get(name);
        if (!board && name !== RESUME_SEARCH.name && name !== CHECK_LINK.name) return rpcError(id, -32602, "Unknown tool.");
        const args = message.params.arguments ?? {};
        try {
          const data = board ? await search(env, args, board) : name === CHECK_LINK.name ? await checkCareerLink(args)
            : args.source === "boards" ? await searchResume(env, args) : await careerSearch(args);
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
