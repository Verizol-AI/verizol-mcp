/**
 * The Verizol MCP server: four read-only tools over Verizol's APIs.
 *
 * The lookups and the search spend the caller's own API credits at the API's
 * normal prices (a lookup costs 1 credit, a search with a match 2; failed calls
 * and empty searches are free). The recent-incorporations sample is free and
 * needs no key. The server keeps no data and no state between calls.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  VERSION,
  VerizolApiError,
  VerizolClient,
  fetchLatestIncorporations,
  type ApiMeta,
  type ClientOptions,
  type Incorporation,
} from "./client.js";
import { parseDin, parseRegistryId } from "./identifiers.js";
import { companyUrl, directorUrl, llpUrl } from "./links.js";

const SITE = "https://verizol.ai";
const KEYS_PAGE = `${SITE}/userApiKeys`;
const CREDITS_PAGE = `${SITE}/mca-data-api`;
const NEW_COMPANIES_PAGE = `${SITE}/new-incorporated-companies`;

export interface ServerOptions extends Partial<ClientOptions> {
  /** Missing when VERIZOL_API_KEY is not set: the server still starts, and the paid tools explain how to add one. */
  apiKey?: string;
  /** Base URL of the website's public API, which serves the free sample. */
  siteApiUrl?: string;
}

/** Answers that the assistant reads: plain text, the record as JSON, and what the call cost. */
function success(summary: string, record: unknown, footer: string): CallToolResult {
  return { content: [{ type: "text", text: `${summary}\n\n${JSON.stringify(record, null, 2)}\n\n${footer}` }] };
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

const NO_KEY = `No Verizol API key is set. Create one at ${KEYS_PAGE} (sandbox keys start with vz_test_ and are free), then set it as VERIZOL_API_KEY in this MCP server's settings and restart the assistant. recent_incorporations_sample works without a key.`;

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

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * Builds the server with its tools registered.
 *
 * @param options - the API key, and for tests the base URLs and fetch.
 */
export function createServer(options: ServerOptions = {}): McpServer {
  const server = new McpServer(
    { name: "verizol", title: "Verizol", version: VERSION },
    {
      instructions:
        "Verizol gives Indian company, LLP and director data from MCA records. " +
        "When the user gives a name, call search_companies first to get the CIN or LLPIN, then lookup_company. " +
        "lookup_company already lists a company's directors with their DINs; call lookup_director for a director's other companies. " +
        "recent_incorporations_sample is free and shows the newest registrations. " +
        "The other calls spend the user's Verizol API credits, so do not repeat a lookup you already have.",
    },
  );

  const client = options.apiKey
    ? new VerizolClient({ apiKey: options.apiKey, baseUrl: options.baseUrl, fetch: options.fetch, timeoutMs: options.timeoutMs })
    : null;

  server.registerTool(
    "lookup_company",
    {
      title: "Look up a company or LLP",
      description:
        "The MCA registry record of an Indian company by its 21-character CIN, or of an LLP by its LLPIN (like AAB-1234; " +
        "the hyphen is optional). For a company: name, status, incorporation date, category, class, ROC, listed or not, " +
        "activity, authorised and paid-up capital, state, district, registered address and contact, and current directors " +
        "(DIN, name, designation, appointment date; up to 50). For an LLP: name, status, incorporation date, address, " +
        "activity, contribution and designated partners. Each answer has a source_url to the record on verizol.ai. " +
        "Foreign companies (FCRNs) are not covered. Costs 1 Verizol API credit. If you only have a name, call search_companies first.",
      inputSchema: {
        identifier: z.string().describe("A CIN (e.g. L85110KA1981PLC013115) or an LLPIN (e.g. AAO-4164)"),
      },
      annotations: { ...readOnly, title: "Look up a company or LLP" },
    },
    async ({ identifier }) => {
      if (!client) return failure(NO_KEY);
      const id = parseRegistryId(identifier);
      if (!id.ok) return failure(id.message);
      try {
        if (id.kind === "company") {
          const { data, meta } = await client.get<CompanyRecord>(`/companies/${encodeURIComponent(id.value)}`);
          const directors = data.directors?.length ?? 0;
          return success(
            `${data.company_name ?? data.cin} (CIN ${data.cin})${data.status ? `, ${data.status}` : ""}. ${plural(directors, "director", "directors")} listed.`,
            { kind: "company", ...data, source_url: companyUrl(data.cin, data.company_name) },
            costLine(meta),
          );
        }
        const { data, meta } = await client.get<LlpRecord>(`/llps/${encodeURIComponent(id.value)}`);
        return success(
          `${data.llp_name ?? data.llpin} (LLPIN ${data.llpin})${data.status ? `, ${data.status}` : ""}.`,
          { kind: "llp", ...data, source_url: llpUrl(data.llpin, data.llp_name) },
          costLine(meta),
        );
      } catch (error) {
        const label = id.kind === "company" ? `company with CIN ${id.value}` : `LLP with LLPIN ${id.value}`;
        return failure(explainError(error, `No ${label} is in Verizol's records. Check it, or find it with search_companies.`));
      }
    },
  );

  server.registerTool(
    "search_companies",
    {
      title: "Search companies and LLPs by name",
      description:
        "Find Indian companies and LLPs whose registered names match a query, to get their CIN or LLPIN. " +
        "Names that start with the query come first. Returns up to `limit` candidates (default 5, at most 10), each with " +
        "identifier (the CIN or LLPIN), name, kind (company or llp) and source_url. Status and state are not included: " +
        "call lookup_company on the candidate you need. Costs 2 Verizol API credits when something matches; no match is free.",
      inputSchema: {
        query: z.string().trim().min(2).max(120).describe("Part of the company or LLP name, e.g. 'infosys' or 'falcon access'"),
        limit: z.number().int().min(1).max(10).optional().describe("How many candidates to return, 1 to 10. Default 5."),
      },
      annotations: { ...readOnly, title: "Search companies and LLPs by name" },
    },
    async ({ query, limit }) => {
      if (!client) return failure(NO_KEY);
      try {
        const { data, meta } = await client.get<SearchMatch[]>("/search/companies", { name: query, limit });
        if (data.length === 0) {
          return { content: [{ type: "text", text: `No company or LLP name matches "${query}". Try a shorter or different part of the name. (No credits used.)` }] };
        }
        const candidates = data.map((m) => ({
          identifier: m.value,
          name: m.label,
          kind: m.type,
          source_url: m.type === "llp" ? llpUrl(m.value, m.label) : companyUrl(m.value, m.label),
        }));
        return success(`${plural(data.length, "candidate", "candidates")} for "${query}":`, candidates, costLine(meta));
      } catch (error) {
        return failure(explainError(error, `No company or LLP name matches "${query}".`));
      }
    },
  );

  server.registerTool(
    "lookup_director",
    {
      title: "Look up a director by DIN",
      description:
        "A company director by their 8-digit DIN: name, DIN status, and the companies they are linked to (CIN, company " +
        "name, status, designation, appointment date; up to 10) with the total count, and a source_url on verizol.ai. " +
        "Disqualification under section 164 is not included. Personal contact details are never returned. " +
        "Costs 1 Verizol API credit. To find a DIN, call lookup_company and read its directors.",
      inputSchema: {
        din: z.string().describe("The director's DIN, e.g. 01234567"),
      },
      annotations: { ...readOnly, title: "Look up a director by DIN" },
    },
    async ({ din }) => {
      if (!client) return failure(NO_KEY);
      const parsed = parseDin(din);
      if (!parsed.ok) return failure(parsed.message);
      try {
        const { data, meta } = await client.get<DirectorRecord>(`/directors/${encodeURIComponent(parsed.value)}`);
        const total = data.linked_companies_total ?? 0;
        return success(
          `${data.name ?? "Director"} (DIN ${data.din}), linked to ${plural(total, "company", "companies")}.`,
          { ...data, source_url: directorUrl(data.din, data.name) },
          costLine(meta),
        );
      } catch (error) {
        return failure(explainError(error, `No director with DIN ${parsed.value} is in Verizol's records.`));
      }
    },
  );

  server.registerTool(
    "recent_incorporations_sample",
    {
      title: "Sample of newly registered companies and LLPs",
      description:
        "The newest Indian companies and LLPs registered with the MCA, newest first: identifier (CIN or LLPIN), name, " +
        "city, state, status and incorporation date, with a source_url each. A free sample of Verizol's daily new-incorporations " +
        "feed (up to 20 of each); it needs no API key and costs no credits. The full feed, with filters and contact " +
        `details, is at ${NEW_COMPANIES_PAGE}.`,
      inputSchema: {
        kind: z.enum(["companies", "llps", "both"]).optional().describe("Which registrations to list. Default both."),
        limit: z.number().int().min(1).max(20).optional().describe("How many of each kind, 1 to 20. Default 8."),
      },
      annotations: { ...readOnly, title: "Sample of newly registered companies and LLPs" },
    },
    async ({ kind = "both", limit = 8 }) => {
      try {
        const latest = await fetchLatestIncorporations(limit, { siteApiUrl: options.siteApiUrl, fetch: options.fetch, timeoutMs: options.timeoutMs });
        const shape = (row: Incorporation, type: "company" | "llp") => ({
          identifier: row.identifier,
          name: row.name,
          kind: type,
          city: row.city ?? null,
          state: row.state ?? null,
          status: row.status ?? null,
          incorporation_date: row.incorporationDate ?? null,
          source_url: type === "llp" ? llpUrl(row.identifier, row.name) : companyUrl(row.identifier, row.name),
        });
        const record = {
          ...(kind !== "llps" ? { companies: latest.companies.map((r) => shape(r, "company")) } : {}),
          ...(kind !== "companies" ? { llps: latest.llps.map((r) => shape(r, "llp")) } : {}),
        };
        const counts = [
          kind !== "llps" ? plural(latest.companies.length, "company", "companies") : null,
          kind !== "companies" ? plural(latest.llps.length, "LLP", "LLPs") : null,
        ].filter(Boolean);
        return success(
          `The newest registrations: ${counts.join(" and ")}.`,
          record,
          `Free sample; no credits used. The full daily feed: ${NEW_COMPANIES_PAGE}.`,
        );
      } catch (error) {
        return failure(explainError(error, "Verizol could not read the latest incorporations right now."));
      }
    },
  );

  return server;
}
