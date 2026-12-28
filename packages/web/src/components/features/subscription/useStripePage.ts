import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBillingSession } from '../../../contexts/SubscriptionContext';
import { apiClient } from '../../../lib/apiClient';
import { toast } from '../../ui';

/**
 * Opens a Stripe page the API makes for the signed-in account: subscribe,
 * change the card or manage the plan. The checkout and card pages refuse debit;
 * static Payment Links and the card form of the Stripe portal can't.
 */
export function useStripePage() {
  const withSession = useBillingSession();
  const { t } = useTranslation('common');
  const [opening, setOpening] = useState(false);

  const open = useCallback(async (page: 'checkout' | 'card' | 'portal', body: Record<string, unknown> = {}) => {
    setOpening(true);
    try {
      const { url } = await withSession(() => apiClient.post<{ url: string }>(`/api/subscriptions/${page}`, body));
      window.location.assign(url);
    } catch {
      toast.error(t('errors.generic'));
    } finally {
      setOpening(false);
    }
  }, [withSession, t]);

  return { open, opening };
}
