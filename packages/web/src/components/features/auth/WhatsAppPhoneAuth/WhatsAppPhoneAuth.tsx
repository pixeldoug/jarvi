import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { CaretUpDown } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { Locale } from '@jarvi/shared';
import { useAuth } from '../../../../contexts/AuthContext';
import { Button, OtpInput } from '../../../ui';
import { captureProductEvent } from '../../../../lib/productAnalytics';
import { trackRegistrationCompleted } from '../../../../lib/openaiPixel';
import { readOpenAiAdsContext } from '../../../../lib/attribution';
import { getFbCookies } from '../../../../lib/metaPixel';
import { getCurrentLocale, useLocale } from '../../../../i18n';
import styles from './WhatsAppPhoneAuth.module.css';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';
const WA_PHONE_STORAGE_KEY = 'jarvi_onboarding_wa_phone';
const WA_AWAITING_STORAGE_KEY = 'jarvi_onboarding_wa_awaiting';

interface CountryDial {
  iso: string;
  flag: string;
  dial: string;
  /** Key under `auth:whatsapp.placeholders`, resolved at render time. */
  placeholder: 'BR' | 'US' | 'other';
}

const COUNTRY_DIALS: CountryDial[] = [
  { iso: 'BR', flag: '🇧🇷', dial: '55', placeholder: 'BR' },
  { iso: 'PT', flag: '🇵🇹', dial: '351', placeholder: 'other' },
  { iso: 'US', flag: '🇺🇸', dial: '1', placeholder: 'US' },
  { iso: 'AR', flag: '🇦🇷', dial: '54', placeholder: 'other' },
];

/** Country preselected for a new number: follows the UI language, not a guess of where the user is. */
function defaultCountryFor(locale: Locale): string {
  return locale === 'en-US' ? 'US' : 'BR';
}

type WhatsappState = 'initial' | 'awaitingCode';

export interface WhatsAppAuthUser {
  id: string;
  email: string;
  name: string;
  authProvider?: 'email' | 'google' | 'apple' | 'whatsapp';
  whatsappVerified?: boolean;
  onboardingCompletedAt?: string | null;
}

interface WhatsAppPhoneAuthProps {
  source: 'login' | 'onboarding';
  onSuccess: (user: WhatsAppAuthUser, meta: { isNewUser: boolean }) => void;
  /** The terms for new accounts are not on screen (sign-in page). */
  termsHeld?: boolean;
  /** This number has no account yet: put the terms on screen. */
  onTermsNeeded?: () => void;
  children?: ReactNode;
}

function formatNationalNumber(digits: string, iso: string): string {
  const value = digits.replace(/\D/g, '');
  if (iso === 'BR') {
    if (value.length <= 2) return value;
    if (value.length <= 7) return `(${value.slice(0, 2)}) ${value.slice(2)}`;
    return `(${value.slice(0, 2)}) ${value.slice(2, 7)}-${value.slice(7, 11)}`;
  }
  if (iso === 'US') {
    if (value.length <= 3) return value;
    if (value.length <= 6) return `(${value.slice(0, 3)}) ${value.slice(3)}`;
    return `(${value.slice(0, 3)}) ${value.slice(3, 6)}-${value.slice(6, 10)}`;
  }
  return value.replace(/(\d{3})(?=\d)/g, '$1 ').trim();
}

function toE164(dial: string, nationalDigits: string): string {
  return `+${dial}${nationalDigits.replace(/\D/g, '')}`;
}

function parseStoredPhone(stored: string): { iso: string; national: string } | null {
  const digits = stored.replace(/\D/g, '');
  if (!digits) return null;
  const match = COUNTRY_DIALS.find((country) => digits.startsWith(country.dial) && digits.length > country.dial.length);
  if (!match) return { iso: 'BR', national: digits.replace(/^55/, '') };
  return { iso: match.iso, national: digits.slice(match.dial.length) };
}

async function parseApiPayload(response: Response): Promise<Record<string, unknown>> {
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return response.json() as Promise<Record<string, unknown>>;
  }
  const rawText = await response.text();
  if (!rawText) return {};
  try {
    return JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    return { error: rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() };
  }
}

export function WhatsAppPhoneAuth({ source, onSuccess, termsHeld = false, onTermsNeeded, children }: WhatsAppPhoneAuthProps) {
  const { token, acceptSession, signupVisit, endVisit } = useAuth();
  const { t } = useTranslation(['auth', 'common']);
  const locale = useLocale();
  const countryMenuRef = useRef<HTMLDivElement | null>(null);
  // Once the user picks a country (or a saved draft restores one), the
  // language no longer moves it.
  const countryChosenRef = useRef(false);

  const [countryIso, setCountryIso] = useState(() => defaultCountryFor(getCurrentLocale()));
  const [nationalNumber, setNationalNumber] = useState('');
  const [countryOpen, setCountryOpen] = useState(false);
  const [whatsappState, setWhatsappState] = useState<WhatsappState>('initial');
  const [verificationCode, setVerificationCode] = useState('');
  const [whatsappError, setWhatsappError] = useState('');
  // The terms for new accounts came up or changed while the code was on screen:
  // the same code goes again once the person confirms.
  const [termsChanged, setTermsChanged] = useState(false);
  const [whatsappBusy, setWhatsappBusy] = useState(false);
  const [localWhatsappCode, setLocalWhatsappCode] = useState<string | null>(null);

  const selectedCountry = COUNTRY_DIALS.find((item) => item.iso === countryIso) ?? COUNTRY_DIALS[0]!;
  const e164Phone = toE164(selectedCountry.dial, nationalNumber);
  const formattedNumber = formatNationalNumber(nationalNumber, selectedCountry.iso);

  useEffect(() => {
    try {
      const storedPhone = sessionStorage.getItem(WA_PHONE_STORAGE_KEY);
      const awaiting = sessionStorage.getItem(WA_AWAITING_STORAGE_KEY) === '1';
      if (!storedPhone) return;
      const parsed = parseStoredPhone(storedPhone);
      if (parsed) {
        countryChosenRef.current = true;
        setCountryIso(parsed.iso);
        setNationalNumber(parsed.national);
      }
      if (awaiting) setWhatsappState('awaitingCode');
    } catch {
      // ignore storage
    }
  }, []);

  useEffect(() => {
    if (countryChosenRef.current || nationalNumber) return;
    setCountryIso(defaultCountryFor(locale));
  }, [locale, nationalNumber]);

  useEffect(() => {
    if (!countryOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!countryMenuRef.current?.contains(event.target as Node)) setCountryOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [countryOpen]);

  const persistPhoneDraft = (phone: string, awaiting: boolean) => {
    try {
      sessionStorage.setItem(WA_PHONE_STORAGE_KEY, phone);
      sessionStorage.setItem(WA_AWAITING_STORAGE_KEY, awaiting ? '1' : '0');
    } catch {
      // ignore
    }
  };

  const handleRequestWhatsappCode = async (e?: FormEvent) => {
    e?.preventDefault();
    const national = nationalNumber.replace(/\D/g, '');
    if (selectedCountry.iso === 'BR' && national.length < 10) {
      setWhatsappError(t('whatsapp.errors.invalidWithAreaCode'));
      return;
    }
    if (national.length < 8) {
      setWhatsappError(t('whatsapp.errors.invalid'));
      return;
    }
    setWhatsappError('');
    setWhatsappBusy(true);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`${API_URL}/api/onboarding/whatsapp/request`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ phone: e164Phone }),
      });
      const data = await parseApiPayload(res);
      if (!res.ok) throw new Error(String(data.error || t('whatsapp.errors.sendCodeFailed')));
      persistPhoneDraft(e164Phone, true);
      const devCode = typeof data.devCode === 'string' ? data.devCode.replace(/\D/g, '').slice(0, 6) : '';
      setLocalWhatsappCode(devCode.length === 6 ? devCode : null);
      setWhatsappState('awaitingCode');
    } catch (err) {
      setWhatsappError(err instanceof Error ? err.message : t('whatsapp.errors.sendFailed'));
    } finally {
      setWhatsappBusy(false);
    }
  };

  const handleEditNumber = () => {
    setWhatsappError('');
    setTermsChanged(false);
    setVerificationCode('');
    setLocalWhatsappCode(null);
    setWhatsappState('initial');
    persistPhoneDraft(e164Phone, false);
  };

  const handleVerifyWhatsapp = async (code = verificationCode) => {
    if (whatsappBusy) return;
    if (code.replace(/\D/g, '').length !== 6) return;
    setWhatsappError('');
    setTermsChanged(false);
    setWhatsappBusy(true);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const ads = readOpenAiAdsContext();
      // The terms on screen. The API compares them only when it creates an account.
      const offerVisit = token || termsHeld ? undefined : signupVisit?.id;
      const res = await fetch(`${API_URL}/api/onboarding/whatsapp/verify`, {
        method: 'POST',
        headers,
        // The server records registration and the WhatsApp step once.
        body: JSON.stringify({ phone: e164Phone, code, context: source, locale: getCurrentLocale(), offerVisit, ...getFbCookies(), ...ads }),
      });
      const data = await parseApiPayload(res);
      if (data.isNewUser || data.code === 'OFFER_CHANGED') endVisit(offerVisit);
      if (data.code === 'OFFER_CHANGED') {
        setTermsChanged(true);
        onTermsNeeded?.();
        // Held terms say why they came up. Otherwise the API's message does.
        if (termsHeld) return;
      }
      if (!res.ok) throw new Error(String(data.error || t('whatsapp.errors.verifyFailed')));
      const nextToken = typeof data.token === 'string' ? data.token : '';
      const nextUser = data.user as WhatsAppAuthUser | undefined;
      if (!nextToken || !nextUser) throw new Error(t('whatsapp.errors.signInFailed'));
      acceptSession(nextToken, {
        ...nextUser,
        whatsappVerified: true,
      });
      try {
        sessionStorage.removeItem(WA_AWAITING_STORAGE_KEY);
      } catch {
        // ignore
      }
      window.dispatchEvent(
        new CustomEvent('jarvi:whatsapp-link-changed', { detail: { linked: true } }),
      );
      captureProductEvent('whatsapp_linked', { source });
      const isNewUser = Boolean(data.isNewUser);
      if (isNewUser) {
        trackRegistrationCompleted(nextUser.id ? `cr_${nextUser.id}` : undefined);
      }
      onSuccess({ ...nextUser, whatsappVerified: true }, { isNewUser });
    } catch (err) {
      setWhatsappError(err instanceof Error ? err.message : t('whatsapp.errors.verifyFailed'));
    } finally {
      setWhatsappBusy(false);
    }
  };

  return (
    <div className={styles.root}>
      <div
        className={
          whatsappState === 'awaitingCode'
            ? `${styles.questionBlock} ${styles.questionBlockCentered}`
            : styles.questionBlock
        }
      >
        {whatsappState === 'initial' ? (
          <h1>{source === 'login' ? t('whatsapp.titleLogin') : t('whatsapp.titleOnboarding')}</h1>
        ) : (
          <>
            <h1>{t('whatsapp.confirmTitle')}</h1>
            <div className={styles.confirmCopy}>
              <p className={styles.stepSubtitle}>
                {formattedNumber
                  ? t('whatsapp.codeSent', { phone: formattedNumber })
                  : t('whatsapp.codeSentNoPhone')}
              </p>
              <p className={styles.stepSubtitle}>
                {t('whatsapp.wrongNumber')}{' '}
                <button
                  type="button"
                  className={styles.editNumberLink}
                  onClick={handleEditNumber}
                  disabled={whatsappBusy}
                >
                  {t('common:actions.edit')}
                </button>
              </p>
            </div>
          </>
        )}
      </div>

      {whatsappError && <p className={styles.errorMessage}>{whatsappError}</p>}

      {whatsappState === 'initial' && (
        <form className={styles.whatsappForm} onSubmit={(e) => void handleRequestWhatsappCode(e)}>
          <div
            className={whatsappError ? `${styles.phoneBar} ${styles.phoneBarError}` : styles.phoneBar}
            ref={countryMenuRef}
          >
            <button
              type="button"
              className={styles.countryButton}
              onClick={() => setCountryOpen((open) => !open)}
              aria-label={t('whatsapp.selectCountry')}
              aria-expanded={countryOpen}
              aria-haspopup="listbox"
            >
              <span className={styles.countryFlag} aria-hidden="true">
                {selectedCountry.flag}
              </span>
              <CaretUpDown size={14} weight="bold" />
            </button>
            {countryOpen && (
              <div className={styles.countryMenu} role="listbox">
                {COUNTRY_DIALS.map((country) => (
                  <button
                    key={country.iso}
                    type="button"
                    role="option"
                    aria-selected={country.iso === selectedCountry.iso}
                    className={styles.countryOption}
                    onClick={() => {
                      countryChosenRef.current = true;
                      setCountryIso(country.iso);
                      setCountryOpen(false);
                    }}
                  >
                    <span aria-hidden="true">{country.flag}</span>
                    <span>+{country.dial}</span>
                  </button>
                ))}
              </div>
            )}
            <span className={styles.phoneDivider} aria-hidden="true" />
            <input
              id="whatsapp-phone"
              className={styles.phoneInput}
              value={formattedNumber}
              onChange={(e) => {
                setWhatsappError('');
                setNationalNumber(e.target.value.replace(/\D/g, '').slice(0, 11));
              }}
              placeholder={t(`whatsapp.placeholders.${selectedCountry.placeholder}`)}
              type="tel"
              inputMode="numeric"
              autoComplete="tel-national"
              autoFocus
              aria-label={t('whatsapp.phoneLabel')}
              aria-invalid={Boolean(whatsappError)}
            />
          </div>
          <Button
            type="submit"
            variant="primary"
            size="medium"
            fullWidth
            disabled={whatsappBusy}
            loading={whatsappBusy}
          >
            {source === 'login' ? t('whatsapp.submitLogin') : t('common:actions.continue')}
          </Button>
        </form>
      )}

      {whatsappState === 'awaitingCode' && (
        <div className={styles.whatsappForm}>
          <OtpInput
            showLabel={false}
            value={verificationCode}
            onChange={setVerificationCode}
            onComplete={(code) => void handleVerifyWhatsapp(code)}
            disabled={whatsappBusy}
            error={Boolean(whatsappError)}
          />
          {localWhatsappCode && (
            <p className={styles.helperText}>
              {t('whatsapp.devCode', { code: localWhatsappCode })}
            </p>
          )}
          {termsChanged && (
            <Button
              type="button"
              variant="primary"
              size="medium"
              fullWidth
              disabled={whatsappBusy || verificationCode.length !== 6}
              loading={whatsappBusy}
              onClick={() => void handleVerifyWhatsapp()}
            >
              {t('common:actions.continue')}
            </Button>
          )}
          <Button
            type="button"
            variant="secondary"
            size="small"
            disabled={whatsappBusy}
            className={styles.resendButton}
            onClick={() => void handleRequestWhatsappCode()}
          >
            {t('whatsapp.resend')}
          </Button>
        </div>
      )}

      {children}
    </div>
  );
}
