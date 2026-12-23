/**
 * A small client for Verizol's public REST API (https://api.verizol.ai/v1).
 *
 * Successful answers come wrapped as { data, meta }. Errors follow RFC 9457
 * (application/problem+json) with a stable `code` and a readable `detail`.
 */

export const DEFAULT_BASE_URL = "https://api.verizol.ai/v1";
export const VERSION = "0.1.0";
export const USER_AGENT = `verizol-mcp/${VERSION}`;

/** What the API reports about a call: its id and what it cost. */
export interface ApiMeta {
  request_id?: string;
  credits_charged?: number | null;
  credits_remaining?: number | null;
  sandbox?: boolean;
}

export interface ApiResult<T> {
  data: T;
  meta: ApiMeta;
}

/** An answer from the API that was not a success, or a failure to reach it. */
export class VerizolApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly requestId?: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "VerizolApiError";
  }
}

export interface ClientOptions {
  apiKey: string;
  baseUrl?: string;
  /** Replaced in tests. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

interface Problem {
  title?: string;
  detail?: string;
  code?: string;
  request_id?: string;
}

/** The website's own public API, which serves the free samples. No key, no credits. */
export const DEFAULT_SITE_API_URL = "https://api.verizol.ai/api";

/** One newly registered company or LLP, as the free feed lists it. */
export interface Incorporation {
  identifier: string;
  name: string;
  city?: string | null;
  state?: string | null;
  status?: string | null;
  incorporationDate?: string | null;
}

/**
 * Reads the newest companies and LLPs from the free feed that verizol.ai's homepage shows.
 *
 * @param limit - rows per list, 1 to 20.
 * @param options - the site API's base URL and, in tests, fetch.
 * @throws VerizolApiError when the feed cannot be read.
 */
export async function fetchLatestIncorporations(
  limit: number,
  options: { siteApiUrl?: string; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<{ companies: Incorporation[]; llps: Incorporation[] }> {
  const base = (options.siteApiUrl ?? DEFAULT_SITE_API_URL).replace(/\/+$/, "");
  const url = new URL(`${base}/listing/latest-incorporations`);
  url.searchParams.set("limit", String(limit));
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(url, {
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new VerizolApiError(`Could not reach Verizol (${reason}). Try again shortly.`, 0, "network_error");
  }
  const body = (await response.json().catch(() => null)) as {
    success?: boolean;
    data?: { companies?: Incorporation[]; llps?: Incorporation[] };
  } | null;
  if (!response.ok || !body?.success || !body.data) {
    throw new VerizolApiError("Verizol could not read the latest incorporations right now. Try again shortly.", response.status, "feed_unavailable");
  }
  return { companies: body.data.companies ?? [], llps: body.data.llps ?? [] };
}

export class VerizolClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: ClientOptions) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  /**
   * Sends one GET request.
   *
   * @param path - the path under the base URL, starting with a slash.
   * @param query - query parameters; undefined values are left out.
   * @returns the unwrapped data and the call's meta.
   * @throws VerizolApiError for any answer that is not a 2xx, and when the API cannot be reached.
   */
  async get<T>(path: string, query: Record<string, string | number | undefined> = {}): Promise<ApiResult<T>> {
    const url = new URL(this.baseUrl + path);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`,
          Accept: "application/json",
          "User-Agent": USER_AGENT,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new VerizolApiError(`Could not reach the Verizol API (${reason}). Try again shortly.`, 0, "network_error");
    }

    const body: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      const problem = (body ?? {}) as Problem;
      const retryAfter = Number(response.headers.get("retry-after"));
      throw new VerizolApiError(
        problem.detail ?? problem.title ?? `The Verizol API answered ${response.status}.`,
        response.status,
        problem.code ?? `http_${response.status}`,
        problem.request_id ?? response.headers.get("x-request-id") ?? undefined,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
      );
    }

    const wrapped = body as Partial<ApiResult<T>> | null;
    if (!wrapped || !("data" in wrapped)) {
      throw new VerizolApiError("The Verizol API sent an answer this server could not read.", response.status, "bad_response");
    }
    return { data: wrapped.data as T, meta: wrapped.meta ?? {} };
  }
}
