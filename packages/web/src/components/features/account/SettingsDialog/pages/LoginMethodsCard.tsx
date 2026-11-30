/**
 * Login methods on Meu perfil: Email, WhatsApp, Google.
 * Uses ListCard — same stacked card as Apps.
 */

import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DotsThreeVertical, EnvelopeSimple } from '@phosphor-icons/react';
import {
  Button,
  Dropdown,
  ListCard,
  ListCardGroup,
  ListItem,
} from '../../../../ui';
import { GoogleLogin } from '../../../auth';
import googleLogo from '../../../../../assets/google-logo.svg';
import { formatWhatsAppPhone } from '../../../../../lib/whatsappPhone';
import type { SettingsProfileOverlay } from '../settingsOverlays';
import styles from './LoginMethodsCard.module.css';

interface LoginMethodsCardProps {
  email: string;
  emailVerified: boolean;
  whatsappPhone?: string;
  isGoogleUser: boolean;
  canChangePassword: boolean;
  canDisconnectEmail: boolean;
  canDisconnectWhatsapp: boolean;
  canDisconnectGoogle: boolean;
  onOpenOverlay: (overlay: SettingsProfileOverlay) => void;
  onLinkGoogle: (idToken: string) => Promise<void>;
  onGoToApps?: () => void;
}

interface OverflowItem {
  label: string;
  onClick: () => void;
}

function OverflowMenu({
  label,
  items,
}: {
  label: string;
  items: OverflowItem[];
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLSpanElement>(null);

  if (items.length === 0) return null;

  return (
    <>
      <span ref={anchorRef} className={styles.overflowAnchor}>
        <Button
          variant="ghost"
          size="small"
          icon={DotsThreeVertical}
          iconPosition="icon-only"
          iconWeight="bold"
          active={open}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
        />
      </span>
      <Dropdown
        isOpen={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        align="right"
        width={220}
        zIndex={1100}
        disableOutsideIgnoreCheck
      >
        {items.map((item) => (
          <ListItem
            key={item.label}
            label={item.label}
            onClick={() => {
              setOpen(false);
              item.onClick();
            }}
          />
        ))}
      </Dropdown>
    </>
  );
}

export function LoginMethodsCard({
  email,
  emailVerified,
  whatsappPhone,
  isGoogleUser,
  canChangePassword,
  canDisconnectEmail,
  canDisconnectWhatsapp,
  canDisconnectGoogle,
  onOpenOverlay,
  onLinkGoogle,
  onGoToApps,
}: LoginMethodsCardProps) {
  const { t } = useTranslation('account');
  const { t: tc } = useTranslation('common');
  const emailPending = Boolean(email && !emailVerified);
  const emailConnected = Boolean(email && emailVerified);
  const whatsappConnected = Boolean(whatsappPhone);

  const emailDescription = emailPending
    ? t('loginMethods.email.pending', { email })
    : emailConnected
      ? t('loginMethods.email.connected', { email })
      : t('loginMethods.email.empty');

  const whatsappDescription = whatsappConnected && whatsappPhone
    ? t('loginMethods.whatsapp.connected', { phone: formatWhatsAppPhone(whatsappPhone) })
    : t('loginMethods.whatsapp.empty');

  const googleDescription = isGoogleUser
    ? t('loginMethods.google.connected', { email })
    : email
      ? t('loginMethods.google.signInWithEmail', { email })
      : t('loginMethods.google.signIn');

  const emailItems: OverflowItem[] = [
    ...(canChangePassword
      ? [{ label: t('loginMethods.changePassword'), onClick: () => onOpenOverlay('password') }]
      : []),
    ...(canDisconnectEmail
      ? [{ label: tc('actions.disconnect'), onClick: () => onOpenOverlay('disconnect-email') }]
      : []),
  ];

  const whatsappItems: OverflowItem[] = [
    ...(onGoToApps
      ? [{ label: t('loginMethods.manage'), onClick: onGoToApps }]
      : []),
    ...(canDisconnectWhatsapp
      ? [{ label: tc('actions.disconnect'), onClick: () => onOpenOverlay('disconnect-whatsapp') }]
      : []),
  ];

  const googleItems: OverflowItem[] = canDisconnectGoogle
    ? [{ label: tc('actions.disconnect'), onClick: () => onOpenOverlay('disconnect') }]
    : [];

  return (
    <div className={styles.section}>
      <div className={styles.header}>
        <h2 className={styles.heading}>{t('loginMethods.title')}</h2>
        <p className={styles.description}>{t('loginMethods.description')}</p>
      </div>
      <ListCardGroup>
        <ListCard
          as="li"
          icon={<EnvelopeSimple size={24} weight="regular" />}
          title={t('loginMethods.email.title')}
          description={emailDescription}
          action={
            emailPending ? (
              <Button variant="primary" size="small" onClick={() => onOpenOverlay('add-email')}>
                {tc('actions.confirm')}
              </Button>
            ) : emailConnected ? (
              <OverflowMenu label={t('loginMethods.email.moreOptions')} items={emailItems} />
            ) : (
              <Button variant="secondary" size="small" onClick={() => onOpenOverlay('add-email')}>
                {tc('actions.connect')}
              </Button>
            )
          }
        />

        <ListCard
          as="li"
          icon={<img src="/icons/apps/whatsapp.svg" alt="" />}
          title={t('loginMethods.whatsapp.title')}
          description={whatsappDescription}
          action={
            whatsappConnected ? (
              <OverflowMenu label={t('loginMethods.whatsapp.moreOptions')} items={whatsappItems} />
            ) : (
              <Button variant="secondary" size="small" onClick={() => onGoToApps?.()}>
                {tc('actions.connect')}
              </Button>
            )
          }
        />

        <ListCard
          as="li"
          icon={<img src={googleLogo} alt="" />}
          title={t('loginMethods.google.title')}
          description={googleDescription}
          action={
            isGoogleUser ? (
              <OverflowMenu label={t('loginMethods.google.moreOptions')} items={googleItems} />
            ) : (
              <GoogleLogin
                onCredential={onLinkGoogle}
                renderButton={({ onClick, disabled, loading }) => (
                  <Button
                    variant="secondary"
                    size="small"
                    onClick={onClick}
                    disabled={disabled}
                    loading={loading}
                  >
                    {tc('actions.connect')}
                  </Button>
                )}
              />
            )
          }
        />
      </ListCardGroup>
    </div>
  );
}
