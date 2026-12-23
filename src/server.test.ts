import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseCin, parseDin, parseLlpin, parseRegistryId } from "./identifiers.js";
import { slug } from "./links.js";
import { createServer, type ServerOptions } from "./server.js";

type Reply = { status: number; body: unknown; headers?: Record<string, string> };

/** A stand-in for the API: answers by path and records every request. */
function fakeApi(routes: Record<string, Reply>) {
  const calls: { url: URL; auth: string | null; agent: string | null }[] = [];
  const fetchImpl = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    calls.push({ url, auth: headers.get("authorization"), agent: headers.get("user-agent") });
    const reply = routes[url.pathname] ?? { status: 404, body: { code: "not_found", detail: "Not found" } };
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: reply.headers });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

async function connect(options: ServerOptions) {
  const server = createServer(options);
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text: string }[]).map((c) => c.text).join("\n");
  return { text, isError: Boolean(result.isError) };
}

const meta = { request_id: "r1", credits_charged: 1, credits_remaining: 41, sandbox: false };

describe("identifiers", () => {
  test("a CIN is tidied and checked", () => {
    expect(parseCin(" l85110ka1981plc013115 ")).toEqual({ ok: true, value: "L85110KA1981PLC013115" });
    expect(parseCin("F07088").ok).toBe(false);
    expect(parseCin("F07088")).toMatchObject({ message: expect.stringContaining("FCRN") });
    expect(parseCin("AAO-4164")).toMatchObject({ message: expect.stringContaining("get_llp") });
  });

  test("an LLPIN gets its hyphen", () => {
    expect(parseLlpin("aao4164")).toEqual({ ok: true, value: "AAO-4164" });
    expect(parseLlpin("AAO-4164")).toEqual({ ok: true, value: "AAO-4164" });
    expect(parseLlpin("L85110KA1981PLC013115")).toMatchObject({ message: expect.stringContaining("get_company") });
  });

  test("a DIN is padded to eight digits", () => {
    expect(parseDin("1234567")).toEqual({ ok: true, value: "01234567" });
    expect(parseDin("ABC").ok).toBe(false);
  });

  test("a registry identifier is sorted by kind, and an FCRN is refused", () => {
    expect(parseRegistryId("l85110ka1981plc013115")).toEqual({ ok: true, kind: "company", value: "L85110KA1981PLC013115" });
    expect(parseRegistryId("aao4164")).toEqual({ ok: true, kind: "llp", value: "AAO-4164" });
    expect(parseRegistryId("F07088")).toMatchObject({ ok: false, message: expect.stringContaining("FCRN") });
    expect(parseRegistryId("hello")).toMatchObject({ ok: false, message: expect.stringContaining("search_companies") });
  });

  test("slugs follow the website", () => {
    expect(slug("Tata Sons & Co. Private Limited")).toBe("tata-sons-and-co-private-limited");
    expect(slug(null)).toBe("profile");
  });
});

describe("tools", () => {
  test("all four tools are listed, read-only", async () => {
    const client = await connect({ apiKey: "vz_test_x" });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["lookup_company", "lookup_director", "recent_incorporations_sample", "search_companies"]);
    for (const tool of tools) expect(tool.annotations?.readOnlyHint).toBe(true);
  });

  test("lookup_company sends a CIN to the companies endpoint with the key", async () => {
    const api = fakeApi({
      "/v1/companies/L85110KA1981PLC013115": {
        status: 200,
        body: { data: { cin: "L85110KA1981PLC013115", company_name: "INFOSYS LIMITED", status: "ACTIVE", directors: [{ din: "1" }, { din: "2" }] }, meta },
      },
    });
    const client = await connect({ apiKey: "vz_live_abc", fetch: api.fetchImpl });
    const { text, isError } = await call(client, "lookup_company", { identifier: "l85110ka1981plc013115" });

    expect(isError).toBe(false);
    expect(api.calls[0]?.auth).toBe("Bearer vz_live_abc");
    expect(api.calls[0]?.agent).toStartWith("verizol-mcp/");
    expect(text).toContain("INFOSYS LIMITED (CIN L85110KA1981PLC013115), ACTIVE. 2 directors listed.");
    expect(text).toContain('"source_url": "https://verizol.ai/company/infosys-limited/L85110KA1981PLC013115"');
    expect(text).toContain("Credits used: 1. Credits left: 41.");
  });

  test("lookup_company sends an LLPIN to the LLP endpoint", async () => {
    const api = fakeApi({
      "/v1/llps/AAO-4164": { status: 200, body: { data: { llpin: "AAO-4164", llp_name: "FALCON ACCESS LLP", status: "ACTIVE" }, meta } },
    });
    const client = await connect({ apiKey: "k", fetch: api.fetchImpl });
    const { text } = await call(client, "lookup_company", { identifier: "aao4164" });
    expect(text).toContain("FALCON ACCESS LLP (LLPIN AAO-4164), ACTIVE.");
    expect(text).toContain("https://verizol.ai/llp/falcon-access-llp/AAO-4164");
  });

  test("an FCRN never reaches the API", async () => {
    const api = fakeApi({});
    const client = await connect({ apiKey: "vz_live_abc", fetch: api.fetchImpl });
    const { text, isError } = await call(client, "lookup_company", { identifier: "F07088" });
    expect(isError).toBe(true);
    expect(text).toContain("FCRN");
    expect(api.calls).toHaveLength(0);
  });

  test("search_companies sends the query and limit, and returns candidates", async () => {
    const api = fakeApi({
      "/v1/search/companies": {
        status: 200,
        body: { data: [{ value: "AAO-4164", label: "FALCON ACCESS LLP", type: "llp" }], meta: { ...meta, credits_charged: 2 } },
      },
    });
    const client = await connect({ apiKey: "k", fetch: api.fetchImpl });
    const { text } = await call(client, "search_companies", { query: "falcon", limit: 3 });
    expect(api.calls[0]?.url.searchParams.get("name")).toBe("falcon");
    expect(api.calls[0]?.url.searchParams.get("limit")).toBe("3");
    expect(text).toContain('1 candidate for "falcon"');
    expect(text).toContain('"identifier": "AAO-4164"');
  });

  test("an empty search says so and costs nothing", async () => {
    const api = fakeApi({ "/v1/search/companies": { status: 200, body: { data: [], meta } } });
    const client = await connect({ apiKey: "k", fetch: api.fetchImpl });
    const { text, isError } = await call(client, "search_companies", { query: "zzzz" });
    expect(isError).toBe(false);
    expect(text).toContain("No credits used");
  });

  test("lookup_director pads the DIN", async () => {
    const api = fakeApi({
      "/v1/directors/01234567": { status: 200, body: { data: { din: "01234567", name: "A B", linked_companies_total: 1 }, meta } },
    });
    const client = await connect({ apiKey: "k", fetch: api.fetchImpl });
    const { text } = await call(client, "lookup_director", { din: "1234567" });
    expect(text).toContain("A B (DIN 01234567), linked to 1 company.");
    expect(text).toContain("https://verizol.ai/director/a-b/01234567");
  });

  test("recent_incorporations_sample is free, needs no key, and filters by kind", async () => {
    const row = { identifier: "U42200MH2026PTC478919", name: "STARTECK BUILD SERVICES PRIVATE LIMITED", city: "Mumbai", state: "Maharashtra", status: "ACTIVE", incorporationDate: "2026-12-22" };
    const api = fakeApi({
      "/api/listing/latest-incorporations": {
        status: 200,
        body: { success: true, data: { companies: [row], llps: [{ ...row, identifier: "ADF-3367", name: "SHRI DURGA ELECTROPLATERS LLP" }] } },
      },
    });
    const client = await connect({ fetch: api.fetchImpl });
    const both = await call(client, "recent_incorporations_sample", { limit: 3 });
    expect(both.isError).toBe(false);
    expect(api.calls[0]?.url.href).toBe("https://api.verizol.ai/api/listing/latest-incorporations?limit=3");
    expect(api.calls[0]?.auth).toBeNull();
    expect(both.text).toContain("The newest registrations: 1 company and 1 LLP.");
    expect(both.text).toContain('"incorporation_date": "2026-12-22"');
    expect(both.text).toContain("no credits used");

    const llpsOnly = await call(client, "recent_incorporations_sample", { kind: "llps" });
    expect(llpsOnly.text).toContain("1 LLP.");
    expect(llpsOnly.text).not.toContain("STARTECK");
  });

  test("API errors become plain instructions", async () => {
    const api = fakeApi({
      "/v1/companies/U72900KA2021PTC000001": { status: 402, body: { code: "insufficient_credits", detail: "You have no API credits left." } },
      "/v1/companies/U72900KA2021PTC000002": { status: 429, body: { code: "rate_limited", detail: "Slow down." }, headers: { "retry-after": "12" } },
      "/v1/companies/U72900KA2021PTC000003": { status: 401, body: { code: "invalid_api_key", detail: "The key is unknown, malformed or revoked." } },
    });
    const client = await connect({ apiKey: "k", fetch: api.fetchImpl });
    expect((await call(client, "lookup_company", { identifier: "U72900KA2021PTC000001" })).text).toContain("https://verizol.ai/mca-data-api");
    expect((await call(client, "lookup_company", { identifier: "U72900KA2021PTC000002" })).text).toContain("Try again in 12 seconds");
    expect((await call(client, "lookup_company", { identifier: "U72900KA2021PTC000003" })).text).toContain("VERIZOL_API_KEY");
    const missing = await call(client, "lookup_company", { identifier: "U72900KA2021PTC000009" });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain("No company with CIN U72900KA2021PTC000009");
  });

  test("with no key, the paid tools explain how to add one", async () => {
    const client = await connect({});
    const { text, isError } = await call(client, "lookup_director", { din: "01234567" });
    expect(isError).toBe(true);
    expect(text).toContain("https://verizol.ai/userApiKeys");
  });
});
