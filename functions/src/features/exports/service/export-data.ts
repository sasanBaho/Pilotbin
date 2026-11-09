import {
  currencyOf,
  EXPORT_BUILD_BUDGET_MS,
  EXPORT_FILE_MAX_BYTES,
  EXPORT_HISTORY_MAX_ROWS,
  exportFileName,
  historySheet,
  historyStartMs,
  itemsSheet,
  moneyFormatCode,
  systemClock,
  zonedDayKey,
  type Clock,
  type ExportCustomValue,
  type ExportDataResult,
  type ExportItem,
  type ExportMovement,
  type ExportSheet,
  type ItemDoc,
  type exportDataInputSchema,
  type StockMovementDoc,
} from '@pilotbin/shared';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { consumeCounter, readCounter, readRateLimitsInTransaction } from '../../../core/rate-limit';
import { countPeriodMovements, readPeriodMovements } from '../../items/repo/movement-repo';
import { EXPORT_PAGE_SIZE, firestoreExportReads, type ExportReads } from '../repo/export-reads';
import { writeXlsx } from '../xlsx/xlsx';

type ExportInput = z.output<typeof exportDataInputSchema>;

export interface ExportDeps {
  clock: Clock;
  reads: ExportReads;
  countMovements: typeof countPeriodMovements;
  readMovements: typeof readPeriodMovements;
}

const defaultDeps: ExportDeps = {
  clock: systemClock,
  reads: firestoreExportReads,
  countMovements: countPeriodMovements,
  readMovements: readPeriodMovements,
};

const millis = (value: { toMillis(): number }) => value.toMillis();

/** A stored custom value as the sheet takes it: a date field's Timestamp as its epoch ms. */
function customValues(custom: ItemDoc['custom']): Record<string, ExportCustomValue> {
  const out: Record<string, ExportCustomValue> = {};
  for (const [id, value] of Object.entries(custom)) {
    out[id] = typeof value === 'object' ? { dateMs: millis(value) } : value;
  }
  return out;
}

/** One item, with its cost when it has one, as the Items sheet takes it. */
export function exportItemOf(
  id: string,
  item: ItemDoc,
  unitCostMinor: number | undefined,
): ExportItem {
  return {
    id,
    name: item.name,
    sku: item.sku,
    quantity: item.quantity,
    unit: item.unit,
    precision: item.precision,
    minQuantity: item.minQuantity,
    unitCostMinor,
    description: item.description,
    orderLink: item.orderLink,
    categoryId: item.categoryId,
    supplierId: item.supplierId,
    locationId: item.locationId,
    custom: customValues(item.custom),
    lowStock: item.lowStock,
    status: item.status,
    lastMovementAtMs: item.lastMovementAt === undefined ? undefined : millis(item.lastMovementAt),
  };
}

/** One movement as the Stock history sheet takes it; the note is the person's own text (D-086). */
export function exportMovementOf(movement: StockMovementDoc): ExportMovement {
  return {
    createdAtMs: millis(movement.createdAt),
    itemId: movement.itemId,
    itemName: movement.itemName,
    unit: movement.unit,
    delta: movement.delta,
    previousQuantity: movement.previousQuantity,
    newQuantity: movement.newQuantity,
    sourceType: movement.source.type,
    confirmed: movement.confirm !== undefined,
    note: movement.note,
    performedByName: movement.performedByName,
  };
}

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * Builds the company's Excel file and returns it in the answer (D-173); nothing is stored. Managers
 * only (`export_data`, never switchable), class `export`: works when the company is read-only
 * (trial ended, deactivated) and when it is blocked (U-006).
 *
 * 1. A history period over 70,000 changes is refused first (`EXPORT_HISTORY_TOO_LARGE`, with the
 *    count), from one aggregation, before anything is counted or read.
 * 2. The rate limit (`exportsPerHourPerUser`, failing closed without it) is counted next.
 * 3. Items, costs, fields, references and the period's changes are read, page by page, within a
 *    240 s budget (`EXPORT_TIMEOUT`); the workbook is built; over 10 MB is `EXPORT_TOO_LARGE`.
 * 4. Access is re-checked and `export.created` audited in one transaction; only then is the file
 *    returned, so a member removed or demoted meanwhile gets nothing.
 */
export async function exportData(
  context: CompanyContext,
  input: ExportInput,
  deps: ExportDeps = defaultDeps,
): Promise<ExportDataResult> {
  const startedMs = deps.clock.now().getTime();
  const checkTime = () => {
    if (deps.clock.now().getTime() - startedMs > EXPORT_BUILD_BUDGET_MS) {
      throw new AppError('EXPORT_TIMEOUT');
    }
  };
  const company = await deps.reads.company(context);
  const timeZone = company.timezone;
  const fromMs =
    input.history === 'none' ? undefined : historyStartMs(input.history, startedMs, timeZone);

  if (fromMs !== undefined) {
    const count = await deps.countMovements(context, fromMs, startedMs);
    if (count > EXPORT_HISTORY_MAX_ROWS) {
      throw new AppError('EXPORT_HISTORY_TOO_LARGE', undefined, { historyRows: count });
    }
  }

  await db().runTransaction(async (tx) => {
    const max = (await readRateLimitsInTransaction(tx)).exportsPerHourPerUser;
    const counter = await readCounter(tx, 'exportsPerHourPerUser', context.uid, startedMs);
    if (max === undefined) throw new AppError('INTERNAL', 'rate_limit_unconfigured');
    consumeCounter(tx, counter, max);
  });

  const [items, costs, fields, references] = await Promise.all([
    deps.reads.items(context, checkTime),
    deps.reads.costs(context, checkTime),
    deps.reads.fields(context, checkTime),
    deps.reads.references(context, checkTime),
  ]);
  const sheets: ExportSheet[] = [
    itemsSheet({
      items: items.map(({ id, data }) => exportItemOf(id, data, costs.get(id)?.unitCostMinor)),
      fields,
      references,
      timeZone,
      includeArchived: input.includeArchived,
    }),
  ];
  const itemRows = sheets[0]?.rows.length ?? 0;

  let historyRows = 0;
  if (fromMs !== undefined) {
    const movements: ExportMovement[] = [];
    for await (const page of deps.readMovements(context, fromMs, startedMs, EXPORT_PAGE_SIZE)) {
      checkTime();
      movements.push(...page.map(exportMovementOf));
      // Changes made after the count can't enter the period (it ends when the export began); a
      // late-committing change could, so the cap is checked again rather than cutting the sheet.
      if (movements.length > EXPORT_HISTORY_MAX_ROWS) {
        throw new AppError('EXPORT_HISTORY_TOO_LARGE', undefined, {
          historyRows: movements.length,
        });
      }
    }
    historyRows = movements.length;
    // Archived and deleted items' changes stay, under the name they had (D-173).
    const skuByItem = new Map<string, string>();
    for (const { id, data } of items) if (data.sku !== undefined) skuByItem.set(id, data.sku);
    sheets.push(historySheet({ movements, skuByItem, timeZone }));
  }

  checkTime();
  const bytes = writeXlsx(sheets, moneyFormatCode(currencyOf(company.settings)));
  checkTime();
  if (bytes.length > EXPORT_FILE_MAX_BYTES) throw new AppError('EXPORT_TOO_LARGE');

  await db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'export', deps.clock);
    writeAudit(tx, context, {
      action: 'export.created',
      targetType: 'company',
      targetId: context.companyId,
      summary:
        historyRows === 0 && fromMs === undefined
          ? `Exported ${plural(itemRows, 'item', 'items')} to Excel`
          : `Exported ${plural(itemRows, 'item', 'items')} and ${plural(historyRows, 'stock change', 'stock changes')} to Excel`,
      metadata: {
        history: input.history,
        includeArchived: input.includeArchived,
        itemRows,
        historyRows,
        bytes: bytes.length,
      },
      requestId: input.requestId,
    });
  });

  return {
    fileName: exportFileName(company.name, zonedDayKey(startedMs, timeZone)),
    contentBase64: bytes.toString('base64'),
    itemRows,
    historyRows,
  };
}
