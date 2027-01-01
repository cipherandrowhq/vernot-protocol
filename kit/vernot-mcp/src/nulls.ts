// SPDX-License-Identifier: Apache-2.0
/** Some agent frameworks (CrewAI) and models send null for every input they leave out. That means "not given". */
import { z } from "zod";

type Def = { type?: string; innerType?: z.ZodTypeAny; shape?: Record<string, z.ZodTypeAny>; element?: z.ZodTypeAny; valueType?: z.ZodTypeAny };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Takes out each null that stands where an input may be left out and null itself has no meaning. Free JSON stays as it was sent. */
export function dropNulls(schema: z.ZodTypeAny, v: unknown): unknown {
  if (v === null) return schema.safeParse(undefined).success && !schema.safeParse(null).success ? undefined : null;
  const def = (schema as unknown as { def: Def }).def;
  if (def.innerType) return dropNulls(def.innerType, v);
  if (def.element && Array.isArray(v)) return v.map((x) => dropNulls(def.element!, x));
  if (def.type === "object" && isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, def.shape && Object.hasOwn(def.shape, k) ? dropNulls(def.shape[k], x) : x]).filter(([, x]) => x !== undefined));
  if (def.type === "record" && isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dropNulls(def.valueType!, x)]));
  return v;
}

/** The same inputs, listed the same way, that also take null for what is left out. */
export const takesNull = <S extends z.ZodRawShape>(shape: S): S =>
  Object.fromEntries(Object.entries(shape).map(([k, field]) => [k, z.preprocess((v) => dropNulls(field as z.ZodTypeAny, v), field as z.ZodTypeAny)])) as unknown as S;
