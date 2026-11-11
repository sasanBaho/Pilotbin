import {
  updateNotificationSettingsInputSchema,
  updateNotificationSettingsResultSchema,
  type CompanyId,
  type StockAlertChoice,
} from '@pilotbin/shared';

import { invoke } from '../../../lib/firebase/invoke';

/** Settings → My notifications (D-180 §4): the manager's own low-stock emails for this company. */
export const updateNotificationSettings = (companyId: CompanyId, stockAlerts: StockAlertChoice) =>
  invoke(
    'updateNotificationSettings',
    updateNotificationSettingsInputSchema,
    updateNotificationSettingsResultSchema,
    { companyId, stockAlerts },
  );
