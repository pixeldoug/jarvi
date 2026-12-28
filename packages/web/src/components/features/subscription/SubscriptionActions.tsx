import { useTranslation } from 'react-i18next';
import { useSubscription } from '../../../contexts/SubscriptionContext';
import { Button } from '../../ui';
import { useStripePage } from './useStripePage';

/** A charge failed and the subscription still exists: a new card settles it. */
export const paymentDue = (status: string | undefined) => status === 'past_due' || status === 'unpaid';

/** Switch between monthly and annual, and change the card (credit only). */
export function SubscriptionActions({ size }: { size?: 'small' }) {
  const { t } = useTranslation('subscription');
  const { subscription } = useSubscription();
  const { open, opening } = useStripePage();
  const due = paymentDue(subscription?.status);
  return (
    <>
      {due && <p>{t('payments.changeCardDue')}</p>}
      {subscription?.status === 'active' && (
        <Button variant="secondary" size={size} disabled={opening} onClick={() => void open('portal', { page: 'plan' })}>
          {t('payments.switchPlan')}
        </Button>
      )}
      <Button variant={due ? 'primary' : 'secondary'} size={size} disabled={opening} onClick={() => void open('card')}>
        {t('payments.changeCard')}
      </Button>
    </>
  );
}
