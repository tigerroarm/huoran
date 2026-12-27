import {
	PUBLIC_DEMO_OFFLINE_ASSET_EXTENSIONS,
	PUBLIC_DEMO_OFFLINE_COMMIT_PATH,
	PUBLIC_DEMO_OFFLINE_META_CACHE,
	PUBLIC_DEMO_OFFLINE_PAGES,
	PUBLIC_DEMO_OFFLINE_STATIC_PREFIXES,
	PUBLIC_DEMO_OFFLINE_TASK_CACHE_PREFIX,
} from "./public-demo-offline";

/**
 * `/demo/sw.js` 的静态源码。
 *
 * 约束：只监听白名单公开示范页与同源构建静态资源；只做网络优先，只有 fetch
 * 本身因离线失败时才读取已原子提交的快照；绝不在 fetch 中写入缓存，也不代理
 * RSC、未知查询串、私有页面、API、下载页或非 GET 请求。
 */
export const PUBLIC_DEMO_SW_SOURCE = `/* 豁然公开示范课离线 Service Worker：仅白名单、网络优先、显式快照回退。 */
const META_CACHE = ${JSON.stringify(PUBLIC_DEMO_OFFLINE_META_CACHE)};
const TASK_CACHE_PREFIX = ${JSON.stringify(PUBLIC_DEMO_OFFLINE_TASK_CACHE_PREFIX)};
const COMMIT_PATH = ${JSON.stringify(PUBLIC_DEMO_OFFLINE_COMMIT_PATH)};
const ALLOWED_PAGES = ${JSON.stringify(PUBLIC_DEMO_OFFLINE_PAGES)};
const STATIC_PREFIXES = ${JSON.stringify(PUBLIC_DEMO_OFFLINE_STATIC_PREFIXES)};
const ASSET_EXTENSIONS = ${JSON.stringify(PUBLIC_DEMO_OFFLINE_ASSET_EXTENSIONS)};
const ORIGIN = self.location.origin;
const COMMIT_URL = ORIGIN + COMMIT_PATH;
const PAGE_KEYS = new Set(ALLOWED_PAGES);

function hasAllowedDeploymentQuery(url) {
  if (url.search === "") return true;
  if (!url.search.startsWith("?dpl=")) return false;
  const value = url.search.slice("?dpl=".length);
  return value.length > 0 && value.length <= 256 && /^[A-Za-z0-9._-]+$/.test(value);
}

function isAllowedPage(url) {
  if (url.origin !== ORIGIN) return false;
  return PAGE_KEYS.has(url.pathname + url.search);
}

function extensionOf(pathname) {
  const slash = pathname.lastIndexOf("/");
  const name = slash >= 0 ? pathname.slice(slash + 1) : pathname;
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function isAllowedAsset(url) {
  if (url.origin !== ORIGIN || url.username || url.password || url.hash) return false;
  if (!hasAllowedDeploymentQuery(url)) return false;
  let rest = null;
  for (const prefix of STATIC_PREFIXES) {
    if (url.pathname.startsWith(prefix)) {
      rest = url.pathname.slice(prefix.length);
      break;
    }
  }
  if (!rest || !/^[A-Za-z0-9._/-]+$/.test(rest)) return false;
  const segments = rest.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return false;
  return ASSET_EXTENSIONS.indexOf(extensionOf(url.pathname)) !== -1;
}

function isRscRequest(request) {
  const headers = request.headers;
  if (!headers || typeof headers.get !== "function") return false;
  return (
    headers.get("RSC") === "1" ||
    Boolean(headers.get("Next-Router-State-Tree")) ||
    Boolean(headers.get("Next-Router-Prefetch"))
  );
}

function isOwnTaskCache(name) {
  return typeof name === "string" && name.startsWith(TASK_CACHE_PREFIX);
}

async function readCommit() {
  try {
    if (!(await caches.has(META_CACHE))) return null;
    const meta = await caches.open(META_CACHE);
    const response = await meta.match(COMMIT_URL);
    if (!response) return null;
    const data = await response.json();
    if (!data || data.version !== 1) return null;
    const names = [];
    if (isOwnTaskCache(data.active)) names.push(data.active);
    if (isOwnTaskCache(data.previous) && data.previous !== data.active) names.push(data.previous);
    return names;
  } catch {
    return null;
  }
}

async function matchCached(href) {
  const names = await readCommit();
  if (!names || names.length === 0) return null;
  for (const name of names) {
    try {
      if (!(await caches.has(name))) continue;
      const cache = await caches.open(name);
      const hit = await cache.match(href);
      if (hit) return hit;
    } catch {
      // 单个快照读取失败时继续尝试其他已提交快照。
    }
  }
  return null;
}

async function handleRequest(request, url) {
  try {
    return await fetch(request);
  } catch (error) {
    if (request.signal && request.signal.aborted) throw error;
    if (error && error.name === "AbortError") throw error;
    const cached = await matchCached(url.href);
    if (cached) return cached;
    throw error;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (!request || request.method !== "GET") return;
  if (isRscRequest(request)) return;
  let url;
  try {
    url = new URL(request.url, ORIGIN);
  } catch {
    return;
  }
  if (!isAllowedPage(url) && !isAllowedAsset(url)) return;
  event.respondWith(handleRequest(request, url));
});
`;
