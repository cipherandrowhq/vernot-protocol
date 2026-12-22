// The shared file anchor vectors: the same verdict here and in kit/vernot-py/tests/test_file_anchor.py.
import { expect, it } from "vitest";
import DOC from "../../../test-vectors/vernot-file-anchor.json";
import { checkFileAnchor } from "../selfAnchor";

type Case = { name: string; record: unknown; file?: string; pins?: string[]; min_tsa?: number; expect: unknown };
it.each(DOC.cases as Case[])("$name", async (c) => {
  expect(await checkFileAnchor(c.record, new TextEncoder().encode(c.file ?? DOC.file), { pins: c.pins, minTsa: c.min_tsa })).toEqual(c.expect);
});
