type JsonObject = Record<string, unknown>;

const DEFAULT_BASE_URL = "https://xquik.com";
const DEFAULT_TIMEOUT_MS = 30_000;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }
  if (typeof value === "number" || typeof value === "bigint") {
    return String(value);
  }
  return undefined;
}

function arrayFrom(source: JsonObject, keys: string[]): unknown[] | undefined {
  for (const key of keys) {
    const value = source[key];
    if (Array.isArray(value)) {
      return value;
    }
  }
  return undefined;
}

function objectFrom(source: JsonObject, keys: string[]): JsonObject | undefined {
  for (const key of keys) {
    const value = source[key];
    if (isObject(value)) {
      return value;
    }
  }
  return undefined;
}

function getApiKey(): string {
  return process.env.HERMES_TWEET_API_KEY || process.env.XQUIK_API_KEY || "";
}

function hasTwitterCredentials(): boolean {
  return Boolean(
    process.env.TWITTER_API_KEY &&
      process.env.TWITTER_API_KEY_SECRET &&
      process.env.TWITTER_ACCESS_TOKEN &&
      process.env.TWITTER_ACCESS_TOKEN_SECRET,
  );
}

function getBaseUrl(): string {
  return (
    process.env.HERMES_TWEET_BASE_URL ||
    process.env.XQUIK_BASE_URL ||
    DEFAULT_BASE_URL
  ).replace(/\/+$/, "");
}

function getTimeoutMs(): number {
  const raw = process.env.HERMES_TWEET_TIMEOUT_MS || process.env.XQUIK_TIMEOUT_MS;
  if (!raw) {
    return DEFAULT_TIMEOUT_MS;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TIMEOUT_MS;
}

function buildHeaders(): Record<string, string> {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new Error("Hermes Tweet read backend requires HERMES_TWEET_API_KEY or XQUIK_API_KEY");
  }
  if (apiKey.startsWith("xq_")) {
    return { "x-api-key": apiKey };
  }
  return { authorization: `Bearer ${apiKey}` };
}

function buildUrl(path: string, query?: Record<string, string | number | boolean | undefined>): URL {
  const url = new URL(path, `${getBaseUrl()}/`);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

async function requestHermes(
  path: string,
  query?: Record<string, string | number | boolean | undefined>,
): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), getTimeoutMs());

  try {
    const response = await fetch(buildUrl(path, query), {
      method: "GET",
      headers: buildHeaders(),
      signal: controller.signal,
    });
    const text = await response.text();
    const payload = text ? JSON.parse(text) as unknown : {};
    if (!response.ok) {
      throw new Error(`Hermes Tweet request failed with HTTP ${response.status}: ${text}`);
    }
    return payload;
  } finally {
    clearTimeout(timeout);
  }
}

function unwrapSingle(payload: unknown): unknown {
  if (!isObject(payload)) {
    return payload;
  }
  return objectFrom(payload, ["tweet", "post", "user", "data", "result"]) ?? payload;
}

function extractItems(payload: unknown): unknown[] {
  if (Array.isArray(payload)) {
    return payload;
  }
  if (!isObject(payload)) {
    return [];
  }
  const direct = arrayFrom(payload, ["tweets", "posts", "users", "results", "items", "data"]);
  if (direct) {
    return direct;
  }
  const nested = objectFrom(payload, ["data", "result"]);
  if (nested) {
    return extractItems(nested);
  }
  return [payload];
}

function withMessage(result: unknown[], message: string): string {
  return JSON.stringify({ result, message });
}

export function shouldUseHermesReadBackend(): boolean {
  const configured = (process.env.X_V2_READ_BACKEND || "").toLowerCase();
  if (configured === "hermes" || configured === "xquik") {
    return true;
  }
  if (configured === "x" || configured === "twitter") {
    return false;
  }
  return !hasTwitterCredentials() && Boolean(getApiKey());
}

export async function getHermesUserTweets(
  userId: string,
  paginationToken?: string,
  exclude?: ("retweets" | "replies")[],
): Promise<string> {
  const payload = await requestHermes(`/api/v1/x/users/${encodeURIComponent(userId)}/tweets`, {
    cursor: paginationToken,
    includeReplies: exclude?.includes("replies") ? false : undefined,
  });
  return withMessage(extractItems(payload), "Tweets fetched successfully");
}

export async function getHermesTweet(tweetId: string): Promise<unknown> {
  return unwrapSingle(await requestHermes(`/api/v1/x/tweets/${encodeURIComponent(tweetId)}`));
}

export async function getHermesUserMentions(
  userId: string,
  paginationToken?: string,
): Promise<unknown[]> {
  return extractItems(
    await requestHermes(`/api/v1/x/users/${encodeURIComponent(userId)}/mentions`, {
      cursor: paginationToken,
    }),
  );
}

export async function getHermesUserByUsername(username: string): Promise<unknown> {
  return unwrapSingle(await requestHermes(`/api/v1/x/users/${encodeURIComponent(username.replace(/^@/, ""))}`));
}

export async function searchHermesTweets(query: string, maxResults = 10): Promise<unknown[]> {
  return extractItems(
    await requestHermes("/api/v1/x/tweets/search", {
      q: query,
      limit: maxResults,
    }),
  );
}
