/**
 * The Verizol MCP server: four read-only tools over Verizol's public API.
 *
 * Every tool spends the caller's own API credits at the API's normal prices
 * (a lookup costs 1 credit, a search with a match 2; failed calls and empty
 * searches are free). The server keeps no data and no state between calls.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { VERSION, VerizolApiError, VerizolClient, type ApiMeta, type ClientOptions } from "./client.js";
import { parseCin, parseDin, parseLlpin, type Parsed } from "./identifiers.js";
import { directorUrl, companyUrl, llpUrl } from "./links.js";

const SITE = "https://verizol.ai";
const KEYS_PAGE = `${SITE}/userApiKeys`;
const CREDITS_PAGE = `${SITE}/mca-data-api`;

export interface ServerOptions extends Partial<ClientOptions> {
  /** Missing when VERIZOL_API_KEY is not set: the server still starts, and every tool explains how to add one. */
  apiKey?: string;
}

/** Answers that the assistant reads: plain text, the record as JSON, and what the call cost. */
function success(summary: string, record: unknown, meta: ApiMeta): CallToolResult {
  return { content: [{ type: "text", text: `${summary}\n\n${JSON.stringify(record, null, 2)}\n\n${costLine(meta)}` }] };
}

function failure(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function costLine(meta: ApiMeta): string {
  if (meta.sandbox) return "Sandbox key: sample data with contact details masked; no credits used.";
  const parts: string[] = [];
  if (meta.credits_charged != null) parts.push(`Credits used: ${meta.credits_charged}.`);
  if (meta.credits_remaining != null) parts.push(`Credits left: ${meta.credits_remaining}.`);
  return parts.join(" ") || "Source: Verizol (MCA records).";
}

/**
 * Turns an API error into one sentence the assistant can act on.
 *
 * @param error - what the call threw.
 * @param notFound - what to say when the record does not exist.
 */
export function explainError(error: unknown, notFound: string): string {
  if (!(error instanceof VerizolApiError)) {
    return `Something went wrong calling Verizol: ${error instanceof Error ? error.message : String(error)}`;
  }
  const ref = error.requestId ? ` (request ${error.requestId})` : "";
  switch (true) {
    case error.status === 401:
      return `${error.message} Create a key at ${KEYS_PAGE} and set it as VERIZOL_API_KEY in this MCP server's settings.`;
    case error.status === 402:
      return `${error.message} Add API credits at ${CREDITS_PAGE}.${ref}`;
    case error.status === 403:
      return `${error.message}${ref}`;
    case error.status === 404:
      return notFound;
    case error.status === 429:
      return error.retryAfterSeconds
        ? `Rate limited by Verizol. Try again in ${error.retryAfterSeconds} seconds.`
        : `Rate limited by Verizol. Wait a minute and try again.`;
    default:
      return `${error.message}${ref}`;
  }
}

const NO_KEY = `No Verizol API key is set. Create one at ${KEYS_PAGE} (sandbox keys start with vz_test_ and are free), then set it as VERIZOL_API_KEY in this MCP server's settings and restart the assistant.`;

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

interface CompanyRecord {
  cin: string;
  company_name?: string | null;
  status?: string | null;
  directors?: unknown[];
}
interface LlpRecord {
  llpin: string;
  llp_name?: string | null;
  status?: string | null;
}
interface DirectorRecord {
  din: string;
  name?: string | null;
  linked_companies_total?: number | null;
}
interface SearchMatch {
  value: string;
  label: string;
  type: "company" | "llp";
}

/**
 * Builds the server with its tools registered.
 *
 * @param options - the API key, and for tests a base URL and fetch.
 */
export function createServer(options: ServerOptions = {}): McpServer {
  const server = new McpServer(
    { name: "verizol", title: "Verizol", version: VERSION },
    {
      instructions:
        "Verizol gives Indian company, LLP and director data from MCA records. " +
        "When the user gives a name, call search_companies first to get the CIN or LLPIN, then get_company or get_llp. " +
        "get_company already lists the directors with their DINs; call get_director for a director's other companies. " +
        "Each call spends the user's Verizol API credits, so do not repeat a lookup you already have.",
    },
  );

  const client = options.apiKey
    ? new VerizolClient({ apiKey: options.apiKey, baseUrl: options.baseUrl, fetch: options.fetch, timeoutMs: options.timeoutMs })
    : null;

  /** Runs one lookup with the shared checks: a key is set and the identifier reads. */
  async function lookup<T>(parsed: Parsed, path: (id: string) => string, notFound: (id: string) => string, render: (data: T, meta: ApiMeta) => CallToolResult): Promise<CallToolResult> {
    if (!client) return failure(NO_KEY);
    if (!parsed.ok) return failure(parsed.message);
    try {
      const { data, meta } = await client.get<T>(path(parsed.value));
      return render(data, meta);
    } catch (error) {
      return failure(explainError(error, notFound(parsed.value)));
    }
  }

  server.registerTool(
    "search_companies",
    {
      title: "Search companies and LLPs by name",
      description:
        "Find Indian companies and LLPs whose registered names match a query, to get their CIN or LLPIN. " +
        "Names that start with the query come first. Returns up to `limit` matches (default 5, at most 10), each with " +
        "value (the CIN or LLPIN), label (the registered name) and type (company or llp). " +
        "Costs 2 Verizol API credits when something matches; no match is free.",
      inputSchema: {
        name: z.string().trim().min(2).max(120).describe("Part of the company or LLP name, e.g. 'infosys' or 'falcon access'"),
        limit: z.number().int().min(1).max(10).optional().describe("How many matches to return, 1 to 10. Default 5."),
      },
      annotations: { ...readOnly, title: "Search companies and LLPs by name" },
    },
    async ({ name, limit }) => {
      if (!client) return failure(NO_KEY);
      try {
        const { data, meta } = await client.get<SearchMatch[]>("/search/companies", { name, limit });
        if (data.length === 0) {
          return { content: [{ type: "text", text: `No company or LLP name matches "${name}". Try a shorter or different part of the name. (No credits used.)` }] };
        }
        const matches = data.map((m) => ({
          ...m,
          profile_url: m.type === "llp" ? llpUrl(m.value, m.label) : companyUrl(m.value, m.label),
        }));
        return success(`${data.length} match${data.length === 1 ? "" : "es"} for "${name}":`, matches, meta);
      } catch (error) {
        return failure(explainError(error, `No company or LLP name matches "${name}".`));
      }
    },
  );

  server.registerTool(
    "get_company",
    {
      title: "Get a company by CIN",
      description:
        "Master data for an Indian company from MCA records, by its 21-character CIN: name, status, incorporation date, " +
        "category, class, ROC, listed or not, activity, authorised and paid-up capital, state, district, registered " +
        "address and contact, current directors (DIN, name, designation, appointment date; up to 50) and when the " +
        "record was last updated. Costs 1 Verizol API credit. If you only have a name, call search_companies first.",
      inputSchema: {
        cin: z.string().describe("The company's CIN, e.g. L85110KA1981PLC013115"),
      },
      annotations: { ...readOnly, title: "Get a company by CIN" },
    },
    async ({ cin }) =>
      lookup<CompanyRecord>(
        parseCin(cin),
        (id) => `/companies/${encodeURIComponent(id)}`,
        (id) => `No company with CIN ${id} is in Verizol's records. Check the CIN, or find it with search_companies.`,
        (data, meta) =>
          success(
            `${data.company_name ?? data.cin} (${data.cin})${data.status ? `, ${data.status}` : ""}. ` +
              `${data.directors?.length ?? 0} director${data.directors?.length === 1 ? "" : "s"} listed.`,
            { ...data, profile_url: companyUrl(data.cin, data.company_name) },
            meta,
          ),
      ),
  );

  server.registerTool(
    "get_llp",
    {
      title: "Get an LLP by LLPIN",
      description:
        "Registry profile of an Indian limited liability partnership by its LLPIN (like AAB-1234; the hyphen is optional): " +
        "name, status, incorporation date, state, district, address, activity, total contribution, designated partners " +
        "(DIN, name, status, joined and left dates; up to 50) and when the record was last updated. " +
        "Costs 1 Verizol API credit. If you only have a name, call search_companies first.",
      inputSchema: {
        llpin: z.string().describe("The LLPIN, e.g. AAO-4164"),
      },
      annotations: { ...readOnly, title: "Get an LLP by LLPIN" },
    },
    async ({ llpin }) =>
      lookup<LlpRecord>(
        parseLlpin(llpin),
        (id) => `/llps/${encodeURIComponent(id)}`,
        (id) => `No LLP with LLPIN ${id} is in Verizol's records. Check the LLPIN, or find it with search_companies.`,
        (data, meta) =>
          success(
            `${data.llp_name ?? data.llpin} (${data.llpin})${data.status ? `, ${data.status}` : ""}.`,
            { ...data, profile_url: llpUrl(data.llpin, data.llp_name) },
            meta,
          ),
      ),
  );

  server.registerTool(
    "get_director",
    {
      title: "Get a director by DIN",
      description:
        "A company director by their 8-digit DIN: name, status, and the companies they are linked to (CIN, company name, " +
        "status, designation, appointment date; up to 10) with the total count. Personal contact details are never " +
        "returned. Costs 1 Verizol API credit. To find a DIN, call get_company and read its directors.",
      inputSchema: {
        din: z.string().describe("The director's DIN, e.g. 01234567"),
      },
      annotations: { ...readOnly, title: "Get a director by DIN" },
    },
    async ({ din }) =>
      lookup<DirectorRecord>(
        parseDin(din),
        (id) => `/directors/${encodeURIComponent(id)}`,
        (id) => `No director with DIN ${id} is in Verizol's records.`,
        (data, meta) =>
          success(
            `${data.name ?? "Director"} (DIN ${data.din}), linked to ${data.linked_companies_total ?? 0} compan${data.linked_companies_total === 1 ? "y" : "ies"}.`,
            { ...data, profile_url: directorUrl(data.din, data.name) },
            meta,
          ),
      ),
  );

  return server;
}
