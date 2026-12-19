/**
 * ProfilePage - SettingsDialog
 *
 * "Meu perfil" tab: avatar, name, timezone, language, login identity (email or WhatsApp), connected account, delete account.
 * Logic extracted from AccountDialog + pages/Settings.
 */

import { useState, useRef, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useLocale } from '../../../../../i18n';
import {
  Avatar,
  Button,
  Divider,
  TextInput,
  Select,
  toast,
} from '../../../../ui';
import type { SelectOption } from '../../../../ui';
import type { SettingsProfileOverlay } from '../settingsOverlays';
import { LoginMethodsCard } from './LoginMethodsCard';
import { LanguageSelect } from '../../LanguageSelect';
import { ConsentSetting } from '../../../consent/ConsentSetting';
import { isPlaceholderName } from '../../../../../lib/userName';
import styles from '../SettingsDialog.module.css';

const MAX_FILE_SIZE = 4 * 1024 * 1024; // 4MB
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';

/**
 * Time zone ids (stored) and their label keys (account:profile.timezone.options.*).
 * Labels are resolved in render so they follow the UI language.
 */
const TIMEZONES = [
  { value: 'America/Sao_Paulo',              key: 'saoPaulo' },
  { value: 'America/Manaus',                 key: 'manaus' },
  { value: 'America/Belem',                  key: 'belem' },
  { value: 'America/Noronha',                key: 'noronha' },
  { value: 'America/Rio_Branco',             key: 'rioBranco' },
  { value: 'America/New_York',               key: 'newYork' },
  { value: 'America/Chicago',                key: 'chicago' },
  { value: 'America/Denver',                 key: 'denver' },
  { value: 'America/Los_Angeles',            key: 'losAngeles' },
  { value: 'America/Anchorage',              key: 'anchorage' },
  { value: 'Pacific/Honolulu',               key: 'honolulu' },
  { value: 'America/Toronto',                key: 'toronto' },
  { value: 'America/Vancouver',              key: 'vancouver' },
  { value: 'America/Mexico_City',            key: 'mexicoCity' },
  { value: 'America/Argentina/Buenos_Aires', key: 'buenosAires' },
  { value: 'America/Santiago',               key: 'santiago' },
  { value: 'America/Lima',                   key: 'lima' },
  { value: 'Europe/Lisbon',                  key: 'lisbon' },
  { value: 'Europe/London',                  key: 'london' },
  { value: 'Europe/Madrid',                  key: 'madrid' },
  { value: 'Europe/Berlin',                  key: 'berlin' },
  { value: 'Europe/Rome',                    key: 'rome' },
  { value: 'Europe/Moscow',                  key: 'moscow' },
  { value: 'Asia/Dubai',                     key: 'dubai' },
  { value: 'Asia/Kolkata',                   key: 'kolkata' },
  { value: 'Asia/Bangkok',                   key: 'bangkok' },
  { value: 'Asia/Singapore',                 key: 'singapore' },
  { value: 'Asia/Shanghai',                  key: 'shanghai' },
  { value: 'Asia/Tokyo',                     key: 'tokyo' },
  { value: 'Australia/Sydney',               key: 'sydney' },
] as const;

/** US zones, listed first for en-US (pt-BR keeps the Brazil-first order). */
const US_TIMEZONES = new Set<string>([
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
]);

export function ProfilePage({
  onOpenProfileOverlay,
  onGoToApps,
}: {
  onOpenProfileOverlay?: (overlay: SettingsProfileOverlay) => void;
  onGoToApps?: () => void;
}) {
  const { t } = useTranslation('account');
  const { t: tc } = useTranslation('common');
  const locale = useLocale();
  const { user, updateUser, token, linkGoogleAccount } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [name, setName] = useState(user?.name || '');
  const [preferredName, setPreferredName] = useState(user?.preferred_name || '');
  const [isUploading, setIsUploading] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [isSavingName, setIsSavingName] = useState(false);
  const [isSavingPreferredName, setIsSavingPreferredName] = useState(false);

  const [timezone, setTimezone] = useState('America/Sao_Paulo');
  const [timezoneSaving, setTimezoneSaving] = useState(false);

  const isGoogleUser = user?.authProvider === 'google';
  const isEmailUser = user?.authProvider === 'email';
  const isWhatsappUser = user?.authProvider === 'whatsapp';
  // 'Você' is the stored name of WhatsApp sign-ups; only its label follows
  // the language (same rule as the Sidebar).
  const userName = isPlaceholderName(user?.name) ? tc('user.you') : user?.name || tc('user.fallbackName');
  const userEmail = user?.email || '';
  const userWhatsappPhone = user?.whatsappVerified ? user.whatsappPhone : undefined;
  const hasVerifiedEmail = Boolean(userEmail && user?.emailVerified === true);
  const canDisconnectEmail = Boolean(userWhatsappPhone && userEmail && !isGoogleUser);
  const canDisconnectWhatsapp = Boolean(userWhatsappPhone && hasVerifiedEmail);
  const canDisconnectGoogle = Boolean(
    isGoogleUser && (userWhatsappPhone || user?.hasPassword)
  );
  const userAvatar = user?.avatar;

  const timezoneOptions = useMemo<SelectOption[]>(() => {
    const ordered =
      locale === 'en-US'
        ? [
            ...TIMEZONES.filter((tz) => US_TIMEZONES.has(tz.value)),
            ...TIMEZONES.filter((tz) => !US_TIMEZONES.has(tz.value)),
          ]
        : TIMEZONES;
    return ordered.map((tz) => ({
      value: tz.value,
      label: t(`profile.timezone.options.${tz.key}`),
    }));
  }, [locale, t]);

  // Load timezone
  useEffect(() => {
    if (!token) return;
    fetch(`${API_URL}/api/users/timezone`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => res.json())
      .then((data) => { if (data.timezone) setTimezone(data.timezone); })
      .catch(() => {});
  }, [token]);

  // Avatar handlers
  const handleUpdateImage = () => fileInputRef.current?.click();

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    if (!ALLOWED_TYPES.includes(file.type)) {
      toast.error(t('profile.avatar.invalidFormat'));
      return;
    }
    if (file.size > MAX_FILE_SIZE) {
      toast.error(t('profile.avatar.tooLarge'));
      return;
    }

    const reader = new FileReader();
    reader.onload = async () => {
      try {
        setIsUploading(true);
        const response = await fetch(`${API_URL}/api/users/avatar`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ avatar: reader.result }),
        });
        if (!response.ok) {
          const err = await response.json();
          throw new Error(err.error || t('profile.avatar.updateError'));
        }
        const data = await response.json();
        updateUser({ avatar: data.avatar });
        toast.success(t('profile.avatar.updated'));
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t('profile.avatar.updateError'));
      } finally {
        setIsUploading(false);
      }
    };
    reader.onerror = () => toast.error(t('profile.avatar.readError'));
    reader.readAsDataURL(file);
  };

  const handleRemoveImage = async () => {
    if (!userAvatar) {
      toast.info(t('profile.avatar.nothingToRemove'));
      return;
    }
    try {
      setIsRemoving(true);
      const response = await fetch(`${API_URL}/api/users/avatar`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || t('profile.avatar.removeError'));
      }
      updateUser({ avatar: undefined });
      toast.success(t('profile.avatar.removed'));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('profile.avatar.removeError'));
    } finally {
      setIsRemoving(false);
    }
  };

  // Name handler
  const handleNameBlur = async () => {
    const trimmedName = name.trim();
    if (!trimmedName || trimmedName === user?.name) {
      if (!trimmedName) setName(user?.name || '');
      return;
    }
    try {
      setIsSavingName(true);
      const response = await fetch(`${API_URL}/api/users/profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ name: trimmedName }),
      });
      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || t('profile.name.error'));
      }
      updateUser({ name: trimmedName });
      toast.success(t('profile.name.updated'));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('profile.name.error'));
      setName(user?.name || '');
    } finally {
      setIsSavingName(false);
    }
  };

  // Preferred name handler
  const handlePreferredNameBlur = async () => {
    const trimmed = preferredName.trim();
    if (trimmed === (user?.preferred_name || '')) return;
    try {
      setIsSavingPreferredName(true);
      const response = await fetch(`${API_URL}/api/users/profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ preferred_name: trimmed }),
      });
      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || t('profile.preferredName.error'));
      }
      updateUser({ preferred_name: trimmed || undefined });
      toast.success(t('profile.preferredName.updated'));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('profile.preferredName.error'));
      setPreferredName(user?.preferred_name || '');
    } finally {
      setIsSavingPreferredName(false);
    }
  };

  // Timezone handler — auto-save on change
  const handleTimezoneChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newTz = e.target.value;
    setTimezone(newTz);
    setTimezoneSaving(true);
    try {
      const response = await fetch(`${API_URL}/api/users/timezone`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ timezone: newTz }),
      });
      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || t('profile.timezone.error'));
      }
      toast.success(t('profile.timezone.updated'));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('profile.timezone.error'));
    } finally {
      setTimezoneSaving(false);
    }
  };

  const handleLinkGoogle = async (idToken: string) => {
    try {
      await linkGoogleAccount(idToken);
      toast.success(t('profile.linkGoogle.success'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('profile.linkGoogle.error'));
    }
  };

  const handleDeleteAccount = () => {
    onOpenProfileOverlay?.('delete');
  };

  return (
    <>
      {/* Avatar + Name + Timezone */}
      <div className={styles.section}>
        <div className={styles.profileDetails}>
          <Avatar src={userAvatar} name={userName} size="large" />
          <div className={styles.profileActions}>
            <div className={styles.buttonGroup}>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleFileChange}
                style={{ display: 'none' }}
              />
              <Button
                variant="secondary"
                onClick={handleUpdateImage}
                loading={isUploading}
                disabled={isUploading || isRemoving}
              >
                {isUploading ? t('profile.avatar.uploading') : t('profile.avatar.update')}
              </Button>
              <Button
                variant="secondary"
                onClick={handleRemoveImage}
                loading={isRemoving}
                disabled={isUploading || isRemoving || !userAvatar}
              >
                {isRemoving ? t('profile.avatar.removing') : tc('actions.remove')}
              </Button>
            </div>
            <p className={styles.helpText}>{t('profile.avatar.help')}</p>
          </div>
        </div>

        <div className={styles.fieldGroup}>
          <TextInput
            id="settings-name"
            label={t('profile.name.label')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={handleNameBlur}
            placeholder={t('profile.name.placeholder')}
            disabled={isSavingName}
          />
        </div>

        <div className={styles.fieldGroup}>
          <TextInput
            id="settings-preferred-name"
            label={t('profile.preferredName.label')}
            value={preferredName}
            onChange={(e) => setPreferredName(e.target.value)}
            onBlur={handlePreferredNameBlur}
            placeholder={t('profile.preferredName.placeholder')}
            disabled={isSavingPreferredName}
            helperText={t('profile.preferredName.helper')}
          />
        </div>

        <div className={styles.fieldGroup}>
          <Select
            id="settings-timezone"
            label={t('profile.timezone.label')}
            options={timezoneOptions}
            value={timezone}
            onChange={handleTimezoneChange}
            disabled={timezoneSaving}
            helperText={t('profile.timezone.helper')}
          />
        </div>

        <div className={styles.fieldGroup}>
          <LanguageSelect id="settings-language" />
        </div>
      </div>

      <Divider />

      <LoginMethodsCard
        email={userEmail}
        emailVerified={hasVerifiedEmail}
        whatsappPhone={userWhatsappPhone}
        isGoogleUser={isGoogleUser}
        canChangePassword={isEmailUser || (isWhatsappUser && hasVerifiedEmail)}
        canDisconnectEmail={canDisconnectEmail}
        canDisconnectWhatsapp={canDisconnectWhatsapp}
        canDisconnectGoogle={canDisconnectGoogle}
        onOpenOverlay={(overlay) => onOpenProfileOverlay?.(overlay)}
        onLinkGoogle={handleLinkGoogle}
        onGoToApps={onGoToApps}
      />

      <Divider />

      {/* Tracking consent (PostHog, Meta, OpenAI): change the banner's choice */}
      <ConsentSetting />

      <Divider />

      {/* Delete Account */}
      <div className={styles.section}>
        <p className={styles.sectionLabel}>{t('profile.deleteAccount.label')}</p>
        <div className={styles.deleteInfo}>
          <Button variant="destructive" onClick={handleDeleteAccount}>
            {t('profile.deleteAccount.button')}
          </Button>
          <p className={styles.deleteWarning}>{t('profile.deleteAccount.warning')}</p>
        </div>
      </div>
    </>
  );
}
