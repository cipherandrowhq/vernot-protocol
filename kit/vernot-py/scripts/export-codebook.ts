// SPDX-License-Identifier: Apache-2.0
/**
 * Writes the codebook the Python package uses, from the TypeScript source of truth.
 *   npx tsx kit/vernot-py/scripts/export-codebook.ts > kit/vernot-py/vernot/codebook.json
 */
import * as cb from "../../../src/vernot/codebook";
const obj = (o: Record<string, number>) => Object.fromEntries(Object.entries(o));
const out = {
  note: "Generated from src/vernot/codebook.ts by scripts/export-codebook.ts. Do not edit.",
  codebook_version: cb.CODEBOOK_VERSION,
  types: obj(cb.TYPE_MAP),
  keys: obj(cb.KEY_CODEBOOK),
  keys_v1: [...cb.KEY_CODEBOOK_V1],
  values: obj(cb.VALUE_CODEBOOK),
  values_v1: [...cb.VALUE_CODEBOOK_V1],
  id_prefixes: obj(cb.ID_PREFIX),
  id_prefixes_v1: [...cb.ID_PREFIX_V1],
  reverse_keys: Object.fromEntries(Object.entries(cb.REVERSE_KEY)),
  reverse_values: Object.fromEntries(Object.entries(cb.REVERSE_VAL)),
  reverse_prefixes: Object.fromEntries(Object.entries(cb.REVERSE_PREFIX)),
  reverse_types: Object.fromEntries(Object.entries(cb.REVERSE_TYPE)),
};
process.stdout.write(JSON.stringify(out, null, 1) + "\n");
