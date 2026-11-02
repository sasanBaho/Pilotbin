'use client';

import {
  ALL_EMPLOYEE_SWITCH_KEYS,
  type AnyEmployeeSwitchKey,
  type CompanyId,
  type EmployeeSwitches,
} from '@pilotbin/shared';

import { Switch } from '../../../components/ui/switch';
import { updateCompanySettings } from '../api/settings-client';
import { employeesChanges, type Versioned } from '../settings-model';
import { SectionFrame, useSection } from './section';

/**
 * Settings → "What employees can do" (D-135 §2, §8.1), managers only like the whole page: the
 * company-wide switches, saved together through updateCompanySettings (all six on every save)
 * with the section's base version, as the other sections. The sixth, "See item costs" (D-136),
 * comes last and is off by default. Plain words only: the screen
 * never says "permission", "capability" or "role".
 */
export const EMPLOYEE_SWITCH_TEXT: Record<
  AnyEmployeeSwitchKey,
  { label: string; description: string }
> = {
  addItems: { label: 'Add items', description: 'Add new items and copy existing ones.' },
  editItems: {
    label: 'Edit item details',
    description:
      "Change an item's name, SKU, description, order link, category, supplier, location and custom field values. Not its unit, and never its quantity: everyone uses Update for that.",
  },
  setStockLevels: {
    label: 'Set the minimum',
    description:
      'Set the low-stock minimum on new items, and on existing items when they can edit details.',
  },
  addCustomFields: {
    label: 'Add custom fields',
    description:
      'Add a field from the item form. Only managers can make a field required or change existing fields.',
  },
  receiveDeliveries: {
    label: 'Receive deliveries',
    description: "Record a delivery for an item that's on order.",
  },
  seeItemCosts: {
    label: 'See item costs',
    description: "See each item's unit cost on its page. Only managers can enter or change costs.",
  },
};

export const EMPLOYEES_FIXED_LINES = [
  'Everyone can always update quantities, report low stock and follow up.',
  'Only managers can archive items, place or cancel orders, manage people, change settings and import.',
] as const;

/** Under "Set low-stock levels" while employees can neither add nor edit items (§8.1). */
export const LEVELS_APPLY_NOTE = 'Applies when employees can add or edit items.';

const describeEmployees = (values: EmployeeSwitches) =>
  ALL_EMPLOYEE_SWITCH_KEYS.map(
    (key) => `${EMPLOYEE_SWITCH_TEXT[key].label}: ${values[key] ? 'On' : 'Off'}`,
  );

export function EmployeesSection({
  companyId,
  canWrite,
  live,
  readServer,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  canWrite: boolean;
  live: Versioned<EmployeeSwitches>;
  readServer: () => Promise<Versioned<EmployeeSwitches>>;
  onEntitlementChange: () => void;
}) {
  const section = useSection({
    live,
    toDraft: (values: EmployeeSwitches) => values,
    diff: employeesChanges,
    send: (expectedVersion, changes) => updateCompanySettings(companyId, expectedVersion, changes),
    readServer,
    onEntitlementChange,
  });
  const draft = section.draft;
  // The levels switch keeps its own value; it just has nothing to apply to (§8.1).
  const levelsIdle = !draft.addItems && !draft.editItems;

  return (
    <SectionFrame
      id="employees"
      title="What employees can do"
      description="These apply to every employee in this company. Managers can always do all of it."
      canWrite={canWrite}
      controller={section}
      describe={describeEmployees}
      onSubmit={() => void section.save(draft)}
    >
      <div className="flex flex-col gap-4">
        {ALL_EMPLOYEE_SWITCH_KEYS.map((key) => {
          const text = EMPLOYEE_SWITCH_TEXT[key];
          const note = key === 'setStockLevels' && levelsIdle ? ` ${LEVELS_APPLY_NOTE}` : '';
          return (
            <Switch
              key={key}
              label={text.label}
              description={`${text.description}${note}`}
              checked={draft[key]}
              disabled={!canWrite}
              onChange={(checked) => {
                section.edit((current) => ({ ...current, [key]: checked }));
              }}
            />
          );
        })}
      </div>
      <ul className="flex list-none flex-col gap-1 p-0 text-sm text-fg-muted">
        {EMPLOYEES_FIXED_LINES.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </SectionFrame>
  );
}
