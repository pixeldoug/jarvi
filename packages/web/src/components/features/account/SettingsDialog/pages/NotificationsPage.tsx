/**
 * NotificationsPage - SettingsDialog
 *
 * "Notificações" tab: proactive messages Jarvi sends on WhatsApp.
 * Two settings, each with an on/off switch and, when on, the send time:
 *
 *   - Resumo do dia          → every day (default 08:00)
 *   - Planejamento semanal   → every Sunday (default 19:00)
 *
 * The timezone comes from the profile setting and is only displayed here.
 * The backend decides what goes into each message and when it is sent; this
 * page only edits the preferences. Both endpoints share the same shape, so
 * one hook (`useNotificationSetting`) drives both cards.
 */

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ListCard, ListCardGroup, Select, Switch, toast } from '../../../../ui';
import type { SelectOption } from '../../../../ui';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useFormat } from '../../../../../i18n';
import shared from '../SettingsDialog.module.css';
import styles from './NotificationsPage.module.css';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';

interface NotificationSettings {
  enabled: boolean;
  sendTime: string;
  timezone: string;
}

type NotificationPatch = Partial<Pick<NotificationSettings, 'enabled' | 'sendTime'>>;

/** Which card: its texts live under `settings:notifications.<kind>`. */
type NotificationKind = 'daily' | 'weekly';

/** 00:00 … 23:30 in 30-minute steps (stored values, 'HH:mm'). */
const TIME_VALUES: string[] = Array.from({ length: 48 }, (_, i) => {
  const hh = String(Math.floor(i / 2)).padStart(2, '0');
  const mm = i % 2 === 0 ? '00' : '30';
  return `${hh}:${mm}`;
});

/** Make sure a value set elsewhere (e.g. 07:15 via API/agent) is still selectable. */
const valuesIncluding = (sendTime: string): string[] => {
  if (TIME_VALUES.includes(sendTime)) return TIME_VALUES;
  return [...TIME_VALUES, sendTime].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
};

/** Until the server answers, show the browser's time zone. */
const browserTimeZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Sao_Paulo';
  } catch {
    return 'America/Sao_Paulo';
  }
};

/**
 * Fetch + optimistic save for one `/api/users/<endpoint>` notification
 * preference. Both Resumo do dia and Planejamento semanal use it.
 */
function useNotificationSetting(endpoint: string, defaultSendTime: string, kind: NotificationKind) {
  const { t } = useTranslation('settings');
  const { formatTime } = useFormat();
  const { token } = useAuth();
  const [settings, setSettings] = useState<NotificationSettings>(() => ({
    enabled: true,
    sendTime: defaultSendTime,
    timezone: browserTimeZone(),
  }));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    fetch(`${API_URL}/api/users/${endpoint}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as NotificationSettings;
      })
      .then((data) => {
        if (!cancelled) setSettings(data);
      })
      .catch(() => {
        // Keep the defaults; the switch still reflects the opt-out nature.
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token, endpoint]);

  const timeOptions = useMemo<SelectOption[]>(
    () => valuesIncluding(settings.sendTime).map((value) => ({ value, label: formatTime(value) || value })),
    [settings.sendTime, formatTime],
  );

  const save = async (patch: NotificationPatch) => {
    const previous = settings;
    setSettings((s) => ({ ...s, ...patch }));
    setSaving(true);
    try {
      const response = await fetch(`${API_URL}/api/users/${endpoint}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(patch),
      });
      const data = (await response.json()) as Partial<NotificationSettings> & { error?: string };
      if (!response.ok) throw new Error(data.error || t(`notifications.${kind}.saveError`));
      setSettings((s) => ({
        ...s,
        enabled: typeof data.enabled === 'boolean' ? data.enabled : s.enabled,
        sendTime: typeof data.sendTime === 'string' ? data.sendTime : s.sendTime,
        timezone: typeof data.timezone === 'string' ? data.timezone : s.timezone,
      }));
      if (patch.enabled !== undefined) {
        toast.success(
          patch.enabled ? t(`notifications.${kind}.enabled`) : t(`notifications.${kind}.disabled`),
        );
      } else if (patch.sendTime !== undefined) {
        toast.success(
          t(`notifications.${kind}.timeSaved`, { time: formatTime(patch.sendTime) || patch.sendTime }),
        );
      }
    } catch (error) {
      setSettings(previous);
      toast.error(error instanceof Error ? error.message : t(`notifications.${kind}.saveError`));
    } finally {
      setSaving(false);
    }
  };

  return { settings, loading, saving, timeOptions, save };
}

const whatsappIcon = <img src="/icons/apps/whatsapp.svg" alt="" draggable={false} />;

export function NotificationsPage({ onGoToApps }: { onGoToApps?: () => void }) {
  const { t } = useTranslation('settings');
  const { user } = useAuth();
  const whatsappLinked = Boolean(user?.whatsappVerified);

  const daily = useNotificationSetting('daily-summary', '08:00', 'daily');
  const weekly = useNotificationSetting('weekly-planning', '19:00', 'weekly');

  const anyEnabled = daily.settings.enabled || weekly.settings.enabled;

  return (
    <div className={shared.section}>
      <ListCardGroup>
        <ListCard
          as="li"
          icon={whatsappIcon}
          title={t('notifications.daily.name')}
          description={t('notifications.daily.description')}
          action={
            <Switch
              checked={daily.settings.enabled}
              onChange={(checked) => void daily.save({ enabled: checked })}
              disabled={daily.loading || daily.saving}
              aria-label={t('notifications.daily.switchAria')}
            />
          }
        />
        <ListCard
          as="li"
          icon={whatsappIcon}
          title={t('notifications.weekly.name')}
          description={t('notifications.weekly.description')}
          action={
            <Switch
              checked={weekly.settings.enabled}
              onChange={(checked) => void weekly.save({ enabled: checked })}
              disabled={weekly.loading || weekly.saving}
              aria-label={t('notifications.weekly.switchAria')}
            />
          }
        />
      </ListCardGroup>

      {daily.settings.enabled && (
        <div className={shared.fieldGroup}>
          <Select
            id="settings-daily-summary-time"
            label={t('notifications.daily.timeLabel')}
            options={daily.timeOptions}
            value={daily.settings.sendTime}
            onChange={(e) => void daily.save({ sendTime: e.target.value })}
            disabled={daily.loading || daily.saving}
            helperText={t('notifications.daily.helper', { timezone: daily.settings.timezone })}
          />
        </div>
      )}

      {weekly.settings.enabled && (
        <div className={shared.fieldGroup}>
          <Select
            id="settings-weekly-planning-time"
            label={t('notifications.weekly.timeLabel')}
            options={weekly.timeOptions}
            value={weekly.settings.sendTime}
            onChange={(e) => void weekly.save({ sendTime: e.target.value })}
            disabled={weekly.loading || weekly.saving}
            helperText={t('notifications.weekly.helper', { timezone: weekly.settings.timezone })}
          />
        </div>
      )}

      {anyEnabled && !whatsappLinked && (
        <div className={styles.notice}>
          <p className={shared.sectionDescription}>
            {t('notifications.connectNotice')}
          </p>
          {onGoToApps && (
            <Button variant="secondary" size="small" onClick={onGoToApps}>
              {t('notifications.connectWhatsapp')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
