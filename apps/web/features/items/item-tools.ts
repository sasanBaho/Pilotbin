import type { LucideIcon } from 'lucide-react';
import { FileDown, FileUp, QrCode, Truck } from 'lucide-react';

import type { CompanyPage } from '../../lib/routes/company-href';
import { EXPORT_TEXT } from '../exports/export-text';
import { IMPORT_TEXT } from '../imports/import-text';
import { LABELS_MESSAGES } from '../labels/labels-messages';
import { ORDER_MESSAGES } from '../restock/restock-messages';

/**
 * The item tools (D-184): Restock, Import, Export and Print labels. One list, in this order, for
 * every place that offers them: the Items header's buttons (from 1024 px), its gear menu "Item
 * tools" (phones), and the navigation's "Tools" group. Who sees each is decided here only, and is
 * what the Items header always showed: Restock for every member (D-128); Import, Export and Print
 * labels for managers (D-159, D-173, D-179), in every access mode (each page or dialog says what a
 * read-only company can still do; exporting and printing are reads). The pages and the server
 * check again. Export is a dialog, not a page: `page` is absent and the caller opens it.
 */
export type ItemToolId = 'restock' | 'imports' | 'export' | 'labels';

export interface ItemTool {
  id: ItemToolId;
  label: string;
  icon: LucideIcon;
  /** The page it opens; absent for Export, which opens its dialog. */
  page?: CompanyPage;
}

const TOOLS: readonly ItemTool[] = [
  { id: 'restock', label: ORDER_MESSAGES.link, icon: Truck, page: 'restock' },
  { id: 'imports', label: IMPORT_TEXT.link, icon: FileUp, page: 'imports' },
  { id: 'export', label: EXPORT_TEXT.link, icon: FileDown },
  { id: 'labels', label: LABELS_MESSAGES.title, icon: QrCode, page: 'labels' },
];
/** The tools every member has; the rest are managers'. */
const EVERY_MEMBER: readonly ItemToolId[] = ['restock'];

export function itemTools(role: string): ItemTool[] {
  return TOOLS.filter((tool) => role === 'manager' || EVERY_MEMBER.includes(tool.id));
}

/** The phone's gear menu on Items (D-184): its accessible name. */
export const ITEM_TOOLS_LABEL = 'Item tools';

/** The navigation group's name (D-184). */
export const TOOLS_GROUP = 'Tools';
