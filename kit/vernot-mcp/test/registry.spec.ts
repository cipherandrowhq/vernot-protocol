// SPDX-License-Identifier: Apache-2.0
// The official MCP registry accepts server.json only if its name matches package.json mcpName.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const here = join(__dirname, "..");
const read = (f: string) => JSON.parse(readFileSync(join(here, f), "utf8"));

describe("MCP registry metadata", () => {
  it("server.json matches package.json", () => {
    expect(existsSync(join(here, "server.json"))).toBe(true);
    const pkg = read("package.json");
    const srv = read("server.json");
    expect(pkg.mcpName).toMatch(/^dev\.vernot\//);
    expect(srv.name).toBe(pkg.mcpName);
    expect(srv.version).toBe(pkg.version);
    expect(srv.description.length).toBeLessThanOrEqual(100);
    expect(srv.packages).toHaveLength(1);
    const [p] = srv.packages;
    expect(p).toMatchObject({ registryType: "npm", identifier: pkg.name, version: pkg.version, transport: { type: "stdio" } });
  });
});
