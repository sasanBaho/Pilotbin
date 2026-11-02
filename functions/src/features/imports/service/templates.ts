import type {
  deleteImportTemplateInputSchema,
  saveImportTemplateInputSchema,
} from '@pilotbin/shared';
import {
  IMPORT_MAX_TEMPLATES,
  importTemplateDocSchema,
  nameKey,
  systemClock,
  type Clock,
  type DeleteImportTemplateResult,
  type ImportTemplateDoc,
  type SaveImportTemplateResult,
} from '@pilotbin/shared';
import { Timestamp, type DocumentReference } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { writeAudit as defaultWriteAudit } from '../../../core/audit';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { deriveRequestDocId } from '../../../core/derived-id';
import { AppError } from '../../../core/errors';
import { companyCollection } from '../../../core/repo';

/**
 * Saved column mappings (D-133 §5.3; slice 4, D-144): managers only (`import_data`, class
 * `write`), at most 20 a company, names unique ignoring case. A template never holds a quantity
 * mode (§17 Q2). The screens list them through the rules (managers read, 20 at most, no index) and
 * offer the one whose `headerSignature` matches the file (`suggestMapping`). Settings, not history:
 * deleting one is a hard delete, audited.
 */
export interface TemplateDeps {
  clock: Clock;
  writeAudit: typeof defaultWriteAudit;
}

const defaultDeps: TemplateDeps = { clock: systemClock, writeAudit: defaultWriteAudit };

const templates = (context: CompanyContext) => companyCollection(context, 'importTemplates');
const templateRef = (context: CompanyContext, id: string): DocumentReference =>
  templates(context).doc(id);

type SaveInput = z.output<typeof saveImportTemplateInputSchema>;

/**
 * Saves a mapping as a new template, or renames or remaps the one `templateId` names. A new one's
 * ID comes from (company, uid, requestId), so a retry finds it. Refusals: TEMPLATE_LIMIT_REACHED
 * at 20, NAME_TAKEN for a name another template has (ignoring case), ENTRY_NOT_FOUND for a
 * template that isn't there.
 */
export async function saveImportTemplate(
  context: CompanyContext,
  input: SaveInput,
  deps: TemplateDeps = defaultDeps,
): Promise<SaveImportTemplateResult> {
  const name = input.name.trim();
  const nameLower = nameKey(name);
  return db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
    // At most 20, and the next one is refused: reading 21 tells the limit apart from a full page.
    const all = (await tx.get(templates(context).limit(IMPORT_MAX_TEMPLATES + 1))).docs;
    const id = input.templateId ?? deriveRequestDocId(context, 'importTemplate', input.requestId);
    const current = all.find((doc) => doc.id === id);
    if (input.templateId !== undefined && current === undefined) {
      throw new AppError('ENTRY_NOT_FOUND');
    }
    // A retry of a save that made this template: the same answer, nothing written again.
    if (input.templateId === undefined && current !== undefined) return { templateId: id };
    if (all.some((doc) => doc.id !== id && doc.get('nameLower') === nameLower)) {
      throw new AppError('NAME_TAKEN');
    }
    if (current === undefined && all.length >= IMPORT_MAX_TEMPLATES) {
      throw new AppError('TEMPLATE_LIMIT_REACHED');
    }

    const now = Timestamp.fromDate(deps.clock.now());
    const fields = {
      name,
      nameLower,
      mapping: input.mapping,
      headerSignature: input.headerSignature,
      matchKey: input.matchKey,
      updatedAt: now,
    };
    if (current === undefined) {
      tx.create(
        templateRef(context, id),
        importTemplateDocSchema.parse({ ...fields, createdBy: context.uid, createdAt: now }),
      );
    } else {
      const merged: ImportTemplateDoc = importTemplateDocSchema.parse({
        ...current.data(),
        ...fields,
      });
      tx.set(templateRef(context, id), merged);
    }
    deps.writeAudit(tx, context, {
      action: 'import.template_saved',
      targetType: 'import_template',
      targetId: id,
      summary: 'Saved an import mapping',
      metadata: {
        templateId: id,
        created: current === undefined,
        columns: Object.keys(input.mapping).length,
      },
      requestId: input.requestId,
    });
    return { templateId: id };
  });
}

type DeleteInput = z.output<typeof deleteImportTemplateInputSchema>;

/** Deletes a template; one already gone is `deleted: false`, and nothing is audited. */
export async function deleteImportTemplate(
  context: CompanyContext,
  input: DeleteInput,
  deps: TemplateDeps = defaultDeps,
): Promise<DeleteImportTemplateResult> {
  return db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
    const ref = templateRef(context, input.templateId);
    if (!(await tx.get(ref)).exists) return { deleted: false };
    tx.delete(ref);
    deps.writeAudit(tx, context, {
      action: 'import.template_deleted',
      targetType: 'import_template',
      targetId: input.templateId,
      summary: 'Deleted an import mapping',
      metadata: { templateId: input.templateId },
      requestId: input.requestId,
    });
    return { deleted: true };
  });
}
