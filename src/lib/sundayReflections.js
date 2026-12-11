const WORDPRESS_SITE_URL = import.meta.env.VITE_WORDPRESS_SITE_URL || 'https://blog.linwilder.com';
const WORDPRESS_CATEGORY = import.meta.env.VITE_WORDPRESS_CATEGORY || '';

// In production, reads go through /api/wp, which keeps a cached copy of the
// WordPress answers on Vercel so readers don't wait on the blog's host. If the
// proxy fails for any reason, the page asks WordPress directly instead.
const USE_PROXY = import.meta.env.PROD;
const PROXY_TIMEOUT_MS = 15000;

// Only what the cards render. Embedding every post's categories and tags
// (wp:term) and the full post body made a page of 6 posts about 730 KB, most of
// it Yoast SEO metadata repeated on each embedded term.
const POST_FIELDS = 'id,slug,title,excerpt,date,date_gmt,link,categories,_links,_embedded';
const POST_EMBEDS = 'author,wp:featuredmedia';

const CATEGORIES_ERROR =
  'Failed to load WordPress categories. If this app is hosted on a different domain, WordPress CORS may need to be enabled.';
const POSTS_ERROR =
  'Failed to load WordPress posts directly. If this app is hosted on a different domain, WordPress CORS may need to be enabled.';

const ALLOWED_CATEGORIES = [
  'atheism',
  'Christianity',
  'doberman',
  'Dogs',
  'fear',
  'Happiness',
  'Books',
  'historical fiction',
  'I, Claudia',
  'medical mystery',
  'Movies',
  'music',
  'My Name is Saul',
  'peace',
  'thanksgiving',
  'Work',
  'Writing',
  'public speaking',
  'Prayer',
  'politics',
];

const ALLOWED_CATEGORIES_LOWER = new Set(ALLOWED_CATEGORIES.map((n) => n.toLowerCase()));

let allCategoriesPromise = null;
const postsPagePromiseCache = new Map();

function decodeHtmlEntities(input = '') {
  return input
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&hellip;/g, '...')
    .replace(/&nbsp;/g, ' ');
}

function repairMojibake(input = '') {
  return input
    .replace(/Ã¢â‚¬â„¢/g, "'")
    .replace(/Ã¢â‚¬Å“/g, '"')
    .replace(/Ã¢â‚¬Â/g, '"')
    .replace(/Ã¢â‚¬Â¦/g, '...')
    .replace(/Ã¢â‚¬â€/g, '-')
    .replace(/Ã¢â‚¬â€œ/g, '-')
    .replace(/Ã‚/g, '');
}

function stripHtml(input = '') {
  return repairMojibake(decodeHtmlEntities(input))
    .replace(/<[^>]*>/g, ' ')
    .replace(/\[\s*\.\.\.\s*\]/g, '...')
    .replace(/\s+/g, ' ')
    .trim();
}

function toHttps(url) {
  if (!url) return null;
  return url.replace(/^http:\/\//i, 'https://');
}

function getFeaturedImage(post) {
  return toHttps(post?._embedded?.['wp:featuredmedia']?.[0]?.source_url ?? null);
}

function getAuthor(post) {
  return post?._embedded?.author?.[0]?.name ?? 'Admin';
}

function formatDate(dateValue) {
  if (!dateValue) {
    return '';
  }

  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(dateValue));
}

function normalizePost(post, categoryNamesById) {
  const publishedAt = post.date_gmt ? `${post.date_gmt}Z` : post.date;
  const categories = (post.categories ?? [])
    .map((id) => categoryNamesById.get(id))
    .filter(Boolean);

  return {
    id: post.id,
    slug: post.slug,
    title: stripHtml(post.title?.rendered ?? ''),
    excerpt: stripHtml(post.excerpt?.rendered ?? ''),
    author: getAuthor(post),
    dateIso: publishedAt,
    dateDisplay: formatDate(publishedAt),
    url: toHttps(post.link),
    category: categories[0] ?? 'Uncategorized',
    categories,
    featuredImage: getFeaturedImage(post),
  };
}

async function fetchWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function requestWordPress(resource, params) {
  const query = new URLSearchParams(params);

  if (USE_PROXY) {
    try {
      const response = await fetchWithTimeout(
        `/api/wp?resource=${resource}&${query}`,
        PROXY_TIMEOUT_MS,
      );

      if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
        return response;
      }
    } catch {
      // The direct request below is the fallback.
    }
  }

  const url = new URL(`/wp-json/wp/v2/${resource}`, WORDPRESS_SITE_URL);
  url.search = query.toString();

  return fetch(url);
}

async function fetchJson(resource, params, errorMessage) {
  const response = await requestWordPress(resource, params);

  if (!response.ok) {
    throw new Error(errorMessage);
  }

  return { data: await response.json(), headers: response.headers };
}

function loadAllCategories() {
  if (!allCategoriesPromise) {
    const params = { per_page: '100', orderby: 'name', order: 'asc', _fields: 'id,name,count' };

    allCategoriesPromise = fetchJson('categories', { ...params, page: '1' }, CATEGORIES_ERROR)
      .then(async ({ data, headers }) => {
        const totalPages = Number(headers.get('x-wp-totalpages') ?? '1');
        const remainingPages = await Promise.all(
          Array.from({ length: Math.max(totalPages - 1, 0) }, (_, index) =>
            fetchJson('categories', { ...params, page: String(index + 2) }, CATEGORIES_ERROR).then(
              (result) => result.data,
            ),
          ),
        );

        return data.concat(...remainingPages);
      })
      .catch((error) => {
        allCategoriesPromise = null;
        throw error;
      });
  }

  return allCategoriesPromise;
}

async function loadCategoryNamesById() {
  const categories = await loadAllCategories();
  return new Map(categories.map((category) => [category.id, category.name]));
}

async function fetchCategoryId(categoryName) {
  if (!categoryName || categoryName === 'All') {
    return null;
  }

  if (WORDPRESS_CATEGORY && categoryName === WORDPRESS_CATEGORY) {
    return null;
  }

  const categories = await loadAllCategories();
  const exactMatch = categories.find(
    (category) => category.name?.toLowerCase() === categoryName.toLowerCase(),
  );

  if (!exactMatch) {
    throw new Error(`WordPress category "${categoryName}" was not found.`);
  }

  return exactMatch.id;
}

export async function loadSundayReflectionCategories() {
  const categories = await loadAllCategories();

  if (WORDPRESS_CATEGORY) {
    return ['All', WORDPRESS_CATEGORY];
  }

  const names = categories
    .map((category) => category.name)
    .filter(Boolean)
    .filter((name) => ALLOWED_CATEGORIES_LOWER.has(name.toLowerCase()))
    .sort((a, b) => {
      const ia = ALLOWED_CATEGORIES.findIndex((c) => c.toLowerCase() === a.toLowerCase());
      const ib = ALLOWED_CATEGORIES.findIndex((c) => c.toLowerCase() === b.toLowerCase());
      return ia - ib;
    })
    .map((name) => name.replace(/\b\w/g, (c) => c.toUpperCase()));

  return ['All', ...names];
}

export async function loadSundayReflectionsPage({ page = 1, perPage = 6, category = 'All' } = {}) {
  const resolvedCategory = WORDPRESS_CATEGORY || category;
  const cacheKey = `${resolvedCategory}|${page}|${perPage}`;

  if (!postsPagePromiseCache.has(cacheKey)) {
    const promise = (async () => {
      const categoryId = await fetchCategoryId(resolvedCategory);
      const params = {
        per_page: String(perPage),
        page: String(page),
        _embed: POST_EMBEDS,
        _fields: POST_FIELDS,
      };

      if (categoryId) {
        params.categories = String(categoryId);
      }

      const [categoryNamesById, { data, headers }] = await Promise.all([
        loadCategoryNamesById().catch(() => new Map()),
        fetchJson('posts', params, POSTS_ERROR),
      ]);

      return {
        totalPages: Number(headers.get('x-wp-totalpages') ?? '1'),
        totalPosts: Number(headers.get('x-wp-total') ?? '0'),
        posts: data.map((post) => normalizePost(post, categoryNamesById)),
      };
    })();

    promise.catch(() => postsPagePromiseCache.delete(cacheKey));
    postsPagePromiseCache.set(cacheKey, promise);
  }

  return postsPagePromiseCache.get(cacheKey);
}
