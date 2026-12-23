// review:unreviewed

import type { z } from 'zod';
import {
  type OpenedBlock,
  openResponseSchema,
  type SaveRequest,
  type SaveResponse,
  saveResponseSchema,
  type UndoResponse,
  undoResponseSchema,
} from '../blocks';

const errorOf = (body: unknown) =>
  typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string' ? body.error : null;

async function post<TSchema extends z.ZodType>(action: 'open' | 'save' | 'undo', body: object, schema: TSchema): Promise<z.infer<TSchema>> {
  const response = await fetch(`/__page-editor/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const parsed: unknown = await response.json().catch(() => null);
  if (response.ok) return schema.parse(parsed);
  throw new Error(errorOf(parsed) ?? `The dev server returned ${response.status}`);
}

/** `ref` is the `data-doc-block` value of the rendered block. */
export const openBlock = (ref: string): Promise<OpenedBlock> => post('open', { ref }, openResponseSchema);

/** Writes the edit to its source file, or returns the conflict when the same text changed there meanwhile. */
export const saveBlock = (request: SaveRequest): Promise<SaveResponse> => post('save', request, saveResponseSchema);

/** Puts back the text a save replaced; `version` is the one that save returned. */
export const undoSave = (version: string): Promise<UndoResponse> => post('undo', { version }, undoResponseSchema);
