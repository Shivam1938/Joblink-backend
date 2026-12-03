const axios = require('axios');
const cheerio = require('cheerio');

const GENERIC_SUBDOMAINS = new Set([
  'www',
  'careers',
  'career',
  'jobs',
  'job',
  'apply',
  'boards',
  'job-boards',
  'hire',
  'hiring',
  'talent',
  'recruiting',
  'work',
  'openings',
  'join',
  'app',
  'm',
]);

const JOB_BOARD_DOMAINS = new Set([
  'linkedin',
  'indeed',
  'glassdoor',
  'greenhouse',
  'lever',
  'ashbyhq',
  'workday',
  'myworkdayjobs',
  'smartrecruiters',
  'bamboohr',
  'workable',
  'icims',
  'jobvite',
  'wellfound',
  'angel',
  'ycombinator',
  'ziprecruiter',
  'monster',
  'dice',
  'naukri',
  'instahyre',
]);

/**
 * Normalize and validate an incoming job URL.
 */
function normalizeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new Error('A valid URL is required');
  }

  let candidate = rawUrl.trim();
  if (!candidate) {
    throw new Error('A valid URL is required');
  }

  if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch (_err) {
    throw new Error('Invalid URL format');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are supported');
  }

  return parsed.toString();
}

function toTitleCase(text) {
  return text
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * Derive a clean company name from URL hostname and known ATS paths.
 */
function inferCompanyFromUrl(parsedUrl) {
  const host = parsedUrl.hostname.toLowerCase();
  const pathSegments = parsedUrl.pathname.split('/').filter(Boolean);

  // Known ATS path patterns: boards.greenhouse.io/stripe/jobs/123, jobs.lever.co/figma/abc
  if (
    (host.includes('greenhouse.io') ||
      host.includes('lever.co') ||
      host.includes('ashbyhq.com') ||
      host.includes('smartrecruiters.com') ||
      host.includes('workable.com')) &&
    pathSegments.length > 0
  ) {
    const slug = pathSegments[0];
    if (slug && !['jobs', 'job', 'v1', 'embed', 'postings'].includes(slug.toLowerCase())) {
      return toTitleCase(slug);
    }
  }

  // Workday: <company>.wd1.myworkdayjobs.com
  if (host.includes('myworkdayjobs.com')) {
    const firstLabel = host.split('.')[0];
    if (firstLabel && !GENERIC_SUBDOMAINS.has(firstLabel)) {
      return toTitleCase(firstLabel);
    }
  }

  const parts = host.split('.').filter(Boolean);
  // Strip common TLD / multi-part TLD suffixes
  let meaningful = parts.filter((part) => !GENERIC_SUBDOMAINS.has(part));
  if (meaningful.length >= 2) {
    const last = meaningful[meaningful.length - 1];
    const secondLast = meaningful[meaningful.length - 2];
    if (['com', 'org', 'net', 'io', 'co', 'ai', 'dev', 'app', 'jobs', 'tech', 'in', 'uk'].includes(last)) {
      meaningful = meaningful.slice(0, -1);
    }
    if (
      meaningful.length >= 2 &&
      ['co', 'com', 'org', 'net'].includes(secondLast) &&
      last.length === 2
    ) {
      meaningful = meaningful.slice(0, -1);
    }
  }

  const candidate = meaningful[meaningful.length - 1] || parts[0] || 'Company';
  return toTitleCase(candidate);
}

/**
 * Derive a readable fallback title from the URL path if HTML cannot be scraped.
 */
function inferTitleFromUrl(parsedUrl, fallbackCompany) {
  const segments = parsedUrl.pathname
    .split('/')
    .map((s) => decodeURIComponent(s).trim())
    .filter(Boolean);

  // Pick the most descriptive slug segment (ignore pure numeric IDs or generic words)
  const genericSegments = new Set([
    'job',
    'jobs',
    'career',
    'careers',
    'position',
    'positions',
    'opening',
    'openings',
    'posting',
    'postings',
    'view',
    'apply',
    'detail',
    'details',
    'en',
    'en-us',
  ]);

  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = segments[i];
    if (/^\d+$/.test(seg) || /^[0-9a-f-]{16,}$/i.test(seg)) continue;
    if (genericSegments.has(seg.toLowerCase())) continue;

    // Strip trailing numeric job ids like software-engineer-4829102
    const cleaned = seg.replace(/[-_]\d{4,}$/, '').replace(/\.(html|htm|php|aspx)$/i, '');
    if (cleaned.length >= 3) {
      return toTitleCase(cleaned);
    }
  }

  return `${fallbackCompany} Job Opening`;
}

function resolveUrl(baseUrl, maybeRelative) {
  if (!maybeRelative || typeof maybeRelative !== 'string') return '';
  const trimmed = maybeRelative.trim();
  if (!trimmed || trimmed.startsWith('data:')) return '';
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch (_err) {
    return '';
  }
}

function buildFaviconFallback(parsedUrl) {
  const host = parsedUrl.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1') {
    return '';
  }
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`;
}

function extractJsonLdJobPosting($) {
  const scripts = $('script[type="application/ld+json"]');
  for (let i = 0; i < scripts.length; i += 1) {
    const raw = $(scripts[i]).html();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      const queue = Array.isArray(parsed) ? [...parsed] : [parsed];
      while (queue.length > 0) {
        const item = queue.shift();
        if (!item || typeof item !== 'object') continue;
        if (Array.isArray(item['@graph'])) {
          queue.push(...item['@graph']);
        }
        const type = item['@type'];
        const isJobPosting =
          type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'));
        if (isJobPosting) {
          const org = item.hiringOrganization || {};
          const logo =
            typeof org.logo === 'string'
              ? org.logo
              : org.logo && typeof org.logo === 'object'
                ? org.logo.url || ''
                : '';
          return {
            title: typeof item.title === 'string' ? item.title.trim() : '',
            company: typeof org.name === 'string' ? org.name.trim() : '',
            logo: typeof logo === 'string' ? logo.trim() : '',
          };
        }
      }
    } catch (_err) {
      // Ignore malformed JSON-LD blocks
    }
  }
  return null;
}

function cleanText(value) {
  if (!value || typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * Parse title & company from raw title string like "Senior Engineer - Microsoft" or "PM | Stripe".
 */
function splitTitleAndCompany(rawTitle, inferredCompany) {
  const cleaned = cleanText(rawTitle);
  if (!cleaned) return { title: '', company: '' };

  const separators = [' | ', ' - ', ' — ', ' – ', ' • ', ' at '];
  for (const sep of separators) {
    const idx = cleaned.lastIndexOf(sep);
    if (idx > 2 && idx < cleaned.length - sep.length - 1) {
      const left = cleaned.slice(0, idx).trim();
      const right = cleaned.slice(idx + sep.length).trim();
      const rightLower = right.toLowerCase();

      // Strip generic job-board suffix like "| LinkedIn", "- Indeed.com"
      const isBoardSuffix = Array.from(JOB_BOARD_DOMAINS).some((board) =>
        rightLower.includes(board)
      );
      if (isBoardSuffix || rightLower === 'careers' || rightLower === 'jobs') {
        return { title: left, company: '' };
      }

      // If right looks like a company name (reasonable length), treat it as company
      if (right.length <= 45) {
        return { title: left, company: right };
      }
    }
  }

  // Handle "Company hiring Role" pattern (common on LinkedIn)
  const hiringMatch = cleaned.match(/^(.+?)\s+hiring\s+(.+)$/i);
  if (hiringMatch) {
    return {
      company: cleanText(hiringMatch[1]),
      title: cleanText(hiringMatch[2]),
    };
  }

  return { title: cleaned, company: inferredCompany || '' };
}

/**
 * Scrape Open Graph, JSON-LD, and HTML metadata from a job URL,
 * with clean domain-based fallbacks when scraping fails or is blocked.
 */
async function scrapeJobMetadata(rawUrl) {
  const normalizedUrl = normalizeUrl(rawUrl);
  const parsedUrl = new URL(normalizedUrl);
  const domainCompany = inferCompanyFromUrl(parsedUrl);
  const fallbackLogo = buildFaviconFallback(parsedUrl);

  const fallback = {
    url: normalizedUrl,
    title: inferTitleFromUrl(parsedUrl, domainCompany),
    company: domainCompany,
    companyLogo: fallbackLogo,
    scraped: false,
  };

  try {
    const timeoutMs = Number(process.env.SCRAPER_TIMEOUT_MS) || 8000;
    const response = await axios.get(normalizedUrl, {
      timeout: timeoutMs,
      maxRedirects: 5,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      validateStatus: (status) => status >= 200 && status < 400,
    });

    const contentType = String(response.headers['content-type'] || '');
    if (!contentType.includes('html') && typeof response.data !== 'string') {
      return fallback;
    }

    const $ = cheerio.load(response.data);
    const jsonLd = extractJsonLdJobPosting($);

    const ogTitle = cleanText($('meta[property="og:title"]').attr('content'));
    const twitterTitle = cleanText($('meta[name="twitter:title"]').attr('content'));
    const docTitle = cleanText($('title').first().text());
    const h1Title = cleanText($('h1').first().text());
    const ogSiteName = cleanText($('meta[property="og:site_name"]').attr('content'));

    const rawTitle = (jsonLd && jsonLd.title) || ogTitle || twitterTitle || docTitle || h1Title;
    const split = splitTitleAndCompany(rawTitle, '');

    let title = (jsonLd && jsonLd.title) || split.title || rawTitle || fallback.title;
    let company =
      (jsonLd && jsonLd.company) ||
      split.company ||
      (ogSiteName && !JOB_BOARD_DOMAINS.has(ogSiteName.toLowerCase()) ? ogSiteName : '') ||
      domainCompany;

    // Clean overly generic titles
    if (!title || title.length < 2) {
      title = fallback.title;
    }
    if (!company || company.length < 2) {
      company = domainCompany;
    }

    const iconHref =
      (jsonLd && jsonLd.logo) ||
      $('link[rel="apple-touch-icon"]').attr('href') ||
      $('link[rel="icon"]').attr('href') ||
      $('link[rel="shortcut icon"]').attr('href') ||
      $('meta[property="og:image"]').attr('content') ||
      $('meta[name="twitter:image"]').attr('content') ||
      '';

    const resolvedLogo = resolveUrl(normalizedUrl, iconHref) || fallbackLogo;

    return {
      url: normalizedUrl,
      title,
      company,
      companyLogo: resolvedLogo,
      scraped: true,
    };
  } catch (_err) {
    return fallback;
  }
}

module.exports = {
  normalizeUrl,
  inferCompanyFromUrl,
  inferTitleFromUrl,
  scrapeJobMetadata,
};
