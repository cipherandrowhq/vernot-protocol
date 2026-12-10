#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * VERNOT gateway, Node server for the container. See ../README.md.
 *
 *   node gateway.mjs keygen <file>     write a new ML-DSA-44 key file (mode 0600)
 *   node gateway.mjs register <file> <owner> [agent_id]
 *                                      print the registration JSON (public key + proof) to paste
 *                                      into the VERNOT Cloud dashboard, Gateways page
 *   node gateway.mjs                   serve, configured from env
 */
import { runGateway } from "./run";

runGateway().catch((e) => { console.error(`vernot-gateway: ${(e as Error).message}`); process.exit(1); });
