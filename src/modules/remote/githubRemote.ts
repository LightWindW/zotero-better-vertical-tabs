/**
 * GitHub 远程数据公共设施。
 *
 * changelog 面板、首选项「新功能介绍」、版本检查此前各自实现了一份 GitHub
 * API 请求，以及「10 分钟缓存 + 失败 60s 冷却 + 在途请求去重」。这里集中成
 * 一份共享件，调用方只保留各自的解析 / 合并逻辑。
 *
 * - 统一走 GitHub API（`api.github.com`）：`raw.githubusercontent.com` 在部分
 *   网络下 DNS 不可用。
 * - 请求失败（网络 / 非 2xx / 空响应）一律 reject，由调用方回退本地数据。
 * - loader 的成功缓存与失败冷却按实例隔离，多个数据源互不影响。
 */

export const GITHUB_REPO = "LightWindW/zotero-better-vertical-tabs";
export const GITHUB_BRANCH = "main";
export const GITHUB_API_BASE = `https://api.github.com/repos/${GITHUB_REPO}`;
export const GITHUB_WEB_BASE = `https://github.com/${GITHUB_REPO}`;
export const GITHUB_RELEASES_PAGE = `${GITHUB_WEB_BASE}/releases`;

/** contents API 返回文件原文时要求的 Accept。 */
export const GITHUB_RAW_ACCEPT = "application/vnd.github.raw";
/** GitHub REST API（JSON）要求的 Accept。 */
export const GITHUB_JSON_ACCEPT = "application/vnd.github+json";

/** 远程数据成功缓存时长（changelog / features 一致）。 */
export const REMOTE_CACHE_TTL_MS = 10 * 60 * 1000;
/** 远程数据失败后的冷却时长，避免断网时反复重试。 */
export const REMOTE_FAILURE_COOLDOWN_MS = 60 * 1000;

const REQUEST_TIMEOUT_MS = 10000;

type GithubRequestOptions = NonNullable<
  Parameters<typeof Zotero.HTTP.request>[2]
>;

/** GitHub contents API 的 raw 文件地址。 */
export function githubContentsUrl(repoPath: string): string {
  return `${GITHUB_API_BASE}/contents/${repoPath}?ref=${GITHUB_BRANCH}`;
}

/**
 * 拉取仓库内一个文件的原文（contents API + raw Accept）。
 * 空响应视为失败（GitHub 偶尔返回 200 空体）。
 */
export async function fetchGithubRaw(repoPath: string): Promise<string> {
  const xhr = await Zotero.HTTP.request("GET", githubContentsUrl(repoPath), {
    timeout: REQUEST_TIMEOUT_MS,
    noCache: true,
    errorDelayMax: 0,
    headers: { Accept: GITHUB_RAW_ACCEPT },
  });
  const text = xhr.responseText;
  if (!text) throw new Error(`empty remote file: ${repoPath}`);
  return text;
}

/**
 * 请求任意 GitHub API URL 并返回解析后的 JSON。
 * `errorDelayMax` 只在调用方显式给出时透传，保持各调用点原有参数不变
 * （contents/releases 请求为 0；`releases/latest` 保持 Zotero 默认）。
 */
export async function fetchGithubJson<T>(
  url: string,
  options: { errorDelayMax?: number } = {},
): Promise<T> {
  const requestOptions: GithubRequestOptions = {
    responseType: "json",
    timeout: REQUEST_TIMEOUT_MS,
    noCache: true,
    headers: { Accept: GITHUB_JSON_ACCEPT },
  };
  if (options.errorDelayMax !== undefined) {
    requestOptions.errorDelayMax = options.errorDelayMax;
  }
  const xhr = await Zotero.HTTP.request("GET", url, requestOptions);
  return xhr.response as T;
}

export interface CachedLoaderOptions<T> {
  /** 拉取并校验一次远程数据；抛错表示失败。 */
  load: () => Promise<T>;
  /** 成功结果缓存时长。 */
  ttlMs: number;
  /** 失败后的冷却时长。 */
  cooldownMs: number;
  /** 冷却期内的错误文案（默认 "remote-fetch-cooldown"）。 */
  cooldownError?: string;
}

/**
 * 把远程加载函数包成「成功 TTL 缓存 + 失败冷却 + 在途去重」的 loader。
 *
 * 行为与原先 changelog / features 各自的实现一致：
 * 1. 成功结果在 ttlMs 内直接返回缓存，不发请求；
 * 2. 同一时刻只允许一个在途请求，并发调用共享同一个 Promise——features 侧
 *    原先缺这一步，快速开关弹窗会并发多轮请求；两处现在统一具备；
 * 3. load 抛错时记录失败时间，cooldownMs 内的调用立即 reject、不再发请求，
 *    冷却过后可重试；失败不会写入成功缓存；
 * 4. 失败不会清除已缓存的旧数据（缓存过期后不再返回，与旧实现一致）。
 */
export function createCachedLoader<T>(
  options: CachedLoaderOptions<T>,
): () => Promise<T> {
  const { load, ttlMs, cooldownMs } = options;
  const cooldownError = options.cooldownError ?? "remote-fetch-cooldown";
  let cache: { at: number; value: T } | null = null;
  let lastFailureAt = 0;
  let inFlight: Promise<T> | null = null;

  return () => {
    if (cache && Date.now() - cache.at < ttlMs) {
      return Promise.resolve(cache.value);
    }
    if (inFlight) return inFlight;
    if (Date.now() - lastFailureAt < cooldownMs) {
      return Promise.reject(new Error(cooldownError));
    }

    const request = load()
      .then((value) => {
        cache = { at: Date.now(), value };
        return value;
      })
      .catch((error: unknown) => {
        lastFailureAt = Date.now();
        throw error;
      })
      .finally(() => {
        inFlight = null;
      });
    inFlight = request;
    return request;
  };
}
