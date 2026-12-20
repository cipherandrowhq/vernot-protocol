#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * VERNOT gateway, Node server for the container. See ../README.md.
 *
 *   node gateway.mjs keygen <file>     write a new ML-DSA-44 key file (mode 0600)
 *   node gateway.mjs register <file> <owner> [agent_id]
 *                                      print the registration JSON (public key + proof) to paste
 *                                      into the VERNOT Cloud dashboard, Gateways page
 *   node gateway.mjs login [--out <file>] [--force]     browser sign in, saves an API key (mode 600)
 *   node gateway.mjs register --remote <key file> gateway:<name> <api key file>
 *   node gateway.mjs doctor [--json] [--url <gateway url>] [--no-stamp] [--no-share]
 *                                      check the setup: what is wrong and the exact fix
 *   node gateway.mjs agent-token <name>  a new token for one agent, and its config entry (agents.tokens)
 *   node gateway.mjs                   serve, configured from env
 */
import { runGateway } from "./run";

runGateway().catch((e) => { console.error(`vernot-gateway: ${(e as Error).message}`); process.exit(1); });
