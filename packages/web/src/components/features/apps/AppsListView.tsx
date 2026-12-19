/**
 * AppsListView — the Apps page body: connected apps first ("Conectados",
 * only when there are any), then the rest ("Disponíveis"). An app's row
 * opens its dialog, like a note row. Trailing action (compliance: stacked
 * list cards): Conectar to connect; once connected, a "…" menu when the
 * description already says so ("Conectado em …"), else the Conectado chip;
 * "Em breve" for apps not available yet.
 */

import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DotsThreeVertical, Plugs } from '@phosphor-icons/react';
import {
  Button,
  ConnectionChip,
  Dropdown,
  ListCard,
  ListCardGroup,
  ListItem,
  Loading,
} from '../../ui';
import { formatWhatsAppPhone } from '../../../lib/whatsappPhone';
import { APPS, appDescription, appName, type AppDefinition, type AppId } from './AppConnectPages';
import type { AppConnections } from './useAppConnections';
import styles from './AppsListView.module.css';
import { useSubscription } from '../../../contexts/SubscriptionContext';
import { openUpgrade, type ProFeature } from '../../../lib/plans';

/** Logo on a white tile with a hairline border (the Plugs glyph keeps the plain tile) */
export function AppIcon({ app }: { app: AppDefinition }) {
  if (app.id === 'ai') return <Plugs size={20} weight="regular" />;
  return (
    <span className={styles.logoTile}>
      <img src={app.icon} alt="" className={styles.appIcon} draggable={false} />
    </span>
  );
}

export function isAppConnected(appId: AppId, connections: AppConnections): boolean {
  if (appId === 'gmail') return connections.mail.gmail.linked;
  if (appId === 'outlook-mail') return connections.mail.outlook.linked;
  if (appId === 'whatsapp') return connections.whatsappLinked;
  if (appId === 'ai') return connections.aiLinked;
  if (appId === 'google-calendar') return connections.googleCalendarLinked;
  return false;
}

/** Google Calendar needs the backend's Google OAuth settings; until then it is "Em breve". */
export function isAppAvailable(app: AppDefinition, connections: AppConnections): boolean {
  if (app.id === 'gmail' || app.id === 'outlook-mail') {
    const mail = connections.mail[app.id === 'gmail' ? 'gmail' : 'outlook'];
    return app.available && (mail.configured || mail.linked);
  }
  if (app.id === 'google-calendar') {
    return app.available && (connections.googleCalendarConfigured || connections.googleCalendarLinked);
  }
  return app.available;
}

/** "…" on a connected app whose description already says it is connected */
function AppMenu({ app, onManage }: { app: AppDefinition; onManage: () => void }) {
  const { t } = useTranslation('apps');
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLSpanElement>(null);
  return (
    <>
      <span ref={anchorRef} className={styles.menuAnchor}>
        <Button
          variant="ghost"
          size="small"
          icon={DotsThreeVertical}
          iconPosition="icon-only"
          iconWeight="bold"
          active={open}
          aria-label={t('list.moreOptions', { app: appName(app.id) })}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
        />
      </span>
      <Dropdown isOpen={open} onClose={() => setOpen(false)} anchorRef={anchorRef} align="right" width={220}>
        <ListItem
          label={t('list.manage')}
          onClick={() => {
            setOpen(false);
            onManage();
          }}
        />
      </Dropdown>
    </>
  );
}

export interface AppsListViewProps {
  connections: AppConnections;
  isLoading: boolean;
  onOpenApp: (appId: AppId) => void;
}

/** Apps whose connection is a Pro feature (managing one already connected stays open). */
const PRO_APPS: Partial<Record<AppId, ProFeature>> = {
  whatsapp: 'whatsapp',
  ai: 'assistants',
};

export function AppsListView({ connections, isLoading, onOpenApp: openApp }: AppsListViewProps) {
  const { t } = useTranslation(['apps', 'common']);
  const { plan } = useSubscription();

  // Grátis: connecting WhatsApp or ChatGPT/Claude opens the Pro offer instead.
  const onOpenApp = (appId: AppId) => {
    const feature = PRO_APPS[appId];
    if (plan === 'free' && feature && !isAppConnected(appId, connections)) {
      openUpgrade({ type: 'pro', feature });
      return;
    }
    openApp(appId);
  };

  if (isLoading) {
    return <Loading centered size="lg" />;
  }

  const connected = APPS.filter((app) => isAppConnected(app.id, connections));
  const notConnected = APPS.filter((app) => !isAppConnected(app.id, connections));

  /** The description when it states the connection ("Conectado em …") */
  const connectionDescription = (app: AppDefinition): string | null => {
    if (app.id === 'whatsapp' && connections.whatsappLinked && connections.whatsappPhone) {
      return t('list.connectedTo', { phone: formatWhatsAppPhone(connections.whatsappPhone) });
    }
    if (app.id === 'google-calendar' && connections.googleCalendarLinked && connections.googleCalendarEmail) {
      return t('list.connectedTo', { phone: connections.googleCalendarEmail });
    }
    return null;
  };

  const renderAction = (app: AppDefinition, isConnected: boolean) => {
    if (!isAppAvailable(app, connections)) return <span className={styles.comingSoon}>{t('common:status.comingSoon')}</span>;
    if (!isConnected) {
      return (
        <Button
          variant="secondary"
          size="small"
          onClick={() => onOpenApp(app.id)}
          aria-label={t('list.connectApp', { app: appName(app.id) })}
        >
          {t('common:actions.connect')}
        </Button>
      );
    }
    if (connectionDescription(app)) return <AppMenu app={app} onManage={() => onOpenApp(app.id)} />;
    return <ConnectionChip onClick={() => onOpenApp(app.id)} aria-label={t('list.manageApp', { app: appName(app.id) })} />;
  };

  const renderGroup = (label: string, apps: AppDefinition[], isConnected: boolean) => (
    <section className={styles.group} aria-label={label}>
      <h2 className={styles.groupLabel}>{label}</h2>
      <ListCardGroup className={styles.cards}>
        {apps.map((app) => (
          <ListCard
            key={app.id}
            as="li"
            className={styles.row}
            icon={<AppIcon app={app} />}
            title={appName(app.id)}
            description={connectionDescription(app) ?? appDescription(app.id)}
            // Same row hover / click as a note; apps not available yet stay static
            onClick={isAppAvailable(app, connections) ? () => onOpenApp(app.id) : undefined}
            action={renderAction(app, isConnected)}
          />
        ))}
      </ListCardGroup>
    </section>
  );

  return (
    <div className={styles.list}>
      {connected.length > 0 && renderGroup(t('list.connected'), connected, true)}
      {notConnected.length > 0 && renderGroup(t('list.available'), notConnected, false)}
    </div>
  );
}
