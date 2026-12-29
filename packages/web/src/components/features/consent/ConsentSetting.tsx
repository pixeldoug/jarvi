/**
 * ConsentSetting - Jarvi Web
 *
 * Settings switch to change the tracking choice made in the ConsentBanner (or
 * on the site). Turning it off clears the trackers' storage and reloads the
 * app (lib/consent), since scripts already running cannot be unloaded.
 */

import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Switch } from '../../ui';
import { useLocale } from '../../../i18n';
import { CONSENT_CHANGE_EVENT, chooseTracking, hasTrackingConsent } from '../../../lib/consent';
import { privacyPolicyUrl } from './privacyPolicyUrl';
import styles from './ConsentSetting.module.css';

export function ConsentSetting() {
  const { t } = useTranslation('common');
  const locale = useLocale();
  const [allowed, setAllowed] = useState(hasTrackingConsent);

  useEffect(() => {
    const onChange = () => setAllowed(hasTrackingConsent());
    window.addEventListener(CONSENT_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(CONSENT_CHANGE_EVENT, onChange);
  }, []);

  return (
    <div className={styles.setting}>
      <div className={styles.row}>
        <Switch
          checked={allowed}
          onChange={(checked) => chooseTracking(checked ? 'granted' : 'denied')}
          aria-labelledby="consent-setting-label"
        />
        <span id="consent-setting-label" className={styles.label}>
          {t('consent.settingLabel')}
        </span>
      </div>
      <p className={styles.hint}>
        <Trans
          t={t}
          i18nKey="consent.settingHint"
          components={{
            privacy: (
              <a href={privacyPolicyUrl(locale)} target="_blank" rel="noreferrer" className={styles.link} />
            ),
          }}
        />
      </p>
    </div>
  );
}
