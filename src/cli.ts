#!/usr/bin/env node
/**
 * Runs the Verizol MCP server over stdio, the way Claude Desktop, Claude Code, Cursor and
 * most other assistants start local servers.
 *
 * Settings, read from the environment:
 *   VERIZOL_API_KEY  your key from https://verizol.ai/userApiKeys (vz_live_… or vz_test_…)
 *   VERIZOL_API_URL  optional; defaults to https://api.verizol.ai/v1
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";

const apiKey = process.env.VERIZOL_API_KEY?.trim() || undefined;
const server = createServer({ apiKey, baseUrl: process.env.VERIZOL_API_URL?.trim() || undefined });

// stdout carries the protocol, so anything for people goes to stderr.
if (!apiKey) console.error("verizol-mcp: VERIZOL_API_KEY is not set; every tool will explain how to add one.");

await server.connect(new StdioServerTransport());
