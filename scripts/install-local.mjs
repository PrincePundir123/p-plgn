#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const serverEntry = path.join(rootDir, "dist", "server.js").replace(/\\/g, "/");

if (!existsSync(path.join(rootDir, "dist", "server.js"))) {
  console.error("Error: dist/server.js not found. Run `npm run build` first.");
  process.exit(1);
}

const configSnippet = {
  mcpServers: {
    veriscope: {
      command: "node",
      args: [serverEntry],
      env: {
        VERISCOPE_LOG_LEVEL: "info",
      },
    },
  },
};

const targetPath = process.argv[2];
if (targetPath) {
  let existing = { mcpServers: {} };
  if (existsSync(targetPath)) {
    existing = JSON.parse(readFileSync(targetPath, "utf8"));
  }
  existing.mcpServers = {
    ...(existing.mcpServers ?? {}),
    ...configSnippet.mcpServers,
  };
  writeFileSync(targetPath, `${JSON.stringify(existing, null, 2)}\n`, "utf8");
  console.log(`Updated MCP config at ${targetPath}`);
} else {
  console.log("VeriScope MCP Server built and ready.");
  console.log("\n1) Gemini CLI Extension link command:");
  console.log(`   gemini extensions link "${rootDir}"`);
  console.log("\n2) Antigravity IDE / Generic MCP config snippet:");
  console.log(JSON.stringify(configSnippet, null, 2));
}
